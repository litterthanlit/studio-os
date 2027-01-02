// The editor's document: which code is open, and what a hand or an agent changed on top of it.
// It never holds source text. No DOM and no Node, so the editor, a chat host and a server run the same rules.
import { organized, suggest, type Organized } from "./groups";
import { longhands } from "./properties";
import type { FileChanges, KeptTransition, Lost } from "./source/change";
import { cssOf, stateCss, whyNot, type Style } from "./style";

/** The JSX element that draws a part: file, component, tag and which one of those. Every copy it draws has this id. */
export type PartId = string;
export type Part = {
  name: string;
  tag: string;
  file: string;
  line: number;
  parent: PartId | null;
  /** Signature of the JSX at this address, absent on older designs. */
  identity?: string;
  /** A structural container whose opening tag is unique within this parent. */
  box?: string;
  /** Unqualified content hash for finding copies even when their count changes. */
  repeated?: string;
  /** Its words are written out in the code. */
  words?: true;
  /** Its classes or inline styles come from an expression the writer cannot replace. */
  made?: true;
};
export type PartEdit = { style: Style; text?: string };
export type Edits = Record<PartId, PartEdit>;
export type Variant = { id: string; name: string; edits: Edits };
export type Capture = { id: string; name: string; at: number; edits: Edits };
/** Compact overrides/deltas from Tailwind's built-in v3/v4 default scales. */
export type TailwindTheme = {
  prefix?: string;
  separator?: string;
  important?: boolean;
  rootFontSize?: number;
  dynamicRootFontSize?: boolean;
  replaceSpacing?: boolean;
  spacing?: Record<string, number>;
  unsetSpacing?: string[];
  padding?: { replace?: boolean; tokens: Record<string, number>; unset?: string[] };
  gap?: { replace?: boolean; tokens: Record<string, number>; unset?: string[] };
  replaceRadii?: boolean;
  unsetRadii?: string[];
  replaceFontSizes?: boolean;
  fontSizes?: Record<string, { px: number; lineHeight?: string }>;
  unsetFontSizes?: string[];
  replaceColors?: boolean;
  colors?: Record<string, string>;
  unsetColors?: string[];
  textColors?: { replace?: boolean; tokens: Record<string, string>; unset?: string[] };
  bgColors?: { replace?: boolean; tokens: Record<string, string>; unset?: string[] };
  borderColors?: { replace?: boolean; tokens: Record<string, string>; unset?: string[] };
  disabled?: string[];
  unsafe?: boolean;
};
/** How this app's styles are written, so an edit can be written the same way. */
export type Look = {
  tailwind: boolean;
  /** From version 4 on, `p-4!` is how a class says it is important. Before that it was `!p-4`. */
  v4: boolean;
  /** One step of Tailwind's spacing, in pixels. */
  step: number;
  radii: Record<string, number>;
  /** The properties each class name sets: always, from some screen size, or in some state. */
  classes: Record<string, { base?: string[]; screen?: string[]; state?: string[] }>;
  theme?: TailwindTheme;
};
export type Drawn = { props?: Record<string, unknown>; example?: string };
export type Source = {
  repo: string | null;
  commit: string | null;
  /** The app's folder in the repo. Paths below are relative to it. */
  root: string;
  entry: { file: string; name: string };
  /** The path it answers, when Studio opened it as a page. */
  route?: string;
  /** What each file with a part in it was when it was opened, as sha256. */
  files: Record<string, string>;
  look: Look;
  /** What it is drawn with, so the same thing can be opened again. */
  drawn?: Drawn;
};
export type EditorDoc = { version: 1; source: Source; parts: Record<PartId, Part>; variants: Variant[]; active: string; captures: Capture[] } & Organized;

export type Op =
  /** `null` goes back to what the code says. */
  | { op: "style"; part: PartId; set: Record<string, unknown>; variant?: string }
  | { op: "text"; part: PartId; text: string | null; variant?: string }
  /** A separate idea, so the version in someone's hands stays as it is. */
  | { op: "variant"; id: string; name: string; from?: string }
  /** A suggestion for the layers list. Only the person can take it. */
  | { op: "group"; name: string; parts: PartId[] };
export type Applied = { doc: EditorDoc; applied: Op[]; refused: { op: unknown; why: string }[] };

export const MAX_VARIANTS = 12;
export const MAX_TEXT = 2000;
export const NO_LOOK: Look = { tailwind: false, v4: false, step: 0, radii: {}, classes: {} };
const ID = /^[A-Za-z0-9][\w-]{0,63}$/;

type Plain = Record<string, unknown>;
const plain = (it: unknown): it is Plain => typeof it === "object" && it !== null && !Array.isArray(it);
const has = (it: object, key: string) => Object.prototype.hasOwnProperty.call(it, key);
const copy = <T>(it: T): T => JSON.parse(JSON.stringify(it)) as T;
/** Key order isn't a change. */
const text = (it: unknown): string | undefined => JSON.stringify(it, (_, v) => (plain(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
export const same = (a: unknown, b: unknown) => a === b || text(a) === text(b);

export const newDoc = (source: Source, parts: Record<PartId, Part>): EditorDoc => ({ version: 1, source, parts, variants: [{ id: "a", name: "Version A", edits: {} }], active: "a", captures: [] });
export const activeOf = (doc: EditorDoc): Variant => doc.variants.find((v) => v.id === doc.active) ?? doc.variants[0];

/** Groups such as padding and hover are set a field at a time. A list or a color is one value. */
const nested = (field: string, value: unknown): value is Plain => (field === "padding" || field === "states" || field === "hover" || field === "active" || field === "focus") && plain(value);

function put(style: Plain, set: Plain): Plain {
  const next = { ...style };
  for (const [field, value] of Object.entries(set)) {
    if (value === null || value === undefined) delete next[field];
    else if (nested(field, value)) {
      const inner = put(plain(next[field]) ? (next[field] as Plain) : {}, value);
      if (Object.keys(inner).length) next[field] = inner;
      else delete next[field];
    } else next[field] = value;
  }
  return next;
}

/** An edit with nothing in it is no edit. */
export function setEdit(edits: Edits, part: PartId, { style = {}, text }: { style?: Record<string, unknown>; text?: string | null }): Edits {
  const was = edits[part] ?? { style: {} };
  const next: PartEdit = { style: put(was.style as Plain, style) as Style };
  const words = text === undefined ? was.text : (text ?? undefined);
  if (words !== undefined) next.text = words;
  const rest = { ...edits };
  delete rest[part];
  return Object.keys(next.style).length || next.text !== undefined ? { ...rest, [part]: next } : rest;
}

/** Only remove values written from this version, even if a different one is active when the write finishes. */
export function afterWrite(doc: EditorDoc, reviewed: EditorDoc, unresolved: Lost[]): EditorDoc {
  if (!same(doc.source, reviewed.source)) return doc;
  const from = activeOf(reviewed);
  return { ...doc, variants: doc.variants.map((variant) => {
    if (variant.id !== from.id) return variant;
    let edits = variant.edits;
    for (const [part, was] of Object.entries(from.edits)) {
      const now = edits[part];
      if (!now) continue;
      const left = new Set(unresolved.filter((u) => u.part === part).flatMap((u) => longhands(u.property)));
      if (left.has("everything")) continue;
      const style: Record<string, null> = {};
      for (const [field, value] of Object.entries(was.style)) {
        if (!same(value, now.style[field as keyof Style])) continue;
        const one = { [field]: value };
        const fields = [...Object.keys(cssOf(one)), ...stateCss(one).flatMap(([state, css]) => Object.keys(css).map((p) => `${p} on ${state}`))];
        if (fields.length && fields.flatMap(longhands).every((p) => !left.has(p))) style[field] = null;
      }
      const clearText = was.text !== undefined && was.text === now.text && !left.has("words");
      edits = setEdit(edits, part, { style, ...(clearText ? { text: null } : {}) });
    }
    return { ...variant, edits };
  }) };
}

/** Anyone's edits, checked. What can't be used is refused by itself, and the rest still goes in. */
export function applyOps(doc: EditorDoc, ops: unknown): Applied {
  const applied: Op[] = [];
  const refused: Applied["refused"] = [];
  let next = doc;
  for (const raw of Array.isArray(ops) ? ops : [ops]) {
    const why = refusal(next, raw);
    if (why) {
      refused.push({ op: raw, why });
      continue;
    }
    const op = raw as Op;
    if (op.op === "group") {
      const it = suggest(next, op.name, op.parts);
      if ("why" in it) {
        refused.push({ op: raw, why: it.why });
        continue;
      }
      next = it.doc;
    } else if (op.op === "variant") {
      const from = next.variants.find((v) => v.id === (op.from ?? next.active))!;
      next = { ...next, variants: [...next.variants, { id: op.id, name: op.name.trim(), edits: copy(from.edits) }] };
    } else {
      const id = op.variant ?? next.active;
      const change = op.op === "style" ? { style: op.set } : { text: op.text };
      next = { ...next, variants: next.variants.map((v) => (v.id === id ? { ...v, edits: setEdit(v.edits, op.part, change) } : v)) };
    }
    applied.push(op);
  }
  return { doc: next, applied, refused };
}

function refusal(doc: EditorDoc, op: unknown): string | undefined {
  if (!plain(op)) return "An edit has to be an object with an “op”.";
  if (op.op === "variant") {
    if (typeof op.id !== "string" || !ID.test(op.id)) return "A version needs an id of letters, numbers and dashes.";
    if (typeof op.name !== "string" || !op.name.trim() || op.name.length > 60) return "A version needs a name of up to 60 characters.";
    if (doc.variants.some((v) => v.id === op.id)) return `There is already a version “${op.id}”.`;
    if (op.from !== undefined && !doc.variants.some((v) => v.id === op.from)) return `There is no version “${String(op.from)}”.`;
    return doc.variants.length >= MAX_VARIANTS ? `There are already ${MAX_VARIANTS} versions.` : undefined;
  }
  if (op.op === "group") {
    if (typeof op.name !== "string" || !op.name.trim() || op.name.length > 60) return "A group needs a name of up to 60 characters.";
    return Array.isArray(op.parts) && op.parts.every((id) => typeof id === "string") ? undefined : "A group needs a list of part ids.";
  }
  if (op.op !== "style" && op.op !== "text") return `There is no edit called “${String(op.op)}”.`;
  if (typeof op.part !== "string" || !has(doc.parts, op.part)) return `There is no part “${String(op.part)}” in this component.`;
  if (op.variant !== undefined && !doc.variants.some((v) => v.id === op.variant)) return `There is no version “${String(op.variant)}”.`;
  if (op.op === "text") {
    if (op.text === null) return;
    if (typeof op.text !== "string") return "Words have to be text.";
    return op.text.length > MAX_TEXT ? "Use 2,000 characters or fewer." : undefined;
  }
  return plain(op.set) && Object.keys(op.set).length ? whyNot(op.set) : "A style edit needs a “set” with at least one field.";
}

function themeFrom(raw: unknown): TailwindTheme | undefined {
  if (!plain(raw)) return;
  const keys = (it: unknown, max: number) => {
    if (!Array.isArray(it)) return;
    const out = it.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 128).slice(0, max);
    return out.length ? out : undefined;
  };
  const nums = (it: unknown) => {
    if (!plain(it)) return;
    const out = Object.fromEntries(Object.entries(it).filter((e): e is [string, number] =>
      typeof e[1] === "number" && Number.isFinite(e[1]) && e[1] >= 0));
    return Object.keys(out).length ? out : undefined;
  };
  const strs = (it: unknown) => {
    if (!plain(it)) return;
    const out = Object.fromEntries(Object.entries(it).filter((e): e is [string, string] =>
      typeof e[1] === "string" && e[1].length > 0 && e[1].length <= 128));
    return Object.keys(out).length ? out : undefined;
  };
  const numSection = (it: unknown) => {
    if (!plain(it)) return;
    const tokens = nums(it.tokens) ?? {};
    const replace = it.replace === true;
    const unset = keys(it.unset, 256);
    return replace || Object.keys(tokens).length || unset ? { ...(replace ? { replace: true } : {}), tokens, ...(unset ? { unset } : {}) } : undefined;
  };
  const strSection = (it: unknown) => {
    if (!plain(it)) return;
    const tokens = strs(it.tokens) ?? {};
    const replace = it.replace === true;
    const unset = keys(it.unset, 512);
    return replace || Object.keys(tokens).length || unset ? { ...(replace ? { replace: true } : {}), tokens, ...(unset ? { unset } : {}) } : undefined;
  };
  const fontSizes = (() => {
    if (!plain(raw.fontSizes)) return;
    const out: NonNullable<TailwindTheme["fontSizes"]> = {};
    for (const [k, v] of Object.entries(raw.fontSizes)) {
      if (!plain(v) || typeof v.px !== "number" || !Number.isFinite(v.px) || v.px < 0) continue;
      out[k] = { px: v.px, ...(typeof v.lineHeight === "string" && v.lineHeight.length <= 64 ? { lineHeight: v.lineHeight } : {}) };
    }
    return Object.keys(out).length ? out : undefined;
  })();
  const disabled = Array.isArray(raw.disabled) ? raw.disabled.filter((d): d is string => typeof d === "string" && d.length <= 64) : undefined;
  const unsetSpacing = keys(raw.unsetSpacing, 256);
  const unsetRadii = keys(raw.unsetRadii, 256);
  const unsetFontSizes = keys(raw.unsetFontSizes, 128);
  const unsetColors = keys(raw.unsetColors, 512);
  const theme: TailwindTheme = {
    ...(typeof raw.prefix === "string" && raw.prefix.length > 0 && raw.prefix.length <= 32 ? { prefix: raw.prefix } : {}),
    ...(typeof raw.separator === "string" && raw.separator.length > 0 && raw.separator.length <= 8 ? { separator: raw.separator } : {}),
    ...(raw.important === true ? { important: true } : {}),
    ...(typeof raw.rootFontSize === "number" && Number.isFinite(raw.rootFontSize) && raw.rootFontSize > 0 && raw.rootFontSize <= 256 ? { rootFontSize: raw.rootFontSize } : {}),
    ...(raw.dynamicRootFontSize === true ? { dynamicRootFontSize: true } : {}),
    ...(raw.replaceSpacing === true ? { replaceSpacing: true } : {}),
    ...(nums(raw.spacing) ? { spacing: nums(raw.spacing) } : {}),
    ...(unsetSpacing ? { unsetSpacing } : {}),
    ...(numSection(raw.padding) ? { padding: numSection(raw.padding) } : {}),
    ...(numSection(raw.gap) ? { gap: numSection(raw.gap) } : {}),
    ...(raw.replaceRadii === true ? { replaceRadii: true } : {}),
    ...(unsetRadii ? { unsetRadii } : {}),
    ...(raw.replaceFontSizes === true ? { replaceFontSizes: true } : {}),
    ...(fontSizes ? { fontSizes } : {}),
    ...(unsetFontSizes ? { unsetFontSizes } : {}),
    ...(raw.replaceColors === true ? { replaceColors: true } : {}),
    ...(strs(raw.colors) ? { colors: strs(raw.colors) } : {}),
    ...(unsetColors ? { unsetColors } : {}),
    ...(strSection(raw.textColors) ? { textColors: strSection(raw.textColors) } : {}),
    ...(strSection(raw.bgColors) ? { bgColors: strSection(raw.bgColors) } : {}),
    ...(strSection(raw.borderColors) ? { borderColors: strSection(raw.borderColors) } : {}),
    ...(disabled?.length ? { disabled } : {}),
    ...(raw.unsafe === true ? { unsafe: true } : {}),
  };
  return Object.keys(theme).length ? theme : undefined;
}

/** Only decides which class an edit replaces, and the exact change is looked at before anything is written. */
function lookFrom(raw: unknown): Look {
  if (!plain(raw) || !plain(raw.classes) || !plain(raw.radii)) return NO_LOOK;
  const names = (it: unknown) => (Array.isArray(it) ? it.filter((p): p is string => typeof p === "string") : undefined);
  const classes: Look["classes"] = {};
  for (const [name, sets] of Object.entries(raw.classes)) if (plain(sets)) classes[name] = Object.fromEntries((["base", "screen", "state"] as const).flatMap((when) => (names(sets[when])?.length ? [[when, names(sets[when])!]] : [])));
  const theme = themeFrom(raw.theme);
  return { tailwind: raw.tailwind === true, v4: raw.v4 === true, step: Number(raw.step) || 0, radii: Object.fromEntries(Object.entries(raw.radii).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]))), classes, ...(theme ? { theme } : {}) };
}

/** A document from storage or another process, or nothing when it isn't one. Edits the editor can't use are dropped. */
export function parseDoc(raw: unknown): EditorDoc | undefined {
  if (!plain(raw) || raw.version !== 1 || !plain(raw.source) || !plain(raw.parts) || !Array.isArray(raw.variants)) return;
  const { repo, commit, root, entry, route, files } = raw.source;
  const maybe = (it: unknown) => it === null || typeof it === "string";
  const words = (it: unknown) => plain(it) && Object.values(it).every((v) => typeof v === "string");
  if (!maybe(repo) || !maybe(commit) || typeof root !== "string" || !words(entry) || !words(files) || typeof (entry as Plain).file !== "string" || typeof (entry as Plain).name !== "string") return;
  const look = lookFrom(raw.source.look);
  const { props, example } = plain(raw.source.drawn) ? raw.source.drawn : {};
  const drawn: Drawn = { ...(plain(props) ? { props } : {}), ...(typeof example === "string" ? { example } : {}) };
  const parts: EditorDoc["parts"] = {};
  for (const [id, p] of Object.entries(raw.parts)) {
    if (!plain(p) || typeof p.name !== "string" || typeof p.tag !== "string" || typeof p.file !== "string" || typeof p.line !== "number" || !maybe(p.parent)) return;
    parts[id] = { name: p.name, tag: p.tag, file: p.file, line: p.line, parent: p.parent as string | null,
      ...(typeof p.identity === "string" && /^[\w-]{22}$/.test(p.identity) ? { identity: p.identity } : {}),
      ...(typeof p.box === "string" && /^[\w-]{22}$/.test(p.box) ? { box: p.box } : {}),
      ...(typeof p.repeated === "string" && /^[\w-]{22}$/.test(p.repeated) ? { repeated: p.repeated } : {}),
      ...(p.words === true ? { words: true } : {}), ...(p.made === true ? { made: true } : {}) };
  }
  const clean = (edits: unknown): Edits => {
    let next: Edits = {};
    for (const [part, edit] of Object.entries(plain(edits) ? edits : {})) {
      if (!plain(edit)) continue;
      const style = Object.fromEntries(Object.entries(plain(edit.style) ? edit.style : {}).filter(([field, value]) => value !== null && !whyNot({ [field]: value })));
      next = setEdit(next, part, { style, ...(typeof edit.text === "string" && edit.text.length <= MAX_TEXT ? { text: edit.text } : {}) });
    }
    return next;
  };
  const named = (it: unknown): it is Plain & { id: string; name: string } => plain(it) && typeof it.id === "string" && ID.test(it.id) && typeof it.name === "string";
  const variants = raw.variants.filter(named).map((v) => ({ id: v.id, name: v.name, edits: clean(v.edits) }));
  if (!variants.length || new Set(variants.map((v) => v.id)).size !== variants.length) return;
  return {
    version: 1,
    source: { repo: repo as string | null, commit: commit as string | null, root, entry: entry as Source["entry"], ...(typeof route === "string" ? { route } : {}), files: files as Source["files"], look, ...(Object.keys(drawn).length ? { drawn } : {}) },
    parts,
    variants,
    active: variants.some((v) => v.id === raw.active) ? (raw.active as string) : variants[0].id,
    captures: (Array.isArray(raw.captures) ? raw.captures : []).filter(named).map((c) => ({ id: c.id, name: c.name, at: Number(c.at) || 0, edits: clean(c.edits) })),
    ...organized(parts, raw),
  };
}

/** The file a part is written in. */
export const fileOf = (part: PartId) => part.slice(0, part.indexOf("#"));
/** Every part a value names, such as a list of edits or a request. */
export function partsNamed(value: unknown): PartId[] {
  const named = new Set<PartId>();
  const look = (it: unknown) => { if (typeof it === "string" && /^[^#\s]+\.[jt]sx#/.test(it)) named.add(it); };
  JSON.stringify(value, (key, it) => { look(key); look(it); return it; });
  return [...named];
}
/** What a build says about some of the code: the parts it draws, the files they are in and the classes they use. */
export type Facts = { parts: Record<PartId, Part>; files: Record<string, string>; classes: Look["classes"] };
/** The same document, knowing more of the code it is about. */
export const knowing = (doc: EditorDoc, { parts, files, classes }: Facts): EditorDoc => ({
  ...doc, parts: { ...doc.parts, ...parts },
  source: { ...doc.source, files: { ...doc.source.files, ...files }, look: { ...doc.source.look, classes: { ...doc.source.look.classes, ...classes } } },
});
/** Whether `doc` says everything that `less` says about the same code. It may know more of it. */
export function covers(doc: EditorDoc, less: EditorDoc): boolean {
  const rest = (source: Source) => ({ ...source, files: undefined, look: { ...source.look, classes: undefined } });
  const facts = ({ parts, source: { files, look } }: EditorDoc): Plain[] => [parts, files, look.classes];
  const all = facts(doc);
  return same(rest(doc.source), rest(less.source)) &&
    facts(less).every((some, i) => Object.entries(some).every(([key, value]) => has(all[i], key) && same(value, all[i][key])));
}

/** A plain container was called “Group” before layers could be grouped. Work saved then still finds it. */
const titleOf = ({ name }: Part) => (name === "Group" ? "Box" : name);

// Versions can land out of order. Bound the exact hashes by the number of
// versions a design can hold. A retry or a different base adds no history.
function withEarlier<T extends KeptTransition>(change: T, previous?: T): T {
  if (!previous || previous.before !== change.before) return change;
  const hashes = [previous.after, ...(Array.isArray(previous.earlier) ? previous.earlier : [])];
  const earlier = [...new Set(hashes)].filter(hash => hash !== change.after).slice(0, MAX_VARIANTS - 1);
  return earlier.length ? { ...change, earlier } : change;
}

const earlierMatch = (change: KeptTransition, hash: string) =>
  !!hash && Array.isArray(change.earlier) && change.earlier.includes(hash);

/** Separate from the review. Two versions may change different children
 * of one button, each producing a different signature for the button. */
export function rememberKept(doc: EditorDoc, previous: FileChanges | undefined, kept: FileChanges): FileChanges {
  const next = Object.fromEntries(Object.entries(previous ?? {})
    .filter(([file, change]) => change?.before && change.before === doc.source.files[file]));
  for (const [file, change] of Object.entries(kept)) {
    const old = next[file]?.before === change.before ? next[file] : undefined;
    const parts = { ...old?.parts };
    for (const [id, part] of Object.entries(change.parts ?? {})) {
      // Only a full signature can match an earlier patch. Never mix a
      // container's opening and children from two different versions.
      parts[id] = part.box || parts[id]?.box ? part : withEarlier(part, parts[id]);
    }
    next[file] = { ...withEarlier(change, old), ...(Object.keys(parts).length && { parts }) };
  }
  return next;
}

/** The folder can prove exactly which file contents its last patch connected.
 * Only a fresh build supplies this evidence. Never take it from a saved draft. */
export type BuiltDoc = EditorDoc & { approvedFiles?: FileChanges };

/** Puts saved work on the code as it is now. A place in the code that holds something else gets no edits, and is named. */
export function carry({ approvedFiles, ...fresh }: BuiltDoc, saved: EditorDoc, keptFiles?: FileChanges) {
  const left = new Set<string>();
  const missing: string[] = [];
  const exact = new Set([approvedFiles, keptFiles].flatMap(files => Object.entries(files ?? {})
    .filter(([file, change]) => change?.before && change.after && saved.source.files[file] === change.before &&
      (fresh.source.files[file] === change.after || (files === keptFiles && earlierMatch(change, fresh.source.files[file]))))
    .map(([file]) => file)));
  let recognized = exact.size > 0;
  // A new wrapper and the box it wraps can have the same opening tag
  // and position. Never prefer that address to a full match elsewhere.
  const key = (id: PartId, identity?: string) => id.slice(0, id.lastIndexOf(".")) + ":" + identity;
  const identities = (doc: EditorDoc) => new Set(Object.entries(doc.parts).map(([id, part]) => key(id, part.repeated ?? part.identity)));
  let before: Set<string> | undefined, after: Set<string> | undefined;
  const matches = (id: PartId) => {
    const [was, now] = [has(saved.parts, id) ? saved.parts[id] : undefined, has(fresh.parts, id) ? fresh.parts[id] : undefined];
    if (!was || !now || was.file !== now.file || was.tag !== now.tag || was.parent !== now.parent) return false;
    if (titleOf(was) === titleOf(now)) {
      // A legacy design can establish continuity only for an unchanged file.
      const hash = saved.source.files[was.file];
      if (was.identity && now.identity ? was.identity === now.identity : hash && hash === fresh.source.files[now.file]) return true;
      if (was.identity && now.identity && was.box && was.box === now.box) {
        before ??= identities(saved);
        after ??= identities(fresh);
        if (!after.has(key(id, was.repeated ?? was.identity)) && !before.has(key(id, now.repeated ?? now.identity))) return true;
      }
    }
    if (exact.has(was.file)) return true;
    // A teammate can edit this file alongside Keep. Require the exact
    // transition for this address and check all its ancestors below.
    // A unique box may also contain independently changed children.
    const file = keptFiles?.[was.file];
    const part = file?.parts?.[id];
    if (!file || !part || !was.identity || !now.identity || was.repeated || now.repeated || part.before !== was.identity) return false;
    if (part.box && (!was.box || !now.box || part.box.before !== was.box || part.box.after !== now.box || !/^[\w-]{22}$/.test(part.after))) return false;
    if (part.after !== now.identity && !part.box &&
        (was.box || now.box || file.before !== saved.source.files[was.file] || !earlierMatch(part, now.identity))) return false;
    before ??= identities(saved);
    after ??= identities(fresh);
    // The original, or the kept copy, appearing elsewhere is ambiguous.
    if (after.has(key(id, was.identity)) || before.has(key(id, now.identity)) || before.has(key(id, part.after)) ||
        (part.after !== now.identity && after.has(key(id, part.after)))) return false;
    recognized = true;
    return true;
  };
  // An unchanged label can be inside an entirely different button, or an
  // unchanged button inside a different row. Check the enclosing places
  // too. Cache shared ancestors and reject cycles in old browser drafts.
  const places = new Map<PartId, boolean>();
  const stays = (id: PartId): boolean => {
    const path = new Set<PartId>();
    let at: PartId | null = id;
    while (at !== null && !places.has(at) && !path.has(at) && matches(at)) {
      path.add(at);
      at = saved.parts[at].parent;
    }
    const safe = at === null || places.get(at) === true;
    for (const part of path) places.set(part, safe);
    return safe;
  };
  const still = ({ name, edits }: Variant, capture = false) => Object.fromEntries(Object.entries(edits).filter(([id, edit]) => {
    if (stays(id)) return true;
    const part = has(saved.parts, id) ? saved.parts[id] : undefined;
    left.add(part?.name ?? id);
    const where = part ? `${part.name} <${part.tag}> (${part.file}:${part.line})` : id;
    missing.push([capture ? `Capture “${name}”` : name, where, ...linesOf(edit)].join(" · "));
    return false;
  }));
  const grouped = (groups: Organized["groups"]) => Object.fromEntries(Object.entries(groups ?? {}).map(([id, it]) => [id, { ...it, parts: it.parts.filter(stays) }]));
  const tidy = organized(fresh.parts, { groups: grouped(saved.groups), suggested: grouped(saved.suggested) });
  for (const [id, { name }] of Object.entries(saved.groups ?? {})) if (!tidy.groups?.[id]) left.add(`the group “${name}”`);
  const doc = { ...fresh, variants: saved.variants.map((v) => ({ ...v, edits: still(v) })), active: saved.active, captures: saved.captures.map((c) => ({ ...c, edits: still(c, true) })), ...tidy };
  const values = missing.join("\n");
  const message = "Studio couldn’t match these edits to the new code. Your previous design is still saved. Copy any values you need before opening without them.";
  const conflict = values ? message + "\n" + values : undefined;
  return { doc, left: [...left], conflict, message, values, recognized };
}

export const linesOf = ({ style, text }: PartEdit): string[] => [
  ...Object.entries(cssOf(style)).map(([k, v]) => `${k}: ${v}`),
  ...stateCss(style).flatMap(([state, css]) => Object.entries(css).map(([k, v]) => `on ${state}, ${k}: ${v}`)),
  ...(text !== undefined ? [`words: ${JSON.stringify(text)}`] : []),
];

/** What is open and what was changed, for an agent that can't see the screen. Names and words come from the project. */
export function describe(doc: EditorDoc, selection?: { part?: PartId | null } | null): string {
  const { source, parts } = doc;
  const variant = activeOf(doc);
  const path = (file: string) => [source.root, file].filter(Boolean).join("/");
  const where = (id: PartId) => (has(parts, id) ? `${parts[id].name} <${parts[id].tag}> (${path(parts[id].file)}:${parts[id].line}, part ${id})` : `${id} (not in this code any more)`);
  const changed = Object.entries(variant.edits);
  return [
    `Open: ${source.entry.name} in ${path(source.entry.file)}${source.repo ? `, ${source.repo}` : ""}${source.commit ? ` at ${source.commit.slice(0, 8)}` : ""}.`,
    `Version: ${variant.name} (${variant.id})${doc.variants.length > 1 ? `, one of ${doc.variants.length}` : ""}.`,
    ...(selection?.part ? [`Selected: ${where(selection.part)}.`] : []),
    changed.length ? "Changed, for every copy each element draws:" : "Nothing is changed yet.",
    ...changed.flatMap(([id, edit]) => [`- ${where(id)}`, ...linesOf(edit).map((line) => `  ${line}`)]),
  ].join("\n");
}
