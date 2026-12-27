// What each class name does, read from the stylesheet the app really built. Guessing it from the name would miss
// every class a project made for itself.
import postcss, { type Container, type Declaration, type Rule } from "postcss";
import type { Look } from "../document";

const SIDES = ["top", "right", "bottom", "left"];
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"];
const GROUPS: Record<string, string[]> = {
  padding: SIDES.map((s) => `padding-${s}`), "padding-inline": ["padding-left", "padding-right"], "padding-block": ["padding-top", "padding-bottom"],
  "padding-inline-start": ["padding-left"], "padding-inline-end": ["padding-right"], "padding-block-start": ["padding-top"], "padding-block-end": ["padding-bottom"],
  margin: SIDES.map((s) => `margin-${s}`), "margin-inline": ["margin-left", "margin-right"], "margin-block": ["margin-top", "margin-bottom"],
  inset: SIDES, "inset-inline": ["left", "right"], "inset-block": ["top", "bottom"],
  gap: ["row-gap", "column-gap"], "border-radius": CORNERS.map((c) => `border-${c}-radius`),
  "border-width": SIDES.map((s) => `border-${s}-width`), "border-style": SIDES.map((s) => `border-${s}-style`), "border-color": SIDES.map((s) => `border-${s}-color`),
  "border-inline-width": ["border-left-width", "border-right-width"], "border-block-width": ["border-top-width", "border-bottom-width"],
  border: SIDES.flatMap((s) => [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]),
  ...Object.fromEntries(SIDES.map((s) => [`border-${s}`, ["width", "style", "color"].map((k) => `border-${s}-${k}`)])),
  background: ["background-color", "background-image"], flex: ["flex-grow", "flex-shrink", "flex-basis"], "flex-flow": ["flex-direction", "flex-wrap"],
  overflow: ["overflow-x", "overflow-y"], outline: ["outline-width", "outline-style", "outline-color"], "place-items": ["align-items", "justify-items"], "place-content": ["align-content", "justify-content"],
  font: ["font-style", "font-weight", "font-size", "line-height", "font-family"], "text-decoration": ["text-decoration-line"],
};
/** The smallest properties one declaration sets, so `p-4` and `padding-top` can be compared. */
export const longhands = (property: string): string[] => GROUPS[property] ?? [property];

const FIRST_CLASS = /^\.((?:\\.|[\w-]|[^\x00-\x7f])+)/;
const unescape = (name: string) => name.replace(/\\([0-9a-f]{1,6}) ?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, "$1");

/** One class name's own rules in a built stylesheet. Rules for what is inside or beside the element are left out. */
export function lookOf(css: string, names: Iterable<string>): Look {
  const wanted = new Set(names);
  const found = new Map<string, { base: Set<string>; screen: Set<string>; state: Set<string> }>();
  const theme = new Map<string, string>();
  const root = postcss.parse(css);
  root.walkDecls((d) => {
    let name: string | undefined;
    let when: "base" | "screen" | "state" = "base";
    for (let up = d.parent as Container | undefined; up && up.type !== "root"; up = up.parent as Container | undefined) {
      if (up.type === "atrule") {
        const { name: at, params } = up as unknown as { name: string; params: string };
        if (/^(?:media|container)$/.test(at) && !/^\s*\(\s*(?:any-)?hover\s*:\s*hover\s*\)\s*$/.test(params)) when = /prefers|forced|print|pointer/.test(params) ? "state" : when === "state" ? when : "screen";
        if (/^(?:keyframes|property|font-face)$/.test(at)) return;
        continue;
      }
      const { selector } = up as Rule;
      if (d.prop.startsWith("--") && !d.prop.startsWith("--tw-")) {
        // A name that means something else under another theme can't stand for one number.
        if (/^(?::root|:host)(?:\s*,\s*(?::root|:host))*$/.test(selector.trim()) && when === "base" && (theme.get(d.prop) ?? d.value) === d.value) theme.set(d.prop, d.value);
        else theme.set(d.prop, "");
        return;
      }
      if (selector.startsWith("&")) {
        if (/^&\s|^&\s*[>+~]/.test(selector)) return;
        when = "state";
        continue;
      }
      const own = FIRST_CLASS.exec(selector);
      if (!own || selector.includes(",")) return;
      name = unescape(own[1]);
      const rest = selector.slice(own[0].length);
      if (/^\s*[>+~]|^\s/.test(rest) || /^:(?:where|is)\(&/.test(rest)) return;
      if (rest) when = "state";
    }
    if (!name || !wanted.has(name) || d.prop.startsWith("--")) return;
    if (!found.has(name)) found.set(name, { base: new Set(), screen: new Set(), state: new Set() });
    for (const property of longhands(d.prop)) found.get(name)![when].add(property);
  });
  const classes: Look["classes"] = {};
  for (const [name, sets] of found) classes[name] = Object.fromEntries(Object.entries(sets).flatMap(([when, set]) => (set.size ? [[when, [...set]]] : [])));
  const px = (value: string | undefined) => (value && /^[\d.]+(?:px|rem)$/.test(value) ? parseFloat(value) * (value.endsWith("rem") ? 16 : 1) : undefined);
  const radii: Record<string, number> = {};
  for (const [key, value] of theme) if (/^--radius-[\w-]+$/.test(key) && px(value) !== undefined) radii[key.slice(9)] = px(value)!;
  // Tailwind says so itself in the banner of what it builds. Its reset names a variable no one else does.
  const tailwind = /tailwindcss v|--tw-|@layer theme/.test(css);
  return { tailwind, step: tailwind ? (px(theme.get("--spacing")) ?? 4) : 0, radii: tailwind ? radii : {}, classes };
}

export type Put = { start: number; end: number; text: string };

/** Sets a property in the one plain rule for a class, or nothing when there is no such rule. */
export function putInRule(source: string, name: string, property: string, value: string): Put | undefined {
  const rule = ruleOf(source, name);
  if (!rule) return;
  const own = rule.nodes.filter((n): n is Declaration => n.type === "decl" && longhands(n.prop).some((p) => longhands(property).includes(p)));
  const last = own.at(-1);
  const place = (n: Declaration) => ({ start: n.source!.start!.offset, end: n.source!.end!.offset });
  if (last && longhands(last.prop).every((p) => longhands(property).includes(p))) {
    const { start, end } = place(last);
    const semicolon = source[end - 1] === ";" ? ";" : "";
    return { start, end, text: `${property}: ${value}${last.important ? " !important" : ""}${semicolon}` };
  }
  const after = last ?? rule.nodes.filter((n) => n.type === "decl").at(-1);
  if (after) {
    const { start, end } = { start: after.source!.start!.offset, end: after.source!.end!.offset };
    const line = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
    const semicolon = source[end - 1] === ";" || source[end] === ";";
    const at = source[end] === ";" ? end + 1 : end;
    return { start: at, end: at, text: `${semicolon ? "" : ";"}${/^\s*$/.test(line) ? `\n${line}` : " "}${property}: ${value};` };
  }
  const open = source.indexOf("{", rule.source!.start!.offset) + 1;
  return { start: open, end: open, text: `\n  ${property}: ${value};${/^\s*\n/.test(source.slice(open)) ? "" : "\n"}` };
}

function ruleOf(source: string, name: string): Rule | undefined {
  let rules: Rule[];
  try {
    rules = postcss.parse(source).nodes.filter((n): n is Rule => n.type === "rule" && n.selector.trim() === `.${name}`);
  } catch {
    return;
  }
  return rules.at(-1);
}
export const hasRule = (source: string, name: string) => !!ruleOf(source, name);
