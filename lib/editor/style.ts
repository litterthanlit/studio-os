// What a hand edit can say, and the CSS it means. No DOM and no Node, so the editor, the page and a server agree.
import type { DesignNodeStyle } from "@/lib/canvas/design-node";
import { designStyleToCSS } from "@/lib/canvas/design-style-to-css";
import { INTERACTION_STATES, type InteractionState } from "@/lib/canvas/interaction-states";

/** Only what was changed. A missing field is what the code says. */
export type Style = Partial<DesignNodeStyle>;
/** CSS property names as a stylesheet spells them. */
export type Declarations = Record<string, string>;

const NUMBERS = new Set(["line-height", "font-weight", "opacity", "z-index", "flex-grow", "flex-shrink", "aspect-ratio"]);
const FIELDS = new Set<string>([
  "position", "x", "y", "zIndex", "overflow", "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "aspectRatio",
  "display", "flexDirection", "flexWrap", "alignItems", "justifyContent", "gap", "gridTemplate", "gridTemplateRows", "flexGrow", "flexShrink", "padding",
  "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "fontStyle", "textDecoration", "textTransform", "fontVariantNumeric", "textAlign",
  "background", "gradient", "foreground", "borderColor", "borderWidth", "borderRadius", "outlineColor", "outlineWidth", "outlineOffset",
  "opacity", "shadow", "effects", "blur", "objectFit", "blendMode", "transform", "transformOrigin", "clipPath", "states",
]);

/** A value that can only be a value: it can't close the rule, start another one or load a file. */
export const safeValue = (value: string) => value.length > 0 && value.length < 400 && !/[{};<>@\\]|url\(|expression|image-set|\/\*/i.test(value);
const kebab = (name: string) => name.replace(/^Webkit/, "-webkit").replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The CSS for the fields that are there, and nothing for the ones that are not. */
export function cssOf({ states: _, ...style }: Style): Declarations {
  const css = designStyleToCSS(style as DesignNodeStyle) as Record<string, string | number | undefined>;
  // The converter fills in what a new design needs. An edit to existing code may only say what was changed.
  if (!style.position) delete css.position;
  if (style.position !== "absolute") {
    if (style.x != null) css.left = style.x;
    if (style.y != null) css.top = style.y;
  }
  if (!style.display) delete css.display;
  if (!style.flexDirection) delete css.flexDirection;
  // The converter leaves these out because they are a new design's defaults. Here they undo what the code says.
  if (style.effects && !style.effects.length) Object.assign(css, { boxShadow: "none", filter: "none" });
  if (style.blendMode === "normal") css.mixBlendMode = "normal";
  if (style.transform && !css.transform) css.transform = "none";
  const out: Declarations = {};
  for (const [name, value] of Object.entries(css)) {
    if (value === undefined || name.startsWith("Webkit")) continue;
    const property = kebab(name);
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    out[property] = typeof value === "number" && value !== 0 && !NUMBERS.has(property) ? `${value}px` : String(value);
  }
  return out;
}

export const stateCss = (style: Style): [InteractionState, Declarations][] =>
  !style.states ? [] : INTERACTION_STATES.flatMap((state) => {
    const fields = style.states?.[state];
    if (!fields) return [];
    const css = cssOf(fields as Style);
    return Object.keys(css).length ? [[state, css] as [InteractionState, Declarations]] : [];
  });

const allNull = (it: unknown): boolean => it === null || it === undefined || (typeof it === "object" && !Array.isArray(it) && Object.values(it).every(allNull));

/** Why these fields can't be used, or nothing when they can. */
export function whyNot(set: Record<string, unknown>): string | undefined {
  for (const [field, value] of Object.entries(set)) {
    if (!FIELDS.has(field)) return `“${field}” isn't something the editor can write to code.`;
    if (allNull(value)) continue;
    try {
      const style = { [field]: value } as Style;
      const every = [cssOf(style), ...stateCss(style).map(([, css]) => css)];
      if (every.some((css) => Object.values(css).some((v) => !safeValue(v) || /NaN|undefined|\[object/.test(v)))) return `That isn't a value ${field} can have.`;
      if (field === "states" ? Object.keys(value as object).some((s) => !(INTERACTION_STATES as readonly string[]).includes(s)) : !Object.keys(every[0]).length) return `That isn't a value ${field} can have.`;
    } catch {
      return `That isn't a value ${field} can have.`;
    }
  }
}
