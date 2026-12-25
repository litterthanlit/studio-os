/** The real extraction hook and notice over a small item list, driven from scripts/ai-failure-proof.ts. */
import React, { useLayoutEffect, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useReferenceExtractor } from "../../app/canvas-v1/hooks/useReferenceExtractor";
import { ReferenceAnalysisNotice } from "../../app/canvas-v1/components/ReferenceAnalysisNotice";
import type { CanvasAction } from "../../lib/canvas/canvas-reducer";
import type { CanvasItem, ReferenceItem } from "../../lib/canvas/unified-canvas-state";

let items: CanvasItem[] = [];
let setItems: (next: CanvasItem[]) => void = () => {};
let root: Root | null = null;
let onDrawn: (() => void) | null = null;

function reference(id: string, imageUrl: string, extracted?: ReferenceItem["extracted"]): ReferenceItem {
  return { kind: "reference", id, imageUrl, contentHash: id, extracted, x: 0, y: 0, width: 100, height: 100, locked: false, zIndex: 1 };
}

function Canvas({ initial }: { initial: CanvasItem[] }) {
  const [state, dispatch] = useReducer(
    (current: CanvasItem[], action: CanvasAction | { type: "SET"; items: CanvasItem[] }) => {
      if (action.type === "SET") return action.items;
      if (action.type !== "UPDATE_ITEM") return current;
      return current.map((item) => item.id === action.itemId ? { ...item, ...action.changes } as CanvasItem : item);
    },
    initial,
  );
  useLayoutEffect(() => {
    items = state;
    setItems = (next) => dispatch({ type: "SET", items: next });
  }, [state]);
  const { isAnalyzing, failure, retry } = useReferenceExtractor(state, dispatch);
  useLayoutEffect(() => {
    const run = onDrawn;
    onDrawn = null;
    run?.();
  });
  return (
    <>
      <ReferenceAnalysisNotice message={failure} onRetry={retry} />
      {state.map((item) => item.kind === "reference" && isAnalyzing(item) && <i key={item.id} data-busy={item.id} />)}
    </>
  );
}

/** A new visit: a fresh mount over what was saved. */
export function open(imageUrl: string, ids: string[], saved?: CanvasItem[]) {
  root?.unmount();
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  root.render(<Canvas initial={saved ?? ids.map((id) => reference(id, imageUrl))} />);
}

export function add(id: string, imageUrl: string) {
  setItems([...items, reference(id, imageUrl)]);
}

export function legacy(imageUrl: string): CanvasItem[] {
  return [reference("legacy", imageUrl, { colors: [], fonts: [], tags: [] })];
}

/**
 * b's answer lands once a's failure is on the page, and before the effect that sends requests has run for it.
 * Returns every image that was sent, in order.
 */
export async function answersCloseTogether(imageUrl: string, answered: boolean) {
  const real = window.fetch;
  const asked: string[] = [];
  const answer: Record<string, (ok: boolean) => void> = {};
  window.fetch = (_url, init) => new Promise((resolve) => {
    const id: string = JSON.parse(init!.body as string).referenceId;
    asked.push(id);
    answer[id] = (ok) => resolve({ ok, status: ok ? 200 : 502, headers: new Headers(), json: async () => ok ? { tags: ["poster"] } : { code: "AI_UNREADABLE" } } as unknown as Response);
  });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  open(imageUrl, ["a", "b"]);
  while (asked.length < 2) await wait(10);
  onDrawn = () => answer.b(answered);
  answer.a(false);
  await wait(500);
  open(imageUrl, []);
  window.fetch = real;
  return asked;
}

/** Every request, by image. */
export const sentAt: Array<{ id: string; at: number }> = [];

const messages: string[] = [];

/** Record every line shown from now on. */
export function watch() {
  messages.length = 0;
  new MutationObserver(() => {
    const text = document.querySelector("[role=status] span")?.textContent;
    if (text && messages.at(-1) !== text) messages.push(text);
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
}

export const shown = () => messages;

export function snapshot() {
  return {
    saved: items,
    analyzed: items.filter((item) => item.kind === "reference" && item.extracted).map((item) => item.id),
    busy: document.querySelectorAll("[data-busy]").length,
    message: document.querySelector("[role=status] span")?.textContent ?? null,
    regions: document.querySelectorAll("[role=status]").length,
  };
}
