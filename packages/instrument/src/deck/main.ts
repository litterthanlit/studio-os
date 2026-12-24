import { BEYOND, valuesAt } from "../control";
import type { Change } from "../protocol";
import type { Cell, Control, Sheet, Take } from "../types";
import { link } from "./link";
import { begin, current, duplicate, go, mark, play, redo, remove, settle, undo, type History, type State } from "./state";

export type Kept = { ok: true; lines: { file: string; line: number; was: string; now: string }[] } | { ok: false; why: string };
export type Deck = {
  key: string;
  /** Where the app runs. It may be another origin, and the frame may be sandboxed. */
  app: string;
  sandbox?: string;
  sheet: Sheet;
  cells: Cell[];
  /** Where Keep goes. Without it the change is handed over as text. */
  keep?: string;
};

const deck = (globalThis as unknown as { __deck: Deck }).__deck;
const cells = new Map(deck.cells.map((c) => [c.id, c]));
const slots = new Map(deck.cells.map((c) => [c.id, c.slot]));
const controls = new Map(deck.sheet.controls.map((c) => [c.id, c]));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...inside: (Node | string)[]) => {
  const { class: name, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (name) node.className = name;
  node.append(...inside);
  return node;
};

// A happy accident must survive a reload. New numbers in the code are a new start, because the middle has moved.
const shelf = `studio-instrument ${deck.sheet.title} ${JSON.stringify(deck.sheet.controls)} ${deck.cells.map((c) => c.text).join()}`;
function saved(): State | undefined {
  try {
    const state = JSON.parse(localStorage.getItem(shelf) ?? "null") as State | null;
    if (state?.tries.length && state.tries[state.at]) return state;
  } catch {
    // Storage can be off, or the frame can have none. Versions then last as long as the page.
  }
}
function save() {
  try {
    localStorage.setItem(shelf, JSON.stringify(history.now));
  } catch {
    // As above.
  }
}

let history: History = { ...begin(), now: saved() ?? begin().now };
/** What is on screen now. It differs from the current take while gliding, comparing or wandering. */
let shown: Take = current(history);
let kept = "";

/* The parts */

const frame = el("iframe", { title: deck.sheet.title, src: deck.app, allow: "autoplay; fullscreen" });
if (deck.sandbox !== undefined) frame.setAttribute("sandbox", deck.sandbox);
const tries = el("div", { class: "tries" });
tries.setAttribute("role", "group");
tries.setAttribute("aria-label", "Versions");
const words = el("div", { class: "words" });
const wander = el("button", { type: "button", class: "text", textContent: "Wander", title: "Hold to let everything drift. Let go to catch it." });
const back = el("button", { type: "button", class: "icon", title: "Undo" });
back.setAttribute("aria-label", "Undo");
back.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 3 2.5 6l3 3"/><path d="M3 6h6a4 4 0 0 1 0 8H6.5"/></svg>';
const keep = el("button", { type: "button", class: "ink", textContent: "Keep" });
const note = el("div", { class: "note", hidden: true });
note.setAttribute("role", "status");
const rail = el("div", { class: "rail" }, tries, words, el("div", { class: "ends" }, wander, back, keep));
document.body.append(frame, note, rail);

type Word = { control: Control; node: HTMLElement; dot: HTMLElement };
const all: Word[] = deck.sheet.controls.map((control) => {
  const dot = el("i");
  const node = el("div", { class: "word", tabIndex: 0, title: control.hint ?? "" }, el("span", { textContent: control.label }), el("b", {}, dot));
  node.setAttribute("role", "slider");
  node.setAttribute("aria-label", control.label);
  node.setAttribute("aria-valuemin", String(-BEYOND * 100));
  node.setAttribute("aria-valuemax", String(BEYOND * 100));
  words.append(node);
  return { control, node, dot };
});

/* The app's page */

let ready = false;
const page = link(frame, deck.key, {
  ready() {
    ready = true;
    show(shown, performance.timeOrigin + performance.now(), true);
    setTimeout(() => void photograph(), 1200);
  },
  key: ({ key, meta, shift }) => onKey(key, meta, shift),
  pointer: onPointer,
  problem: ({ message }) => console.warn(`The app said: ${message}`),
});

const sentValues = new Map<string, number | string>();
function show(take: Take, at: number, everything = false) {
  shown = take;
  const changes: Change[] = [];
  for (const { control } of all)
    for (const [id, value] of valuesAt(control, take[control.id] ?? 0, cells, deck.sheet.limits)) {
      if (!everything && sentValues.get(id) === value) continue;
      sentValues.set(id, value);
      changes.push([slots.get(id)!, value]);
    }
  if (changes.length && ready) page.set(changes, at);
  for (const word of all) {
    const t = take[word.control.id] ?? 0;
    word.dot.style.transform = `translateX(${(Math.max(-BEYOND, Math.min(BEYOND, t)) / BEYOND) * 50}cqw)`;
    word.node.classList.toggle("moved", t !== 0);
    word.node.setAttribute("aria-valuenow", String(Math.round(t * 100)));
    word.node.setAttribute("aria-valuetext", t === 0 ? "As written" : `${t > 0 ? "+" : ""}${Math.round(t * 100)}`);
  }
  if (line.classList.contains("on") && held) line.style.setProperty("--t", String(take[held.control.id] ?? 0));
}

const now = () => performance.timeOrigin + performance.now();
const stamp = (event: Event) => performance.timeOrigin + event.timeStamp;

/* Moving between versions */

let gliding = 0;
function glide(to: Take, ms = 320) {
  cancelAnimationFrame(gliding);
  const from = { ...shown };
  if (calm.matches || ms === 0) return show(to, now());
  const start = performance.now();
  const step = (time: number) => {
    const x = Math.min(1, Math.max(0, (time - start) / ms));
    const ease = 1 - (1 - x) ** 3;
    show(x === 1 ? to : Object.fromEntries([...controls.keys()].map((id) => [id, (from[id] ?? 0) + ((to[id] ?? 0) - (from[id] ?? 0)) * ease])), now());
    if (x < 1) gliding = requestAnimationFrame(step);
  };
  gliding = requestAnimationFrame(step);
}

function change(next: History, ms?: number) {
  history = settle(next);
  glide(current(history), ms);
  drawTries();
  drawEnds();
}

/* Playing a word */

const line = el("div", { class: "line" }, el("i"));
line.setAttribute("aria-hidden", "true");
rail.append(line);
let held: Word | undefined;
const unit = () => Math.max(150, innerWidth * 0.3);

// Past its end a control gives way more and more slowly, so the hand feels where the ordinary range stops.
const push = (raw: number) => (Math.abs(raw) <= 1 ? raw : Math.sign(raw) * Math.min(BEYOND, 1 + (Math.abs(raw) - 1) * 0.55));
const pull = (t: number) => (Math.abs(t) <= 1 ? t : Math.sign(t) * (1 + (Math.abs(t) - 1) / 0.55));
// The middle is the code as written. A small detent makes it easy to find again.
const catchZero = (t: number) => (Math.abs(t) < 0.02 ? 0 : t);

// The browser holds `pointermove` back until it starts a frame, and by then the app's page can only make the next one.
// The raw event comes at once.
const MOVES = ["pointerrawupdate", "pointermove"];

for (const word of all) {
  const { node, control } = word;
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    cancelAnimationFrame(gliding);
    let x = event.clientX;
    let raw = pull(shown[control.id] ?? 0);
    let moved = false;
    const before = history;
    const at = event.clientX;
    const move = (e: PointerEvent) => {
      if (e.clientX === x) return;
      if (!moved && Math.abs(e.clientX - at) < 3) return;
      if (!moved) {
        moved = true;
        held = word;
        history = mark(history);
        rail.classList.add("playing");
        line.classList.add("on");
      }
      raw += ((e.clientX - x) / unit()) * (e.shiftKey ? 0.2 : 1);
      raw = Math.max(-pull(BEYOND), Math.min(pull(BEYOND), raw));
      x = e.clientX;
      const t = catchZero(push(raw));
      line.style.setProperty("--x", `${e.clientX}px`);
      line.style.setProperty("--zero", `${e.clientX - raw * unit()}px`);
      history = play(history, { ...current(history), [control.id]: t });
      show(current(history), stamp(e));
    };
    const end = (e: PointerEvent) => {
      for (const type of MOVES) node.removeEventListener(type, move as EventListener);
      node.removeEventListener("pointerup", end);
      node.removeEventListener("pointercancel", end);
      rail.classList.remove("playing");
      line.classList.remove("on");
      held = undefined;
      if (e.type === "pointercancel") history = before;
      change(history, 0);
      void photograph();
    };
    for (const type of MOVES) node.addEventListener(type, move as EventListener);
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
  });
  node.addEventListener("dblclick", () => reset(control.id));
  node.addEventListener("keydown", (event) => {
    const t = current(history)[control.id] ?? 0;
    const by = event.shiftKey ? 0.2 : 0.05;
    const to = { ArrowRight: t + by, ArrowUp: t + by, ArrowLeft: t - by, ArrowDown: t - by, Home: -1, End: 1, Delete: 0, Backspace: 0 }[event.key];
    if (to === undefined || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const next = Math.round(Math.max(-BEYOND, Math.min(BEYOND, to)) * 1000) / 1000;
    history = settle(play(event.repeat ? history : mark(history), { ...current(history), [control.id]: next }));
    show(current(history), stamp(event));
    drawEnds();
  });
}

const reset = (id: string) => change(play(mark(history), { ...current(history), [id]: 0 }));

/* Holding Alt over the artwork plays the two words that matter most there */

let hand: { x: number; y: number; words: [Word, Word]; raw: [number, number] } | undefined;
function onPointer({ x, y, alt, down }: { x: number; y: number; alt: boolean; down: boolean }) {
  spot = { x, y, at: performance.now() };
  if (!alt || down || all.length < 2) return letGo();
  if (!hand) {
    const [first, second] = ranked();
    cancelAnimationFrame(gliding);
    hand = { x, y, words: [first, second], raw: [pull(shown[first.control.id] ?? 0), pull(shown[second.control.id] ?? 0)] };
    history = mark(history);
    page.hand(true);
    rail.classList.add("playing");
    for (const word of hand.words) word.node.classList.add("held");
    return;
  }
  const limit = pull(BEYOND);
  hand.raw = [Math.max(-limit, Math.min(limit, hand.raw[0] + (x - hand.x) * 3)), Math.max(-limit, Math.min(limit, hand.raw[1] - (y - hand.y) * 3))];
  [hand.x, hand.y] = [x, y];
  history = play(history, { ...current(history), [hand.words[0].control.id]: catchZero(push(hand.raw[0])), [hand.words[1].control.id]: catchZero(push(hand.raw[1])) });
  show(current(history), now());
}

function letGo() {
  if (!hand) return;
  for (const word of hand.words) word.node.classList.remove("held");
  hand = undefined;
  page.hand(false);
  rail.classList.remove("playing");
  change(history, 0);
  void photograph();
}

/* What matters where the pointer is */

let spot: { x: number; y: number; at: number } | undefined;
let looking = true;
const maps = new Map<string, { map: number[]; width: number }>();
const ranked = () => {
  const strength = (word: Word) => strengthAt(maps.get(word.control.id));
  return [...all].sort((a, b) => strength(b) - strength(a));
};

function strengthAt(it?: { map: number[]; width: number }) {
  if (!it || !spot) return 0;
  const height = it.map.length / it.width;
  const [cx, cy] = [Math.floor(spot.x * it.width), Math.floor(spot.y * height)];
  let most = 0;
  for (let y = cy - 2; y <= cy + 2; y += 1) for (let x = cx - 2; x <= cx + 2; x += 1) most = Math.max(most, it.map[y * it.width + x] ?? 0);
  return most;
}

let turn = 0;
setInterval(async () => {
  if (!looking || !ready || document.hidden || held || hand || drifting || !spot || performance.now() - spot.at > 6000 || performance.now() - spot.at < 250) return;
  const word = all[(turn += 1) % all.length];
  const t = shown[word.control.id] ?? 0;
  const group = [...valuesAt(word.control, t > 0.4 ? t - 0.6 : t + 0.6, cells, deck.sheet.limits)].map(([id, value]) => [slots.get(id)!, value] as Change);
  const seen = await page.probe(group);
  if (!seen) return;
  // Drawing a few extra times has to fit in the time a frame has to spare.
  if (seen.ms > 14 || !seen.map) return void (looking = false);
  maps.set(word.control.id, { map: seen.map, width: seen.width });
  const strengths = all.map((w) => strengthAt(maps.get(w.control.id)));
  const most = Math.max(...strengths, 0.02);
  all.forEach((w, i) => w.node.style.setProperty("--near", maps.has(w.control.id) ? String(0.55 + 0.45 * Math.min(1, strengths[i] / most)) : "1"));
}, 140);

/* Wandering */

let drifting = 0;
function drift(on: boolean) {
  if (on === Boolean(drifting)) return;
  wander.classList.toggle("on", on);
  wander.setAttribute("aria-pressed", String(on));
  if (!on) {
    cancelAnimationFrame(drifting);
    drifting = 0;
    history = play(history, shown);
    change(history, 0);
    return void photograph();
  }
  cancelAnimationFrame(gliding);
  history = mark(history);
  const from = { ...shown };
  const start = performance.now();
  const ways = all.map(({ control }) => ({ id: control.id, a: 0.11 + Math.random() * 0.2, b: 0.31 + Math.random() * 0.25, side: Math.random() < 0.5 ? -1 : 1 }));
  const step = (time: number) => {
    const s = Math.max(0, time - start) / 1000;
    // It leaves slowly and goes farther the longer it is held.
    const far = 1.25 * (1 - Math.exp(-s / 5));
    show(Object.fromEntries(ways.map((w) => [w.id, clampTake((from[w.id] ?? 0) * Math.exp(-s / 9) + far * w.side * (0.75 * Math.sin(s * w.a * 6.283) + 0.35 * Math.sin(s * w.b * 6.283)))])), now());
    drifting = requestAnimationFrame(step);
  };
  drifting = requestAnimationFrame(step);
}
const clampTake = (t: number) => Math.round(Math.max(-1.3, Math.min(1.3, t)) * 1000) / 1000;
wander.addEventListener("pointerdown", (event) => {
  wander.setPointerCapture(event.pointerId);
  drift(true);
});
for (const type of ["pointerup", "pointercancel"]) wander.addEventListener(type, () => drift(false));
// A keyboard or a screen reader presses once to leave and once to catch.
wander.addEventListener("click", (event) => event.detail === 0 && drift(!drifting));

/* Versions */

const pictures = new Map<number, HTMLCanvasElement>();
const thumb = 88;
let wantsPicture = 0;
async function photograph() {
  const at = (wantsPicture += 1);
  const { id } = history.now.tries[history.now.at];
  const answer = await page.picture(thumb);
  if (!answer?.picture) return;
  if (at === wantsPicture && !gliding && id === history.now.tries[history.now.at].id) put(id, answer.picture);
  if (!pictures.has(0) && Object.values(shown).every((t) => t === 0)) put(0, answer.picture);
  drawTries();
}
function put(id: number, picture: ImageBitmap) {
  const canvas = pictures.get(id) ?? document.createElement("canvas");
  [canvas.width, canvas.height] = [picture.width, picture.height];
  canvas.getContext("2d")!.drawImage(picture, 0, 0);
  pictures.set(id, canvas);
}

function drawTries() {
  const { tries: list, at } = history.now;
  const button = (id: number, label: string, on: boolean, take: Take, pick?: () => void) => {
    const node = el("button", { type: "button", class: "try", title: label });
    node.setAttribute("aria-label", label);
    if (pick) node.setAttribute("aria-pressed", String(on));
    if (kept && kept === JSON.stringify(take) && id !== 0) node.classList.add("kept");
    const canvas = pictures.get(id);
    if (canvas) node.append(canvas);
    let timer = 0;
    let peeking = false;
    // Holding shows it for as long as it is held. That is the comparison.
    node.addEventListener("pointerdown", (event) => {
      node.setPointerCapture(event.pointerId);
      timer = window.setTimeout(() => ((peeking = true), glide(take, 120)), pick ? 220 : 0);
    });
    const end = () => {
      clearTimeout(timer);
      if (peeking) glide(current(history), 120);
    };
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
    node.addEventListener("click", (event) => {
      if (peeking) return void (peeking = false);
      if (pick) pick();
      else if (event.detail === 0) glide(shown === take ? current(history) : take, 120);
    });
    return node;
  };
  const original = button(0, "Hold to see the original", false, original0);
  const more = el("button", { type: "button", class: "try more", title: "Duplicate this version" });
  more.setAttribute("aria-label", "Duplicate this version");
  more.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M7 2v10M2 7h10"/></svg>';
  more.addEventListener("click", () => {
    const from = history.now.tries[history.now.at].id;
    change(duplicate(history), 0);
    const picture = pictures.get(from);
    if (picture) {
      const copy = document.createElement("canvas");
      [copy.width, copy.height] = [picture.width, picture.height];
      copy.getContext("2d")!.drawImage(picture, 0, 0);
      pictures.set(history.now.tries[history.now.at].id, copy);
    }
    drawTries();
  });
  const focused = tries.contains(document.activeElement) ? [...tries.children].indexOf(document.activeElement as Element) : -1;
  tries.replaceChildren(
    original,
    ...list.map((t, i) => {
      const node = button(t.id, `Version ${i + 1}`, i === at, t.take, () => change(go(history, i)));
      node.addEventListener("keydown", (event) => (event.key === "Delete" || event.key === "Backspace") && change(remove(history, i)));
      return node;
    }),
    more,
  );
  if (focused >= 0) (tries.children[Math.min(focused, tries.children.length - 1)] as HTMLElement).focus();
}
const original0: Take = {};

function drawEnds() {
  save();
  const moved = Object.values(current(history)).some((t) => t !== 0);
  back.disabled = history.past.length === 0;
  const same = kept === JSON.stringify(current(history));
  keep.disabled = same || (!moved && !kept);
  keep.textContent = same && moved ? "Kept" : "Keep";
}

/* Keeping */

keep.addEventListener("click", async () => {
  const take = current(history);
  const values = Object.fromEntries(all.flatMap(({ control }) => [...valuesAt(control, take[control.id] ?? 0, cells, deck.sheet.limits)]));
  if (!deck.keep) {
    parent.postMessage({ studio: "keep", take, values }, "*");
    dispatchEvent(new CustomEvent("studio-keep", { detail: { take, values } }));
    return;
  }
  keep.disabled = true;
  const answer = await fetch(deck.keep, { method: "POST", headers: { "content-type": "application/json", "x-studio-key": deck.key }, body: JSON.stringify({ values }) })
    .then((r) => r.json() as Promise<Kept>)
    .catch((): Kept => ({ ok: false, why: "Studio is not running any more. Your version is still here." }));
  if (answer.ok) kept = JSON.stringify(take);
  drawEnds();
  drawTries();
  tell(answer);
});

let hush = 0;
function tell(answer: Kept) {
  clearTimeout(hush);
  note.hidden = false;
  if (answer.ok) {
    const files = new Set(answer.lines.map((l) => l.file)).size;
    note.replaceChildren(
      el("p", { textContent: answer.lines.length ? `It’s in your code now. ${answer.lines.length} ${answer.lines.length === 1 ? "number" : "numbers"} in ${files} ${files === 1 ? "file" : "files"}.` : "Your code already says this." }),
      ...(answer.lines.length ? [el("ul", {}, ...answer.lines.slice(0, 5).map((l) => el("li", {}, el("span", { textContent: `${l.file.split("/").at(-1)}:${l.line}` }), el("span", { textContent: `${l.was} → ${l.now}` }))))] : []),
      ...(answer.lines.length > 5 ? [el("p", { class: "more", textContent: `and ${answer.lines.length - 5} more` })] : []),
    );
  } else note.replaceChildren(el("p", { textContent: answer.why }));
  hush = window.setTimeout(() => (note.hidden = true), answer.ok ? 7000 : 12000);
}
note.addEventListener("pointerenter", () => clearTimeout(hush));
note.addEventListener("pointerleave", () => (hush = window.setTimeout(() => (note.hidden = true), 1500)));

/* Keys */

// The ring shows where the keyboard is. A hand on the mouse already knows.
addEventListener("pointerdown", () => rail.classList.add("hand"), { capture: true });
addEventListener("keydown", () => rail.classList.remove("hand"), { capture: true });

back.addEventListener("click", () => change(undo(history)));
function onKey(key: string, meta: boolean, shift: boolean) {
  if (key === "AltUp") letGo();
  else if (meta && key.toLowerCase() === "z") change(shift ? redo(history) : undo(history));
}
addEventListener("keydown", (event) => {
  const meta = event.metaKey || event.ctrlKey;
  if (meta && event.key.toLowerCase() === "z") event.preventDefault(), onKey(event.key, true, event.shiftKey);
  else if (event.key === "Escape") note.hidden = true;
});
addEventListener("blur", () => drifting && drift(false));

drawTries();
drawEnds();
show(shown, now());
// Read by the tests and the measuring script.
Object.assign(globalThis, { studioDeck: { readings: page.readings, take: () => ({ ...shown }), history: () => history, look: (on: boolean) => (looking = on), maps } });
