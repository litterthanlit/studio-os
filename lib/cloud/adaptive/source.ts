import { ownFile, readAppEntries, type App } from "../../../packages/instrument/src/app";
import { CloudError, editable } from "../edits";
import type { RenderInput } from "../types";

/** Read only owner-confirmed UTF-8 modules. App paths and cell IDs are relative
 * to package.json. Cloud edit paths are relative to the repository. No checkout,
 * module import or dependency resolution happens on the Studio server. */
export function readAppFromFiles(files: RenderInput["files"], rootPath: string, paths: string[]): App {
  if (!paths.length || paths.length > 8 || new Set(paths).size !== paths.length)
    throw new CloudError("Select one to eight distinct source files to play.", 422);
  const sources = new Map<string, string>();
  let size = 0;
  for (const path of paths) {
    if (!editable(path, rootPath) || !Object.hasOwn(files, path))
      throw new CloudError("The instrument must stay in the confirmed files.", 403);
    size += files[path].byteLength;
    if (size > 2_000_000) throw new CloudError("Select less than 2 MB of code for discovery.", 413);
    const file = rootPath ? path.slice(rootPath.length + 1) : path;
    if (ownFile("/", "/" + file) !== file) continue;
    const bytes = Buffer.from(files[path]);
    const source = bytes.toString("utf8");
    if (source.includes("\0") || !Buffer.from(source).equals(bytes))
      throw new CloudError("Expected UTF-8 source.", 422);
    sources.set(file, source);
  }

  // readAppEntries normally reports parser failures as skipped modules. A
  // capacity limit, including one reached midway through a module, is fatal.
  const slots = new Map<string, number>();
  let tooLarge = false;
  let reading = true;
  let ambiguous = false;
  let cells = 0;
  const app = readAppEntries("", [...sources.keys()].sort(), file => sources.get(file)!, (kind, id) => {
    const key = kind + " " + id;
    // A literal key such as "size.2" can collide with a repeated "size".
    // Only the first pass defines cells. Later lifts reuse the same slots.
    if (reading && kind === "cell" && slots.has(key)) ambiguous = true;
    if (!slots.has(key)) {
      if ((kind === "cell" && ++cells > 4096) || slots.size >= 16_384) {
        tooLarge = true;
        throw new Error("Too many values");
      }
      slots.set(key, slots.size);
    }
    return slots.get(key)!;
  });
  reading = false;
  if (tooLarge) throw new CloudError("Too many values to inspect. Choose fewer files.", 413);
  if (ambiguous) throw new CloudError("Multiple values share a control identity. Choose different files.", 422);
  return app;
}
