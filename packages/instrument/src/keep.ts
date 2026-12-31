import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { join, sep } from "node:path";
import { lift, ownFile, readApp } from "./app";
import { written } from "./control";
import { HEX } from "./lift";
import type { Kept } from "./deck/main";
import type { Cell, Edit } from "./types";

/** Says no in words the builder can act on. */
export class Refused extends Error {}

/** A version, and what the code said for each of its numbers when the page read it. */
export type Version = { values: Record<string, number | string>; from: Record<string, number | string> };

/** What has to change in the files as they are now, so that the code says `values`. */
export function editsNow(folder: string, { values, from }: Version): { edits: Edit[]; cells: Map<string, Cell> } {
  const { cells } = readApp(folder);
  const edits: Edit[] = [];
  for (const [id, value] of Object.entries(values)) {
    const cell = cells.get(id);
    // Someone wrote here since the page read it. Their number wins over what is on screen.
    if (!cell || cell.value !== from[id]) throw new Refused(changed(cell?.file ?? id.split("#")[0]));
    if (typeof value !== typeof cell.value || (typeof value === "number" ? !Number.isFinite(value) : !HEX.test(value))) throw new Refused("One of these values isn’t a number the code can hold.");
    const text = written(cell, value);
    if (text !== cell.text) edits.push({ file: cell.file, start: cell.start, end: cell.end, was: cell.text, text });
  }
  return { edits: edits.sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start), cells };
}

const changed = (file: string) => `${file} changed since you opened it. Your version is still here. Reload to play with the new code.`;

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

function cellsIn(source: string, file: string) {
  try {
    return lift(source, file, { slot: () => 0 }).cells;
  } catch {
    return [];
  }
}

/** One file, what it says now and what it should say. */
export type Ready = { file: string; path: string; before: string; after: string };

/** What the page runs of a file, for a host that hands files out while they can still change. */
export type Pages = Map<string, string>;

/** Writes a version into the app's own files, or changes nothing at all. */
export function keep(at: string, version: Version, pages: Pages = new Map()): Kept {
  const folder = realpathSync(at);
  const { values } = version;
  let edits: Edit[];
  let lines: { file: string; line: number; was: string; now: string }[];
  const files: Ready[] = [];
  try {
    const now = editsNow(folder, version);
    edits = now.edits;
    lines = edits.map((e) => ({ file: e.file, line: [...now.cells.values()].find((c) => c.file === e.file && c.start === e.start)!.line, was: e.was, now: e.text }));
    for (const file of new Set(Object.keys(values).map((id) => now.cells.get(id)!.file))) {
      const path = placeOf(folder, file);
      const bytes = readFileSync(path);
      const before = bytes.toString("utf8");
      if (!Buffer.from(before).equals(bytes)) throw new Refused(`${file} isn’t plain text, so Studio left it alone.`);
      // The numbers can still agree when a line like theirs was added above. The page would then play another one.
      if (pages.has(file) && pages.get(file) !== before) throw new Refused(changed(file));
      if (!edits.some((e) => e.file === file)) continue;
      const after = applyEdits(before, edits.filter((e) => e.file === file));
      // The new file has to say exactly what was on screen, and nothing else may have moved.
      const cells = new Map(cellsIn(after, file).map((c) => [c.id, c.value]));
      const old = [...now.cells.values()].filter((c) => c.file === file);
      if (cells.size !== old.length || old.some(({ id, value }) => cells.get(id) !== (values[id] ?? value))) throw new Refused(`Studio couldn’t write ${file} the way it looks here. Nothing changed.`);
      files.push({ file, path, before, after });
    }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, why: error.message };
    throw error;
  }
  const failed = writeAll(folder, files, pages);
  return failed ? { ok: false, why: failed } : { ok: true, lines };
}

/** Writes every file or none, and says why when it is none. */
export function writeAll(folder: string, files: Ready[], pages: Pages = new Map()): string | undefined {
  const done: Ready[] = [];
  try {
    for (const it of files) {
      // Told first, because the dev server hears about the change before this line ends.
      pages.set(it.file, it.after);
      placeOf(folder, it.file);
      overwrite(it.path, it.before, it.after);
      done.push(it);
    }
  } catch (error) {
    // Keep the page's original snapshot for stale-edit detection. Never
    // overwrite a concurrent save or abandon the rest of the rollback.
    const failed = files[done.length];
    if (failed) pages.set(failed.file, failed.before);
    const conflicts: string[] = [];
    for (const it of done) {
      pages.set(it.file, it.before);
      try {
        placeOf(folder, it.file);
        overwrite(it.path, it.after, it.before);
      } catch {
        conflicts.push(it.file);
      }
    }
    if (conflicts.length) return `Keep was interrupted. Studio couldn't restore ${conflicts.join(", ")}. Check those files before retrying.`;
    if (error instanceof Refused) return error.message;
    return `Studio couldn’t write the files (${(error as Error).message}). Your code is as it was.`;
  }
}

/** A real file inside the app, under its own name. A link could lead anywhere. */
function placeOf(folder: string, file: string) {
  const path = join(folder, file);
  if (ownFile(folder, path) !== file || !lstatSync(path).isFile() || realpathSync(path) !== path || !path.startsWith(folder + sep)) throw new Refused(`Studio can’t write to ${file}.`);
  return path;
}

function fill(file: number, text: string) {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; ) at += writeSync(file, bytes, at, bytes.length - at, at);
  ftruncateSync(file, bytes.length);
}

// In place, because dev servers on Linux miss a file that was replaced.
function overwrite(path: string, before: string, after: string) {
  const file = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
  try {
    const now = readFileSync(file);
    if (!fstatSync(file).isFile() || !now.equals(Buffer.from(before))) throw new Refused("A file changed while Studio was saving. Your code is as it was.");
    try {
      fill(file, after);
    } catch (error) {
      fill(file, before);
      throw error;
    }
  } finally {
    closeSync(file);
  }
}
