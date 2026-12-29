import type { Take } from "../types";

export type Tried = { id: number; take: Take };
export type State = { tries: Tried[]; at: number };
export type History = { now: State; past: State[]; future: State[] };

export const begin = (): History => ({ now: { tries: [{ id: 1, take: {} }], at: 0 }, past: [], future: [] });

export const current = (h: History) => h.now.tries[h.now.at].take;

/** `mark` starts a step that undo returns to. A drag marks once and then plays. */
export const mark = (h: History): History => ({ now: h.now, past: [...h.past.slice(-199), h.now], future: [] });

export const play = (h: History, take: Take): History => ({ ...h, now: { ...h.now, tries: h.now.tries.map((t, i) => (i === h.now.at ? { ...t, take } : t)) } });

export function duplicate(h: History): History {
  const id = Math.max(...h.now.tries.map((t) => t.id)) + 1;
  const tries = [...h.now.tries.slice(0, h.now.at + 1), { id, take: { ...current(h) } }, ...h.now.tries.slice(h.now.at + 1)];
  return { ...mark(h), now: { tries, at: h.now.at + 1 } };
}

export const go = (h: History, at: number): History => (at === h.now.at || !h.now.tries[at] ? h : { ...mark(h), now: { ...h.now, at } });

export function remove(h: History, at: number): History {
  if (h.now.tries.length < 2) return h;
  const tries = h.now.tries.filter((_, i) => i !== at);
  return { ...mark(h), now: { tries, at: Math.min(at < h.now.at ? h.now.at - 1 : h.now.at, tries.length - 1) } };
}

export function undo(h: History): History {
  const last = h.past.at(-1);
  return last ? { now: last, past: h.past.slice(0, -1), future: [h.now, ...h.future] } : h;
}

export function redo(h: History): History {
  const [next, ...future] = h.future;
  return next ? { now: next, past: [...h.past, h.now], future } : h;
}

/** A step that changed nothing is not a step. */
export const settle = (h: History): History => (h.past.length && JSON.stringify(h.past.at(-1)) === JSON.stringify(h.now) ? { ...h, past: h.past.slice(0, -1) } : h);
