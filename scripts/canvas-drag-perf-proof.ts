/**
 * Proof gate — useDragDesignNode performance, batching, and lifecycle cleanup (Perf #3).
 *
 * Verifies:
 * 1. Single delegated container pointerdown listener: zero `querySelectorAll("[data-node-id]")`
 *    and zero listener teardown/re-attach across 60 tree-mutating drag frames.
 * 2. rAF coalescing + duplicate rounded-coordinate suppression (10 moves in 1 frame → 1 dispatch;
 *    unchanged rounded coords → 0 dispatches).
 * 3. Multi-node drag collapses N node moves into 1 `UPDATE_NODE_STYLE_BATCH` dispatch per frame
 *    with exact Shift-axis lock & snap offset preservation.
 * 4. Flow → Breakout drag converts to absolute, and Escape restores original flow style while
 *    dropping the no-op history entry.
 * 5. Sub-threshold clicks and no-op flicks back to start preserve Redo.
 * 6. `[data-resize-handle]` pointerdowns never hijack into node drag.
 * 7. `pointercancel`, `window` `blur`, and unmount mid-drag always clean up all `window`
 *    listeners, cancel pending rAF frames, and clear snap guides.
 *
 * Run: npm run proof:canvas-drag-perf
 */
import assert from "node:assert/strict";
import React, { act, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import {
  canvasReducer,
  canRedoState,
  canUndoState,
  createInitialReducerState,
  type CanvasAction,
  type CanvasReducerState,
} from "../lib/canvas/canvas-reducer";
import { CanvasStoreProvider } from "../lib/canvas/canvas-store";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import { findDesignNodeById, type DesignNode } from "../lib/canvas/design-node";
import { useDragDesignNode } from "../app/canvas-v1/hooks/useDragDesignNode";

function makeInitialTree(): DesignNode {
  return {
    id: "root",
    type: "frame",
    name: "Root",
    style: { display: "flex", flexDirection: "column", width: 1200, height: 800 },
    children: [
      {
        id: "abs-1",
        type: "frame",
        name: "Abs 1",
        style: { position: "absolute", x: 100, y: 100, width: 120, height: 80 },
        children: [],
      },
      {
        id: "abs-2",
        type: "frame",
        name: "Abs 2",
        style: { position: "absolute", x: 260, y: 140, width: 120, height: 80 },
        children: [],
      },
      {
        id: "abs-3",
        type: "frame",
        name: "Abs 3",
        style: { position: "absolute", x: 420, y: 180, width: 120, height: 80 },
        children: [],
      },
      {
        id: "abs-4",
        type: "frame",
        name: "Abs 4",
        style: { position: "absolute", x: 580, y: 220, width: 120, height: 80 },
        children: [],
      },
      {
        id: "flow-1",
        type: "frame",
        name: "Flow 1",
        style: { display: "flex", width: 200, height: 60 },
        children: [],
      },
      {
        id: "abs-undef",
        type: "frame",
        name: "Abs Undef",
        style: { position: "absolute", width: 100, height: 60 },
        children: [],
      },
    ],
  };
}

function makeInitialCanvas(): UnifiedCanvasState {
  const artboard: ArtboardItem = {
    id: "ab-1",
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1200,
    height: 800,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Desktop",
    pageTree: makeInitialTree(),
  };
  return {
    ...createEmptyCanvas(),
    items: [artboard],
  };
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return {};
    },
  } as DOMRect;
}

async function main() {
  const happyWindow = new Window({ url: "http://localhost:3000/canvas?project=drag-perf-proof" });
  const domKeys = [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "SVGElement",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "self",
    "navigator",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of domKeys) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  // Track window listeners and manual rAF queue
  const windowListeners = new Map<string, Set<unknown>>();
  let nextRafId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();

  type AnyListenerFn = (type: string, listener: unknown, options?: unknown) => void;
  const origWinAdd = happyWindow.addEventListener.bind(happyWindow) as unknown as AnyListenerFn;
  const origWinRemove = happyWindow.removeEventListener.bind(happyWindow) as unknown as AnyListenerFn;
  (happyWindow as unknown as { addEventListener: AnyListenerFn }).addEventListener = (
    type,
    listener,
    options,
  ) => {
    if (listener) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener);
    }
    return origWinAdd(type, listener, options);
  };
  (happyWindow as unknown as { removeEventListener: AnyListenerFn }).removeEventListener = (
    type,
    listener,
    options,
  ) => {
    if (listener) {
      windowListeners.get(type)?.delete(listener);
    }
    return origWinRemove(type, listener, options);
  };

  const manualRaf = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  const manualCancelRaf = (id: number): void => {
    rafQueue.delete(id);
  };
  Object.defineProperty(happyWindow, "requestAnimationFrame", {
    value: manualRaf,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(happyWindow, "cancelAnimationFrame", {
    value: manualCancelRaf,
    configurable: true,
    writable: true,
  });

  const flushRaf = async () => {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    await act(async () => {
      for (const [, cb] of entries) {
        cb(performance.now());
      }
    });
  };

  const activeWindowListenerCount = (types: string[]) =>
    types.reduce((sum, type) => sum + (windowListeners.get(type)?.size ?? 0), 0);

  const dragWindowEvents = ["pointermove", "pointerup", "pointercancel", "blur", "keydown"];

  try {
    for (const key of domKeys) {
      const val =
        key === "window" || key === "self"
          ? happyWindow
          : key === "IS_REACT_ACT_ENVIRONMENT"
            ? true
            : (happyWindow as unknown as Record<string, unknown>)[key];
      if (val !== undefined) {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      value: manualRaf,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      value: manualCancelRaf,
      configurable: true,
      writable: true,
    });

    const dispatchedActions: CanvasAction[] = [];
    const snapCalls: Array<{ x: number; y: number; nodeId?: string | null }> = [];
    let snapOffsetX = 0;
    let snapOffsetY = 0;

    let latestState: CanvasReducerState | null = null;
    let latestIsDragging = false;
    let latestDraggedNodeId: string | null = null;
    let dispatchExternal: React.Dispatch<CanvasAction> = () => {};
    let setSelectionExternal: (primary: string | null, ids: string[]) => void = () => {};
    let containerElRef: HTMLElement | null = null;

    let containerPointerDownAttaches = 0;
    let containerQuerySelectorAllNodeCalls = 0;

    function DragConsumer({
      reducerState,
      selection,
      setSelection,
      wrappedDispatch,
    }: {
      reducerState: CanvasReducerState;
      selection: { primary: string | null; ids: string[] };
      setSelection: React.Dispatch<React.SetStateAction<{ primary: string | null; ids: string[] }>>;
      wrappedDispatch: React.Dispatch<CanvasAction>;
    }) {
      const containerRef = useRef<HTMLDivElement | null>(null);

      // Spy on container DOM APIs before effects run.
      const setContainerNode = React.useCallback((el: HTMLDivElement | null) => {
        containerRef.current = el;
        containerElRef = el;
        if (!el || (el as unknown as { __spied?: boolean }).__spied) return;
        (el as unknown as { __spied?: boolean }).__spied = true;

        const origAdd = el.addEventListener.bind(el) as unknown as AnyListenerFn;
        (el as unknown as { addEventListener: AnyListenerFn }).addEventListener = (
          type,
          listener,
          options,
        ) => {
          if (type === "pointerdown") containerPointerDownAttaches += 1;
          return origAdd(type, listener, options);
        };

        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = ((selector: string) => {
          if (selector.includes("data-node-id")) containerQuerySelectorAllNodeCalls += 1;
          return origQsa(selector);
        }) as typeof el.querySelectorAll;
      }, []);

      const artboard = reducerState.items[0] as ArtboardItem;
      const tree = artboard.pageTree as DesignNode;

      const snapPosition = React.useCallback(
        (x: number, y: number, _w: number, _h: number, nodeId?: string | null) => {
          snapCalls.push({ x, y, nodeId });
          if (nodeId == null) return { x, y };
          return { x: x + snapOffsetX, y: y + snapOffsetY };
        },
        [],
      );

      const { isDragging, draggedNodeId } = useDragDesignNode({
        tree,
        breakpoint: artboard.breakpoint === "mobile" ? "mobile" : "desktop",
        selectedNodeId: selection.primary,
        selectedNodeIds: selection.ids,
        itemId: artboard.id,
        zoom: 1,
        interactive: true,
        canvasTool: "select",
        containerRef,
        snapPosition,
        onSelectNode: (id) => setSelection({ primary: id, ids: [id] }),
      });

      useEffect(() => {
        latestState = reducerState;
        latestIsDragging = isDragging;
        latestDraggedNodeId = draggedNodeId;
        dispatchExternal = wrappedDispatch;
        setSelectionExternal = (primary, ids) => setSelection({ primary, ids });
      }, [draggedNodeId, isDragging, reducerState, setSelection, wrappedDispatch]);

      return React.createElement(
        "div",
        { ref: setContainerNode, "data-testid": "canvas-container" },
        React.createElement(
          "div",
          { "data-node-id": "root" },
          React.createElement(
            "div",
            { "data-node-id": "abs-1" },
            React.createElement("div", { "data-resize-handle": "se" }),
          ),
          React.createElement("div", { "data-node-id": "abs-2" }),
          React.createElement("div", { "data-node-id": "abs-3" }),
          React.createElement("div", { "data-node-id": "abs-4" }),
          React.createElement("div", { "data-node-id": "flow-1" }),
          React.createElement("div", { "data-node-id": "abs-undef" }),
        ),
      );
    }

    function DragHarness() {
      const [reducerState, rawDispatch] = React.useReducer(
        canvasReducer,
        undefined,
        () => createInitialReducerState(makeInitialCanvas()),
      );
      const [selection, setSelection] = React.useState<{
        primary: string | null;
        ids: string[];
      }>({ primary: "abs-1", ids: ["abs-1"] });

      const wrappedDispatch = React.useCallback((action: CanvasAction) => {
        dispatchedActions.push(action);
        rawDispatch(action);
      }, []);

      const canvasState: UnifiedCanvasState = reducerState;

      return React.createElement(
        CanvasStoreProvider,
        { state: canvasState, dispatch: wrappedDispatch },
        React.createElement(DragConsumer, {
          reducerState,
          selection,
          setSelection,
          wrappedDispatch,
        }),
      );
    }

    const host = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(host);
    const root = createRoot(host as unknown as HTMLElement);

    await act(async () => {
      root.render(React.createElement(DragHarness));
    });

    assert.ok(containerElRef, "container mounted");
    const container = containerElRef as HTMLElement;

    // Assign deterministic DOM rects for bounds & flow-breakout calculations
    const rectMap: Record<string, DOMRect> = {
      root: makeRect(0, 0, 1200, 800),
      "abs-1": makeRect(100, 100, 120, 80),
      "abs-2": makeRect(260, 140, 120, 80),
      "abs-3": makeRect(420, 180, 120, 80),
      "abs-4": makeRect(580, 220, 120, 80),
      "flow-1": makeRect(40, 320, 200, 60),
      "abs-undef": makeRect(0, 0, 100, 60),
    };
    for (const [id, rect] of Object.entries(rectMap)) {
      const nodeEl = container.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
      assert.ok(nodeEl, `missing node element ${id}`);
      nodeEl.getBoundingClientRect = () => rect;
    }

    const getNode = (id: string): DesignNode => {
      const ab = latestState!.items[0] as ArtboardItem;
      const found = findDesignNodeById(ab.pageTree as DesignNode, id);
      assert.ok(found, `expected node ${id}`);
      return found;
    };

    const firePointerDown = (target: Element, clientX: number, clientY: number) => {
      const ev = new happyWindow.PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        clientX,
        clientY,
      });
      target.dispatchEvent(ev as unknown as Event);
    };

    const fireWindowPointer = (
      type: "pointermove" | "pointerup" | "pointercancel",
      opts: { clientX?: number; clientY?: number; buttons?: number; shiftKey?: boolean } = {},
    ) => {
      const ev = new happyWindow.PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: opts.buttons ?? (type === "pointerup" ? 0 : 1),
        clientX: opts.clientX ?? 0,
        clientY: opts.clientY ?? 0,
        shiftKey: opts.shiftKey ?? false,
      });
      happyWindow.dispatchEvent(ev);
    };

    // ─── Test 1 & 2: Zero querySelectorAll / listener churn + rAF coalescing + dedup ──
    assert.equal(containerPointerDownAttaches, 1, "exactly 1 delegated pointerdown attached on mount");
    assert.equal(containerQuerySelectorAllNodeCalls, 0, "zero querySelectorAll('[data-node-id]') on mount");

    const abs1El = container.querySelector<HTMLElement>('[data-node-id="abs-1"]')!;
    dispatchedActions.length = 0;

    await act(async () => {
      firePointerDown(abs1El, 100, 100);
      // 10 rapid pointermove events inside ONE animation frame
      for (let i = 1; i <= 10; i += 1) {
        fireWindowPointer("pointermove", { clientX: 100 + i * 2, clientY: 100 + i });
      }
    });
    assert.equal(latestIsDragging, true);
    assert.equal(latestDraggedNodeId, "abs-1");
    assert.equal(dispatchedActions.length, 0, "pointermove burst coalesced until rAF");
    assert.equal(rafQueue.size, 1, "10 pointermoves scheduled only 1 rAF");

    await flushRaf();
    assert.equal(
      dispatchedActions.filter((a) => a.type === "PUSH_HISTORY").length,
      1,
      "single PUSH_HISTORY on first drag frame",
    );
    assert.equal(
      dispatchedActions.filter((a) => a.type === "UPDATE_NODE_STYLE").length,
      1,
      "10 pointermoves in one frame collapsed to 1 UPDATE_NODE_STYLE dispatch",
    );
    assert.equal(getNode("abs-1").style.x, 120);
    assert.equal(getNode("abs-1").style.y, 110);

    // 5 sub-pixel moves rounding to the exact same (120, 110) must dispatch 0 times!
    dispatchedActions.length = 0;
    await act(async () => {
      for (let i = 0; i < 5; i += 1) {
        fireWindowPointer("pointermove", { clientX: 120 + i * 0.05, clientY: 110 + i * 0.05 });
      }
    });
    await flushRaf();
    assert.equal(dispatchedActions.length, 0, "unchanged rounded coordinates dispatch 0 actions");

    // 60 distinct drag frames: zero querySelectorAll and zero listener re-attachments!
    for (let frame = 1; frame <= 60; frame += 1) {
      await act(async () => {
        fireWindowPointer("pointermove", { clientX: 120 + frame, clientY: 110 + frame });
      });
      await flushRaf();
    }
    assert.equal(
      containerPointerDownAttaches,
      1,
      "60 tree-updating drag frames must NEVER re-attach pointerdown listeners",
    );
    assert.equal(
      containerQuerySelectorAllNodeCalls,
      0,
      "60 tree-updating drag frames must run ZERO querySelectorAll('[data-node-id]')",
    );

    // Pointerup at exact last dispatched coordinate (180, 170) dispatches 0 redundant updates
    dispatchedActions.length = 0;
    await act(async () => {
      fireWindowPointer("pointerup", { clientX: 180, clientY: 170 });
    });
    assert.equal(dispatchedActions.length, 0, "pointerup at already-dispatched coord skips redundant dispatch");
    assert.equal(latestIsDragging, false);
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0, "all window listeners cleaned on pointerup");
    console.log("  ok  1-2. zero DOM querySelectorAll/listener churn across 60 frames + rAF coalescing + dedup");

    // ─── Test 3: Multi-node drag single UPDATE_NODE_STYLE_BATCH per frame ────────────
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1", "abs-2", "abs-3", "abs-4"]);
    });
    dispatchedActions.length = 0;
    snapOffsetX = 4;
    snapOffsetY = -2;

    await act(async () => {
      firePointerDown(abs1El, 180, 170);
      fireWindowPointer("pointermove", { clientX: 220, clientY: 175, shiftKey: true });
    });
    await flushRaf();

    assert.equal(
      dispatchedActions.filter((a) => a.type === "UPDATE_NODE_STYLE").length,
      0,
      "multi-drag must not emit N individual UPDATE_NODE_STYLE actions",
    );
    const batchActions = dispatchedActions.filter((a) => a.type === "UPDATE_NODE_STYLE_BATCH");
    assert.equal(batchActions.length, 1, "multi-drag of 4 nodes must emit 1 UPDATE_NODE_STYLE_BATCH per frame");
    // Shift-locked to X axis: dx = +40, dy = 0; snap adds (+4, -2) => effectiveDx = +44, effectiveDy = -2
    assert.equal(getNode("abs-1").style.x, 224);
    assert.equal(getNode("abs-1").style.y, 168);
    assert.equal(getNode("abs-2").style.x, 304);
    assert.equal(getNode("abs-2").style.y, 138);
    assert.equal(getNode("abs-3").style.x, 464);
    assert.equal(getNode("abs-3").style.y, 178);
    assert.equal(getNode("abs-4").style.x, 624);
    assert.equal(getNode("abs-4").style.y, 218);

    await act(async () => {
      fireWindowPointer("pointerup", { clientX: 220, clientY: 175, shiftKey: true });
    });
    snapOffsetX = 0;
    snapOffsetY = 0;
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0);
    console.log("  ok  3. 4-node multi-drag batches into 1 UPDATE_NODE_STYLE_BATCH with Shift + snap preserved");

    // ─── Test 4: Flow -> Breakout drag + Escape cancel restores flow style & drops history ─
    // Undo back to a clean history baseline first
    await act(async () => {
      dispatchExternal({ type: "UNDO" });
      dispatchExternal({ type: "UNDO" });
    });
    assert.equal(canUndoState(latestState!), false, "clean undo baseline");

    const flowEl = container.querySelector<HTMLElement>('[data-node-id="flow-1"]')!;
    await act(async () => {
      setSelectionExternal("flow-1", ["flow-1"]);
    });

    await act(async () => {
      firePointerDown(flowEl, 50, 330);
      fireWindowPointer("pointermove", { clientX: 90, clientY: 360 });
    });
    await flushRaf();
    assert.equal(getNode("flow-1").style.position, "absolute", "flow node converted to breakout on drag");
    assert.equal(getNode("flow-1").style.x, 80); // startX(40) + dx(40)
    assert.equal(getNode("flow-1").style.y, 350); // startY(320) + dy(30)
    assert.equal(canUndoState(latestState!), true);

    await act(async () => {
      const esc = new happyWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      happyWindow.dispatchEvent(esc);
    });
    assert.equal(getNode("flow-1").style.position, undefined, "Escape restores original flow position");
    assert.equal(getNode("flow-1").style.x, undefined, "Escape restores original flow x");
    assert.equal(getNode("flow-1").style.y, undefined, "Escape restores original flow y");
    assert.equal(canUndoState(latestState!), false, "Escape drops no-op history entry");
    assert.equal(latestIsDragging, false);
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0, "Escape removes all window listeners");
    console.log("  ok  4. Flow -> Breakout drag + Escape cancel restores flow style & drops no-op history");

    // ─── Test 5: Sub-threshold click & fast no-op flick preserve Redo ────────────────
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1"]);
      dispatchExternal({ type: "PUSH_HISTORY", description: "Seed redo" });
      dispatchExternal({ type: "UPDATE_NODE_STYLE", itemId: "ab-1", nodeId: "abs-1", style: { x: 150, y: 150 } });
      dispatchExternal({ type: "UNDO" });
    });
    assert.equal(canRedoState(latestState!), true, "Redo ready before click");

    // Sub-threshold click (2px move < 4px)
    dispatchedActions.length = 0;
    await act(async () => {
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 102, clientY: 101 });
      fireWindowPointer("pointerup", { clientX: 102, clientY: 101 });
    });
    assert.equal(dispatchedActions.length, 0, "sub-threshold click dispatches nothing");
    assert.equal(canRedoState(latestState!), true, "sub-threshold click preserves Redo");

    // Fast flick past threshold and release back at exact start before rAF runs
    dispatchedActions.length = 0;
    await act(async () => {
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 130, clientY: 130 });
      fireWindowPointer("pointerup", { clientX: 100, clientY: 100 });
    });
    assert.equal(dispatchedActions.length, 0, "fast flick back to start before rAF dispatches nothing");
    assert.equal(canRedoState(latestState!), true, "fast no-op flick preserves Redo");
    console.log("  ok  5. Sub-threshold click and no-op flick preserve Redo");

    // ─── Test 6: Resize handle isolation ─────────────────────────────────────────────
    const resizeHandle = container.querySelector<HTMLElement>('[data-resize-handle="se"]')!;
    await act(async () => {
      firePointerDown(resizeHandle, 220, 180);
    });
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0, "resize handle pointerdown must not attach drag listeners");
    console.log("  ok  6. [data-resize-handle] pointerdown does not hijack into node drag");

    // ─── Test 7: Cleanup on pointercancel, window blur, and unmount mid-drag ─────────
    // 7a. pointercancel restores position, drops no-op history, and releases body gesture style
    snapCalls.length = 0;
    dispatchedActions.length = 0;
    happyWindow.document.body.style.cursor = "crosshair";
    happyWindow.document.body.style.userSelect = "text";
    await act(async () => {
      firePointerDown(abs1El, 100, 100);
    });
    assert.equal(happyWindow.document.body.style.userSelect, "none", "pointerdown locks body userSelect");
    assert.equal(happyWindow.document.body.style.cursor, "crosshair", "sub-threshold pointerdown preserves base cursor");
    await act(async () => {
      fireWindowPointer("pointermove", { clientX: 150, clientY: 160 });
    });
    assert.equal(happyWindow.document.body.style.cursor, "grabbing", "past-threshold drag sets grabbing body cursor");
    await flushRaf();
    assert.equal(getNode("abs-1").style.x, 150);
    await act(async () => {
      fireWindowPointer("pointercancel");
    });
    assert.equal(getNode("abs-1").style.x, 100, "pointercancel restores original x");
    assert.equal(getNode("abs-1").style.y, 100, "pointercancel restores original y");
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0, "pointercancel cleans up all window listeners");
    assert.equal(rafQueue.size, 0, "pointercancel cancels pending rAF");
    assert.equal(snapCalls.at(-1)?.nodeId, null, "pointercancel clears snap guides");
    assert.equal(happyWindow.document.body.style.cursor, "crosshair", "pointercancel restores base body cursor");
    assert.equal(happyWindow.document.body.style.userSelect, "text", "pointercancel restores base body userSelect");

    // 7b. window blur cancels+restores mid-drag position, drops no-op history, and cleans up listeners/rAF/body style
    snapCalls.length = 0;
    dispatchedActions.length = 0;
    const historyCursorBeforeBlur = latestState!.history.cursor;
    const historyEntriesBeforeBlur = latestState!.history.entries.length;
    await act(async () => {
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 140, clientY: 145 });
    });
    assert.equal(happyWindow.document.body.style.cursor, "grabbing", "active drag sets grabbing cursor before blur");
    await flushRaf();
    assert.equal(getNode("abs-1").style.x, 140, "node moved before blur");
    assert.equal(getNode("abs-1").style.y, 145, "node moved before blur");
    await act(async () => {
      fireWindowPointer("pointermove", { clientX: 175, clientY: 185 });
    });
    assert.equal(rafQueue.size, 1, "pending rAF before blur");
    await act(async () => {
      happyWindow.dispatchEvent(new happyWindow.Event("blur"));
    });
    assert.equal(getNode("abs-1").style.x, 100, "blur restores original x");
    assert.equal(getNode("abs-1").style.y, 100, "blur restores original y");
    assert.ok(
      dispatchedActions.some((a) => a.type === "DROP_NOOP_HISTORY"),
      "blur dispatches DROP_NOOP_HISTORY to drop uncommitted drag history entry",
    );
    assert.equal(latestState!.history.cursor, historyCursorBeforeBlur, "blur leaves undo history cursor unchanged");
    assert.equal(latestState!.history.entries.length, historyEntriesBeforeBlur, "blur leaves history entries length unchanged");
    assert.equal(latestIsDragging, false, "blur clears isDragging");
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0, "blur removes all window listeners");
    assert.equal(rafQueue.size, 0, "blur cancels pending rAF");
    assert.equal(snapCalls.at(-1)?.nodeId, null, "blur clears snap guides");
    assert.equal(happyWindow.document.body.style.cursor, "crosshair", "blur restores base body cursor");
    assert.equal(happyWindow.document.body.style.userSelect, "text", "blur restores base body userSelect");

    console.log("  ok  7. pointercancel and window blur restore/clean up listeners, rAF, snap guides, and body style");

    // ─── Test 8: Capture-phase Escape preemption before earlier bubble keydown listener ─
    let bubbleEscapeFired = 0;
    const simulatedCanvasKeyboard = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        bubbleEscapeFired += 1;
      }
    };
    window.addEventListener("keydown", simulatedCanvasKeyboard);
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1"]);
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 145, clientY: 135 });
    });
    await flushRaf();
    assert.equal(getNode("abs-1").style.x, 145);
    await act(async () => {
      const esc = new happyWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      happyWindow.dispatchEvent(esc);
    });
    window.removeEventListener("keydown", simulatedCanvasKeyboard);
    assert.equal(
      bubbleEscapeFired,
      0,
      "useDragDesignNode capture-phase Escape must preempt earlier bubble-phase window keydown listeners",
    );
    assert.equal(getNode("abs-1").style.x, 100, "Escape restores original x");
    assert.equal(getNode("abs-1").style.y, 100, "Escape restores original y");
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0);
    console.log("  ok  8. Capture-phase Escape preempts earlier bubble-phase window keydown listeners");

    // ─── Test 9: Return-to-start on absolute node with undefined x/y restores undefined & drops no-op history ─
    const absUndefEl = container.querySelector<HTMLElement>('[data-node-id="abs-undef"]')!;
    const histCursorBeforeUndef = latestState!.history.cursor;
    const histEntriesBeforeUndef = latestState!.history.entries.length;
    await act(async () => {
      setSelectionExternal("abs-undef", ["abs-undef"]);
      firePointerDown(absUndefEl, 0, 0);
      fireWindowPointer("pointermove", { clientX: 40, clientY: 30 });
    });
    await flushRaf();
    assert.equal(getNode("abs-undef").style.x, 40);
    assert.equal(getNode("abs-undef").style.y, 30);
    await act(async () => {
      fireWindowPointer("pointerup", { clientX: 0, clientY: 0 });
    });
    assert.equal(getNode("abs-undef").style.x, undefined, "return-to-start restores undefined x");
    assert.equal(getNode("abs-undef").style.y, undefined, "return-to-start restores undefined y");
    assert.equal(latestState!.history.cursor, histCursorBeforeUndef, "return-to-start drops no-op history cursor");
    assert.equal(latestState!.history.entries.length, histEntriesBeforeUndef, "return-to-start drops no-op history entry");
    console.log("  ok  9. Return-to-start on absolute node with undefined x/y restores undefined & drops no-op history");

    // ─── Test 10: Re-entry in startDrag cancels & restores prior active drag ─────────
    const abs2El = container.querySelector<HTMLElement>('[data-node-id="abs-2"]')!;
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1"]);
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 165, clientY: 155 });
    });
    await flushRaf();
    assert.equal(getNode("abs-1").style.x, 165);
    // Second pointerdown on abs-2 without prior pointerup must cancel & restore abs-1
    await act(async () => {
      firePointerDown(abs2El, 260, 140);
    });
    assert.equal(getNode("abs-1").style.x, 100, "re-entry startDrag restores interrupted prior drag x");
    assert.equal(getNode("abs-1").style.y, 100, "re-entry startDrag restores interrupted prior drag y");
    await act(async () => {
      fireWindowPointer("pointerup", { clientX: 260, clientY: 140 });
    });
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0);
    console.log("  ok  10. Re-entry in startDrag cancels and restores prior active drag");

    // ─── Test 11: Lost primary button (buttons: 0) flushes pending move & cleans up ──
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1"]);
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 150, clientY: 130, buttons: 1 });
      // Release happens off-window; next pointermove arrives with buttons: 0 before rAF runs
      fireWindowPointer("pointermove", { clientX: 150, clientY: 130, buttons: 0 });
    });
    assert.equal(getNode("abs-1").style.x, 150, "lost primary button flushes pending rAF move x");
    assert.equal(getNode("abs-1").style.y, 130, "lost primary button flushes pending rAF move y");
    assert.equal(latestIsDragging, false);
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0);
    assert.equal(happyWindow.document.body.style.cursor, "crosshair");
    assert.equal(happyWindow.document.body.style.userSelect, "text");
    // Undo back to clean baseline (abs-1 at 100, 100)
    await act(async () => {
      dispatchExternal({ type: "UNDO" });
    });
    assert.equal(getNode("abs-1").style.x, 100);
    console.log("  ok  11. Lost primary button flushes pending move and cleans up listeners/body style");

    // ─── Test 12: Mobile breakpoint drag & Escape cancel (existing override + inherited desktop) ─
    await act(async () => {
      dispatchExternal({ type: "UPDATE_ITEM", itemId: "ab-1", changes: { breakpoint: "mobile" } });
    });
    // 12a. Existing mobile override on abs-1: (40, 50) while desktop remains (100, 100)
    await act(async () => {
      dispatchExternal({ type: "PUSH_HISTORY", description: "Seed mobile override" });
      dispatchExternal({ type: "UPDATE_NODE_STYLE", itemId: "ab-1", nodeId: "abs-1", style: { x: 40, y: 50 } });
    });
    assert.equal(getNode("abs-1").style.x, 100, "desktop x untouched by mobile override");
    assert.equal(getNode("abs-1").responsiveOverrides?.mobile?.x, 40);
    assert.equal(getNode("abs-1").responsiveOverrides?.mobile?.y, 50);

    const histCursorBeforeMobile = latestState!.history.cursor;
    const histEntriesBeforeMobile = latestState!.history.entries.length;
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1"]);
      firePointerDown(abs1El, 40, 50);
      fireWindowPointer("pointermove", { clientX: 70, clientY: 75 });
    });
    await flushRaf();
    assert.equal(getNode("abs-1").responsiveOverrides?.mobile?.x, 70, "mobile drag starts from mobile override x");
    assert.equal(getNode("abs-1").responsiveOverrides?.mobile?.y, 75, "mobile drag starts from mobile override y");
    assert.equal(getNode("abs-1").style.x, 100, "desktop style x unchanged during mobile drag");
    await act(async () => {
      const esc = new happyWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      happyWindow.dispatchEvent(esc);
    });
    assert.equal(getNode("abs-1").responsiveOverrides?.mobile?.x, 40, "Escape restores mobile override x (not desktop)");
    assert.equal(getNode("abs-1").responsiveOverrides?.mobile?.y, 50, "Escape restores mobile override y (not desktop)");
    assert.equal(latestState!.history.cursor, histCursorBeforeMobile, "mobile Escape drops no-op history cursor");
    assert.equal(latestState!.history.entries.length, histEntriesBeforeMobile, "mobile Escape drops no-op history entry");

    // 12b. Mobile drag on node inheriting desktop (no mobile override yet): Escape removes override cleanly
    assert.equal(getNode("abs-2").responsiveOverrides, undefined, "abs-2 starts inheriting desktop on mobile");
    const histCursorBeforeInherit = latestState!.history.cursor;
    const histEntriesBeforeInherit = latestState!.history.entries.length;
    await act(async () => {
      setSelectionExternal("abs-2", ["abs-2"]);
      firePointerDown(abs2El, 260, 140);
      fireWindowPointer("pointermove", { clientX: 290, clientY: 165 });
    });
    await flushRaf();
    assert.equal(getNode("abs-2").responsiveOverrides?.mobile?.x, 290);
    assert.equal(getNode("abs-2").responsiveOverrides?.mobile?.y, 165);
    await act(async () => {
      const esc = new happyWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      happyWindow.dispatchEvent(esc);
    });
    assert.equal(getNode("abs-2").responsiveOverrides, undefined, "Escape drops temporary mobile override back to desktop inheritance");
    assert.equal(latestState!.history.cursor, histCursorBeforeInherit, "inherited mobile Escape drops no-op history cursor");
    assert.equal(latestState!.history.entries.length, histEntriesBeforeInherit, "inherited mobile Escape drops no-op history entry");

    // Switch back to desktop before final unmount check
    await act(async () => {
      dispatchExternal({ type: "UPDATE_ITEM", itemId: "ab-1", changes: { breakpoint: "desktop" } });
    });
    console.log("  ok  12. Mobile breakpoint drag & Escape cancel preserve overrides and desktop inheritance");

    // ─── Test 13: Unmount mid-drag removes all window listeners, rAF, snap guides, and body style ─
    snapCalls.length = 0;
    dispatchedActions.length = 0;
    await act(async () => {
      setSelectionExternal("abs-1", ["abs-1"]);
      firePointerDown(abs1El, 100, 100);
      fireWindowPointer("pointermove", { clientX: 160, clientY: 170 });
    });
    assert.ok(activeWindowListenerCount(dragWindowEvents) > 0, "listeners attached while dragging");
    assert.equal(rafQueue.size, 1, "pending rAF before unmount");
    assert.equal(happyWindow.document.body.style.cursor, "grabbing", "active drag sets grabbing cursor before unmount");

    await act(async () => {
      root.unmount();
    });
    assert.equal(activeWindowListenerCount(dragWindowEvents), 0, "unmount cleans up all window listeners");
    assert.equal(rafQueue.size, 0, "unmount cancels pending rAF");
    assert.equal(snapCalls.at(-1)?.nodeId, null, "unmount clears snap guides");
    assert.equal(happyWindow.document.body.style.cursor, "crosshair", "unmount restores base body cursor");
    assert.equal(happyWindow.document.body.style.userSelect, "text", "unmount restores base body userSelect");
    await flushRaf();
    assert.equal(dispatchedActions.length, 0, "no post-unmount dispatches after rAF flush");
    console.log("  ok  13. Unmount mid-drag removes all listeners, pending rAF, snap guides, and body style");

    console.log("proof:canvas-drag-perf passed (13/13)");
  } finally {
    for (const key of domKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    happyWindow.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
