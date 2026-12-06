import {
  REPO_MAX_FILES,
  REPO_MAX_FILE_BYTES,
  REPO_MAX_TOTAL_BYTES,
  filterAllowlistedPaths,
  isBlockedSecretPath,
  sanitizeRelativeRepoPath,
} from "./repo-file-filter";
import type { RepoFileInput } from "./repo-types";

export type FolderPayload = { folderName: string; files: RepoFileInput[]; allPaths: string[] };

function stripTopFolderPrefix(webkitRelativePath: string, fallbackName: string) {
  const normalized = webkitRelativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const slashIdx = normalized.indexOf("/");
  if (slashIdx === -1) return { folderName: "uploaded-repo", relPath: normalized || fallbackName };
  return { folderName: normalized.slice(0, slashIdx) || "uploaded-repo", relPath: normalized.slice(slashIdx + 1) };
}

/** Reads the allowlisted files of a picked folder, enforcing byte caps before any file is read. */
export async function readFolderSelection(fileList: FileList, rootPath: string): Promise<FolderPayload> {
  const rawFiles = Array.from(fileList);
  let folderName = "uploaded-repo";
  const fileByRelPath = new Map<string, File>();
  const allPaths: string[] = [];
  for (const file of rawFiles) {
    const stripped = stripTopFolderPrefix(file.webkitRelativePath || file.name, file.name);
    if (stripped.folderName) folderName = stripped.folderName;
    const cleanPath = sanitizeRelativeRepoPath(stripped.relPath);
    if (!cleanPath || isBlockedSecretPath(cleanPath) || fileByRelPath.has(cleanPath)) continue;
    fileByRelPath.set(cleanPath, file);
    if (allPaths.length < 2000) allPaths.push(cleanPath);
  }
  const { selected } = filterAllowlistedPaths([...fileByRelPath.keys()], rootPath || undefined, REPO_MAX_FILES);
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
