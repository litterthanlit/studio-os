// Which small properties a CSS declaration sets.
const SIDES = ["top", "right", "bottom", "left"];
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"];
const GROUPS: Record<string, string[]> = {
  padding: SIDES.map((s) => `padding-${s}`), "padding-inline": ["padding-left", "padding-right"], "padding-block": ["padding-top", "padding-bottom"],
  "padding-inline-start": ["padding-left"], "padding-inline-end": ["padding-right"], "padding-block-start": ["padding-top"], "padding-block-end": ["padding-bottom"],
  margin: SIDES.map((s) => `margin-${s}`), "margin-inline": ["margin-left", "margin-right"], "margin-block": ["margin-top", "margin-bottom"],
  inset: SIDES, "inset-inline": ["left", "right"], "inset-block": ["top", "bottom"],
  gap: ["row-gap", "column-gap"], "border-radius": CORNERS.map((c) => `border-${c}-radius`),
  "border-start-start-radius": ["border-top-left-radius"], "border-start-end-radius": ["border-top-right-radius"],
  "border-end-start-radius": ["border-bottom-left-radius"], "border-end-end-radius": ["border-bottom-right-radius"],
  "border-width": SIDES.map((s) => `border-${s}-width`), "border-style": SIDES.map((s) => `border-${s}-style`), "border-color": SIDES.map((s) => `border-${s}-color`),
  "border-inline-width": ["border-left-width", "border-right-width"], "border-block-width": ["border-top-width", "border-bottom-width"],
  "border-inline-color": ["border-left-color", "border-right-color"], "border-block-color": ["border-top-color", "border-bottom-color"],
  "border-inline-start-color": ["border-left-color"], "border-inline-end-color": ["border-right-color"],
  border: SIDES.flatMap((s) => [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]),
  ...Object.fromEntries(SIDES.map((s) => [`border-${s}`, ["width", "style", "color"].map((k) => `border-${s}-${k}`)])),
  background: ["background-color", "background-image"], flex: ["flex-grow", "flex-shrink", "flex-basis"], "flex-flow": ["flex-direction", "flex-wrap"],
  overflow: ["overflow-x", "overflow-y"], outline: ["outline-width", "outline-style", "outline-color"], "place-items": ["align-items", "justify-items"], "place-content": ["align-content", "justify-content"],
  font: ["font-style", "font-weight", "font-size", "line-height", "font-family"], "text-decoration": ["text-decoration-line"],
};
/** The smallest properties one declaration sets, so `p-4` and `padding-top` can be compared. */
export const longhands = (property: string): string[] => GROUPS[property] ?? [property];
