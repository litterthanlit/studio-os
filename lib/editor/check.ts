// Is the changed code what was on screen? Two fresh copies of the component run side by side out of sight: the code
// as it is with the edits drawn over it, and the code with the change built in. Every edited property has to agree.
import { type EditorDoc, type PartId } from "./document";
import { differences, sentence, type Difference } from "./differences";
import { openFrame, shownIn, type Live, type Scan } from "./frame";
import type { CodeHost } from "./local";
import type { Shown } from "./page/protocol";
import { longhands } from "./properties";
import type { Change, Lost, Unresolved } from "./source/change";

export type Checked = {
  /** New values that lost to another rule in the code. */
  lost: Lost[];
  /** Parts missing on first paint or beyond the scan limit. */
  unseen: PartId[];
  /** What the code gave each edited property before, and the words it had. */
  before: Record<PartId, { css: Record<string, string>; text?: string }>;
};

/** Leaves out what the change already says it can't write. */
export function written(doc: EditorDoc, unresolved: Unresolved[]): Shown[] {
  const no = new Set(unresolved.map((u) => `${u.part} ${u.field}`));
  return shownIn(doc).filter((s) => !no.has(`${s.part} everything`)).map(({ text, ...s }) => ({
    ...s,
    css: Object.fromEntries(Object.entries(s.css).filter(([p]) => !no.has(`${s.part} ${p}`))),
    states: [],
    ...(text === undefined || no.has(`${s.part} words`) ? {} : { text }),
  }));
}

// A style edit can intentionally hide a part. Its words still need a visible copy to compare.
const visible = (marks: Scan["marks"], part: PartId) => marks.some((m) => m.part === part && m.visible && m.box.w && m.box.h);

export async function checkChange(doc: EditorDoc, change: Change, before: string, after: string, width: number, later?: CodeHost["later"]): Promise<Checked> {
  const edits = written(doc, change.unresolved);
  const shown = edits.filter((s) => Object.keys(s.css).length);
  const ask = Object.fromEntries(shown.map((s) => [s.part, Object.keys(s.css).flatMap(longhands)]));
  const worded = edits.filter((s) => s.text !== undefined).map((s) => s.part);
  const [[old, was], now] = await Promise.all([
    onPage(before, width, async (live) => {
      // Nothing is drawn over a page that just opened. A second `show` would wait for the first, and the read would overtake it.
      const css = await live.read(ask);
      const marks = worded.length ? (await live.scan([])).marks : [];
      live.show(shown, false);
      return [{ css, marks }, await live.read(ask)] as const;
    }, later),
    onPage(after, width, (live) => live.read(ask), later),
  ]);
  const lost: Checked["lost"] = [];
  const unseen = new Set(worded.filter((part) => !visible(old.marks, part)));
  for (const [part, properties] of Object.entries(ask)) {
    if (!was[part] || !now[part]) unseen.add(part);
    else for (const property of properties) if (was[part][property] !== now[part][property]) lost.push({ part, property });
  }
  const start = Object.fromEntries([...new Set([...Object.keys(ask), ...worded])].map((part) => {
    const text = worded.includes(part) ? old.marks.find((m) => m.part === part)?.text : undefined;
    return [part, { css: old.css[part] ?? {}, ...(text ? { text } : {}) }];
  }));
  return { lost, unseen: [...unseen], before: start };
}

/** What one edited line was before, as a person reads it. Undefined when nobody could look. */
export function before(checked: Checked | null | undefined, part: PartId, property: string): string | undefined {
  return previousValue(checked?.before[part], property);
}

function previousValue(was: Checked["before"][PartId] | undefined, property: string) {
  if (property === "words") return was?.text;
  const values = longhands(property).map((p) => was?.css[p]).filter((v) => v !== undefined);
  if (!values.length) return;
  return (new Set(values).size === 1 ? values[0] : values.join(" ")).replace(/rgba?\((\d+), (\d+), (\d+)\)/g, (_, ...n) =>
    `#${n.slice(0, 3).map((x) => Number(x).toString(16).padStart(2, "0")).join("").toUpperCase()}`);
}

const LONG = 15_000;
/** What an app does as soon as it is on screen, such as asking for more of its code. */
const FIRST = 100;

/** Runs the page out of sight for as long as it takes to ask it something. */
async function onPage<T>(html: string, width: number, run: (live: Live) => Promise<T>, later?: CodeHost["later"]): Promise<T> {
  const frame = document.createElement("iframe");
  Object.assign(frame.style, { position: "fixed", left: "0", top: "0", width: `${width}px`, height: "900px", opacity: "0", pointerEvents: "none", zIndex: "-1", border: "0" });
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  let close = () => {};
  let soon: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("The component took too long to draw.")), LONG);
      let started = false;
      const start = () => {
        started = true;
        void run(live).then(resolve, reject);
      };
      const live = openFrame(frame, html, (m) => {
        if (m.type !== "size" || started) return;
        if (m.height && !m.waiting) soon ??= setTimeout(start, FIRST);
        else soon = void clearTimeout(soon);
      }, { later: later && ((names) => later(html, names)) });
      close = () => (clearTimeout(late), clearTimeout(soon), live.close());
      document.body.append(frame);
    });
  } finally {
    close();
    frame.remove();
  }
}

/* Every place a change reaches */

const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Looks until two looks agree, so a screen that is still arriving isn't taken for a different one. */
async function still(live: Live): Promise<Scan & { moving: boolean }> {
  let was = await live.scan([]);
  for (let i = 0; i < 8; i += 1) {
    await settle(80);
    const now = await live.scan([]);
    if (now.marks.length && was.more === now.more && !differences(was.marks, now.marks).length) return { ...now, moving: false };
    was = now;
  }
  return { ...was, moving: true };
}

/** What a place says about a change, once its page was built both ways. */
export type Verdict = {
  /** `differs` when the built page isn't what the edit looked like. */
  state: "changes" | "same" | "differs" | "unchecked";
  words: string;
  /** Copies changed per property of a repeated part, from this screen's comparison. */
  repeated?: Record<PartId, Record<string, { count: number; old?: string }>>;
};
export const EMPTY = "It drew nothing here. It may need a sign-in, data or a value.";
export const SCAN_LIMIT = "Only the first 1,500 elements were compared.";

/** Count a copy once per edit, even when one declaration sets four corners.
 * The first copy's value and the currently selected layer cannot tell us this. */
function repeatedEdits(shown: Shown[], before: Scan, after: Scan) {
  const repeated: NonNullable<Verdict["repeated"]> = Object.create(null);
  for (const { part, css, text } of shown) {
    const was = before.marks.filter(m => m.part === part);
    const now = after.marks.filter(m => m.part === part);
    if (was.length === 1 && now.length === 1) continue;
    const counts: NonNullable<Verdict["repeated"]>[PartId] = {};
    repeated[part] = counts;
    // Missing, reordered or older marks don't give us a reliable total.
    if (!was.length || was.length !== now.length || was.some((m, i) => m.copy !== i || now[i].copy !== i ||
      m.visible === undefined || now[i].visible === undefined)) continue;
    const changed = (name: string, differs: (i: number) => boolean) => {
      const copies = was.filter((m, i) => (m.visible || now[i].visible) && differs(i));
      const values = new Set(copies.map(m => previousValue(m, name)));
      counts[name] = { count: copies.length, old: values.size > 1 ? "Mixed" : values.values().next().value };
    };
    for (const property of Object.keys(css)) {
      const fields = longhands(property);
      if (was.some((m, i) => fields.some(p => m.css[p] === undefined || now[i].css[p] === undefined))) continue;
      changed(property, i => fields.some(p => was[i].css[p] !== now[i].css[p]));
    }
    if (text !== undefined) changed("words", i => was[i].text !== now[i].text);
  }
  return repeated;
}

/** The edits drawn over the page as it is, next to the page built from the changed code. They have to agree, all over. */
export async function checkPlace({ before, after, shown = [], parts = [], here, width, recheck, later }: {
  before: string; after: string; width: number; shown?: Shown[]; parts?: PartId[]; here?: boolean; later?: CodeHost["later"];
  /** After Write or Undo, compare the whole approved page without drawing the edits again. */
  recheck?: boolean;
}): Promise<Verdict> {
  try {
    const [[was, wanted], now] = await Promise.all([
      onPage(before, width, async (live) => [await still(live), await live.scan(shown)] as const, later),
      onPage(after, width, still, later),
    ]);
    if (!was.marks.length || !now.marks.length) return { state: "unchecked", words: EMPTY };
    if (recheck && [wanted, now].some((scan) => scan.marks.some((m) => m.visible === undefined)))
      return { state: "unchecked", words: "Studio couldn’t confirm what was visible here." };
    const loose = was.moving || now.moving;
    const limited = was.more || wanted.more || now.more;
    const real = (found: Difference[]) => (loose ? found.filter((d) => d.looks.length) : found);
    const wrong = real(differences(wanted.marks, now.marks));
    // A partial comparison can prove a mismatch, never a match. This also applies after Write and Undo.
    if (wrong.length) return { state: "differs", words: `The built version isn’t what you saw. ${limited ? SCAN_LIMIT : sentence(wrong)}` };
    const changes = real(differences(was.marks, now.marks));
    const seen = !parts.length || was.marks.some((m) => parts.includes(m.part) && m.box.w && m.box.h);
    // A different screen can share the card without its heading. A truncated
    // scan can't tell whether the missing heading is farther down the page.
    const missing = shown.flatMap(({ part, text }) => {
      if (text === undefined || (!here && !limited && !was.marks.some((m) => m.part === part))) return [];
      if (visible(was.marks, part) && visible(now.marks, part)) return [];
      return [text ? `“${text.length > 80 ? text.slice(0, 80) + "…" : text}”` : "deleted words"];
    });
    if (limited || missing.length || (!changes.length && !seen)) {
      const why = limited ? SCAN_LIMIT + " Check the rest in your app." : "It isn’t on screen when this opens, so look at it yourself.";
      return { state: "unchecked", words: why + (missing.length ? " Studio couldn’t compare " + missing.join(", ") + "." : "") };
    }
    const more = loose ? " This screen keeps moving, so positions weren’t compared." : "";
    const repeated = here && !loose ? repeatedEdits(shown, was, now) : undefined;
    return { state: changes.length ? "changes" : "same", words: sentence(changes) + more, repeated };
  } catch (error) {
    return { state: "unchecked", words: (error as Error).message };
  }
}

/** What still loses after it was written as important is for a person or an agent to look at. */
export const unresolvedFrom = (doc: EditorDoc, lost: Checked["lost"]): Unresolved[] =>
  lost.map(({ part, property }) => ({ part, name: doc.parts[part].name, field: property, why: "Another rule in the code wins over this one." }));
