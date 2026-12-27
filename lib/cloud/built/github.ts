import { z } from "zod";
import {
  computeGitBlobSha, isGithubRateLimitedResponse, mintReadOnlyInstallationToken, validateGithubFullName,
} from "../../repo/github-app";
import { CloudError } from "../edits";
import type { CloudLink } from "../store";

// Supplied by the authenticated project lookup, never constructed from agent arguments.
export type BuiltLink = Pick<CloudLink, "repoKey" | "repoId" | "installationId" | "rootPath">;

// Leave room for base64 expansion, JSON metadata and the function response limit.
const maxBytes = 3_000_000;
const maxFiles = 128;
const oid = z.string().regex(/^[0-9a-f]{40}$/);
const treeSchema = z.object({
  sha: oid, truncated: z.literal(false),
  tree: z.array(z.object({
    path: z.string(), type: z.string(), mode: z.string(), sha: oid, size: z.number().int().nonnegative().optional(),
  })).max(15000),
});

function safePath(path: string) {
  return path.length <= 512 && !/[\\%?#:\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every(p => p && p.trim() === p && !p.startsWith(".") &&
      !/^(?:node_modules|id_rsa.*|id_ed25519.*|secrets?|credentials?)$/i.test(p));
}

export function builtEntry(path: string) {
  const clean = path.replace(/^\.\//, "").replace(/\/$/, "");
  const entry = path === "." || path === "./" ? "index.html" :
    /(^|\/)index\.html$/.test(clean) ? clean : clean + "/index.html";
  if (!safePath(entry) || entry.split("/").length > 17)
    throw new CloudError("Choose a repository-relative build folder or its index.html.");
  return entry;
}

export function validateBuiltRef(ref: string) {
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
  const branch = ref.replace(/^refs\/heads\//, "");
  if (branch.length > 255 || branch.startsWith("-") || branch.startsWith("refs/") ||
      branch.includes("..") || branch.includes("@{") || branch === "@" ||
      /[\s\\%?#*:~^\[\x00-\x1f\x7f]/.test(branch) || /^(?:[a-f0-9]{40}|HEAD)$/i.test(branch) ||
      branch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock")))
    throw new CloudError("Choose a GitHub branch or its full commit SHA.");
  return branch;
}

// Built output can include dist/, build/, fonts and images that the source
// analyzer normally omits. Keep the allowlist specific to files served here.
function staticAsset(path: string) {
  return safePath(path) &&
    /\.(?:html?|m?js|css|json|webmanifest|wasm|bin|glb|gltf|frag|vert|glsl|wgsl|woff2?|ttf|otf|eot|svg|ico|png|jpe?g|gif|webp|avif|bmp|mp[34]|ogg|wav|webm|m4[av]|vtt)$/i.test(path) &&
    !/(^|\/)(?:src|server|tests?|coverage|__tests__)\//i.test(path) &&
    !/(^|[/.\-_])(?:config|secrets?|credentials?|token|service[-_]?account|private[-_]?key|env|test|spec)(?:[/.\-_]|$)/i.test(path) &&
    !/(^|\/)(?:package(?:-lock)?|tokens|tsconfig[^/]*|jsconfig|firebase|vercel|turbo|deno|composer|eslint|npm-shrinkwrap)\.json$/i.test(path);
}

function invalid(): never {
  throw new CloudError("GitHub did not return a complete, matching build.", 409);
}

async function github(link: BuiltLink, entry: string) {
  if (builtEntry(entry) !== entry || (link.rootPath &&
      (!safePath(link.rootPath) || !entry.startsWith(link.rootPath + "/"))))
    throw new CloudError("Choose a built folder inside the linked app.", 403);
  const denied = new CloudError("Check this project's read-only GitHub connection.", 403);
  if (!Number.isSafeInteger(link.repoId) || link.repoId <= 0 ||
      !Number.isSafeInteger(link.installationId) || link.installationId <= 0) throw denied;
  let token: string;
  try {
    validateGithubFullName(link.repoKey);
    if (link.repoKey !== link.repoKey.trim()) throw denied;
    ({ token } = await mintReadOnlyInstallationToken(link.installationId));
  } catch {
    // Don't forward the token endpoint's response or credential errors to either host.
    throw denied;
  }

  const signal = AbortSignal.timeout(30_000);
  async function get<T>(path: string, schema: z.ZodType<T>, limit = 1_000_000): Promise<T> {
    try {
      const res = await fetch("https://api.github.com/repos/" + link.repoKey + path, {
        headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "User-Agent": "StudioOS-Cloud" },
        cache: "no-store", redirect: "error", signal,
      });
      if (isGithubRateLimitedResponse(res)) throw new CloudError("GitHub is rate limiting previews. Retry later.", 429);
      if (res.status === 401 || res.status === 403 || (!path && !res.ok)) throw denied;
      if (res.status === 404 || res.status === 409 || res.status === 422)
        throw new CloudError("Check that the branch or commit has been pushed to this repository.", 404);
      if (!res.ok || !res.body) throw new CloudError("GitHub could not load the preview.", 502);
      const reader = res.body.getReader();
      const buffers: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          await reader.cancel();
          throw new CloudError("The GitHub response exceeded the preview limit.", 413);
        }
        buffers.push(value);
      }
      const result = schema.safeParse(JSON.parse(Buffer.concat(buffers).toString("utf8")));
      if (!result.success) invalid();
      return result.data;
    } catch (error) {
      if (error instanceof CloudError) throw error;
      throw new CloudError("GitHub could not load the preview.", 502);
    }
  }

  const meta = await get("", z.object({ id: z.number(), full_name: z.string() }));
  if (meta.id !== link.repoId || meta.full_name.toLowerCase() !== link.repoKey.toLowerCase()) throw denied;
  return get;
}

type Get = Awaited<ReturnType<typeof github>>;

async function filesAt(get: Get, sha: string, entry: string) {
  const commit = await get("/git/commits/" + sha, z.object({ sha: oid, tree: z.object({ sha: oid }) }));
  if (commit.sha !== sha) invalid();
  // Walk immutable tree IDs. Never dereference symlinks, submodules or blob URLs.
  let tree = commit.tree.sha;
  for (const dir of entry.split("/").slice(0, -1)) {
    const parent = await get("/git/trees/" + tree, treeSchema, 5_000_000);
    if (parent.sha !== tree) invalid();
    const matches = parent.tree.filter(item => item.path === dir);
    const child = matches[0];
    if (!matches.length) throw new CloudError("The built folder is missing from this commit.", 404);
    if (matches.length !== 1 || child.type !== "tree" || child.mode !== "040000") invalid();
    tree = child.sha;
  }
  const folder = await get("/git/trees/" + tree + "?recursive=1", treeSchema, 5_000_000);
  if (folder.sha !== tree) invalid();
  const files = [], omitted: string[] = [];
  let total = 0;
  const seen = new Set<string>();
  for (const item of folder.tree) {
    if (seen.has(item.path)) invalid();
    seen.add(item.path);
    if (item.type === "tree" && item.mode === "040000") continue;
    if (item.type !== "blob" || !["100644", "100755"].includes(item.mode) || item.size === undefined)
      throw new CloudError("Built folders must contain regular files, without links or submodules.");
    if (!staticAsset(item.path)) { omitted.push(item.path); continue; }
    total += item.size;
    if (files.length >= maxFiles || total > maxBytes)
      throw new CloudError("Choose a built folder up to 3 MB and 128 files.", 413);
    files.push({ path: item.path, size: item.size, sha: item.sha });
  }
  if (!files.some(f => f.path === "index.html" && f.size > 0))
    throw new CloudError("The built folder needs a nonempty index.html on this commit.", 404);
  return { files, omitted };
}

export async function pinBuild(link: BuiltLink, ref: string, path: string) {
  const entry = builtEntry(path);
  const branch = validateBuiltRef(ref);
  const get = await github(link, entry);
  let sha = branch;
  if (!oid.safeParse(sha).success) {
    const result = await get("/git/ref/heads/" + branch.split("/").map(encodeURIComponent).join("/"),
      z.object({ ref: z.string(), object: z.object({ type: z.literal("commit"), sha: oid }) }));
    if (result.ref !== "refs/heads/" + branch) invalid();
    sha = result.object.sha;
  }
  const { omitted } = await filesAt(get, sha, entry);
  return { sha, entry, omitted };
}

export async function readBuild(link: BuiltLink, sha: string, entry: string) {
  if (!oid.safeParse(sha).success) throw new CloudError("The preview needs a pinned commit.");
  const get = await github(link, entry);
  const { files } = await filesAt(get, sha, entry);
  const result: Array<{ path: string; data: Buffer }> = [];
  const blobSchema = z.object({ sha: oid, size: z.number(), encoding: z.literal("base64"), content: z.string() });
  for (let i = 0; i < files.length; i += 6) {
    result.push(...await Promise.all(files.slice(i, i + 6).map(async file => {
      const blob = await get("/git/blobs/" + file.sha, blobSchema, 4096 + Math.ceil(file.size * 1.5));
      if (blob.sha !== file.sha || blob.size !== file.size) invalid();
      const data = Buffer.from(blob.content, "base64");
      if (data.length !== file.size || computeGitBlobSha(data) !== file.sha) invalid();
      return { path: file.path, data };
    })));
  }
  return result;
}
