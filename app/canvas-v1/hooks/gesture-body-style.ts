"use client";

type BodyGestureStyle = {
  cursor?: string;
  userSelect?: string;
};

type BodyStyleEntry = {
  id: symbol;
  cursor?: string;
  userSelect?: string;
};

type BodyStyleState = {
  baseCursor: string;
  baseUserSelect: string;
  stack: BodyStyleEntry[];
};

const bodyStates = new WeakMap<HTMLElement, BodyStyleState>();

function applyBodyStyleState(body: HTMLElement, state: BodyStyleState): void {
  if (state.stack.length === 0) {
    body.style.cursor = state.baseCursor;
    body.style.userSelect = state.baseUserSelect;
    bodyStates.delete(body);
    return;
  }

  let cursor = state.baseCursor;
  let userSelect = state.baseUserSelect;
  for (const entry of state.stack) {
    if (entry.cursor !== undefined) cursor = entry.cursor;
    if (entry.userSelect !== undefined) userSelect = entry.userSelect;
  }
  body.style.cursor = cursor;
  body.style.userSelect = userSelect;
}

/**
 * Acquires temporary `document.body.style.cursor` / `userSelect` overrides for an active
 * pointer gesture. Restores prior values when the last active gesture releases, and avoids
 * clobbering another overlapping gesture's styles if released out of order.
 */
export function acquireBodyGestureStyle(style: BodyGestureStyle): () => void {
  if (typeof document === "undefined" || !document.body) {
    return () => {};
  }

  const body = document.body;
  let state = bodyStates.get(body);
  if (!state) {
    state = {
      baseCursor: body.style.cursor,
      baseUserSelect: body.style.userSelect,
      stack: [],
    };
    bodyStates.set(body, state);
  }

  const id = Symbol("gesture-body-style");
  state.stack.push({ id, cursor: style.cursor, userSelect: style.userSelect });
  applyBodyStyleState(body, state);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = bodyStates.get(body);
    if (!current) return;
    const idx = current.stack.findIndex((entry) => entry.id === id);
    if (idx === -1) return;
    current.stack.splice(idx, 1);
    applyBodyStyleState(body, current);
  };
}
