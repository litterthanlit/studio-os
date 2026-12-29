import type { Change } from "../protocol";

// The part of `discover` that runs in the app's page.

/** Wide enough to see a speck of paint. */
const LOOK = 480;

type Shop = {
  set(changes: Change[]): void;
  redraw(): void;
  look(width: number): ImageData;
  read: Set<number>;
  known(): Set<number>;
  owned(slot: number): boolean;
  calls: Map<number, () => void>;
  replays: Map<number, number>;
  problems: string[];
  made: { count: number };
  hold(on: boolean): void;
  time(): number;
};

export const shop = () => (globalThis as unknown as { workshop(): Shop }).workshop();

export function state() {
  const it = shop();
  it.redraw();
  it.read.clear();
  it.redraw();
  return { read: [...it.read], known: [...it.known()], owned: [...it.known()].filter(it.owned) };
}

const draw = () => {
  const it = shop();
  it.redraw();
  return it.look(LOOK);
};

/**
 * Redraws one moment until it stops changing. Many apps ease a value a little closer in each frame, and that has to
 * arrive before a number can be judged. Returns nothing for an app that moves by a fixed step a frame and never rests.
 */
function rest(like?: ImageData) {
  let last = like ?? draw();
  for (let i = 1; i < (like ? 40 : 121); i += 1) {
    const now = draw();
    if (like && share(like, now) <= noise) return now;
    // Neighbours look alike in a slow ease too, so what counts is where it was a while ago.
    if (like || i % 12 !== 0) continue;
    if (alike(last, now)) return now;
    last = now;
  }
}

/** Holds this moment. Says whether it can be held at all. */
export function hold() {
  shop().hold(true);
  base = rest();
  if (base) noise = share(base, draw()) + 4 / (base.data.length / 4);
  return base !== undefined;
}

export function picture(): string {
  const it = shop();
  it.hold(true);
  it.redraw();
  const { data } = it.look(LOOK);
  let bytes = "";
  for (let i = 0; i < data.length; i += 8192) bytes += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(bytes);
}

type Test = { slot: number; value: number | string; tests: (number | string)[]; limits: number[]; call?: number };
let base: ImageData | undefined;
let noise = 0;

/** Draws the same held moment before, during and after a change. */
export function tryCell({ slot, value, tests, limits, call }: Test) {
  const it = shop();
  const put = (x: number | string) => (it.set([[slot, x]]), draw());
  it.hold(true);
  base ??= rest() ?? draw();
  if (call !== undefined) it.replays.set(slot, call);
  const errors = it.problems.length;
  let effect = 0;
  for (const x of tests) if (effect === 0) effect = it.problems.length > errors ? 0 : seen(share(base, put(x)));
  const back = share(base, put(value)) <= noise || rest(base) !== undefined;
  if (it.problems.length > errors) effect = 0;
  const numbers = [value, ...tests].map(Number);
  const range: [number, number] = [Math.min(...numbers), Math.max(...numbers)];
  let cost = 0;
  if (effect > 0 && back && limits.length) {
    for (const x of limits) {
      const count = it.problems.length;
      if (flat(put(x)) || it.problems.length > count) continue;
      range[0] = Math.min(range[0], x);
      range[1] = Math.max(range[1], x);
    }
    if (share(base, put(value)) > noise) rest(base);
    if (call !== undefined) {
      const at = it.time();
      for (let i = 0; i < 5; i += 1) it.calls.get(call)?.();
      cost = (it.time() - at) / 5;
    }
  }
  if (call !== undefined) it.replays.delete(slot);
  if (!back) base = undefined;
  return { effect, back, range, cost };
}

export function recover({ slot, value }: Test) {
  const it = shop();
  it.replays.delete(slot);
  it.set([[slot, value]]);
  it.redraw();
  base = undefined;
}

const alike = (a: ImageData, b?: ImageData) => a.data.length === b?.data.length && a.data.every((x, i) => Math.abs(x - b.data[i]) < 2);
const seen = (moved: number) => (moved <= noise ? 0 : moved);

function share(a: ImageData, b: ImageData) {
  let moved = 0;
  // Black on a canvas you can see through differs only in how solid it is.
  for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) + Math.abs(a.data[i + 3] - b.data[i + 3]) > 12) moved += 1;
  return moved / (a.data.length / 4);
}

function flat(a: ImageData) {
  let [least, most] = [1020, 0];
  for (let i = 0; i < a.data.length; i += 4) {
    const sum = a.data[i] + a.data[i + 1] + a.data[i + 2] + a.data[i + 3];
    least = Math.min(least, sum);
    most = Math.max(most, sum);
  }
  return most - least < 40;
}

/**
 * Functions that can run again and leave the picture, the page and the graphics memory as they were, and the numbers
 * each one reads. One that leaves a mark may have ended the app, so `broke` names it and a fresh page does the rest.
 */
export function callsThatRepeat(slots: number[]) {
  const it = shop();
  const nodes = () => document.getElementsByTagName("*").length;
  it.hold(true);
  const good: { call: number; reads: number[] }[] = [];
  const from = draw();
  for (const slot of slots) {
    const call = it.calls.get(slot);
    if (!call) continue;
    const before = nodes();
    let count = 0;
    let reads: number[] = [];
    let works = true;
    it.read.clear();
    for (let i = 0; i < 4 && works; i += 1) {
      try {
        call();
      } catch {
        works = false;
      }
      if (i === 0) reads = [...it.read];
      if (i === 1) draw(), (count = it.made.count);
    }
    if (!works || !alike(from, draw()) || it.made.count > count || nodes() !== before) return { good, broke: slot };
    good.push({ call: slot, reads });
  }
  base = undefined;
  return { good };
}

/** Shows these values in the held moment. Says whether the app came to rest. */
export function show(changes: Change[]) {
  const it = shop();
  it.hold(true);
  it.set(changes);
  return rest() !== undefined;
}
