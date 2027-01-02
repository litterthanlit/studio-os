// A CSS value as the class name a person would write for it.
import type { Look } from "../document";
import { longhands } from "../properties";
import { resolveColorToken, resolveFontSizeToken, resolveRadiusToken, resolveSpacingToken } from "./tailwind-theme";

const trim = (n: number) => String(Math.round(n * 1000) / 1000);
const pixels = (value: string) => (value === "0" ? 0 : /^-?[\d.]+px$/.test(value) ? parseFloat(value) : undefined);
/** Spaces are written as underscores, and an underscore that is meant has to say so. */
const any = (value: string) => `[${value.trim().replace(/_/g, "\\_").replace(/\s*,\s*/g, ",").replace(/\s+/g, "_")}]`;

function size(prefix: string) {
  return (value: string, { step }: Look) => {
    if (value === "100%") return `${prefix}-full`;
    if (value === "auto") return `${prefix}-auto`;
    if (value === "none") return `${prefix}-none`;
    const px = pixels(value);
    if (px === undefined || px < 0) return `${prefix}-${any(value)}`;
    // Half steps are in every Tailwind. Finer ones are only in the newest.
    return step > 0 && px % (step / 2) === 0 ? `${prefix}-${trim(px / step)}` : `${prefix}-[${trim(px)}px]`;
  };
}
const spacing = (property: string, prefix: string) => (value: string, look: Look) =>
  resolveSpacingToken(property, value, look) ?? size(prefix)(value, look);
const one = (words: Record<string, string>) => (value: string) => words[value];
const free = (prefix: string) => (value: string) => `${prefix}-${any(value)}`;

const CLASS: Record<string, (value: string, look: Look) => string | undefined> = {
  padding: spacing("padding", "p"), "padding-inline": spacing("padding-inline", "px"), "padding-block": spacing("padding-block", "py"),
  "padding-top": spacing("padding-top", "pt"), "padding-right": spacing("padding-right", "pr"), "padding-bottom": spacing("padding-bottom", "pb"), "padding-left": spacing("padding-left", "pl"),
  gap: spacing("gap", "gap"), "row-gap": spacing("row-gap", "gap-y"), "column-gap": spacing("column-gap", "gap-x"),
  width: size("w"), height: size("h"), "min-width": size("min-w"), "min-height": size("min-h"), "max-width": size("max-w"), "max-height": size("max-h"), top: size("top"), left: size("left"),
  "font-size": (v, look) => resolveFontSizeToken(v, look)?.utility ?? free("text")(v),
  "font-weight": free("font"), "line-height": free("leading"), "letter-spacing": free("tracking"),
  color: (v, look) => resolveColorToken("color", v, look) ?? free("text")(v),
  "background-color": (v, look) => resolveColorToken("background-color", v, look) ?? free("bg")(v),
  "border-color": (v, look) => resolveColorToken("border-color", v, look) ?? free("border")(v),
  "border-width": (v) => (v === "1px" ? "border" : `border-${any(v === "0" ? "0px" : v)}`), "box-shadow": (v) => (v === "none" ? "shadow-none" : `shadow-${any(v)}`),
  "border-radius": (v, look) => {
    const resolved = resolveRadiusToken(v, look);
    if (resolved) return resolved;
    const px = pixels(v);
    const name = px === undefined ? undefined : Object.keys(look.radii).find((k) => look.radii[k] === px);
    return px === 0 ? "rounded-none" : name ? (name === "DEFAULT" ? "rounded" : `rounded-${name}`) : px !== undefined && px >= 9999 ? "rounded-full" : `rounded-${any(v)}`;
  },
  opacity: (v) => (Number.isInteger(+v * 20) ? `opacity-${Math.round(+v * 100)}` : `opacity-[${v}]`),
  "z-index": free("z"), "aspect-ratio": free("aspect"),
  display: one({ flex: "flex", grid: "grid", none: "hidden" }),
  "flex-direction": one({ row: "flex-row", column: "flex-col" }), "flex-wrap": one({ wrap: "flex-wrap", nowrap: "flex-nowrap" }),
  "align-items": one({ "flex-start": "items-start", center: "items-center", "flex-end": "items-end", stretch: "items-stretch", baseline: "items-baseline" }),
  "justify-content": one({ "flex-start": "justify-start", center: "justify-center", "flex-end": "justify-end", "space-between": "justify-between" }),
  "text-align": one({ left: "text-left", center: "text-center", right: "text-right", justify: "text-justify" }),
  "text-transform": one({ none: "normal-case", uppercase: "uppercase", lowercase: "lowercase", capitalize: "capitalize" }),
  "font-style": one({ normal: "not-italic", italic: "italic" }), "text-decoration": one({ none: "no-underline", underline: "underline", "line-through": "line-through" }),
  "font-variant-numeric": one({ normal: "normal-nums", "tabular-nums": "tabular-nums" }),
  overflow: one({ hidden: "overflow-hidden", visible: "overflow-visible" }), position: one({ relative: "relative", absolute: "absolute" }),
  "flex-grow": (v) => (v === "1" ? "grow" : v === "0" ? "grow-0" : `grow-${any(v)}`), "flex-shrink": (v) => (v === "1" ? "shrink" : v === "0" ? "shrink-0" : `shrink-${any(v)}`),
};

/** Always a class: one that isn't in the list is spelled out as a property. */
export const classFor = (property: string, value: string, look: Look) => CLASS[property]?.(value, look) ?? `[${property}:${any(value).slice(1, -1)}]`;

/** Four equal sides are one word, and so are two that face each other. */
export function gathered(css: Record<string, string>): [property: string, value: string][] {
  const rest = { ...css };
  const out: [string, string][] = [];
  for (const whole of ["padding", "gap", "padding-inline", "padding-block"]) {
    const each = longhands(whole);
    if (!each.every((p) => rest[p] !== undefined && rest[p] === rest[each[0]])) continue;
    out.push([whole, rest[each[0]]]);
    for (const p of each) delete rest[p];
  }
  return [...out, ...Object.entries(rest)];
}
