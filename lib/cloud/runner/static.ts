import { createHash } from "node:crypto";
import { CloudError, digest, editable } from "../edits";
import type { RenderInput } from "../types";
import type { LaunchPlan } from "./plan";

const routePrefix = "/_studio/static/";
const maxBytes = 4_000_000;
const sha = /^[a-f0-9]{40}$/;

function checkPath(path: string) {
  if (path.length > 512 || !/\.html$/i.test(path) || !editable(path, ""))
    throw new CloudError("Choose a self-contained HTML file in this project.");
}

/** A normal app route never opts into standalone mode, even if it ends in .html. */
export function staticEntry(rootPath: string, route: string) {
  if (!route.startsWith(routePrefix)) return undefined;
  const relative = route.slice(routePrefix.length);
  const path = rootPath ? rootPath + "/" + relative : relative;
  checkPath(path);
  return path;
}

export function staticPreview(files: RenderInput["files"], path: string) {
  checkPath(path);
  if (!Object.hasOwn(files, path)) throw new CloudError("The pinned HTML file is missing.", 409);
  const bytes = files[path];
  if (!bytes.length || bytes.length > maxBytes) throw new CloudError("Choose an HTML file up to 4 MB.", 413);
  const content = Buffer.from(bytes);
  if (content.includes(0) || !Buffer.from(content.toString("utf8")).equals(content))
    throw new CloudError("Expected UTF-8 HTML.");
  // The pinned commit and confirmed edits bind the page bytes. The fixed server
  // and selected path remain the same when those edits change the page.
  const command = "node static.mjs\nServe only " + path + " at http://127.0.0.1:4137/";
  const install = "Studio browser tools only. No app dependencies or install scripts.";
  const plan: LaunchPlan = { command, install, digest: digest([path, command, install]) };
  return { plan, content };
}

async function boundedJSON(response: Response, limit: number) {
  if (!response.ok || !response.body) throw new CloudError("Pinned source is unavailable.", 409);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new CloudError("Pinned source exceeds the preview limit.", 413);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CloudError("Invalid pinned source.", 409);
  }
}

// Use the caller's authenticated, repository-scoped GitHub request. The tree
// resolves an exact regular file without following symlinks or cloning large assets.
export async function staticSource(
  path: string,
  baseSha: string,
  request: (path: string) => Promise<Response>,
): Promise<RenderInput["files"]> {
  checkPath(path);
  if (!sha.test(baseSha)) throw new CloudError("Sync a pinned commit first.");
  const tree = await boundedJSON(await request("/git/trees/" + baseSha + "?recursive=1"), 5_000_000);
  if (tree?.truncated !== false || !Array.isArray(tree.tree) || tree.tree.length > 15_000)
    throw new CloudError("Cannot confirm the full pinned repository tree.", 409);
  const matches = tree.tree.filter((item: { path?: string }) => item?.path === path);
  const file = matches[0];
  if (
    matches.length !== 1 ||
    file.type !== "blob" ||
    file.mode !== "100644" ||
    !sha.test(file.sha) ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > maxBytes
  )
    throw new CloudError("Choose a regular HTML file up to 4 MB from the pinned commit.", 409);
  const blob = await boundedJSON(await request("/git/blobs/" + file.sha), 6_000_000);
  if (
    blob?.sha !== file.sha ||
    blob.size !== file.size ||
    blob.encoding !== "base64" ||
    typeof blob.content !== "string"
  )
    throw new CloudError("Invalid pinned HTML blob.", 409);
  const content = Buffer.from(blob.content, "base64");
  const hash = createHash("sha1")
    .update("blob " + file.size + "\0")
    .update(content)
    .digest("hex");
  if (content.length !== file.size || hash !== file.sha)
    throw new CloudError("Pinned HTML does not match the repository.", 409);
  return { [path]: content };
}
