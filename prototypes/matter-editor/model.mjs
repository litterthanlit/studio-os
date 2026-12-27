// The Matter sample's board and what changed on it. No DOM and no React, so the
// editor and the chat connector's server read the same definitions.
import { deepChanges } from "./design-bridge.mjs";
import { repeatChanges } from "./repeats.mjs";

export const parts = {
  card: "Transfer screen",
  activity: "Recent transfers",
  wallet: "Balance card",
  amount: "Amount field",
  person: "Recipient",
  send: "Send button",
};
export const tones = ["#F3F4F6", "#E3EBFF", "#E2F3EA", "#FFF0D9", "#F1E7FF"];
export const inks = ["#19191E", "#4455DD", "#126456", "#8B4F28", "#6646AD"];
export const art = ["#364EE1", "#116B91", "#147465", "#BE5945", "#793DAD"];
export const darktones = ["#292A31", "#243259", "#203931", "#413325", "#3B2D4D"];
export const config = (radius, pad, font, fill, depth = 4, bounce = 32) => ({
  radius,
  pad,
  font,
  fill,
  depth,
  bounce,
  opacity: 100,
  shadow: 0,
});
export const base = {
  card: { ...config(24, 28, 22, "#FFFFFF"), shadow: 24 },
  activity: config(16, 16, 15, "#FFFFFF"),
  wallet: config(17, 19, 26, art[0]),
  amount: config(16, 18, 34, tones[0]),
  person: config(16, 16, 16, tones[0]),
  send: config(16, 17, 16, inks[0], 6, 45),
};
export const labels = {
  gap: "Gap",
  order: "Reading order",
  columns: "Wide layout",
  radius: "Radius",
  pad: "Padding",
  font: "Type size",
  fill: "Fill",
  depth: "Press depth",
  bounce: "Bounce",
  opacity: "Opacity",
  shadow: "Shadow",
};
export const prop = {
  radius: "border-radius",
  pad: "padding",
  font: "font-size",
  fill: "background-color",
  depth: "--press-depth",
  bounce: "--spring-return",
  opacity: "opacity",
  shadow: "--shadow",
};
export const unit = (k) =>
  ["fill", "order", "columns"].includes(k)
    ? ""
    : ["depth", "bounce", "opacity", "shadow"].includes(k)
      ? "%"
      : "px";
export const uid = () => Math.random().toString(36).slice(2, 11),
  clone = (o) => JSON.parse(JSON.stringify(o));
export const initialOrder = ["wallet", "activity", "amount", "person"];
export const initialLayout = { order: initialOrder, gap: 16, columns: 2 };
export const equalOrder = (a, b) => a.join(",") === b.join(",");
export const make = () => ({
  layout: clone(initialLayout),
  id: uid(),
  style: clone(base),
  shared: false,
  token: 16,
  pins: [],
  form: { text: "250.00", who: 0, cur: "USD", paid: false, account: 0 },
});
export const units = (v, k) => String(v) + unit(k);
export const tokenParts = ["amount", "person", "send"];
export function singleChanges(b) {
  const result = [];
  if (!equalOrder(b.layout.order, initialOrder))
    result.push({
      part: "Screen",
      target: "screen",
      key: "order",
      before: initialOrder,
      after: b.layout.order,
    });
  if (b.layout.columns !== 2)
    result.push({
      part: "Screen",
      target: "screen",
      key: "columns",
      before: "Columns",
      after: "Stack",
    });
  if (b.layout.gap !== 16)
    result.push({
      part: "Screen",
      target: "screen",
      key: "gap",
      attr: "--block-gap",
      before: 16,
      after: b.layout.gap,
    });
  if (b.token !== 16)
    result.push({
      part: "Shared token",
      target: "root",
      key: "radius",
      before: 16,
      after: b.token,
      attr: "--radius-control",
    });
  for (const p of Object.keys(parts))
    for (const k of Object.keys(base[p])) {
      const before = base[p][k],
        after = b.style[p][k],
        bound = tokenParts.includes(p) && k === "radius";
      if ((bound ? b.token : before) === after) continue;
      result.push({
        part: parts[p],
        target: p,
        key: k,
        before: bound ? b.token : before,
        after,
        attr: prop[k],
      });
    }
  return result;
}
export function changes(b) {
  return [...singleChanges(b), ...repeatChanges(b), ...deepChanges(b)];
}
export const start = () => ({ boards: [make()], index: 0, captures: [], kept: null });
