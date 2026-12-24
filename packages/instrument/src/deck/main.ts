import { BEYOND, cellsOf, roomy, valuesAt, type Known } from "../control";
import type { Change } from "../protocol";
import type { Maps } from "../sheet";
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
  maps?: Maps;
  /** Where Keep goes. Without it the change is handed over as text. */
  keep?: string;
};

const deck = (globalThis as unknown as { __deck: Deck }).__deck;
const slots = new Map(deck.cells.map((c) => [c.id, c.slot]));
/** Words whose numbers are all still in the code. The builder can take one out between two visits. */
const playable = deck.sheet.controls.filter((c) => c.parts.flatMap(cellsOf).every((id) => slots.has(id)));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...inside: (Node | string)[]) => {
  const { class: name, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (name) node.className = name;
  node.append(...inside);
  return node;
};

type Values = Record<string, number | string>;
/**
 * `middle` is what the words are measured from: the code as it was before anything was kept. `code` is what it says
 * now, and `kept` is the version that made it say so.
 */
type Shelf = { state: State; middle: Values; code: Values; kept: Take };

// A happy accident must survive a reload, a kept change and an edit to the code.
const shelf = `studio-instrument ${deck.sheet.title} ${JSON.stringify(deck.sheet.controls)}`;
const says: Values = Object.fromEntries(deck.cells.map((c) => [c.id, c.value]));
function onShelf(): Shelf | undefined {
  try {
    const it = JSON.parse(localStorage.getItem(shelf) ?? "null") as Shelf | null;
    if (it?.state.tries.length && it.state.tries[it.state.at] && it.middle && it.code && it.kept) return it;
  } catch {
    // Storage can be off, or the frame can have none. Versions then last as long as the page.
  }
}
const stored = onShelf();
const cells = new Map<string, Known>(deck.cells.map((c) => [c.id, { ...c, value: stored?.middle[c.id] ?? c.value }]));
const code = new Map(Object.entries({ ...says, ...stored?.code }));
let kept: Take = stored?.kept ?? {};
let history: History = { ...begin(), now: stored?.state ?? begin().now };
/** What is on screen now. It differs from the current take while gliding, comparing or wandering. */
let shown: Take = current(history);

// One window at a time plays an app. Two would write over each other's versions.
let aside = false;
const me = String(Math.random());
function save() {
  if (aside) return;
  try {
    localStorage.setItem(shelf, JSON.stringify({ state: history.now, middle: Object.fromEntries([...cells].map(([id, c]) => [id, c.value])), code: Object.fromEntries(code), kept } satisfies Shelf));
    localStorage.setItem(`${shelf} open`, me);
  } catch {
    // As above.
  }
}
addEventListener("storage", (event) => {
  if (event.key !== `${shelf} open` || event.newValue === me || aside) return;
  drop?.();
  drift(false);
  aside = rail.inert = true;
  clearTimeout(hush);
  note.hidden = false;
  note.replaceChildren(el("p", { textContent: "You’re playing this in another window now. Reload to play here again." }));
});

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
const all: Word[] = playable.map((control) => {
  const dot = el("i");
  const node = el("div", { class: "word", tabIndex: 0, title: control.hint ?? "" }, el("span", { textContent: control.label }), el("b", {}, dot));
  node.setAttribute("role", "slider");
  node.setAttribute("aria-label", control.label);
  node.setAttribute("aria-valuemin", String(-BEYOND * 100));
  node.setAttribute("aria-valuemax", String(BEYOND * 100));
  words.append(node);
  return { control: roomy(control, cells, deck.sheet.limits), node, dot };
});

/* The app's page */

let ready = false;
const page = link(frame, deck.key, {
  ready({ code: now }) {
    ready = true;
    const ids = new Map([...slots].map(([id, slot]) => [slot, id]));
    meet(now.flatMap(([slot, value]) => (ids.has(slot) ? [[ids.get(slot)!, value] as const] : [])));
    show(shown, performance.timeOrigin + performance.now(), true);
    setTimeout(() => void photograph(), 1200);
  },
  key: ({ key, meta, shift }) => onKey(key, meta, shift),
  pointer: onPointer,
  problem: ({ message }) => console.warn(`The app said: ${message}`),
});

/** The builder's own edit wins. The words it touched start again from it, and every other word stays where it is. */
function meet(now: (readonly [string, number | string])[]) {
  const edited = new Set(now.flatMap(([id, value]) => (code.get(id) === value ? [] : [id])));
  if (edited.size === 0) return;
  drop?.();
  for (const [id, value] of now) code.set(id, value);
  const next: Take = { ...current(history) };
  const still: Take = { ...kept };
  for (const [i, word] of all.entries()) {
    const own = word.control.parts.flatMap(cellsOf);
    if (!own.some((id) => edited.has(id))) continue;
    for (const id of own) if (code.has(id) && cells.has(id)) cells.set(id, { ...cells.get(id)!, value: code.get(id)! });
    word.control = roomy(playable[i], cells, deck.sheet.limits);
    delete next[word.control.id];
    delete still[word.control.id];
  }
  kept = still;
  history = settle(play(mark(history), next));
  shown = current(history);
  drawTries();
  drawEnds();
}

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
const stop = () => (cancelAnimationFrame(gliding), (gliding = 0));
function glide(to: Take, ms = 320) {
  stop();
  const from = { ...shown };
  if (calm.matches || ms === 0) return show(to, now());
  const start = performance.now();
  const step = (time: number) => {
    const x = Math.min(1, Math.max(0, (time - start) / ms));
    const ease = 1 - (1 - x) ** 3;
    show(x === 1 ? to : Object.fromEntries(all.map(({ control: { id } }) => [id, (from[id] ?? 0) + ((to[id] ?? 0) - (from[id] ?? 0)) * ease])), now());
    gliding = x < 1 ? requestAnimationFrame(step) : 0;
  };
  gliding = requestAnimationFrame(step);
}

function change(next: History, ms?: number) {
  history = settle(next);
  glide(current(history), ms);
  drawTries();
  drawEnds();
}

/** Someone does something else. What drifts is caught in the version it belongs to, before anything moves on. */
function act(next: () => History, ms?: number) {
  drift(false);
  change(next(), ms);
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

/** Ends what the hand holds and puts back what was there before. */
let drop: (() => void) | undefined;

for (const word of all) {
  const { node, control } = word;
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    node.focus({ preventScroll: true });
    node.setPointerCapture(event.pointerId);
    drift(false);
    stop();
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
      held = drop = undefined;
      if (e.type === "pointercancel") history = before;
      change(history, 0);
      void photograph();
    };
    drop = () => end(new PointerEvent("pointercancel"));
    for (const type of MOVES) node.addEventListener(type, move as EventListener);
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
  });
  node.addEventListener("dblclick", () => reset(control.id));
  node.addEventListener("keydown", (event) => {
    if (event.key.startsWith("Arrow") || ["Home", "End", "Delete", "Backspace"].includes(event.key)) drift(false);
    const t = current(history)[control.id] ?? 0;
    const by = event.shiftKey ? 0.2 : 0.05;
    const to = { ArrowRight: t + by, ArrowUp: t + by, ArrowLeft: t - by, ArrowDown: t - by, Home: -1, End: 1, Delete: 0, Backspace: 0 }[event.key];
    if (to === undefined || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const next = Math.round(Math.max(-BEYOND, Math.min(BEYOND, to)) * 1000) / 1000;
    stop();
    history = settle(play(event.repeat ? history : mark(history), { ...current(history), [control.id]: next }));
    show(current(history), stamp(event));
    drawEnds();
  });
}

const reset = (id: string) => act(() => play(mark(history), { ...current(history), [id]: 0 }));

/* Holding Alt over the artwork plays the two words that matter most there */

let hand: { x: number; y: number; words: [Word, Word]; raw: [number, number] } | undefined;
function onPointer({ x, y, alt, down }: { x: number; y: number; alt: boolean; down: boolean }) {
  spot = { x, y };
  if (!alt && !down) near();
  if (!alt || down || all.length < 2) return letGo();
  if (!hand) {
    drift(false);
    const [first, second] = ranked();
    stop();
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

let spot: { x: number; y: number } | undefined;
const maps = new Map(Object.entries(deck.maps ?? {}));
const ranked = () => {
  const strength = (word: Word) => strengthAt(maps.get(word.control.id));
  return [...all].sort((a, b) => strength(b) - strength(a));
};

function strengthAt(it?: Maps[string]) {
  if (!it || !spot) return 0;
  const height = it.map.length / it.width;
  const [cx, cy] = [Math.floor(spot.x * it.width), Math.floor(spot.y * height)];
  let most = 0;
  for (let y = Math.max(0, cy - 2); y <= cy + 2; y += 1) for (let x = Math.max(0, cx - 2); x <= Math.min(it.width - 1, cx + 2); x += 1) most = Math.max(most, Number(it.map[y * it.width + x] ?? 0) / 9);
  return most;
}

function near() {
  if (maps.size === 0) return;
  const strengths = all.map((w) => strengthAt(maps.get(w.control.id)));
  const most = Math.max(...strengths, 0.12);
  all.forEach((w, i) => w.node.style.setProperty("--near", maps.has(w.control.id) ? String(0.55 + 0.45 * Math.min(1, strengths[i] / most)) : "1"));
}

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
  stop();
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
    if (id !== 0 && moves(kept) && alike(kept, take)) node.classList.add("kept");
    const canvas = pictures.get(id);
    if (canvas) node.append(canvas);
    let timer = 0;
    let peeking = false;
    // Holding shows it for as long as it is held. That is the comparison.
    node.addEventListener("pointerdown", (event) => {
      node.setPointerCapture(event.pointerId);
      timer = window.setTimeout(() => drifting || ((peeking = true), glide(take, 120)), pick ? 220 : 0);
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
    const { id: from } = history.now.tries[history.now.at];
    act(() => duplicate(history), 0);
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
      const node = button(t.id, `Version ${i + 1}`, i === at, t.take, () => act(() => go(history, i)));
      node.addEventListener("keydown", (event) => (event.key === "Delete" || event.key === "Backspace") && act(() => remove(history, i)));
      return node;
    }),
    more,
  );
  if (focused >= 0) (tries.children[Math.min(focused, tries.children.length - 1)] as HTMLElement).focus();
}
const original0: Take = {};
const moves = (take: Take) => Object.values(take).some((t) => t !== 0);
const alike = (a: Take, b: Take) => all.every(({ control: { id } }) => (a[id] ?? 0) === (b[id] ?? 0));

function drawEnds() {
  save();
  back.disabled = history.past.length === 0;
  const same = alike(kept, current(history));
  keep.disabled = same;
  keep.textContent = same && moves(kept) ? "Kept" : "Keep";
}

/* Keeping */

keep.addEventListener("click", async () => {
  drift(false);
  const take = current(history);
  const values = Object.fromEntries(all.flatMap(({ control }) => [...valuesAt(control, take[control.id] ?? 0, cells, deck.sheet.limits)]));
  const version = { values, from: Object.fromEntries(Object.keys(values).map((id) => [id, code.get(id)!])) };
  if (!deck.keep) {
    parent.postMessage({ studio: "keep", take, ...version }, "*");
    dispatchEvent(new CustomEvent("studio-keep", { detail: { take, ...version } }));
    return;
  }
  keep.disabled = true;
  const answer = await fetch(deck.keep, { method: "POST", headers: { "content-type": "application/json", "x-studio-key": deck.key }, body: JSON.stringify(version) })
    .then((r) => r.json() as Promise<Kept>)
    .catch((): Kept => ({ ok: false, why: "Studio is not running any more. Your version is still here." }));
  if (answer.ok) {
    kept = take;
    for (const [id, value] of Object.entries(values)) code.set(id, value);
    page.kept(Object.entries(values).map(([id, value]) => [slots.get(id)!, value]));
  }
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
note.addEventListener("pointerleave", () => aside || (hush = window.setTimeout(() => (note.hidden = true), 1500)));

/* Keys */

// The ring shows where the keyboard is. A hand on the mouse already knows.
addEventListener("pointerdown", () => rail.classList.add("hand"), { capture: true });
addEventListener("keydown", () => rail.classList.remove("hand"), { capture: true });

back.addEventListener("click", () => act(() => undo(history)));
function onKey(key: string, meta: boolean, shift: boolean) {
  if (key === "AltUp") letGo();
  if (!meta || key.toLowerCase() !== "z") return;
  // With something in the hand, one step back is the moment before it was taken.
  if (drop) return drop();
  letGo();
  act(() => (shift ? redo(history) : undo(history)));
}
addEventListener("keydown", (event) => {
  const meta = event.metaKey || event.ctrlKey;
  if (meta && event.key.toLowerCase() === "z") event.preventDefault(), onKey(event.key, true, event.shiftKey);
  else if (event.key === "Escape") note.hidden = !aside;
});
addEventListener("blur", () => drifting && drift(false));

meet(Object.entries(says));
drawTries();
drawEnds();
show(shown, now());
if (all.length < deck.sheet.controls.length) {
  const gone = deck.sheet.controls.filter((c) => !playable.includes(c)).map((c) => c.label);
  note.hidden = false;
  note.replaceChildren(el("p", { textContent: `${gone.join(", ")} can’t be played now. The code ${gone.length === 1 ? "it moves" : "they move"} is gone.` }));
  hush = window.setTimeout(() => (note.hidden = true), 12000);
}
// Read by the tests and the measuring script.
Object.assign(globalThis, { studioDeck: { readings: page.readings, take: () => ({ ...shown }), history: () => history, maps } });
