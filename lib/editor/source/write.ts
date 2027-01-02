// Turns the edits in a document into exact changes to the code that draws them. It writes nothing itself:
// what comes out is a change to look at, in the shape a cloud session already checks, approves and publishes.
import { createHash } from "node:crypto";
import type { CloudEdit, CloudOption } from "@/lib/cloud/types";
import { activeOf, linesOf, type EditorDoc, type Look, type PartId } from "../document";
import { longhands } from "../properties";
import type { Entry } from "../reach";
import { cssOf, stateCss, type Declarations } from "../style";
import type { Change, FileChanges, Files, Lost, NoChange, Unresolved } from "./change";
import { takesLook, type Takes } from "./accept";
import { hasRule, plainColor, putInRule, type Put } from "./css";
import type { Places } from "./places";
import { canAddClass, readFile, type ReadFile, type ReadPart, type Words } from "./read";
import {
  classifyUtility,
  formatUtility,
  isCorePluginEnabled,
  leadingModifierFor,
  resolveFontSizeToken,
  stripPrefix,
  type ParsedToken,
} from "./tailwind-theme";
import { classFor, gathered } from "./words";

export type { Change, Files, Kept, Lost, NoChange, Unresolved } from "./change";
export type EmittedTailwind = { part: PartId; property: string; className: string; state?: keyof typeof STATES };
export type ChangeOptions = {
  /** Properties whose Tailwind class failed to compile and must fall back to CSS rules / inline styles. */
  fallback?: Lost[];
  /** Called for every emitted Tailwind class so Keep can verify it compiled into the rebuilt stylesheet. */
  onTailwindClass?: (entry: EmittedTailwind) => void;
};

export const pathIn = (root: string, file: string) => [root, file].filter(Boolean).join("/");
export const hashOf = (file: string | Uint8Array) => createHash("sha256").update(file).digest("hex");
const utf8 = (file: string | Uint8Array) => (typeof file === "string" ? file : Buffer.from(file).toString("utf8"));

/**
 * `lost` is what a check of the built page found losing to another class. It is written as important.
 * `app` knows the files that aren't open: which component a use draws, and who else takes their look from a rule.
 * `onForwardStyle` lets the local workshop recheck callers at Write without adding data to a saved change.
 * `options` lets Keep track emitted Tailwind utilities and fall back per property when a utility did not compile.
 */
export function changeFor(
  doc: EditorDoc,
  files: Files,
  lost: Lost[] = [],
  app?: Pick<Places, "usedBy" | "sharesRule" | "canForwardStyle">,
  onForwardStyle?: (component: Entry) => void,
  options?: ChangeOptions,
): Change | NoChange {
  const { source } = doc;
  const puts = new Map<string, Put[]>();
  const unresolved: Unresolved[] = [];
  const notes = new Set<string>();
  const texts = new Map<string, string>();
  const read = new Map<string, ReadFile>();
  const open = (file: string) => {
    if (texts.has(file)) return texts.get(file)!;
    const path = pathIn(source.root, file);
    if (!Object.hasOwn(files, path)) return;
    // Someone edited this since it was opened. Their code wins, and the edits stay in the document.
    if (hashOf(files[path]) !== source.files[file]) throw new Moved(`${path} changed since you opened it. Your edits are safe. Open it again to put them on the new code.`);
    texts.set(file, utf8(files[path]));
    return texts.get(file)!;
  };
  const add = (file: string, ...more: Put[]) => puts.set(file, [...(puts.get(file) ?? []), ...more]);
  const doors = new Map<string, { component: Entry; door: NonNullable<Takes["door"]> }>();
  const tailwindActive = source.look.tailwind && !source.look.theme?.unsafe;

  const fallbackWrite = (
    part: ReadPart,
    parts: ReadPart[],
    restCss: Declarations,
    restStates: [keyof typeof STATES, Declarations][],
    no: Refuse,
    stateWhy: string,
    drawn?: Entry,
    takes?: Takes,
  ) => {
    if (Object.keys(restCss).length) {
      if (drawn && takes && !takes.style) {
        if (!takes.door || !app?.canForwardStyle(drawn)) {
          const why = takes.why ?? "It could start applying a style it currently ignores in another place.";
          for (const property of Object.keys(restCss)) no(property, `${part.tag} can’t look different in one place yet. ${why} Change it everywhere, or ask your agent.`);
        } else {
          const writes = addInline(part, restCss, no);
          add(part.file, ...writes);
          if (writes.length) {
            doors.set(`${drawn.file}#${drawn.name}`, { component: drawn, door: takes.door });
            notes.add(`${part.tag} now takes a style where it is used. Every other place it is used stays as it was, based on the code Studio could read.`);
          }
        }
      } else {
        const { rest } = putRules(part, parts, restCss, source.files, open, add, app);
        add(part.file, ...addInline(part, rest, no));
      }
    }
    for (const [state, values] of restStates) {
      for (const property of Object.keys(values)) no(`${property} on ${state}`, stateWhy);
    }
  };

  try {
    for (const [id, edit] of Object.entries(activeOf(doc).edits)) {
      const about = doc.parts[id];
      const text = about && open(about.file);
      if (!about || text === undefined) {
        unresolved.push({ part: id, name: about?.name ?? id, field: "everything", why: "This part isn't in the code that is open." });
        continue;
      }
      if (!read.has(about.file)) read.set(about.file, readFile(text, about.file));
      const parts = read.get(about.file)!.parts;
      const part = parts.find((p) => p.id === id);
      if (!part) {
        unresolved.push({ part: id, name: about.name, field: "everything", why: "This part isn't in the code any more." });
        continue;
      }
      const no = (field: string, why: string) => void unresolved.push({ part: id, name: part.name, field, why });
      if (edit.text !== undefined) {
        const it = part.copy;
        if (!it) no("words", "These words come from data or are put together while the app runs.");
        else if (edit.text !== it.text) add(part.file, { start: it.start, end: it.end, text: it.quoted ? JSON.stringify(edit.text) : /[{}<>&]|^\s|\s$|^$/.test(edit.text) ? `{${JSON.stringify(edit.text)}}` : edit.text });
      }
      const css = cssOf(edit.style);
      const states = stateCss(edit.style);
      // Only here. A component can ignore the look it is given where it is used, and then the code would say it for nothing.
      const drawn = part.use ? app?.usedBy(id) : undefined;
      const inner = drawn && source.files[drawn.file] ? open(drawn.file) : undefined;
      const takes = drawn && inner !== undefined ? takesLook(inner, drawn.file, drawn.name) : undefined;
      if (drawn && takes && !(tailwindActive ? takes.className : takes.style)) {
        for (const [state, values] of states) for (const property of Object.keys(values)) no(`${property} on ${state}`, `${part.tag} can’t take this for one place yet. Change it everywhere, or ask your agent.`);
        if (!Object.keys(css).length) continue;
        if (!takes.style && (!takes.door || !app?.canForwardStyle(drawn))) {
          const why = takes.why ?? "It could start applying a style it currently ignores in another place.";
          for (const property of Object.keys(css)) no(property, `${part.tag} can’t look different in one place yet. ${why} Change it everywhere, or ask your agent.`);
          continue;
        }
        const own = putInline(part, text, css, no);
        const writes = [...own.puts, ...addInline(part, own.rest, no)];
        add(part.file, ...writes);
        if (takes.door && writes.length) {
          doors.set(`${drawn.file}#${drawn.name}`, { component: drawn, door: takes.door });
          notes.add(`${part.tag} now takes a style where it is used. Every other place it is used stays as it was, based on the code Studio could read.`);
        }
        continue;
      }
      const inline = putInline(part, text, css, no);
      add(part.file, ...inline.puts);
      if (!source.look.tailwind) {
        fallbackWrite(part, parts, inline.rest, states, no, "This needs a style rule of its own. Ask your agent to add one.");
      } else if (!tailwindActive || !canAddClass(part.classes)) {
        const stateWhy = !tailwindActive
          ? "This needs a style rule of its own. Ask your agent to add one."
          : "The app sets this style elsewhere. Studio can’t safely change it here.";
        fallbackWrite(part, parts, inline.rest, states, no, stateWhy, drawn, takes);
      } else {
        const partLost = lost.filter((l) => l.part === id).map((l) => l.property);
        const partFallback = (options?.fallback ?? []).filter((l) => l.part === id).map((l) => l.property);
        const result = putClasses(
          part,
          text,
          inline.rest,
          states,
          source.look,
          partLost,
          partFallback,
          Object.hasOwn(css, "line-height"),
          no,
          (n) => notes.add(n),
          options?.onTailwindClass ? (entry) => options.onTailwindClass!({ part: id, ...entry }) : undefined,
        );
        add(part.file, ...result.puts);
        if (Object.keys(result.fallback).length || result.fallbackStates.length) {
          fallbackWrite(part, parts, result.fallback, result.fallbackStates, no, "This needs a style rule of its own. Ask your agent to add one.", drawn, takes);
        }
      }
    }
    for (const { component, door } of doors.values()) {
      add(component.file, ...door.puts, ...wear(door, puts.get(component.file) ?? []));
      onForwardStyle?.(component);
    }
  } catch (error) {
    if (error instanceof Moved) return { ok: false, why: error.message };
    throw error;
  }

  const all: Hunk[] = [];
  const keptFiles: FileChanges = {};
  for (const [file, list] of puts) {
    if (!list.length) continue;
    const before = texts.get(file)!;
    const after = applied(before, list);
    // The new file has to hold the same parts in the same places, or the edit went somewhere it shouldn't.
    if (/\.[cm]?[jt]sx?$/.test(file)) {
      const was = (read.get(file) ?? readFile(before, file)).parts;
      const now = readFile(after, file).parts;
      if (was.length !== now.length || now.some((part, i) => part.id !== was[i].id))
        return { ok: false, why: `Studio couldn't write ${pathIn(source.root, file)} safely. Nothing changed.` };
      // Include enclosing JSX changed by the patch. A label inside a
      // button needs proof of the button too. Copies require the full file.
      const parts: NonNullable<FileChanges[string]["parts"]> = {};
      for (const [index, to] of now.entries()) {
        const from = was[index];
        if (!from.identity || !to.identity || from.identity === to.identity || from.repeated || to.repeated) continue;
        // A child changed inside an unchanged layout box. Its own earlier
        // style may be arriving with this Keep and still needs its proof.
        if (from.box && from.box === to.box) continue;
        parts[to.id] = { before: from.identity, after: to.identity,
          ...(from.box && to.box && { box: { before: from.box, after: to.box } }) };
      }
      keptFiles[file] = { before: source.files[file], after: hashOf(after), ...(Object.keys(parts).length && { parts }) };
    }
    all.push(...hunksOf(pathIn(source.root, file), before, list));
  }
  const diff = diffOf(all);
  return { ok: true, ...(Object.keys(keptFiles).length ? { keptFiles } : {}), id: hashOf(diff), edits: editsOf(all, new Map([...texts].map(([f, t]) => [pathIn(source.root, f), t]))), diff, unresolved, notes: [...notes], lines: all.map((h) => ({ path: h.path, line: h.from + 1 })) };
}

class Moved extends Error {}
type Refuse = (field: string, why: string) => void;
const camel = (property: string) => property.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const covers = (outer: string[], inner: string[]) => inner.every((p) => outer.includes(p));
const meets = (a: string[], b: string[]) => a.some((p) => b.includes(p));
const literal = (value: string) => (/^-?\d+(?:\.\d+)?px$/.test(value) ? value.slice(0, -2) : value === "0" ? "0" : JSON.stringify(value));

/** An inline style beats every class, so a property that is set there is changed there. */
function putInline(part: ReadPart, source: string, css: Declarations, no: Refuse): { puts: Put[]; rest: Declarations } {
  const rest = { ...css };
  const puts: Put[] = [];
  if (part.inline.how !== "object") return { puts, rest };
  const { keys, at } = part.inline;
  const added: string[] = [];
  for (const [property, value] of Object.entries(css)) {
    const mine = longhands(property);
    const set = Object.keys(keys).filter((k) => meets(longhands(kebab(k)), mine));
    if (!set.length) continue;
    delete rest[property];
    const last = set.at(-1)!;
    const { start, end, key } = keys[last];
    const previous = kebab(last);
    const fill = property === "background-color" && previous === "background" && !css.background &&
      /["']/.test(source[start]) && plainColor(source.slice(start + 1, end - 1)) && plainColor(value);
    if (set.some((k) => !keys[k].fixed)) no(property, "The code works this out while the app runs.");
    else if (previous === property || fill) puts.push({ start, end, text: literal(value) });
    else if (set.length === 1 && covers(mine, longhands(previous)) && !Object.hasOwn(css, previous)) {
      // One corner becomes all corners. Keep any comment between the key and value.
      puts.push({ ...key, text: camel(property) }, { start, end, text: literal(value) });
    } else if (Object.hasOwn(keys, camel(property))) {
      // An earlier key loses to a later shorthand. A duplicate key would fail TypeScript.
      no(property, "Another style overrides this one. Studio can’t safely change it here.");
    } else added.push(`${camel(property)}: ${literal(value)}`);
  }
  if (added.length) puts.push({ start: at, end: at, text: `, ${added.join(", ")}` });
  return { puts, rest };
}

function addInline(part: ReadPart, css: Declarations, no: Refuse): Put[] {
  const entries = Object.entries(css);
  if (!entries.length) return [];
  if (part.inline.how === "code") return entries.forEach(([property]) => no(property, "The app sets this style elsewhere. Studio can’t safely change it here.")), [];
  const text = entries.map(([property, value]) => `${camel(property)}: ${literal(value)}`).join(", ");
  if (part.inline.how === "none") return [{ start: part.at, end: part.at, text: ` style={{ ${text} }}` }];
  return [{ start: part.inline.at, end: part.inline.at, text: part.inline.empty ? ` ${text} ` : `, ${text}` }];
}

/** Puts the style a component is given on its root, last, so it wins over the component's own. */
function wear({ root, as }: NonNullable<Takes["door"]>, own: Put[]): Put[] {
  if (root.inline.how === "object") {
    const [first] = own.filter((p) => p.start === (root.inline as { at: number }).at && p.end === p.start);
    return [{ start: root.inline.at, end: root.inline.at, text: root.inline.empty && !first ? ` ...${as} ` : `, ...${as}` }];
  }
  // The same change can also give the component a style of its own. An element only has one.
  const mine = own.find((p) => p.start === root.at && p.text.startsWith(" style={{ "));
  if (mine) mine.text = mine.text.replace(/ \}\}$/, `, ...${as} }}`);
  return mine ? [] : [{ start: root.at, end: root.at, text: ` style={${as}}` }];
}

/** Plain CSS. A rule is only changed when this element is the only one that uses it, because that is what was on screen. */
function putRules(part: ReadPart, parts: ReadPart[], css: Declarations, known: Record<string, string>, open: (file: string) => string | undefined, add: (file: string, ...puts: Put[]) => void, app?: Pick<Places, "sharesRule">) {
  const rest = { ...css };
  if (part.classes.how !== "written" || part.classes.joined) return { rest };
  const sheets = Object.keys(known).filter((f) => f.endsWith(".css"));
  const names = [
    ...part.classes.modules.map(({ file, name }) => ({ files: [file], name, uses: (p: ReadPart) => p.classes.how === "written" && p.classes.modules.some((m) => m.name === name && m.file === file) })),
    ...part.classes.words.filter((w) => !w.maybe).flatMap((w) => w.text.split(/\s+/).filter(Boolean)).map((name) => ({ files: sheets.filter((f) => !f.endsWith(".module.css")), name, uses: (p: ReadPart) => p.classes.how === "written" && p.classes.words.some((w) => w.text.split(/\s+/).includes(name)) })),
  ].filter(({ uses, name }) => /^[\w-]+$/.test(name) && parts.filter(uses).length === 1);
  for (const { files, name } of names.reverse()) {
    const file = files.findLast((f) => known[f] && hasRule(open(f) ?? "", name));
    if (!file || app?.sharesRule(part, file, name)) continue;
    for (const [property, value] of gathered(rest)) {
      const put = putInRule(open(file)!, name, property, value);
      if (!put) continue;
      add(file, put);
      for (const p of longhands(property)) delete rest[p];
      delete rest[property];
    }
  }
  return { rest };
}

const STATES = { hover: "hover:", active: "active:", focus: "focus-visible:" };
type Token = { name: string; start: number; end: number; word: Words };
type TokenInfo = {
  parsed: ParsedToken;
  base: string[];
  screen: string[];
  state: string[];
  isFontSize: boolean;
  isLineHeight: boolean;
  bundledLineHeight?: string;
};
type PutClassesResult = {
  puts: Put[];
  fallback: Declarations;
  fallbackStates: [keyof typeof STATES, Declarations][];
};

const SCREEN_SEGMENT = /^(?:sm|md|lg|xl|2xl|(?:min|max)-.+|@.+)$/;
function variantParts(prefix: string, sep = ":"): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] === "[" || prefix[i] === "(") depth += 1;
    else if (prefix[i] === "]" || prefix[i] === ")") depth -= 1;
    else if (!depth && prefix.startsWith(sep, i)) {
      parts.push(prefix.slice(start, i));
      start = i + sep.length;
      i = start - 1;
    }
  }
  return parts;
}
const isPureScreenVariant = (prefix: string, sep = ":") => {
  const parts = variantParts(prefix, sep);
  return parts.length > 0 && parts.every((p) => SCREEN_SEGMENT.test(p));
};
const statePrefix = (state: keyof typeof STATES, look: Look) =>
  STATES[state].slice(0, -1) + (look.theme?.separator || ":");
const sameSet = (a: string[], b: string[]) => a.length > 0 && covers(a, b) && covers(b, a);

function normalizeLineHeight(value: string, root: number): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  const calc = /^calc\(\s*([\d.]+)\s*\/\s*([\d.]+)\s*\)$/.exec(trimmed);
  if (calc) return String(Math.round((+calc[1] / +calc[2]) * 10000) / 10000);
  const rem = /^([\d.]+)rem$/.exec(trimmed);
  if (rem) return `${Math.round(+rem[1] * root * 1000) / 1000}px`;
  const px = /^([\d.]+)px$/.exec(trimmed);
  if (px) return `${Math.round(+px[1] * 1000) / 1000}px`;
  return /^[\d.]+$/.test(trimmed) ? String(Math.round(+trimmed * 10000) / 10000) : trimmed;
}

function classifyToken(name: string, look: Look): TokenInfo {
  const parsed = stripPrefix(name, look);
  const util = classifyUtility(name, look);
  if (Object.hasOwn(look.classes, name)) {
    const compiled = look.classes[name];
    let base = [...new Set((compiled?.base ?? []).flatMap(longhands))];
    let screen = [...new Set((compiled?.screen ?? []).flatMap(longhands))];
    let state = [...new Set((compiled?.state ?? []).flatMap(longhands))];
    const sep = look.theme?.separator || ":";
    // A variant token (such as dark: or hover:) must never be treated as an unconditional base rule.
    if (parsed.variantPrefix && base.length) {
      if (isPureScreenVariant(parsed.variantPrefix, sep)) screen = [...new Set([...screen, ...base])];
      else state = [...new Set([...state, ...base])];
      base = [];
    }
    const isPairedFontSize = (props: string[]) =>
      parsed.body.startsWith("text-") && props.includes("font-size") && props.every((p) => p === "font-size" || p === "line-height");
    let isFontSize = false;
    if (isPairedFontSize(base)) {
      isFontSize = true;
      base = ["font-size"];
    }
    if (isPairedFontSize(screen)) {
      isFontSize = true;
      screen = ["font-size"];
    }
    if (isPairedFontSize(state)) {
      isFontSize = true;
      state = ["font-size"];
    }
    const isLineHeight = !isFontSize && (
      (base.length === 1 && base[0] === "line-height") ||
      (screen.length === 1 && screen[0] === "line-height") ||
      (state.length === 1 && state[0] === "line-height")
    );
    const bundledLineHeight = isFontSize && util?.isFontSize ? util.bundledLineHeight : undefined;
    return { parsed, base, screen, state, isFontSize, isLineHeight, ...(bundledLineHeight ? { bundledLineHeight } : {}) };
  }
  if (util) {
    const isFontSize = !!util.isFontSize;
    const isLineHeight = !!util.isLineHeight;
    const props = isFontSize ? ["font-size"] : [...new Set(util.properties.flatMap(longhands))];
    return {
      parsed,
      base: util.kind === "base" ? props : [],
      screen: util.kind === "screen" ? props : [],
      state: util.kind === "state" ? props : [],
      isFontSize,
      isLineHeight,
      bundledLineHeight: util.bundledLineHeight,
    };
  }
  return { parsed, base: [], screen: [], state: [], isFontSize: false, isLineHeight: false };
}

/** The class that says something now gives way to the one that says it instead. The rest stay where they are. */
function putClasses(
  part: ReadPart,
  source: string,
  css: Declarations,
  states: [keyof typeof STATES, Declarations][],
  look: Look,
  lost: string[],
  partFallback: string[],
  editedLineHeight: boolean,
  no: Refuse,
  note: (n: string) => void,
  onTailwindClass?: (entry: Omit<EmittedTailwind, "part">) => void,
): PutClassesResult {
  const fallback: Declarations = {};
  const fallbackStates: [keyof typeof STATES, Declarations][] = [];
  if (!Object.keys(css).length && !states.length) return { puts: [], fallback, fallbackStates };
  const words = part.classes.how === "written" ? part.classes.words : [];
  const tokens: Token[] = words.flatMap((word) => [...word.text.matchAll(/\S+/g)].map((m) => ({ name: m[0], start: word.start + m.index, end: word.start + m.index + m[0].length, word })));
  const infoCache = new Map<string, TokenInfo>();
  const infoOf = (token: Token) => {
    let info = infoCache.get(token.name);
    if (!info) infoCache.set(token.name, (info = classifyToken(token.name, look)));
    return info;
  };

  const lostLonghands = lost.flatMap(longhands);
  const baseFallback = partFallback.filter((f) => !/ on (?:hover|active|focus)$/.test(f)).flatMap(longhands);
  const stateFallback = (state: keyof typeof STATES) =>
    partFallback.filter((f) => f.endsWith(` on ${state}`)).flatMap((f) => longhands(f.slice(0, -(4 + state.length))));

  const want: Declarations = {};
  for (const [p, v] of Object.entries(css)) {
    if (meets(baseFallback, longhands(p)) || !isCorePluginEnabled(p, look)) {
      fallback[p] = v;
      continue;
    }
    // Tailwind's reset already makes every border solid.
    if (p === "border-style" && v === "solid" && !Object.hasOwn(fallback, "border-width")) continue;
    want[p] = v;
  }

  for (const [property] of Object.entries(want)) {
    const by = tokens.filter((t) => t.word.maybe && meets(infoOf(t).base, longhands(property)));
    if (!by.length) continue;
    delete want[property];
    no(property, `The code chooses this with a condition (${[...new Set(by.map((t) => t.name))].join(" or ")}).`);
  }

  // When an opaque expression (cva, variants[v], styles.card) sits beside static words, only edit Tailwind
  // when replacing an explicit static token; route brand-new base properties to the safe fallback path.
  if (part.classes.how === "written" && part.classes.opaque && Object.keys(want).length) {
    const allWantLonghands = Object.keys(want).flatMap(longhands);
    for (const [prop] of gathered(want)) {
      const propLonghands = longhands(prop);
      const replacesStatic = tokens.some((t) => {
        if (t.word.maybe) return false;
        const { base, screen } = infoOf(t);
        return (base.length > 0 && covers(allWantLonghands, base) && meets(propLonghands, base)) ||
          (screen.length > 0 && covers(allWantLonghands, screen) && meets(propLonghands, screen));
      });
      if (replacesStatic) continue;
      for (const k of Object.keys(want)) {
        if (covers(propLonghands, longhands(k))) {
          fallback[k] = want[k];
          delete want[k];
        }
      }
      if (prop === "border-width" && css["border-style"] === "solid") fallback["border-style"] = "solid";
    }
  }

  const twStates: [keyof typeof STATES, Declarations][] = [];
  for (const [state, values] of states) {
    const fbSet = stateFallback(state);
    const keep: Declarations = {};
    const fb: Declarations = {};
    for (const [p, v] of Object.entries(values)) {
      if (meets(fbSet, longhands(p)) || !isCorePluginEnabled(p, look)) fb[p] = v;
      else if (p === "border-style" && v === "solid") continue;
      else keep[p] = v;
    }
    if (Object.keys(fb).length) fallbackStates.push([state, fb]);
    if (Object.keys(keep).length) twStates.push([state, keep]);
  }

  if (!Object.keys(want).length && !twStates.length) return { puts: [], fallback, fallbackStates };

  const gone = new Set<Token>();
  const mine = Object.keys(want).flatMap(longhands);
  const screenOverrides: { variantPrefix: string; property: string; value: string }[] = [];
  const seenScreenOverride = new Set<string>();

  for (const token of tokens) {
    const { base, screen, parsed } = infoOf(token);
    if (!token.word.maybe && base.length && covers(mine, base)) gone.add(token);
    if (!meets(screen, mine)) continue;
    if (!token.word.maybe && covers(mine, screen)) {
      gone.add(token);
      note(`${part.name} no longer changes with the screen size (${token.name} is gone), because the edit was the same at every size.`);
    } else if (parsed.variantPrefix) {
      for (const [p, v] of gathered(Object.fromEntries(Object.entries(want).filter(([prop]) => meets(longhands(prop), screen))))) {
        const key = `${parsed.variantPrefix}\0${p}`;
        if (seenScreenOverride.has(key)) continue;
        seenScreenOverride.add(key);
        screenOverrides.push({ variantPrefix: parsed.variantPrefix, property: p, value: v });
      }
    }
  }

  for (const [state, values] of twStates) {
    const set = Object.keys(values).flatMap(longhands);
    const expectedPrefix = statePrefix(state, look);
    for (const token of tokens) {
      const info = infoOf(token);
      if (!token.word.maybe && info.parsed.variantPrefix === expectedPrefix && info.state.length && covers(set, info.state)) gone.add(token);
    }
  }

  const rootFontSize = look.theme?.rootFontSize ?? 16;
  const hasExplicitLeading = tokens.some((t) => !t.word.maybe && !gone.has(t) && infoOf(t).isLineHeight && !infoOf(t).parsed.variantPrefix);
  const replacedSize = tokens.filter((t) => !t.word.maybe && infoOf(t).isFontSize && !infoOf(t).parsed.variantPrefix).at(-1);

  type DraftEmission = {
    property: string;
    value: string;
    longhands: string[];
    state?: keyof typeof STATES;
    variantPrefix: string;
    matched?: Token;
    token?: string;
  };
  const drafts: DraftEmission[] = [
    ...gathered(want).map(([property, value]) => ({ property, value, longhands: longhands(property), variantPrefix: "" })),
    ...screenOverrides.map(({ variantPrefix, property, value }) => ({ property, value, longhands: longhands(property), variantPrefix })),
    ...twStates.flatMap(([state, values]) =>
      gathered(values).map(([property, value]) => ({ property, value, longhands: longhands(property), state, variantPrefix: statePrefix(state, look) })),
    ),
  ];

  // Match each emission to its own removed slot: exact property match first, then earliest overlapping removed token.
  const goneOrdered = [...gone].sort((a, b) => a.start - b.start);
  const claimed = new Set<Token>();
  const candidatesFor = (d: DraftEmission) =>
    goneOrdered.filter((t) => {
      const info = infoOf(t);
      if (d.state) return info.parsed.variantPrefix === statePrefix(d.state, look) && meets(info.state, d.longhands);
      if (d.variantPrefix) return info.parsed.variantPrefix === d.variantPrefix && meets(info.screen, d.longhands);
      return (info.base.length > 0 && meets(info.base, d.longhands)) || (info.screen.length > 0 && meets(info.screen, d.longhands));
    });
  const propsOf = (t: Token, d: DraftEmission) => {
    const info = infoOf(t);
    if (d.state) return info.state;
    if (d.variantPrefix) return info.screen;
    return info.base.length ? info.base : info.screen;
  };
  for (const d of drafts) {
    const cands = candidatesFor(d);
    const exact = cands.find((t) => !claimed.has(t) && sameSet(propsOf(t, d), d.longhands))
      ?? cands.find((t) => sameSet(propsOf(t, d), d.longhands));
    if (exact) {
      d.matched = exact;
      claimed.add(exact);
    }
  }
  for (const d of drafts) {
    if (d.matched) continue;
    const cands = candidatesFor(d);
    // Prefer an unclaimed base candidate over a screen candidate, then earliest overlapping removed token.
    const baseCands = !d.state && !d.variantPrefix ? cands.filter((t) => infoOf(t).base.length > 0) : cands;
    const pool = baseCands.length ? baseCands : cands;
    const pick = pool.find((t) => !claimed.has(t)) ?? pool[0];
    if (pick) {
      d.matched = pick;
      claimed.add(pick);
    }
  }

  for (const d of drafts) {
    const matchedInfo = d.matched ? infoOf(d.matched) : undefined;
    const important = Boolean(matchedInfo?.parsed.important) || meets(lostLonghands, d.longhands);
    if (d.property === "font-size") {
      const resolved = resolveFontSizeToken(d.value, look);
      const utility = resolved?.utility ?? classFor(d.property, d.value, look);
      let modifier: string | undefined;
      if (matchedInfo?.parsed.modifier && !editedLineHeight) {
        modifier = matchedInfo.parsed.modifier.startsWith("/") ? matchedInfo.parsed.modifier : `/${matchedInfo.parsed.modifier}`;
      } else if (!d.state && !d.variantPrefix && !editedLineHeight && !hasExplicitLeading) {
        const sizeToken = matchedInfo?.isFontSize ? matchedInfo : replacedSize ? infoOf(replacedSize) : undefined;
        if (sizeToken?.parsed.modifier) {
          modifier = sizeToken.parsed.modifier.startsWith("/") ? sizeToken.parsed.modifier : `/${sizeToken.parsed.modifier}`;
        } else if (sizeToken?.bundledLineHeight) {
          if (!resolved?.defaultLineHeight || normalizeLineHeight(resolved.defaultLineHeight, rootFontSize) !== normalizeLineHeight(sizeToken.bundledLineHeight, rootFontSize)) {
            modifier = leadingModifierFor(sizeToken.bundledLineHeight, look);
          }
        } else if (resolved?.defaultLineHeight) {
          modifier = "/[inherit]";
        }
      }
      d.token = formatUtility(utility, look, { variantPrefix: d.variantPrefix || undefined, important, modifier });
    } else {
      const utility = classFor(d.property, d.value, look);
      d.token = formatUtility(utility, look, { variantPrefix: d.variantPrefix || undefined, important });
    }
    onTailwindClass?.({ property: d.property, className: d.token, ...(d.state ? { state: d.state } : {}) });
  }

  if (!words.length && part.classes.how === "none") {
    const allNew = [...new Set(drafts.map((d) => d.token!))];
    return { puts: allNew.length ? [{ start: part.at, end: part.at, text: ` className="${allNew.join(" ").replaceAll('"', "'")}"` }] : [], fallback, fallbackStates };
  }

  const slots = new Map<Token, string[]>();
  const append: string[] = [];
  const emittedTokens = new Set<string>();
  for (const d of drafts) {
    const tok = d.token!;
    if (d.matched) {
      const list = slots.get(d.matched) ?? [];
      if (!list.includes(tok)) list.push(tok);
      slots.set(d.matched, list);
      emittedTokens.add(tok);
    } else if (!emittedTokens.has(tok) && !tokens.some((t) => t.name === tok && !t.word.maybe && !gone.has(t))) {
      append.push(tok);
      emittedTokens.add(tok);
    }
  }

  const home = words.find((w) => !w.maybe && w.text.trim()) ?? goneOrdered[0]?.word ?? words.find((w) => !w.maybe);
  if (!home) {
    for (const [p, v] of Object.entries(want)) fallback[p] = v;
    for (const entry of twStates) fallbackStates.push(entry);
    return { puts: [], fallback, fallbackStates };
  }

  const puts: Put[] = [];
  for (const word of words) {
    if (word.maybe) continue;
    const wTokens = tokens.filter((t) => t.word === word);
    const addHere = word === home ? append : [];
    const hasChanges = wTokens.some((t) => gone.has(t)) || addHere.length > 0;
    if (!hasChanges) continue;
    // A quote that would end the string can't be in it.
    const ends = source[word.start - 1];
    const quoteSafe = (s: string) => s.replaceAll(ends === "'" ? "'" : '"', ends === "'" ? '"' : "'");
    const items: { state: "keep" | "replace" | "delete"; text: string }[] = wTokens.map((t) => {
      if (!gone.has(t)) return { state: "keep", text: t.name };
      const repl = slots.get(t);
      return repl?.length ? { state: "replace", text: quoteSafe(repl.join(" ")) } : { state: "delete", text: "" };
    });
    if (addHere.length) {
      const extra = quoteSafe(addHere.join(" "));
      let lastSurviving = -1;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i].state !== "delete") {
          lastSurviving = i;
          break;
        }
      }
      if (lastSurviving >= 0) {
        items[lastSurviving] = { state: "replace", text: `${items[lastSurviving].text} ${extra}` };
      } else {
        const lead = source[word.start - 1] === "}" && /^\s/.test(word.text) ? " " : "";
        const trail = source[word.end] === "$" && /\s$/.test(word.text) ? " " : "";
        puts.push({ start: word.start, end: word.end, text: `${lead}${extra}${trail}` });
        continue;
      }
    }
    if (items.length && items.every((it) => it.state === "delete")) {
      // Preserve a separating space between two adjacent `${...}` template expressions.
      const keepSpace = source[word.start - 1] === "}" && source[word.end] === "$" && /^\s/.test(word.text) && /\s$/.test(word.text);
      puts.push({ start: word.start, end: word.end, text: keepSpace ? " " : "" });
      continue;
    }
    for (let i = 0; i < wTokens.length; i += 1) {
      const it = items[i];
      if (it.state === "keep") continue;
      if (it.state === "replace") {
        if (it.text !== wTokens[i].name) puts.push({ start: wTokens[i].start, end: wTokens[i].end, text: it.text });
        continue;
      }
      let j = i;
      while (j + 1 < wTokens.length && items[j + 1].state === "delete") j += 1;
      if (i > 0) puts.push({ start: wTokens[i - 1].end, end: wTokens[j].end, text: "" });
      else puts.push({ start: wTokens[0].start, end: wTokens[j + 1].start, text: "" });
      i = j;
    }
  }
  return { puts, fallback, fallbackStates };
}

/* From characters to a change someone can read */

/** Lines `from` up to and not including `to`, and what they say instead. */
type Hunk = { path: string; from: number; to: number; was: string[]; now: string[]; around: string[] };

function applied(source: string, puts: Put[]) {
  let out = "";
  let at = 0;
  for (const put of [...puts].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (put.start < at) throw new Error("Two edits changed the same characters.");
    out += source.slice(at, put.start) + put.text;
    at = put.end;
  }
  return out + source.slice(at);
}

function hunksOf(path: string, source: string, puts: Put[]): Hunk[] {
  const starts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) starts.push(i + 1);
  const lineAt = (at: number) => starts.findLastIndex((s) => s <= at);
  const around = source.split("\n");
  const groups: { from: number; to: number; puts: Put[] }[] = [];
  for (const put of [...puts].sort((a, b) => a.start - b.start)) {
    const [from, to] = [lineAt(put.start), lineAt(put.end) + 1];
    const last = groups.at(-1);
    if (last && from <= last.to) (last.to = Math.max(last.to, to)), last.puts.push(put);
    else groups.push({ from, to, puts: [put] });
  }
  return groups.map(({ from, to, puts: own }) => {
    const start = starts[from];
    const text = around.slice(from, to).join("\n");
    const now = applied(text, own.map((p) => ({ ...p, start: p.start - start, end: p.end - start }))).split("\n");
    const was = around.slice(from, to);
    let [head, tail] = [0, 0];
    while (head < Math.min(was.length, now.length) && was[head] === now[head]) head += 1;
    while (tail < Math.min(was.length, now.length) - head && was.at(-1 - tail) === now.at(-1 - tail)) tail += 1;
    return { path, from: from + head, to: to - tail, was: was.slice(head, was.length - tail), now: now.slice(head, now.length - tail), around };
  });
}

function diffOf(hunks: Hunk[]) {
  const out: string[] = [];
  for (const path of new Set(hunks.map((h) => h.path))) {
    out.push(`--- a/${path}`, `+++ b/${path}`);
    let moved = 0;
    const own = hunks.filter((h) => h.path === path).sort((a, b) => a.from - b.from);
    for (let i = 0; i < own.length; ) {
      const near = [own[i]];
      while (own[i + near.length] && own[i + near.length].from - near.at(-1)!.to <= 6) near.push(own[i + near.length]);
      i += near.length;
      const { around } = near[0];
      // A file that ends its last line has no line after it.
      const ends = around.at(-1) === "";
      const [from, to] = [Math.max(0, near[0].from - 3), Math.min(around.length - (ends ? 1 : 0), near.at(-1)!.to + 3)];
      const body: string[] = [];
      let at = from;
      const open = (line: number) => (!ends && line === around.length ? ["\\ No newline at end of file"] : []);
      for (const h of near) {
        body.push(...around.slice(at, h.from).map((l) => ` ${l}`), ...h.was.map((l) => `-${l}`), ...open(h.to), ...h.now.map((l) => `+${l}`), ...open(h.to));
        at = h.to;
      }
      if (at < to) body.push(...around.slice(at, to).map((l) => ` ${l}`), ...open(to));
      const grew = near.reduce((n, h) => n + h.now.length - h.was.length, 0);
      out.push(`@@ -${from + 1},${to - from} +${from + 1 + moved},${to - from + grew} @@`, ...body);
      moved += grew;
    }
  }
  return out.length ? `${out.join("\n")}\n` : "";
}

/** A session takes up to eight edits, and each has to be found in exactly one place. */
const MOST = 8;
function editsOf(hunks: Hunk[], texts: Map<string, string>): CloudEdit[] {
  type Block = { path: string; from: number; to: number; hunks: Hunk[] };
  const findOf = (b: Block) => b.hunks[0].around.slice(b.from, b.to).join("\n");
  const once = (b: Block) => {
    const [text, find] = [texts.get(b.path)!, findOf(b)];
    return find.trim() !== "" && text.indexOf(find) === text.lastIndexOf(find);
  };
  const blocks: Block[] = hunks.map((h) => ({ path: h.path, from: h.from, to: Math.max(h.to, h.from), hunks: [h] }));
  for (const b of blocks) {
    const { around } = b.hunks[0];
    if (b.from === b.to) b.from = Math.max(0, b.from - 1);
    while (!once(b) && (b.from > 0 || b.to < around.length)) (b.from = Math.max(0, b.from - 1)), (b.to = Math.min(around.length, b.to + 1));
  }
  const join = (a: Block, b: Block): Block => ({ path: a.path, from: Math.min(a.from, b.from), to: Math.max(a.to, b.to), hunks: [...a.hunks, ...b.hunks].sort((x, y) => x.from - y.from) });
  const sorted = blocks.sort((a, b) => a.path.localeCompare(b.path) || a.from - b.from);
  const out: Block[] = [];
  for (const b of sorted) {
    const last = out.at(-1);
    if (last && last.path === b.path && b.from <= last.to) out[out.length - 1] = join(last, b);
    else out.push(b);
  }
  while (out.length > MOST) {
    const gaps = out.map((b, i) => (out[i + 1]?.path === b.path ? out[i + 1].from - b.to : Infinity));
    const i = gaps.indexOf(Math.min(...gaps));
    if (gaps[i] === Infinity) break;
    out.splice(i, 2, join(out[i], out[i + 1]));
  }
  return out.map((b) => {
    const { around } = b.hunks[0];
    const now: string[] = [];
    let at = b.from;
    for (const h of b.hunks) (now.push(...around.slice(at, h.from), ...h.now), (at = h.to));
    return { path: b.path, find: findOf(b), replace: [...now, ...around.slice(at, b.to)].join("\n"), baseDigest: hashOf(texts.get(b.path)!) };
  });
}

/** The same change as an idea in a cloud session. Keep, approval and the draft pull request follow from there. */
export function optionFor(doc: EditorDoc, change: Change): Pick<CloudOption, "id" | "title" | "summary" | "edits" | "controls"> {
  const variant = activeOf(doc);
  const names = Object.entries(variant.edits).map(([id, edit]) => `${doc.parts[id]?.name ?? id}: ${linesOf(edit).join(", ")}`);
  return {
    id: `hand-${change.id.slice(0, 16)}`,
    title: `${doc.source.entry.name}, ${variant.name}`.slice(0, 100),
    summary: `Edited by hand. ${names.join(". ")}`.slice(0, 2048),
    // The session works out each file's digest itself, from the source it pinned.
    edits: change.edits.map(({ path, find, replace }) => ({ path, find, replace })),
    controls: [],
  };
}
