import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { liftScript, liftStyle, type Lifted, type Plan } from "./lift";
import { cellsOf } from "./control";
import type { Setup } from "./protocol";
import type { Call, Cell, Constant, Sheet } from "./types";

/** An app's own source, read into cells. `folder` is where its package.json is. */
export type App = { folder: string; cells: Map<string, Cell>; calls: Map<string, Call>; skipped: { file: string; why: string }[]; slot: Plan["slot"]; behind: (key: string) => string[]; usersOf: (key: string) => Set<string> };

const SKIP = /^(?:node_modules|dist|build|out|public|coverage|test|tests|__tests__|scripts|\..*)$/;
const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
/** Files with numbers in them that Studio can’t read. They are named, so nobody looks for them among the words. */
const UNREAD = /\.(?:glsl|frag|vert|wgsl|vue|svelte|astro|scss|sass|less)$/;

/** Read again with `slot`, every number keeps its place in the page. */
export function readApp(folder: string, slot = slots()): App {
  const root = realpathSync(folder);
  return readAppEntries(root, filesIn(root), (file) => readFileSync(join(root, file), "utf8"), slot);
}

/** Lift the same sorted modules from either a checkout or a pinned in-memory snapshot. */
export function readAppEntries(folder: string, files: string[], read: (file: string) => string, slot = slots()): App {
  const constants: Constant[] = [];
  const app: App = { folder, cells: new Map(), calls: new Map(), skipped: [], slot, behind: () => [], usersOf: () => new Set() };
  for (const file of files) {
    if (UNREAD.test(file)) {
      app.skipped.push({ file, why: "Studio doesn’t read this kind of file yet." });
      continue;
    }
    try {
      const { cells, calls, constants: own } = lift(read(file), file, { slot: app.slot });
      constants.push(...own);
      for (const cell of cells) app.cells.set(cell.id, cell);
      for (const call of calls) app.calls.set(call.id, call);
    } catch (error) {
      app.skipped.push({ file, why: String((error as Error).message).split("\n")[0] });
    }
  }
  return Object.assign(app, follow(app, constants));
}

/** The name an app's own constant goes by in the code, as `file#NAME`. */
export const keyOf = (cell: Cell) => `${cell.file}#${cell.name.split(".")[0]}`;

function follow(app: App, constants: Constant[]): Pick<App, "behind" | "usersOf"> {
  const uses = new Map(constants.map((c) => [c.key, c.uses]));
  // `./palette` can be palette.js, palette.ts or palette/index.js.
  const real = (key: string) => (uses.has(key) ? key : [...uses.keys()].find((k) => k.replace(/(?:\/index)?\.[cm]?[jt]sx?#/, "#") === key.replace(/\.[cm]?jsx?#/, "#")) ?? key);
  for (const [key, list] of uses) uses.set(key, list.map(real));
  for (const call of app.calls.values()) call.uses = call.uses.map(real);
  const own = new Map<string, string[]>();
  for (const cell of app.cells.values()) if (cell.lang === "js" && cell.inside === "") own.set(keyOf(cell), [...(own.get(keyOf(cell)) ?? []), cell.id]);
  const reach = (key: string, next: (key: string) => string[]) => {
    const seen = new Set([key]);
    for (const at of seen) for (const other of next(at)) seen.add(other);
    return seen;
  };
  const behind = new Map<string, string[]>();
  return {
    behind(key) {
      if (!behind.has(key)) behind.set(key, [...reach(real(key), (k) => uses.get(k) ?? [])].flatMap((k) => own.get(k) ?? []));
      return behind.get(key)!;
    },
    usersOf: (key) => reach(key, (k) => [...uses].filter(([, list]) => list.includes(k)).map(([user]) => user)),
  };
}

/** The file's name inside the app, or nothing when it is not the app's own source. */
export function ownFile(folder: string, path: string) {
  const file = relative(folder, path).split(sep).join("/");
  if (file.startsWith("../") || !(SCRIPT.test(file) || file.endsWith(".css")) || /\.(?:config|test|spec|d)\.[^/]+$/.test(file)) return;
  return file.split("/").some((part) => SKIP.test(part)) ? undefined : file;
}

export const lift = (source: string, file: string, plan: Plan): Lifted => (extname(file) === ".css" ? liftStyle : liftScript)(source, file, plan);

/** Only what the sheet moves becomes changeable. The rest of the app runs exactly as written. */
export function planFor(app: App, sheet?: Sheet): Plan {
  if (!sheet) return { slot: app.slot, behind: app.behind };
  const cells = new Set(sheet.controls.flatMap((c) => c.parts.flatMap(cellsOf)));
  const bound = [...cells].map((id) => [id, sheet.bindings[id]] as const);
  return {
    slot: app.slot,
    behind: app.behind,
    cells,
    // A function that runs again reads a constant from the object that holds it, so that object has to follow too.
    owners: new Set(bound.filter(([, b]) => b?.how === "owner" || b?.how === "replay").map(([id]) => id)),
    calls: new Set(bound.flatMap(([, b]) => (b?.how === "replay" ? [b.call] : []))),
  };
}

export function setupFor(app: App, key: string, sheet?: Sheet): Setup {
  const cells = [...app.cells.values()].filter((c) => !sheet || planFor(app, sheet).cells!.has(c.id));
  return {
    key,
    // An edit while the app runs can bring new numbers.
    room: [...app.cells.values(), ...app.calls.values()].reduce((most, { slot }) => Math.max(most, slot), 0) + 4096,
    styles: cells.filter((c) => c.lang === "css").map((c) => [c.slot, c.unit ?? "", c.value]),
    clocks: cells.filter((c) => c.lang === "glsl" && c.clock).map((c) => [c.slot, c.clock!]),
    replays: sheet ? cells.flatMap((c) => (sheet.bindings[c.id]?.how === "replay" ? [[c.slot, app.slot("call", (sheet.bindings[c.id] as { call: string }).call)] as [number, number]] : [])) : [],
    ...(sheet ? {} : { discover: true }),
  };
}

function slots(): Plan["slot"] {
  const known = new Map<string, number>();
  return (kind, id) => {
    const key = `${kind} ${id}`;
    if (!known.has(key)) known.set(key, known.size);
    return known.get(key)!;
  };
}

function filesIn(folder: string) {
  const files: string[] = [];
  const look = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory() && !SKIP.test(entry.name)) look(join(at, entry.name));
      else if (entry.isFile()) {
        const file = UNREAD.test(entry.name) ? relative(folder, join(at, entry.name)).split(sep).join("/") : ownFile(folder, join(at, entry.name));
        if (file) files.push(file);
      }
    }
  };
  look(folder);
  return files.sort();
}
