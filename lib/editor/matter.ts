import { clearDetail, editNode, nodeFor, textNodes } from "@/prototypes/matter-editor/design-bridge.mjs";
import {
  base, changes, clone, initialLayout, initialOrder, labels, make, parts, start, units,
} from "@/prototypes/matter-editor/model.mjs";
import { sources, transfers } from "@/prototypes/matter-editor/repeats.mjs";
import type { DocumentKind, Op, Refusal } from "./kind";
import type { Json } from "./patch";

/** The Matter transfer screen that ships with the editor. A sample, not a repo. */
type Value = Json | undefined;
type Style = Record<string, Value>;
type Board = {
  id: string;
  layout: { order: string[]; gap: number; columns: number };
  style: Record<string, Record<string, number | string>>;
  shared: boolean;
  token: number;
  pins: { part: string; text: string; x: number; y: number }[];
  form?: Json;
  deep?: Record<string, { name: string; style: Style; text?: string }>;
  repeats?: Record<string, Record<string, Record<string, number>>>;
  variables?: Json;
};
export type MatterDoc = {
  boards: Board[]; index: number; captures: { name: string; b: Board }[]; kept: (Board & { source?: string }) | null;
};

const MAX_BYTES = 240_000;
const MAX_VARIANTS = 5;
const COLOR = /^(#[0-9a-f]{3,8}|transparent|(rgb|hsl|oklch)a?\([0-9a-z.,%\s/+-]{1,80}\))$/i;

type Check = (value: unknown) => boolean;
const number = (min: number, max: number): Check => (v) => typeof v === "number" && v >= min && v <= max;
const one = (...values: string[]): Check => (v) => typeof v === "string" && values.includes(v);
const color: Check = (v) => typeof v === "string" && COLOR.test(v);
const size: Check = (v) => v === "hug" || v === "fill" || number(0, 2000)(v);
const fields: Record<string, Check> = {
  padding: (v) => typeof v === "object" && v !== null && Object.entries(v)
    .every(([side, n]) => ["top", "right", "bottom", "left"].includes(side) && number(0, 200)(n)),
  gap: number(0, 200), width: size, height: size, minHeight: number(0, 2000),
  background: color, foreground: color, borderColor: color,
  borderWidth: number(0, 24), borderRadius: number(0, 400), opacity: number(0, 1),
  fontSize: number(8, 120), fontWeight: number(100, 900), lineHeight: number(0.7, 3), letterSpacing: number(-8, 24),
  textAlign: one("left", "center", "right"),
  flexDirection: one("row", "column"), alignItems: one("flex-start", "center", "flex-end", "stretch", "baseline"),
  justifyContent: one("flex-start", "center", "flex-end", "space-between"),
};

type Target = {
  part: string; name: string;
  repeat: { src: string; id: string; all: boolean } | null;
  text: (typeof textNodes)[keyof typeof textNodes] | null;
};

const targets: ReadonlyMap<string, Target> = new Map<string, Target>([
  ...Object.entries(parts as Record<string, string>).map(([id, name]) => [id, { part: id, name, repeat: null, text: null }] as const),
  ...Object.entries(textNodes).map(([part, text]) => [text.id, { part, name: text.title, repeat: null, text }] as const),
  ...Object.entries(sources).flatMap(([src, { name }]) => [
    [src, { part: "activity", name: `Every ${name.toLowerCase()}`, repeat: { src, id: transfers[0]!.id, all: true }, text: null }] as const,
    ...transfers.map(({ id }, i) =>
      [`${src}/${id}`, { part: "activity", name: `${name} ${i + 1}`, repeat: { src, id, all: false }, text: null }] as const),
  ]),
]);

// The sliders and the full inspector save some properties in different places.
const simple: Record<string, string> = { padding: "pad", background: "fill", borderRadius: "radius", fontSize: "font", opacity: "opacity" };
const repeated = (src: string): Record<string, string> =>
  ({ padding: "pad", borderRadius: "radius", [src === "recent-row" ? "height" : "width"]: "size" });
const keyOf = (map: Record<string, string>, value?: string) => Object.keys(map).find((key) => map[key] === value);

const styleOf = (board: Board, t: Target): Style => nodeFor(board, t.part, t.repeat, t.text, t.name).style as Style;
const fail = (why: string): never => { throw new Error(why); };

function setStyle(board: Board, op: Extract<Op, { op: "style" }>) {
  const t = targets.get(op.part) ?? fail(`No part called ${op.part}. Use an id from read_open_design.`);
  const before = nodeFor(board, t.part, t.repeat, t.text, t.name);
  const original = styleOf(make() as Board, t);
  const style: Style = { ...before.style };
  for (const [field, raw] of Object.entries(op.set)) {
    // One padding for every side belongs to the slider, where the person can see and drag it.
    if (field === "padding" && typeof raw === "number" && !t.text && !t.repeat && fields.gap!(raw)) {
      clearDetail(board, t.part, null, null, [field]);
      board.style[t.part]!.pad = raw;
      before.style.padding = style.padding = styleOf(board, t).padding;
      continue;
    }
    const check = fields[field] ?? fail(`${field} can’t be changed here. Use ${Object.keys(fields).join(", ")}.`);
    if (raw === null) {
      clearDetail(board, t.part, t.repeat, t.text, [field]);
      style[field] = original[field];
      continue;
    }
    const value = field === "padding" && typeof raw === "number" ? { top: raw, right: raw, bottom: raw, left: raw } : raw;
    if (!check(value)) fail(`${JSON.stringify(raw)} isn’t a value ${field} can take.`);
    style[field] = (field === "padding" ? { ...(style.padding as object), ...(value as object) } : value) as Json;
  }
  editNode(board, t.part, t.repeat, t.text, { ...before, style: styleOf(board, t) }, { ...before, style }, undefined);
}

function run(doc: MatterDoc, op: Op) {
  if (op.op === "group") return fail("This sample has no layers to group. Groups are for components from the project’s own code.");
  if (op.op === "variant") {
    if (doc.boards.some((b) => b.id === op.id)) fail(`A variant called ${op.id} already exists.`);
    if (doc.boards.length >= MAX_VARIANTS) fail(`This design already has ${MAX_VARIANTS} variants. The person can remove one.`);
    const from = doc.boards.find((b) => b.id === op.from) ?? doc.boards[doc.index]!;
    doc.index = doc.boards.push({ ...clone(from), id: op.id, pins: [] }) - 1;
    return;
  }
  const board = (op.variant ? doc.boards.find((b) => b.id === op.variant) : doc.boards[doc.index])
    ?? fail(`No variant called ${op.variant}.`);
  if (op.op === "style") return setStyle(board, op);
  if (op.op === "text") {
    const t = targets.get(op.part);
    if (!t?.text) return fail(`${op.part} has no text to change. Text parts are ${Object.values(textNodes).map((x) => x.id).join(", ")}.`);
    const before = nodeFor(board, t.part, null, t.text, t.name);
    editNode(board, t.part, null, t.text, before, { ...before, content: { text: (op.text ?? t.text.text).slice(0, 400) } }, undefined);
    return;
  }
  if (op.order) {
    if ([...op.order].sort().join() !== [...initialOrder].sort().join())
      fail(`The order must list each of ${initialOrder.join(", ")} once. Send stays last.`);
    board.layout.order = op.order;
  }
  if (op.gap !== undefined) board.layout.gap = Math.min(32, Math.max(8, Math.round(op.gap)));
  if (op.columns !== undefined) board.layout.columns = op.columns > 1 ? 2 : 1;
}

function isBoard(value: unknown): value is Board {
  const b = value as Board;
  return typeof b === "object" && b !== null && typeof b.id === "string" && Array.isArray(b.pins)
    && Array.isArray(b.layout?.order) && [...b.layout.order].sort().join() === [...initialOrder].sort().join()
    && Number.isFinite(b.layout.gap) && Number.isFinite(b.layout.columns) && Number.isFinite(b.token)
    && Object.entries(base as Board["style"]).every(([part, style]) =>
      Object.entries(style).every(([key, v]) => typeof b.style?.[part]?.[key] === typeof v));
}

type Change = { part: string; key: string; label?: string; before?: unknown; after: unknown; deep?: true };
const line = (c: Change) => {
  const label = c.label ?? (labels as Record<string, string>)[c.key] ?? c.key;
  const show = (v: unknown) => Array.isArray(v)
    ? v.map((k) => (parts as Record<string, string>)[k as string] ?? k).join(", ") : units(v, c.key);
  return c.deep ? `${c.part}, ${label}: ${String(c.after)}`
    : `${c.part}, ${label.toLowerCase()}: ${show(c.before)} to ${show(c.after)}`;
};

export const matter: DocumentKind<MatterDoc> & { create(): MatterDoc } = {
  title: () => "Send money",
  create: () => strip(start() as MatterDoc),
  parse(value) {
    const doc = value as MatterDoc;
    if (JSON.stringify(value ?? null).length > MAX_BYTES) fail("This design is too large to save.");
    if (!Array.isArray(doc?.boards) || !doc.boards.length || doc.boards.length > 2 * MAX_VARIANTS || !doc.boards.every(isBoard)
      || !Array.isArray(doc.captures) || !doc.captures.every((c) => typeof c?.name === "string" && isBoard(c.b))
      || (doc.kept !== null && !isBoard(doc.kept))) fail("This isn’t a design the editor can open.");
    const index = Number.isInteger(doc.index) ? Math.min(Math.max(0, doc.index), doc.boards.length - 1) : 0;
    return strip({ boards: doc.boards, captures: doc.captures, kept: doc.kept, index });
  },
  applyOps(doc, ops) {
    let next = doc;
    const refused: Refusal[] = [];
    for (const op of ops) {
      const draft = structuredClone(next);
      // Each op lands whole or not at all, and one refusal leaves the others standing.
      try { run(draft, op); next = draft; } catch (error) { refused.push({ op, why: (error as Error).message }); }
    }
    return { doc: next, refused };
  },
  describe(doc, selection) {
    const board = doc.boards[doc.index]!;
    return {
      selected: selection, variant: board.id, variants: doc.boards.map((b) => b.id),
      layout: board.layout, defaultLayout: initialLayout, changed: matter.changes(doc),
      pins: board.pins.map(({ part, text }) => ({ part, text })),
      parts: [...targets].map(([id, t]) => ({
        id, name: t.name, ...(t.text ? { text: board.deep?.[t.text.id]?.text ?? t.text.text } : {}),
        style: Object.fromEntries(Object.entries(styleOf(board, t)).filter(([k, v]) => k in fields && v != null)),
      })),
    };
  },
  property(path) {
    const [root, board, area, id, style, field] = path;
    if (root !== "boards" || area !== "deep" || style !== "style" || !id || !field) return path;
    if (id in parts) return simple[field] ? [root, board!, "style", id, simple[field]] : path;
    const [src, copy = "all"] = id.split("/");
    const prop = src! in sources ? repeated(src!)[field] : undefined;
    return prop ? [root, board!, "repeats", src!, copy, prop] : path;
  },
  hiding([root, board, area, id, ...rest]) {
    if (root !== "boards" || !id) return [];
    const field = area === "style" ? keyOf(simple, rest[0]) : area === "repeats" ? keyOf(repeated(id), rest[1]) : undefined;
    if (!field) return [];
    const target = area === "repeats" && rest[0] !== "all" ? `${id}/${rest[0]}` : id;
    return [[root, board!, "deep", target, "style", field]];
  },
  changes: (doc) => (changes(doc.boards[doc.index]!) as Change[]).map(line),
  name(doc, path) {
    const [root, , area, id, ...rest] = path;
    if (root !== "boards" || !area) return "the variants";
    if (area === "token") return "shared corner radius";
    if (area === "layout") return `${((labels as Record<string, string>)[id ?? ""] ?? "layout").toLowerCase()}`;
    const target = targets.get(area === "repeats" && rest[0] !== "all" ? `${id}/${rest[0]}` : (id ?? ""))?.name ?? "the design";
    const key = area === "deep" ? rest[1] : area === "repeats" ? rest[1] : rest[0];
    return key ? `${target} ${((labels as Record<string, string>)[key] ?? key.replace(/([A-Z])/g, " $1")).toLowerCase()}` : target;
  },
};

/** Combining edits can leave a changed part without its name or style. The editor needs both. */
function whole<B extends Board>(board: B): B {
  if (!board.deep) return board;
  const deep = Object.entries(board.deep).filter(([id]) => targets.has(id))
    .map(([id, entry]) => [id, { ...entry, name: entry.name ?? targets.get(id)!.name, style: entry.style ?? {} }]);
  return { ...board, deep: Object.fromEntries(deep) };
}

/** What someone typed while trying the screen stays on their device. */
export function strip(doc: MatterDoc): MatterDoc {
  const bare = <B extends Board>({ form: _form, ...board }: B) => whole(board as unknown as B);
  return {
    ...doc, boards: doc.boards.map(bare), kept: doc.kept && bare(doc.kept),
    captures: doc.captures.map((c) => ({ ...c, b: bare(c.b) })),
  };
}

export function fill(doc: MatterDoc, mine?: MatterDoc): MatterDoc {
  const typed = new Map(mine?.boards.map((b) => [b.id, b.form]));
  const blank = (make() as Board).form;
  const full = <B extends Board>(b: B): B => ({ ...whole(b), form: typed.get(b.id) ?? structuredClone(blank) });
  return {
    ...doc, index: Math.min(Math.max(0, doc.index), doc.boards.length - 1), boards: doc.boards.map(full), kept: doc.kept && full(doc.kept),
    captures: doc.captures.map((c) => ({ ...c, b: full(c.b) })),
  };
}
