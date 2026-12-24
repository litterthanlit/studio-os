import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { join, sep } from "node:path";
import { lift, ownFile, readApp, type App } from "./app";
import { written } from "./control";
import { HEX } from "./lift";
import type { Kept } from "./deck/main";
import type { Cell, Edit } from "./types";

/** Says no in words the builder can act on. */
export class Refused extends Error {}

/** What has to change in the files as they are now, so that the code says `values`. */
export function editsNow(app: App, values: Record<string, number | string>): { edits: Edit[]; cells: Map<string, Cell> } {
  const now = readApp(app.folder);
  const edits: Edit[] = [];
  for (const [id, value] of Object.entries(values)) {
    const before = app.cells.get(id);
    if (!before) throw new Refused("Studio doesn’t know one of these numbers. Reload the page.");
    if (typeof value !== typeof before.value || (typeof value === "number" ? !Number.isFinite(value) : !HEX.test(value))) throw new Refused("One of these values isn’t a number the code can hold.");
    const cell = now.cells.get(id);
    // Someone wrote here since the page opened. Their number wins over what is on screen.
    if (!cell || cell.text !== before.text) throw new Refused(`${before.file} changed since you opened it. Your version is still here. Reload to play with the new code.`);
    const text = written(before, value);
    if (text !== cell.text) edits.push({ file: cell.file, start: cell.start, end: cell.end, was: cell.text, text });
  }
  return { edits: edits.sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start), cells: now.cells };
}

/** Every other byte of the file stays. Edits are found in, and written over, the same text. */
export function applyEdits(source: string, edits: Edit[]) {
  let out = "";
  let at = 0;
  for (const edit of edits) {
    if (edit.start < at || source.slice(edit.start, edit.end) !== edit.was) throw new Refused(`${edit.file} changed while Studio was saving. Nothing was written there.`);
    out += source.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + source.slice(at);
}

type Ready = { file: string; path: string; before: string; after: string };

/** Writes a version into the app's own files, or changes nothing at all. `ours` hears about each file first. */
export function keep(app: App, values: Record<string, number | string>, ours: (path: string, content: string) => void = () => {}): Kept {
  let edits: Edit[];
  let lines: { file: string; line: number; was: string; now: string }[];
  const files: Ready[] = [];
  try {
    const now = editsNow(app, values);
    edits = now.edits;
    lines = edits.map((e) => ({ file: e.file, line: [...now.cells.values()].find((c) => c.file === e.file && c.start === e.start)!.line, was: e.was, now: e.text }));
    for (const file of new Set(edits.map((e) => e.file))) {
      const path = placeOf(app.folder, file);
      const bytes = readFileSync(path);
      const before = bytes.toString("utf8");
      if (!Buffer.from(before).equals(bytes)) throw new Refused(`${file} isn’t plain text, so Studio left it alone.`);
      const after = applyEdits(before, edits.filter((e) => e.file === file));
      // The new file has to say exactly what was on screen, and nothing else may have moved.
      const cells = new Map(lift(after, file, { slot: () => 0 }).cells.map((c) => [c.id, c]));
      for (const [id, value] of Object.entries(values)) if (app.cells.get(id)!.file === file && cells.get(id)?.text !== written(app.cells.get(id)!, value)) throw new Refused(`Studio couldn’t write ${file} the way it looks here. Nothing changed.`);
      files.push({ file, path, before, after });
    }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.message };
    throw error;
  }
  const done: Ready[] = [];
  try {
    for (const it of files) {
      ours(it.path, it.after);
      overwrite(it.path, it.before, it.after);
      done.push(it);
    }
  } catch (error) {
    for (const it of done) {
      ours(it.path, it.before);
      overwrite(it.path, it.after, it.before);
    }
    if (error instanceof Refused) return { ok: false, why: error.message };
    return { ok: false, why: `Studio couldn’t write the files (${(error as Error).message}). Your code is as it was.` };
  }
  // From here on this is what the code says.
  for (const [id, value] of Object.entries(values)) {
    const cell = app.cells.get(id)!;
    app.cells.set(id, { ...cell, text: written(cell, value), value });
  }
  return { ok: true, lines };
}

/** A real file inside the app, under its own name. A link could lead anywhere. */
function placeOf(folder: string, file: string) {
  const path = join(folder, file);
  if (ownFile(folder, path) !== file || !lstatSync(path).isFile() || realpathSync(path) !== path || !path.startsWith(folder + sep)) throw new Refused(`Studio can’t write to ${file}.`);
  return path;
}

// In place, because dev servers on Linux miss a file that was replaced.
function overwrite(path: string, before: string, after: string) {
  const file = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
  try {
    const now = readFileSync(file);
    if (!fstatSync(file).isFile() || !now.equals(Buffer.from(before))) throw new Refused("A file changed while Studio was saving. Your code is as it was.");
    const bytes = Buffer.from(after);
    for (let at = 0; at < bytes.length; ) at += writeSync(file, bytes, at, bytes.length - at, at);
    ftruncateSync(file, bytes.length);
  } finally {
    closeSync(file);
  }
}
