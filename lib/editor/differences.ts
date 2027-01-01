// What differs between two looks at the same screen, in the words a designer uses. No DOM and no Node.
import type { PartId } from "./document";
import type { Mark } from "./page/protocol";

export type Difference = {
  part: PartId;
  copy: number;
  /** Such as “Corners 8 to 16 px”. Empty when it only moved or changed size. */
  looks: { property: string; words: string }[];
  /** It takes more or less room, or sits somewhere else. */
  moved: boolean;
};

const NAMES: Record<string, string> = {
  "border-radius": "Corners", padding: "Padding", margin: "Margin", gap: "Gap", "font-size": "Type size", "font-weight": "Weight", "font-family": "Typeface", "line-height": "Line height", "letter-spacing": "Letter spacing",
  color: "Ink", "background-color": "Fill", "border-width": "Border", "border-color": "Border color", opacity: "Opacity", "box-shadow": "Shadow", text: "Words",
};
/** What the controls call a CSS property. */
export const nameOf = (property: string) => {
  const words = property.replaceAll("-", " ");
  return NAMES[property] ?? words[0].toUpperCase() + words.slice(1);
};
const GROUPS: [string, RegExp][] = [["border-radius", /^border-.*-radius$/], ["padding", /^padding-/], ["margin", /^margin-/], ["border-width", /^border-.*-width$/], ["border-color", /^border-.*-color$/], ["gap", /^(?:row|column)-gap$/]];
/** These follow from another value, so on their own they say nothing. */
const FOLLOWS: Record<string, string> = { "border-color": "color", "outline-color": "color", "line-height": "font-size", "letter-spacing": "font-size" };

const hex = (value: string) => {
  const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value);
  return m ? (m[4] === "0" ? "none" : `#${[m[1], m[2], m[3]].map((n) => Math.round(+n).toString(16).padStart(2, "0")).join("").toUpperCase()}${m[4] ? ` at ${Math.round(+m[4] * 100)}%` : ""}`) : value;
};
const tidy = (value: string) => (value === "normal" ? "0px" : hex(value).replace(/(\d+\.\d{3,})/g, (n) => String(Math.round(+n * 100) / 100)));
function said(property: string, was: string, now: string) {
  const [a, b] = [tidy(was), tidy(now)];
  const name = NAMES[property] ?? property.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  if (a.length + b.length > 60) return `${name} ${property === "text" ? "change" : "changes"}`;
  const px = /^-?[\d.]+px$/;
  return px.test(a) && px.test(b) ? `${name} ${a.slice(0, -2)} to ${b.slice(0, -2)} px` : `${name} ${a} to ${b}`;
}

export function differences(before: Mark[], after: Mark[]): Difference[] {
  const key = (m: Mark) => `${m.part}\n${m.copy}`;
  const now = new Map(after.map((m) => [key(m), m]));
  const out: Difference[] = [];
  for (const was of before) {
    const is = now.get(key(was));
    now.delete(key(was));
    if (!is) {
      out.push({ part: was.part, copy: was.copy, looks: [{ property: "display", words: "Is gone" }], moved: true });
      continue;
    }
    const changed = Object.keys(was.css).filter((p) => was.css[p] !== is.css[p]);
    const grouped = new Map<string, [string, string]>();
    for (const p of changed) {
      const group = GROUPS.find(([, is]) => is.test(p))?.[0] ?? p;
      if (!grouped.has(group)) grouped.set(group, [was.css[p], is.css[p]]);
    }
    if (was.text !== is.text) grouped.set("text", [was.text, is.text]);
    const looks = [...grouped].filter(([p]) => !grouped.has(FOLLOWS[p])).map(([property, [a, b]]) => ({ property, words: said(property, a, b) }));
    // Visibility can change without altering a single measured style, word or box.
    if (!looks.length && was.visible !== undefined && is.visible !== undefined && was.visible !== is.visible)
      looks.push({ property: "visibility", words: is.visible ? "Becomes visible" : "Is hidden" });
    const moved = (["x", "y", "w", "h"] as const).some((side) => Math.abs(was.box[side] - is.box[side]) > 1);
    if (looks.length || moved) out.push({ part: was.part, copy: was.copy, looks, moved });
  }
  for (const m of now.values()) out.push({ part: m.part, copy: m.copy, looks: [{ property: "display", words: "Is new" }], moved: true });
  return out;
}

const keyOf = ({ part, copy }: Difference) => `${part}\n${copy}`;
/** What differs in the same way both times. */
export function both(one: Difference[], other: Difference[]): Difference[] {
  const again = new Map(other.map((d) => [keyOf(d), d]));
  return one.flatMap((d) => {
    const it = again.get(keyOf(d));
    const looks = d.looks.filter((l) => it?.looks.some((m) => m.words === l.words));
    const moved = d.moved && !!it?.moved;
    return looks.length || moved ? [{ ...d, looks, moved }] : [];
  });
}
/** What differs apart from what a screen that never stands still changes by itself. Where things are says nothing then. */
export function without(found: Difference[], own: Difference[]): Difference[] {
  const alive = new Map(own.map((d) => [keyOf(d), new Set(d.looks.map((l) => l.property))]));
  return found.flatMap((d) => {
    const looks = d.looks.filter((l) => !alive.get(keyOf(d))?.has(l.property));
    return looks.length ? [{ ...d, looks }] : [];
  });
}

/** One line for a person: what changes first, then whether anything else has to make room. Around the `edited` parts, a new
 *  size only follows from what is inside. */
export function sentence(found: Difference[], edited?: PartId[]): string {
  const told = found.map((d) => !edited || edited.includes(d.part) ? d
    : { ...d, looks: d.looks.filter((l) => !["width", "height", "grid-template-columns"].includes(l.property)) });
  const looks = [...new Set(told.flatMap((d) => d.looks.map((l) => l.words)))];
  const pushed = told.some((d) => !d.looks.length && d.moved);
  if (!looks.length && !pushed) return "Stays as it is.";
  const first = looks.length ? `${looks.slice(0, 3).join(". ")}${looks.length > 3 ? `. And ${looks.length - 3} more` : ""}.` : "";
  return [first, pushed ? (first ? "Things around it make room." : "Things move to make room.") : "Nothing else moves."].filter(Boolean).join(" ");
}
