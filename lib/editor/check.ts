// Is the changed code what was on screen? Two fresh copies of the component run side by side out of sight: the code
// as it is with the edits drawn over it, and the code with the change built in. Every edited property has to agree.
import { type EditorDoc, type PartId } from "./document";
import { both, differences, sentence, without, type Difference } from "./differences";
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

/** How a page out of sight starts like the one on screen: where it gets the rest of its code, and the address its app is at. */
type Start = { later?: CodeHost["later"]; at?: string };

export async function checkChange(doc: EditorDoc, change: Change, before: string, after: string, width: number, start: Start = {}): Promise<Checked> {
  const edits = written(doc, change.unresolved);
  const shown = edits.filter((s) => Object.keys(s.css).length);
  const ask = Object.fromEntries(shown.map((s) => [s.part, Object.keys(s.css).flatMap(longhands)]));
  const worded = edits.filter((s) => s.text !== undefined).map((s) => s.part);
  const [old, was, now] = await onPages([before, after], width, async ([live, built]) => {
    // Nothing is drawn over a page that just opened. A second `show` would wait for the first, and the read would overtake it.
    const css = await live.read(ask);
    const marks = worded.length ? (await live.scan([])).marks : [];
    live.show(shown, false);
    return [{ css, marks }, await live.read(ask), await built.read(ask)] as const;
  }, start);
  const lost: Checked["lost"] = [];
  const unseen = new Set(worded.filter((part) => !visible(old.marks, part)));
  for (const [part, properties] of Object.entries(ask)) {
    if (!was[part] || !now[part]) unseen.add(part);
    else for (const property of properties) if (was[part][property] !== now[part][property]) lost.push({ part, property });
  }
  const first = Object.fromEntries([...new Set([...Object.keys(ask), ...worded])].map((part) => {
    const text = worded.includes(part) ? old.marks.find((m) => m.part === part)?.text : undefined;
    return [part, { css: old.css[part] ?? {}, ...(text ? { text } : {}) }];
  }));
  return { lost, unseen: [...unseen], before: first };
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
/** Past this a page that grows as it is seen, such as a feed, isn't followed any further. */
const TALLEST = 20_000;

/** Runs the pages out of sight for as long as it takes to ask them something. `calm` is whether none of them waits for code. */
async function onPages<T>(pages: string[], width: number, run: (lives: Live[], calm: () => boolean) => Promise<T>, { later, at }: Start, opened?: (live: Live, page: number) => void): Promise<T> {
  const closes: (() => void)[] = [];
  const waiting = new Set<number>();
  let late: ReturnType<typeof setTimeout> | undefined;
  const inTime = <It>(work: Promise<It>) => {
    clearTimeout(late);
    return Promise.race([work, new Promise<never>((_, reject) => {
      late = setTimeout(() => reject(new Error("The component took too long to draw.")), LONG);
    })]);
  };
  const open = (html: string, page: number) => new Promise<Live>((resolve) => {
    const frame = document.createElement("iframe");
    // At an opacity of 0 Chrome only lets a page of another origin draw once a second, and it arrives that much later.
    Object.assign(frame.style, { position: "fixed", left: "0", top: "0", width: `${width}px`, opacity: "0.001", pointerEvents: "none", zIndex: "-1", border: "0", transformOrigin: "0 0" });
    // An app can leave out what isn't near the screen, so the whole page is made to fit on it.
    const fit = (height: number) => Object.assign(frame.style, { height: `${height}px`, transform: `scale(${Math.min(1, innerWidth / width, innerHeight / height)})` });
    fit(900);
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const live = openFrame(frame, html, (m) => {
      if (m.type !== "size") return;
      if (m.waiting) waiting.add(page);
      else waiting.delete(page);
      if (m.height > frame.offsetHeight) fit(Math.min(m.height, TALLEST));
      if (m.height && !m.waiting) soon ??= setTimeout(() => resolve(live), FIRST);
      else soon = void clearTimeout(soon);
    }, { at, later: later && ((names) => later(html, names)) });
    closes.push(() => (clearTimeout(soon), live.close(), frame.remove()));
    opened?.(live, page);
    document.body.append(frame);
  });
  try {
    return await inTime(run(await inTime(Promise.all(pages.map(open))), () => !waiting.size));
  } finally {
    clearTimeout(late);
    for (const close of closes) close();
  }
}

/* Every place a change reaches */

const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** How long a slow screen gets to arrive, for how long at the end something has to differ to count, and after how many
 *  looks in a row that weren't the same a screen never stands still. */
const PATIENCE = 5_000, LASTING = 3_000, RESTLESS = 8;
type Looks = { was: Scan; wanted: Scan; now: Scan; /** It never stands still. */ moving: boolean; wrong: Difference[] };
/** Looks at the page with the edits over it and at the built one until they agree and `all` is there. A screen that is still
 *  arriving, or shows one thing after another, differs from itself as well. So they only disagree where they did at every look. */
async function compare([live, built]: Live[], calm: () => boolean, shown: Shown[], all: (scan: Scan) => boolean): Promise<Looks> {
  const end = performance.now() + PATIENCE;
  let last: { was: Scan; now: Scan } | undefined;
  let lasting: Difference[] | undefined;
  for (let restless = 0; ; ) {
    // What was there before the edits went on and after them didn't come in between.
    const [over, now] = await Promise.all([shown.length ? live.scan(shown) : undefined, built.scan([])]);
    const was = await live.scan([]), wanted = over ?? was;
    const own = last && [...differences(last.was.marks, was.marks), ...differences(last.now.marks, now.marks)];
    const still = !!own && !own.length && calm() && !!was.marks.length && !!now.marks.length;
    restless = still ? 0 : restless + 1;
    const moving = restless >= RESTLESS;
    // What moves by itself pushes the rest around.
    const real = (found: Difference[]) => (moving ? without(found, own ?? []) : found);
    const found = differences(wanted.marks, now.marks);
    if ((still || moving) && all(was) && !real(found).length) return { was, wanted, now, moving, wrong: [] };
    if (performance.now() > end - LASTING) lasting = lasting ? both(lasting, found) : found;
    if (performance.now() > end) return { was, wanted, now, moving, wrong: real(lasting!) };
    last = { was, now };
    await settle(80);
  }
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
export async function checkPlace({ before, after, shown = [], parts = [], here, width, recheck, ...start }: Start & {
  before: string; after: string; width: number; shown?: Shown[]; parts?: PartId[]; here?: boolean;
  /** After Write or Undo, compare the whole approved page without drawing the edits again. */
  recheck?: boolean;
}): Promise<Verdict> {
  const on = (scan: Scan) => !parts.length || scan.marks.some((m) => parts.includes(m.part) && m.box.w && m.box.h);
  try {
    // The part someone just changed was on this screen. It can take a moment to come back.
    const { was, wanted, now, moving, wrong } = await onPages([before, after], width, (lives, calm) => compare(lives, calm, shown, here ? on : () => true), start,
      // Drawn from the start, the edits decide what the app finds on the screen and draws, as the built ones do.
      (live, page) => { if (!page && shown.length) live.show(shown, false); });
    if (!was.marks.length || !now.marks.length) return { state: "unchecked", words: EMPTY };
    if (recheck && [wanted, now].some((scan) => scan.marks.some((m) => m.visible === undefined)))
      return { state: "unchecked", words: "Studio couldn’t confirm what was visible here." };
    const limited = was.more || wanted.more || now.more;
    // A partial comparison can prove a mismatch, never a match. This also applies after Write and Undo.
    if (wrong.length) return { state: "differs", words: `The built version isn’t what you saw. ${limited ? SCAN_LIMIT : sentence(wrong)}` };
    const changes = differences(was.marks, wanted.marks);
    const seen = on(was);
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
    const more = moving ? " This screen keeps moving, so positions weren’t compared." : "";
    const repeated = here && !moving ? repeatedEdits(shown, was, wanted) : undefined;
    return { state: changes.length ? "changes" : "same", words: sentence(changes, shown.map((s) => s.part)) + more, repeated };
  } catch (error) {
    return { state: "unchecked", words: (error as Error).message };
  }
}

/** What still loses after it was written as important is for a person or an agent to look at. */
export const unresolvedFrom = (doc: EditorDoc, lost: Checked["lost"]): Unresolved[] =>
  lost.map(({ part, property }) => ({ part, name: doc.parts[part].name, field: property, why: "Another rule in the code wins over this one." }));
