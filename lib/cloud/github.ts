import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { extract } from "tar-stream";
import { isGithubRateLimitedResponse, mintReadOnlyInstallationToken } from "../repo/github-app";
import { validateGithubFullName } from "../repo/repo-types";
import { CloudError, editable } from "./edits";
import { likelySecretPath, privateCloudPath, sampleEnv } from "@/lib/repo/repo-file-filter";
import { likelySecretContent } from "./secret-files";
import { sameLink, type CloudLink } from "./store";
import type { CloudServices } from "./session";
import type { RenderInput } from "./types";
import { validPath } from "./runner/plan";
import { outsideApp } from "./runner/preview";
import { editorSnapshot } from "./runner/editor-plan";
import { staticEntry, staticSource } from "./runner/static";

function limit(max: number) {
  let bytes = 0;
  return new Transform({
    transform(chunk, _, done) {
      bytes += chunk.length;
      if (bytes > max) return done(new CloudError("App source exceeds the preview limit.", 413));
      done(null, chunk);
    },
  });
}

// Only the editor collects omitted paths. Keep Play's existing file scope
// until it can show an equivalent notice. Neither mode accepts links.
export async function unpack(body: Readable, root: string, omitted?: string[]) {
  const exclude = omitted ? likelySecretPath : privateCloudPath;
  const files: RenderInput["files"] = Object.create(null);
  const archive = extract();
  const seen = new Set<string>();
  let count = 0;
  archive.on("entry", (header, stream, next) => {
    stream.on("error", (error) => archive.destroy(error));
    const parts = header.name.split("/");
    const path = parts.slice(1).join("/");
    if (
      ++count > 15000 ||
      !validPath(parts[0]) ||
      (header.size ?? 0) > 12_000_000 ||
      !["file", "directory"].includes(header.type ?? "") ||
      (path && !validPath(path.replace(/\/$/, "")))
    ) {
      archive.destroy(new CloudError("Unsupported repository entry.", 422));
      return;
    }
    const candidate =
      header.type === "file" &&
      !/(^|\/)(?:\.git(?:hub)?|\.next|node_modules|\.vercel)(?:\/|$)/i.test(path);
    if (candidate && (!path || seen.has(path))) {
      archive.destroy(new CloudError("Invalid archive path.", 422));
      return;
    }
    if (candidate) seen.add(path);
    const include = candidate && !exclude(path);
    // Sample settings stay out too, and only a real key among them is worth a warning.
    const sample = !!omitted && candidate && !include && sampleEnv(path);
    if (candidate && !include && !sample) omitted?.push(path);
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => {
      if (include || sample) chunks.push(chunk);
    });
    stream.on("end", () => {
      const content = Buffer.concat(chunks);
      if (omitted && (include || sample) && likelySecretContent(path, content)) omitted.push(path);
      else if (include) files[path] = content;
      next();
    });
    stream.resume();
  });
  await pipeline(body, limit(40_000_000), createGunzip(), limit(96_000_000), archive);
  if (root) {
    // References can appear later in the archive. Keep only the selected app,
    // configured styles, reachable shared modules and linked workspace packages
    // from this same commit.
    const outside = outsideApp(files, root);
    for (const path of Object.keys(files)) {
      if (!path.startsWith(root + "/") && !outside.has(path)) delete files[path];
    }
  }
  return files;
}

function repository(link: CloudLink) {
  validateGithubFullName(link.repoKey);
  if (!/^[a-f0-9]{40}$/.test(link.baseSha)) throw new CloudError("Sync a pinned commit first.");
  return "https://api.github.com/repos/" + link.repoKey;
}
async function request(link: CloudLink, path: string, token: string, post?: object) {
  return fetch(repository(link) + path, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "User-Agent": "StudioOS-Cloud",
    },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(25000),
    ...(post ? { method: "POST", body: JSON.stringify(post) } : {}),
  });
}

async function branch(link: CloudLink, token: string) {
  const response = await request(link, "/commits/" + encodeURIComponent(link.branch), token);
  if (!response.ok) throw new CloudError("Cannot check the current branch.", 409);
  return (await response.json()).sha as string;
}
/** The project's repository is still there, under the same name and main branch. */
async function checkRepository(link: CloudLink, token: string) {
  const info = await request(link, "", token);
  if (info.status >= 500 || isGithubRateLimitedResponse(info)) throw new CloudError("GitHub is unavailable. Try again.", 503);
  if (!info.ok) throw new CloudError("Reconnect this repository.", 403);
  const meta = await info.json();
  if (
    !link.repoId ||
    meta.id !== link.repoId ||
    meta.full_name?.toLowerCase() !== link.repoKey ||
    meta.default_branch !== link.branch
  )
    throw new CloudError("Sync this repository before previewing it.", 409);
}
export async function head(link: CloudLink) {
  const { token } = await mintReadOnlyInstallationToken(link.installationId);
  return branch(link, token).catch(async error => {
    // Lost access and a renamed branch also fail here. Say so, rather than blame GitHub.
    await checkRepository(link, token);
    throw error;
  });
}
// This per-process cache never holds credentials. Recheck installation access
// and repository identity on every hit. Files are immutable at the pinned SHA.
type Snapshot = { files: RenderInput["files"]; omitted: string[] };
const cache = new Map<string, { bytes: number; expires: number; snapshot: Snapshot }>();
const maxBytes = 40_000_000;
async function cachedSource(key: string, fetchFiles: () => Promise<Snapshot>) {
  const now = Date.now();
  for (const [k, item] of cache) if (item.expires <= now) cache.delete(k);
  const old = cache.get(key);
  if (old) return structuredClone(old.snapshot);
  const { files, omitted } = await fetchFiles();
  const bytes = Object.values(files).reduce((sum, content) => sum + content.byteLength, Buffer.byteLength(JSON.stringify(omitted)));
  if (bytes <= maxBytes) {
    let used = [...cache.values()].reduce((sum, item) => sum + item.bytes, bytes);
    for (const [k, item] of cache) {
      if (used <= maxBytes && cache.size < 8) break;
      cache.delete(k);
      used -= item.bytes;
    }
    cache.set(key, { bytes, expires: now + 180_000, snapshot: structuredClone({ files, omitted }) });
  }
  return { files, omitted };
}
export const source = async (link: CloudLink, route = "/") => (await pinnedSource(link, route, false)).files;
export async function editorSource(link: CloudLink, omitted?: string[]) {
  const snapshot = await pinnedSource(link, "/", true);
  omitted?.push(...snapshot.omitted);
  return snapshot.files;
}

async function pinnedSource(link: CloudLink, route: string, editor: boolean) {
  const { token } = await mintReadOnlyInstallationToken(link.installationId);
  await checkRepository(link, token);
  // Same API-only credential boundary as the component builder in PR 187.
  const entry = staticEntry(link.rootPath, route);
  const key = JSON.stringify([link.installationId, link.repoId, link.repoKey, link.baseSha, link.rootPath, entry, editor]);
  return cachedSource(key, async () => {
    const omitted: string[] = [];
    const files = await (entry
      ? staticSource(entry, link.baseSha, path => request(link, path, token))
      : archiveSource(link, token, editor, omitted));
    return { files, omitted };
  });
}

async function archiveSource(link: CloudLink, token: string, editor: boolean, omitted: string[]) {
  const response = await request(link, "/tarball/" + link.baseSha, token);
  if (response.status >= 500 || isGithubRateLimitedResponse(response)) throw new CloudError("GitHub is unavailable. Try again.", 503);
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) throw new CloudError("Pinned source is unavailable.", 409);
  const url = new URL(location);
  const parts = url.pathname.split("/");
  if (
    url.origin !== "https://codeload.github.com" ||
    url.username ||
    url.password ||
    parts.slice(1, 3).join("/").toLowerCase() !== link.repoKey ||
    parts.at(-1) !== link.baseSha
  )
    throw new CloudError("Unexpected archive location.");
  const archive = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!archive.ok || !archive.body) throw new CloudError("Unable to load source.", 503);
  const body = Readable.fromWeb(archive.body as import("node:stream/web").ReadableStream);
  // The workspace lock can follow the app in the tarball. Filter before caching.
  return editor ? unpackEditor(body, link.rootPath, omitted) : unpack(body, link.rootPath);
}

export async function unpackEditor(body: Readable, root: string, omitted: string[] = []) {
  const files = await unpack(body, "", omitted);
  return editorSnapshot(files, root, omitted);
}

// On a moved base, even creating a comparison tree would be a GitHub write.
// Compare the complete trees locally. Only edited blobs and their ancestor
// tree IDs can change. Truncated results cannot establish an exact match.
type GitEntry = { path: string; type: string; mode: string; sha: string };
function matchesPatch(before: GitEntry[], after: GitEntry[], edits: { path: string; content: string }[]) {
  const expected = new Map(before.map(entry => [entry.path, entry]));
  if (before.length !== expected.size || after.length !== expected.size) return false;
  const folders = new Set<string>();
  for (const { path, content } of edits) {
    if (expected.get(path)?.type !== "blob") return false;
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) folders.add(path.slice(0, i));
    const sha = createHash("sha1").update("blob " + Buffer.byteLength(content) + "\0").update(content).digest("hex");
    expected.set(path, { path, type: "blob", mode: "100644", sha });
  }
  return after.every(({ path, type, mode, sha }) => {
    const entry = expected.get(path);
    expected.delete(path);
    return entry && entry.type === type && entry.mode === mode &&
      (entry.sha === sha || (type === "tree" && folders.has(path)));
  });
}

// An operator must explicitly provision a separate single-repository publisher.
// The normal importer and all preview sandboxes remain read only.
export function publisher(target: CloudLink, projectId?: string): CloudServices["publish"] {
  const token = process.env.STUDIO_CLOUD_PUBLISHER_TOKEN;
  const mode = process.env.STUDIO_CLOUD_PUBLISH_ENABLED;
  const project = process.env.STUDIO_CLOUD_PUBLISH_PROJECT_ID;
  const root = process.env.STUDIO_CLOUD_PUBLISH_ROOT;
  // Never fall back to repository-wide publication on a partial scoped setup.
  if (mode === "scoped") {
    if (!project || project !== projectId || !root ||
        (root === "." ? target.rootPath !== "" : !validPath(root) || root !== target.rootPath))
      return undefined;
  } else if (mode !== "1" || project !== undefined || root !== undefined) return undefined;
  if (
    !token ||
    process.env.STUDIO_CLOUD_PUBLISH_REPO !== target.repoKey ||
    process.env.STUDIO_CLOUD_PUBLISH_INSTALLATION !== String(target.installationId) ||
    process.env.STUDIO_CLOUD_PUBLISH_REPO_ID !== String(target.repoId)
  )
    return undefined;
  return async (link, draft, files) => {
    if (
      !sameLink(link, target) ||
      !draft.edits.length ||
      draft.edits.some(({ path }) => !editable(path, target.rootPath) || !Object.hasOwn(files, path))
    )
      throw new CloudError("Publisher scope mismatch.", 403);
    const checked = async (path: string, data?: object) => {
      const response = await request(link, path, token, data);
      if (!response.ok)
        throw new CloudError("Could not confirm GitHub publication. Retry the same draft.", 502);
      return response.json();
    };
    if (mode === "scoped") {
      const meta = await checked("");
      if (meta.id !== target.repoId || meta.full_name?.toLowerCase() !== target.repoKey ||
          meta.default_branch !== target.branch)
        throw new CloudError("Publisher scope mismatch. Re-sync before approving.", 409);
    }
    const ensureFresh = async () => {
      if ((await branch(link, token)) !== link.baseSha)
        throw new CloudError("Branch has changed. Re-sync before approving.", 409);
    };
    const base = await branch(link, token);
    const recovering = base !== link.baseSha;
    const ref = "studio/" + draft.digest;
    const owner = link.repoKey.split("/")[0];
    const parent = await checked("/git/commits/" + link.baseSha);
    const entries = [...new Set(draft.edits.map((e) => e.path))].sort().map((path) => ({
      path,
      type: "blob",
      mode: "100644",
      content: Buffer.from(files[path]).toString("utf8"),
    }));
    const tree = recovering ? undefined : await checked("/git/trees", { base_tree: parent.tree.sha, tree: entries });
    // Verify a previously created branch as well as a fresh one. An ambiguous
    // timeout can never cause a force-push or a second pull request.
    const refPath = "/git/ref/heads/" + ref;
    const existing = await request(link, refPath, token);
    if (existing.status === 404) {
      if (recovering) throw new CloudError("Branch has changed. Re-sync before approving.", 409);
      const commit = await checked("/git/commits", {
        tree: tree.sha,
        parents: [link.baseSha],
        message: "Apply reviewed Studio design " + draft.digest,
      });
      await ensureFresh();
      await checked("/git/refs", { ref: "refs/heads/" + ref, sha: commit.sha });
    } else if (!existing.ok) throw new CloudError("Cannot confirm draft branch.", 502);
    const current = await checked(refPath);
    const commit = await checked("/git/commits/" + current.object.sha);
    if (commit.sha !== current.object.sha || commit.parents.length !== 1 || commit.parents[0].sha !== link.baseSha ||
        (!recovering && commit.tree.sha !== tree.sha))
      throw new CloudError("Draft branch differs from the reviewed patch.", 409);
    const query = new URLSearchParams({ head: owner + ":" + ref, base: link.branch, state: "all" });
    const prior = await checked("/pulls?" + query);
    if (!Array.isArray(prior) || prior.length > 1) throw new CloudError("Ambiguous draft history.", 409);
    if (recovering) {
      if (!prior[0] || !/^[a-f0-9]{40}$/.test(base))
        throw new CloudError("Branch has changed. Re-sync before approving.", 409);
      async function completeTree(sha: string): Promise<GitEntry[]> {
        const result = await checked("/git/trees/" + sha + "?recursive=1");
        if (result.sha !== sha || result.truncated !== false || !Array.isArray(result.tree))
          throw new CloudError("Cannot confirm the full draft tree.", 409);
        return result.tree;
      }
      if (!matchesPatch(await completeTree(parent.tree.sha), await completeTree(commit.tree.sha), entries))
        throw new CloudError("Draft branch differs from the reviewed patch.", 409);
    } else await ensureFresh();
    const pr =
      prior[0] ??
      (await checked("/pulls", {
        title: "Review Studio design",
        head: ref,
        base: link.branch,
        draft: true,
        body: "Frozen Studio decision " + draft.digest,
      }));
    if (
      !Number.isSafeInteger(pr.number) ||
      pr.number < 1 ||
      pr.html_url?.toLowerCase() !==
        "https://github.com/" + link.repoKey.toLowerCase() + "/pull/" + pr.number ||
      pr.head?.repo?.id !== link.repoId ||
      pr.base?.repo?.id !== link.repoId ||
      pr.head.ref !== ref ||
      pr.base.ref !== link.branch ||
      !pr.draft ||
      pr.head.sha !== commit.sha ||
      // On read-only recovery GitHub can still report the PR's creation
      // base. Its parent and full patch have already been checked above.
      (pr.base.sha !== base && !(recovering && pr.base.sha === link.baseSha)) ||
      pr.state !== "open"
    )
      throw new CloudError("Review the existing pull request before continuing.", 409);
    return pr.html_url as string;
  };
}
