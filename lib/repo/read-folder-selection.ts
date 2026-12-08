import {
  REPO_MAX_FILES,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_TOTAL_BYTES,
  filterAllowlistedPaths,
  isBlockedSecretPath,
  sanitizeRelativeRepoPath,
} from "./repo-file-filter";
import { normalizeRootPath, type RepoFileInput } from "./repo-types";

export const MAX_FOLDER_ALL_PATHS = 2000;

export type FolderPayload = { folderName: string; files: RepoFileInput[]; allPaths: string[] };

const FOLDER_IGNORED_DIR_SEGMENTS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  ".turbo",
  ".vercel",
  "coverage",
  ".cache",
  ".parcel-cache",
  ".vite",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".astro",
  ".yarn",
  ".pnpm-store",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "vendor",
  "storybook-static",
  ".storybook-static",
  ".gradle",
  ".idea",
  ".vscode",
  "tmp",
  ".tmp",
]);

const FOLDER_IGNORED_FILENAMES = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
]);

const FOLDER_IGNORED_EXTENSIONS = new Set([
  ".svg",
  ".avif",
  ".bmp",
  ".tif",
  ".tiff",
  ".psd",
  ".ai",
  ".sketch",
  ".fig",
  ".mp3",
  ".wav",
  ".ogg",
  ".webm",
  ".m4a",
  ".flac",
  ".otf",
  ".map",
  ".wasm",
  ".gz",
  ".br",
  ".tar",
  ".tgz",
  ".7z",
  ".rar",
  ".dmg",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".dat",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".parquet",
  ".glb",
  ".gltf",
  ".obj",
  ".fbx",
  ".blend",
  ".hdr",
  ".exr",
  ".lock",
  ".log",
]);

const KEY_APP_PATH_REGEX =
  /^(?:(?:package|tsconfig|components|vercel)\.json|index\.html|(?:next|vite|astro|tailwind|postcss)\.config\.[^/]+|[^/]+\.css|(?:src|app|pages|components|worlds|ui|primitives|styles|theme|tokens)\/)/i;
const SOURCE_CODE_EXT_REGEX = /\.(?:tsx|jsx|ts|js|mjs|cjs|css|astro|svelte|vue)$/i;

/**
 * Returns true for non-source directories (caches, vendor, build outputs) and binary/asset files
 * that should be excluded before applying the 2,000-path cap.
 */
export function isIgnoredFolderPath(cleanPath: string): boolean {
  const segments = cleanPath.split("/");
  for (let i = 0; i < segments.length; i += 1) {
    const lower = segments[i]!.toLowerCase();
    if (i < segments.length - 1 && FOLDER_IGNORED_DIR_SEGMENTS.has(lower)) {
      return true;
    }
  }
  const filename = segments[segments.length - 1]!.toLowerCase();
  if (FOLDER_IGNORED_FILENAMES.has(filename)) return true;
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx !== -1 && FOLDER_IGNORED_EXTENSIONS.has(filename.slice(dotIdx))) {
    return true;
  }
  return false;
}

function folderPathPriority(cleanPath: string, normRoot: string): [number, number, string] {
  const inRoot = normRoot ? cleanPath.startsWith(`${normRoot}/`) : false;
  const rel = inRoot ? cleanPath.slice(normRoot.length + 1) : cleanPath;

  if (inRoot && KEY_APP_PATH_REGEX.test(rel)) {
    return [0, rel.split("/").length, cleanPath];
  }
  if (KEY_APP_PATH_REGEX.test(rel) || KEY_APP_PATH_REGEX.test(cleanPath)) {
    return [1, rel.split("/").length, cleanPath];
  }
  if (inRoot && SOURCE_CODE_EXT_REGEX.test(rel)) {
    return [2, rel.split("/").length, cleanPath];
  }
  if (SOURCE_CODE_EXT_REGEX.test(cleanPath)) {
    return [3, cleanPath.split("/").length, cleanPath];
  }
  return [4, cleanPath.split("/").length, cleanPath];
}

function stripTopFolderPrefix(webkitRelativePath: string, fallbackName: string) {
  const normalized = webkitRelativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const slashIdx = normalized.indexOf("/");
  if (slashIdx === -1) return { folderName: "uploaded-repo", relPath: normalized || fallbackName };
  return { folderName: normalized.slice(0, slashIdx) || "uploaded-repo", relPath: normalized.slice(slashIdx + 1) };
}

/**
 * Reads the allowlisted files of a picked folder, excluding ignored/binary paths before
 * applying the 2,000-path index cap and enforcing byte caps before any file is read.
 */
export async function readFolderSelection(fileList: FileList, rootPath: string): Promise<FolderPayload> {
  const rawFiles = Array.from(fileList);
  const normRoot = normalizeRootPath(rootPath);
  let folderName = "uploaded-repo";
  const fileByRelPath = new Map<string, File>();

  for (const file of rawFiles) {
    const stripped = stripTopFolderPrefix(file.webkitRelativePath || file.name, file.name);
    if (stripped.folderName) folderName = stripped.folderName;
    const cleanPath = sanitizeRelativeRepoPath(stripped.relPath);
    if (
      !cleanPath ||
      isBlockedSecretPath(cleanPath) ||
      isIgnoredFolderPath(cleanPath) ||
      fileByRelPath.has(cleanPath)
    ) {
      continue;
    }
    fileByRelPath.set(cleanPath, file);
  }

  const candidatePaths = [...fileByRelPath.keys()];
  const { selected } = filterAllowlistedPaths(candidatePaths, normRoot || undefined, REPO_MAX_FILES);

  const selectedSet = new Set(selected);
  const remainingPaths = candidatePaths.filter((p) => !selectedSet.has(p));
  remainingPaths.sort((a, b) => {
    const pa = folderPathPriority(a, normRoot);
    const pb = folderPathPriority(b, normRoot);
    if (pa[0] !== pb[0]) return pa[0] - pb[0];
    if (pa[1] !== pb[1]) return pa[1] - pb[1];
    return pa[2].localeCompare(pb[2]);
  });

  const allPaths = [...selected, ...remainingPaths].slice(0, MAX_FOLDER_ALL_PATHS);

  const toRead: Array<{ path: string; file: File }> = [];
  let totalBytes = 0;
  for (const relPath of selected) {
    const file = fileByRelPath.get(relPath);
    if (!file || file.size > REPO_MAX_FILE_BYTES) continue;
    if (totalBytes + file.size > REPO_MAX_TOTAL_BYTES) break;
    totalBytes += file.size;
    toRead.push({ path: relPath, file });
  }
  if (toRead.length === 0) {
    throw new Error("No supported config, CSS, or component files found in that folder (or subfolder).");
  }
  const files = await Promise.all(toRead.map(async ({ path, file }) => ({ path, content: await file.text() })));
  return { folderName, files, allPaths };
}
