/**
 * Proof gate — Inefficiency #4 + P2 Bug #27:
 *   1. `wheel` listener stability across pan/zoom/tool re-renders + rapid pan & zoom
 *      delta accumulation (zero dropped deltas when multiple wheel events fire before render).
 *   2. Ruler hover isolation: hovering over the canvas with edge rulers on updates the
 *      ruler cursor hairlines directly via DOM refs with 0 React re-renders.
 *   3. `useCanvasGestures` cleanup of `window` pan/space listeners and
 *      `document.body.style.cursor`/`userSelect` on `pointercancel`, `blur`, and unmount
 *      (both Space/Hand pointer pan and middle-mouse pan).
 *   4. `useDrag` cleanup of `window` listeners and `document.body.style.cursor`/`userSelect`
 *      on `pointercancel`, `blur`, `Escape`, and unmount — while preserving PR #144
 *      undo/redo invariants (threshold gates history, Escape/blur/pointercancel preserve
 *      unrelated mid-drag updates and pending Redo, no-op drag back to start preserves Redo).
 *   5. `useResize` cleanup of `window` listeners and `document.body.style.cursor`/`userSelect`
 *      on `pointercancel`, `blur`, `Escape`, and unmount — plus deferred history push on
 *      0px clicks and no-op history cleanup on cancel.
 *   6. Overlapping gesture body-style ownership (`acquireBodyGestureStyle`) and
 *      `CanvasRulersOverlay` guide/measure drag cleanup on `pointercancel`, `blur`, and unmount.
 *
 * Run: npx tsx scripts/canvas-gestures-lifecycle-proof.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";

// ─── Global Happy-DOM setup (must run before importing React / client hooks) ──
const happyWindow = new Window({ url: "http://localhost:3000/canvas-v1" });
const globalKeys = [
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLDivElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "SVGElement",
  "Text",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "WheelEvent",
  "FocusEvent",
  "EventTarget",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;
for (const key of globalKeys) {
  const value =
    key === "window"
      ? happyWindow
      : (happyWindow as unknown as Record<string, unknown>)[key];
  if (value === undefined) continue;
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
}
Object.defineProperty(globalThis, "navigator", {
  value: happyWindow.navigator,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  value: true,
  configurable: true,
  writable: true,
});

function makeWheelEvent(init: {
  deltaX?: number;
  deltaY?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  clientX?: number;
  clientY?: number;
}): WheelEvent {
  const ev = new WheelEvent("wheel", {
    deltaX: init.deltaX ?? 0,
    deltaY: init.deltaY ?? 0,
    cancelable: true,
  });
  Object.defineProperties(ev, {
    ctrlKey: { value: Boolean(init.ctrlKey), configurable: true },
    metaKey: { value: Boolean(init.metaKey), configurable: true },
    clientX: { value: init.clientX ?? 0, configurable: true },
    clientY: { value: init.clientY ?? 0, configurable: true },
  });
  return ev;
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

type ListenerRecord = {
  type: string;
  listener: EventListenerOrEventListenerObject;
  capture: boolean;
};

function normalizeCapture(options?: boolean | AddEventListenerOptions | EventListenerOptions): boolean {
  if (typeof options === "boolean") return options;
  return Boolean(options?.capture);
}

function instrumentWindowListeners(typesOfInterest: string[]) {
  const tracked = new Set(typesOfInterest);
  const active: ListenerRecord[] = [];
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);

  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (tracked.has(type)) {
      const capture = normalizeCapture(options);
      const exists = active.some(
        (r) => r.type === type && r.listener === listener && r.capture === capture,
      );
      if (!exists) {
        active.push({ type, listener, capture });
      }
    }
    return origAdd(type, listener, options);
  }) as typeof window.addEventListener;

  window.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => {
    if (tracked.has(type)) {
      const capture = normalizeCapture(options);
      const idx = active.findIndex(
        (r) => r.type === type && r.listener === listener && r.capture === capture,
      );
      if (idx !== -1) active.splice(idx, 1);
    }
    return origRemove(type, listener, options);
  }) as typeof window.removeEventListener;

  return {
    count(type?: string): number {
      return type ? active.filter((r) => r.type === type).length : active.length;
    },
    snapshot(): string[] {
      return active.map((r) => `${r.type}${r.capture ? ":capture" : ""}`);
    },
    restore() {
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    },
  };
}

async function main() {
  const React = await import("react");
  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { useCanvasGestures } = await import("../app/canvas-v1/hooks/useCanvasGestures");
  const { useDrag } = await import("../app/canvas-v1/hooks/useDrag");
  const { useResize } = await import("../app/canvas-v1/hooks/useResize");
  const { acquireBodyGestureStyle } = await import("../app/canvas-v1/hooks/gesture-body-style");
  const { CanvasRulersOverlay } = await import("../app/canvas-v1/components/CanvasRulersOverlay");
  const {
    canRedoState,
    canUndoState,
    canvasReducer,
    createInitialReducerState,
  } = await import("../lib/canvas/canvas-reducer");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
  type NoteItem = import("../lib/canvas/unified-canvas-state").NoteItem;
  type ReferenceItem = import("../lib/canvas/unified-canvas-state").ReferenceItem;

  const checks: string[] = [];

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. Wheel listener stability + rapid pan/zoom delta accumulation
  // ═══════════════════════════════════════════════════════════════════════════
  {
    let latestState = createInitialReducerState(createEmptyCanvas());
    let setToolExternal: React.Dispatch<React.SetStateAction<string>> | null = null;
    let wheelAddCount = 0;
    let wheelRemoveCount = 0;
    let containerEl: HTMLDivElement | null = null;

    function WheelHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, latestState);
      const [tool, setTool] = React.useState("select");
      latestState = state;
      setToolExternal = setTool;

      const viewportRef = React.useRef(state.viewport);
      React.useLayoutEffect(() => {
        viewportRef.current = state.viewport;
      }, [state.viewport]);

      const commitViewport = React.useCallback(
        (next: { pan: { x: number; y: number }; zoom: number }) => {
          viewportRef.current = next;
          dispatch({ type: "SET_VIEWPORT", pan: next.pan, zoom: next.zoom });
        },
        [],
      );

      const handlePan = React.useCallback(
        (delta: { dx: number; dy: number }) => {
          if (delta.dx === 0 && delta.dy === 0) return;
          const cur = viewportRef.current;
          commitViewport({
            pan: { x: cur.pan.x + delta.dx, y: cur.pan.y + delta.dy },
            zoom: cur.zoom,
          });
        },
        [commitViewport],
      );

      const handleZoom = React.useCallback(
        (newZoom: number, center: { x: number; y: number }) => {
          const cur = viewportRef.current;
          if (newZoom === cur.zoom) return;
          const zoomRatio = newZoom / cur.zoom;
          commitViewport({
            pan: {
              x: center.x - (center.x - cur.pan.x) * zoomRatio,
              y: center.y - (center.y - cur.pan.y) * zoomRatio,
            },
            zoom: newZoom,
          });
        },
        [commitViewport],
      );

      const gestures = useCanvasGestures({
        currentZoom: state.viewport.zoom,
        activeTool: tool,
        onPan: handlePan,
        onZoom: handleZoom,
      });

      const attachRef = React.useCallback(
        (node: HTMLDivElement | null) => {
          gestures.containerRef.current = node;
          if (node && node !== containerEl) {
            containerEl = node;
            const origAdd = node.addEventListener.bind(node);
            const origRemove = node.removeEventListener.bind(node);
            node.addEventListener = ((
              type: string,
              listener: EventListenerOrEventListenerObject,
              options?: boolean | AddEventListenerOptions,
            ) => {
              if (type === "wheel") wheelAddCount += 1;
              return origAdd(type, listener, options);
            }) as typeof node.addEventListener;
            node.removeEventListener = ((
              type: string,
              listener: EventListenerOrEventListenerObject,
              options?: boolean | EventListenerOptions,
            ) => {
              if (type === "wheel") wheelRemoveCount += 1;
              return origRemove(type, listener, options);
            }) as typeof node.removeEventListener;
          }
        },
        [gestures.containerRef],
      );

      return React.createElement("div", { ref: attachRef, "data-testid": "wheel-canvas" });
    }

    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root = createRoot(mount);

    await act(async () => {
      root.render(React.createElement(WheelHarness));
    });
    assert.ok(containerEl, "wheel canvas mounted");
    assert.equal(wheelAddCount, 1, "wheel listener attached once on mount");
    assert.equal(wheelRemoveCount, 0, "wheel listener not removed on mount");

    // Rapid synchronous burst of 5 wheel pan events before React re-renders
    const burst = [
      { deltaX: 10, deltaY: 5 },
      { deltaX: 12, deltaY: -3 },
      { deltaX: -4, deltaY: 20 },
      { deltaX: 15, deltaY: 8 },
      { deltaX: 7, deltaY: 10 },
    ];
    await act(async () => {
      for (const b of burst) {
        containerEl!.dispatchEvent(makeWheelEvent({ deltaX: b.deltaX, deltaY: b.deltaY }));
      }
    });
    // onPan receives { dx: -deltaX, dy: -deltaY }
    const expectedBurstX = burst.reduce((sum, b) => sum - b.deltaX, 0); // -40
    const expectedBurstY = burst.reduce((sum, b) => sum - b.deltaY, 0); // -40
    assert.equal(latestState.viewport.pan.x, expectedBurstX, "rapid pan burst must accumulate all dx deltas");
    assert.equal(latestState.viewport.pan.y, expectedBurstY, "rapid pan burst must accumulate all dy deltas");
    assert.equal(wheelAddCount, 1, "wheel listener must NOT re-attach after rapid pan");
    assert.equal(wheelRemoveCount, 0, "wheel listener must NOT tear down after rapid pan");

    // Rapid Cmd+wheel discrete zoom burst (2 steps in same synchronous batch: 1 -> 1.25 -> 1.5)
    await act(async () => {
      containerEl!.dispatchEvent(
        makeWheelEvent({ deltaY: -100, metaKey: true, clientX: 200, clientY: 150 }),
      );
      containerEl!.dispatchEvent(
        makeWheelEvent({ deltaY: -100, metaKey: true, clientX: 200, clientY: 150 }),
      );
    });
    assert.equal(latestState.viewport.zoom, 1.5, "rapid Cmd+wheel zoom burst must advance two discrete steps");
    assert.equal(wheelAddCount, 1, "wheel listener must NOT re-attach after zoom");
    assert.equal(wheelRemoveCount, 0, "wheel listener must NOT tear down after zoom");

    // Rapid continuous pinch burst (2 ctrl+wheel events in same tick)
    const zoomBeforePinch = latestState.viewport.zoom;
    await act(async () => {
      containerEl!.dispatchEvent(
        makeWheelEvent({ deltaY: -10, ctrlKey: true, clientX: 100, clientY: 100 }),
      );
      containerEl!.dispatchEvent(
        makeWheelEvent({ deltaY: -10, ctrlKey: true, clientX: 100, clientY: 100 }),
      );
    });
    const expectedSinglePinch = zoomBeforePinch * (1 + 10 * 0.002 * 10);
    const expectedDoublePinch = expectedSinglePinch * (1 + 10 * 0.002 * 10);
    assert.ok(
      Math.abs(latestState.viewport.zoom - expectedDoublePinch) < 1e-6,
      `rapid pinch burst must accumulate both events (got ${latestState.viewport.zoom}, expected ${expectedDoublePinch})`,
    );

    // Tool switch + additional sequential pans across renders
    await act(async () => {
      setToolExternal!("hand");
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        containerEl!.dispatchEvent(makeWheelEvent({ deltaX: 5, deltaY: -5 }));
      });
    }
    assert.equal(wheelAddCount, 1, "wheel listener stays attached once across tool switches & sequential pans");
    assert.equal(wheelRemoveCount, 0, "wheel listener never tears down while mounted");

    await act(async () => {
      root.unmount();
    });
    assert.equal(wheelRemoveCount, 1, "wheel listener cleanly removed on unmount");
    mount.remove();

    // 1b. Stale intermediate `currentZoom` commit during rapid zoom burst must NOT rewind
    //     `currentZoomRef.current`, while external zoom updates (e.g. Zoom-to-Fit) still adopt.
    {
      const emittedZooms: number[] = [];
      let setControlledZoom: React.Dispatch<React.SetStateAction<number>> | null = null;
      let burstEl: HTMLDivElement | null = null;

      function StaleZoomHarness() {
        const [zoom, setZoom] = React.useState(1);
        setControlledZoom = setZoom;
        const gestures = useCanvasGestures({
          currentZoom: zoom,
          activeTool: "select",
          onPan: () => {},
          onZoom: (nextZoom) => {
            emittedZooms.push(nextZoom);
          },
        });
        const attach = React.useCallback(
          (node: HTMLDivElement | null) => {
            gestures.containerRef.current = node;
            burstEl = node;
          },
          [gestures.containerRef],
        );
        return React.createElement("div", { ref: attach, "data-testid": "stale-zoom-canvas" });
      }

      const mount2 = document.createElement("div");
      document.body.appendChild(mount2);
      const root2 = createRoot(mount2);
      await act(async () => {
        root2.render(React.createElement(StaleZoomHarness));
      });
      assert.ok(burstEl && setControlledZoom);

      // Fire 2 rapid Cmd+wheel zoom-ins: 1 -> 1.25 -> 1.5 (prop has not caught up yet)
      await act(async () => {
        burstEl!.dispatchEvent(makeWheelEvent({ deltaY: -100, metaKey: true, clientX: 50, clientY: 50 }));
        burstEl!.dispatchEvent(makeWheelEvent({ deltaY: -100, metaKey: true, clientX: 50, clientY: 50 }));
      });
      assert.deepEqual(emittedZooms, [1.25, 1.5], "two rapid Cmd+wheel steps advance 1 -> 1.25 -> 1.5");

      // Commit ONLY the stale intermediate zoom (1.25) before dispatching a 3rd step:
      // must NOT rewind currentZoomRef back to 1.25.
      await act(async () => {
        setControlledZoom!(1.25);
      });
      await act(async () => {
        burstEl!.dispatchEvent(makeWheelEvent({ deltaY: -100, metaKey: true, clientX: 50, clientY: 50 }));
      });
      assert.deepEqual(
        emittedZooms,
        [1.25, 1.5, 2],
        "stale intermediate commit (1.25) must not rewind zoom ref; 3rd step advances 1.5 -> 2",
      );

      // Final pending commit (2) clears queue, then an external zoom (0.75) adopts cleanly.
      await act(async () => {
        setControlledZoom!(2);
      });
      await act(async () => {
        setControlledZoom!(0.75);
      });
      await act(async () => {
        burstEl!.dispatchEvent(makeWheelEvent({ deltaY: -100, metaKey: true, clientX: 50, clientY: 50 }));
      });
      assert.equal(emittedZooms.at(-1), 1, "external zoom (0.75) adopts cleanly so next step goes 0.75 -> 1");

      await act(async () => {
        root2.unmount();
      });
      mount2.remove();
    }

    checks.push("1. wheel listener stability + rapid pan/zoom delta accumulation + stale commit immunity");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. Ruler hover isolation (zero React re-renders) + guide/measure cleanup
  // ═══════════════════════════════════════════════════════════════════════════
  {
    let parentRenders = 0;
    let siblingRenders = 0;
    const tracker = instrumentWindowListeners([
      "pointermove",
      "pointerup",
      "pointercancel",
      "blur",
    ]);

    const SiblingProbe = React.memo(function SiblingProbe() {
      siblingRenders += 1;
      return React.createElement("div", { "data-testid": "sibling" });
    });

    function RulerHarness({ measureMode = false }: { measureMode?: boolean }) {
      parentRenders += 1;
      const containerRef = React.useRef<HTMLDivElement>(null);
      const [guides, setGuides] = React.useState<{ id: string; axis: "h" | "v"; pos: number }[]>([]);
      const viewport = React.useMemo(() => ({ pan: { x: 0, y: 0 }, zoom: 1 }), []);
      const screenToCanvas = React.useCallback((sx: number, sy: number) => ({ x: sx, y: sy }), []);

      return React.createElement(
        "div",
        { ref: containerRef, "data-testid": "ruler-container" },
        React.createElement(SiblingProbe),
        React.createElement(CanvasRulersOverlay, {
          viewport,
          containerRef,
          showRulers: true,
          measureMode,
          guides,
          onGuidesChange: setGuides,
          screenToCanvas,
        }),
      );
    }

    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root = createRoot(mount);

    await act(async () => {
      root.render(React.createElement(RulerHarness));
    });

    const container = mount.querySelector('[data-testid="ruler-container"]') as HTMLDivElement;
    assert.ok(container);
    container.getBoundingClientRect = () =>
      ({ left: 10, top: 20, right: 1010, bottom: 820, width: 1000, height: 800, x: 10, y: 20, toJSON() {} }) as DOMRect;

    const topCursor = mount.querySelector('[data-ruler-cursor="horizontal"]') as HTMLDivElement;
    const leftCursor = mount.querySelector('[data-ruler-cursor="vertical"]') as HTMLDivElement;
    assert.ok(topCursor && leftCursor, "ruler cursor indicator nodes rendered");
    assert.equal(topCursor.style.display, "none");
    assert.equal(leftCursor.style.display, "none");

    const rendersBeforeHover = parentRenders;
    const siblingRendersBeforeHover = siblingRenders;

    // 25 pointermoves across canvas must update DOM cursors directly with 0 React re-renders
    await act(async () => {
      for (let i = 0; i < 25; i += 1) {
        container.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, clientX: 60 + i * 10, clientY: 80 + i * 5 }),
        );
      }
    });
    assert.equal(parentRenders, rendersBeforeHover, "ruler hover must cause 0 parent re-renders");
    assert.equal(siblingRenders, siblingRendersBeforeHover, "ruler hover must cause 0 sibling re-renders");
    // Last move: clientX = 300 -> screenX = 290; clientY = 200 -> screenY = 180
    assert.equal(topCursor.style.display, "block");
    assert.equal(topCursor.style.left, "290px");
    assert.equal(leftCursor.style.display, "block");
    assert.equal(leftCursor.style.top, "180px");

    // Hover inside top-left 20px corner hides both hairlines
    await act(async () => {
      container.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 15, clientY: 25 }));
    });
    assert.equal(topCursor.style.display, "none");
    assert.equal(leftCursor.style.display, "none");

    // Show again then hide on pointerleave and blur
    await act(async () => {
      container.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 110, clientY: 120 }));
    });
    assert.equal(topCursor.style.display, "block");
    await act(async () => {
      container.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    });
    assert.equal(topCursor.style.display, "none");
    assert.equal(leftCursor.style.display, "none");

    // Guide drag cleanup on blur & unmount
    document.body.style.cursor = "default";
    document.body.style.userSelect = "auto";
    const hRuler = mount.querySelector('[data-canvas-ruler="horizontal"]') as HTMLDivElement;
    await act(async () => {
      hRuler.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 25 }));
    });
    assert.equal(document.body.style.cursor, "ns-resize");
    assert.equal(document.body.style.userSelect, "none");
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    assert.equal(document.body.style.cursor, "default", "guide drag restores body cursor on blur");
    assert.equal(document.body.style.userSelect, "auto", "guide drag restores body userSelect on blur");
    assert.equal(tracker.count("pointermove"), 0, "guide drag removes window pointermove on blur");
    assert.equal(tracker.count("pointerup"), 0, "guide drag removes window pointerup on blur");

    // Guide drag + unmount mid-drag must clean up all listeners and body style
    await act(async () => {
      hRuler.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 25 }));
    });
    assert.equal(document.body.style.cursor, "ns-resize");
    await act(async () => {
      root.unmount();
    });
    assert.equal(document.body.style.cursor, "default", "guide drag restores body cursor on unmount");
    assert.equal(document.body.style.userSelect, "auto", "guide drag restores body userSelect on unmount");
    assert.equal(tracker.count(), 0, `all window listeners removed after unmount (leftover: ${tracker.snapshot().join(", ")})`);

    // Source verification: UnifiedCanvasView no longer stores cursorCanvas React state,
    // guards viewportRef against stale commits, guards 0-delta resize history, and
    // registers marquee Escape in capture phase before useCanvasKeyboard.
    const viewSrc = readFileSync(join(repoRoot, "app/canvas-v1/components/UnifiedCanvasView.tsx"), "utf8");
    assert.doesNotMatch(viewSrc, /setCursorCanvas/, "UnifiedCanvasView must not call setCursorCanvas on pointermove");
    assert.match(viewSrc, /showRulers \|\| guides\.length > 0 \|\| activeTool === "ruler"/, "UnifiedCanvasView gates CanvasRulersOverlay");
    assert.match(viewSrc, /pendingViewportPanRef/, "UnifiedCanvasView tracks pending pan to prevent stale commit rewind");
    assert.match(viewSrc, /addEventListener\("keydown", handleEscape, true\)/, "UnifiedCanvasView registers marquee Escape in capture phase");
    assert.match(viewSrc, /removeEventListener\("keydown", handleEscape, true\)/, "UnifiedCanvasView removes marquee Escape in capture phase");
    assert.match(viewSrc, /if \(!resizeHistoryPushedRef\.current\) \{\s*if \(!hasDelta\) return;/, "UnifiedCanvasView skips 0-delta resize history push");

    tracker.restore();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    mount.remove();
    checks.push("2. ruler hover isolation (0 re-renders) + guide drag cleanup");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. useCanvasGestures cleanup on pointercancel, blur, and unmount
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const tracker = instrumentWindowListeners([
      "pointermove",
      "pointerup",
      "pointercancel",
      "mousemove",
      "mouseup",
      "blur",
      "keydown",
      "keyup",
    ]);

    let panDeltas: Array<{ dx: number; dy: number }> = [];
    let gesturesApi: ReturnType<typeof useCanvasGestures> | null = null;

    function PanHarness() {
      const api = useCanvasGestures({
        currentZoom: 1,
        activeTool: "select",
        onPan: (delta) => panDeltas.push(delta),
        onZoom: () => {},
      });
      gesturesApi = api;
      return React.createElement("div", {
        ref: api.containerRef,
        "data-testid": "pan-surface",
        onPointerDown: api.handlePointerDown,
      });
    }

    document.body.style.cursor = "crosshair";
    document.body.style.userSelect = "text";

    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root = createRoot(mount);

    await act(async () => {
      root.render(React.createElement(PanHarness));
    });
    const surface = mount.querySelector('[data-testid="pan-surface"]') as HTMLDivElement;
    assert.ok(surface && gesturesApi);
    const gesturesOut = gesturesApi as ReturnType<typeof useCanvasGestures>;

    // 3a. Space + pointer pan -> pointercancel cleans up listeners + body styles
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true }));
      surface.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 140, clientY: 120 }));
    });
    assert.equal(gesturesOut.isPanningRef.current, true);
    assert.equal(document.body.style.cursor, "grabbing");
    assert.equal(document.body.style.userSelect, "none");
    assert.deepEqual(panDeltas, [{ dx: 40, dy: 20 }]);

    await act(async () => {
      window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
    });
    assert.equal(gesturesOut.isPanningRef.current, false, "pointercancel stops panning");
    assert.equal(document.body.style.cursor, "crosshair", "pointercancel restores prior body cursor");
    assert.equal(document.body.style.userSelect, "text", "pointercancel restores prior body userSelect");
    assert.equal(tracker.count("pointermove"), 0, "pointercancel removes pointermove");
    assert.equal(tracker.count("pointerup"), 0, "pointercancel removes pointerup");
    assert.equal(tracker.count("pointercancel"), 0, "pointercancel removes pointercancel");

    // 3b. Space + pointer pan -> window blur ends pan AND clears spaceHeldRef
    await act(async () => {
      surface.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
    });
    assert.equal(gesturesOut.isPanningRef.current, true);
    assert.equal(gesturesOut.spaceHeldRef.current, true);
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    assert.equal(gesturesOut.isPanningRef.current, false, "blur stops active pan");
    assert.equal(gesturesOut.spaceHeldRef.current, false, "blur clears held Space key");
    assert.equal(document.body.style.cursor, "crosshair", "blur restores body cursor");
    assert.equal(document.body.style.userSelect, "text", "blur restores body userSelect");
    assert.equal(surface.style.cursor, "default", "blur restores container cursor");
    assert.equal(tracker.count("pointermove"), 0, "blur removes pointermove");

    // 3c. Middle-mouse pan -> blur cleans up mousemove/mouseup/blur
    panDeltas = [];
    await act(async () => {
      surface.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 1, buttons: 4, clientX: 20, clientY: 20 }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 4, clientX: 50, clientY: 45 }));
    });
    assert.equal(gesturesOut.isPanningRef.current, true);
    assert.deepEqual(panDeltas, [{ dx: 30, dy: 25 }]);
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    assert.equal(gesturesOut.isPanningRef.current, false);
    assert.equal(tracker.count("mousemove"), 0, "blur removes middle-mouse mousemove");
    assert.equal(tracker.count("mouseup"), 0, "blur removes middle-mouse mouseup");
    assert.equal(document.body.style.cursor, "crosshair");
    assert.equal(document.body.style.userSelect, "text");

    // 3d. Unmount mid-pan cleans up EVERYTHING (0 active window listeners, body styles restored)
    await act(async () => {
      surface.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 1, buttons: 4, clientX: 10, clientY: 10 }));
    });
    assert.equal(document.body.style.cursor, "grabbing");
    assert.equal(document.body.style.userSelect, "none");
    await act(async () => {
      root.unmount();
    });
    assert.equal(document.body.style.cursor, "crosshair", "unmount mid-pan restores body cursor");
    assert.equal(document.body.style.userSelect, "text", "unmount mid-pan restores body userSelect");
    assert.equal(tracker.count(), 0, `unmount removes all window listeners (leftover: ${tracker.snapshot().join(", ")})`);

    tracker.restore();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    mount.remove();
    checks.push("3. useCanvasGestures cleanup on pointercancel, blur, and unmount");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. useDrag cleanup on pointercancel/blur/Escape/unmount + PR #144 invariants
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const tracker = instrumentWindowListeners([
      "pointermove",
      "pointerup",
      "pointercancel",
      "blur",
      "keydown",
    ]);

    const note: NoteItem = {
      id: "n-1",
      kind: "note",
      x: 100,
      y: 50,
      width: 200,
      height: 120,
      zIndex: 1,
      locked: false,
      text: "hello",
      color: "#FFFFFF",
    };
    const refItem: ReferenceItem = {
      id: "r-1",
      kind: "reference",
      x: 400,
      y: 80,
      width: 240,
      height: 160,
      zIndex: 2,
      locked: false,
      imageUrl: "https://example.com/a.png",
    };

    let latestState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [note, refItem],
    });
    let latestDispatch: React.Dispatch<Parameters<typeof canvasReducer>[1]> | null = null;
    let cancelCount = 0;

    function DragLifecycleHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, latestState);
      latestState = state;
      latestDispatch = dispatch;

      const startPosRef = React.useRef<{ itemId: string; x: number; y: number } | null>(null);
      const drag = useDrag({
        zoom: 1,
        onDragStart: (itemId, startPos) => {
          startPosRef.current = { itemId, x: startPos.x, y: startPos.y };
        },
        onDragMove: (itemId, pos) => {
          dispatch({ type: "MOVE_ITEM", itemId, x: pos.x, y: pos.y });
        },
        onDragCancel: (itemId, orig) => {
          cancelCount += 1;
          const start = startPosRef.current;
          startPosRef.current = null;
          dispatch({
            type: "SET_ITEM_POSITIONS",
            positions: [start ?? { itemId, x: orig.x, y: orig.y }],
          });
        },
        onDragEnd: (itemId, finalPos) => {
          const start = startPosRef.current ?? { itemId, x: finalPos.x, y: finalPos.y };
          startPosRef.current = null;
          dispatch({
            type: "COMMIT_ITEM_DRAG",
            description: "Moved item",
            startPositions: [start],
            finalPositions: [{ itemId, x: finalPos.x, y: finalPos.y }],
          });
        },
      });

      const n = state.items.find((i) => i.id === "n-1") as NoteItem;
      const r = state.items.find((i) => i.id === "r-1") as ReferenceItem;
      return React.createElement(
        "div",
        null,
        React.createElement("div", {
          "data-testid": "drag-note",
          onPointerDown: (e: React.PointerEvent) => drag.onPointerDown(e, n.id, n.x, n.y),
        }),
        React.createElement("div", {
          "data-testid": "drag-ref",
          onPointerDown: (e: React.PointerEvent) => drag.onPointerDown(e, r.id, r.x, r.y),
        }),
      );
    }

    document.body.style.cursor = "default";
    document.body.style.userSelect = "auto";

    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root = createRoot(mount);
    await act(async () => {
      root.render(React.createElement(DragLifecycleHarness));
    });
    const dragNoteEl = mount.querySelector('[data-testid="drag-note"]') as HTMLDivElement;
    const dragRefEl = mount.querySelector('[data-testid="drag-ref"]') as HTMLDivElement;

    // Seed a real move + Undo so Redo is pending
    await act(async () => {
      dragNoteEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 60, clientY: 40 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 60, clientY: 40 }));
    });
    assert.equal((latestState.items[0] as NoteItem).x, 150);
    await act(async () => {
      latestDispatch!({ type: "UNDO" });
    });
    assert.equal((latestState.items[0] as NoteItem).x, 100);
    assert.equal(canRedoState(latestState), true, "Redo is pending before cancel tests");

    // 4a. Blur mid-drag (e.g. Alt-Tab) with mid-drag async reference tags:
    //     snaps item back, preserves tags & pending Redo, removes listeners, restores body style
    await act(async () => {
      dragRefEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 180, clientY: 150 }));
      latestDispatch!({
        type: "UPDATE_ITEM",
        itemId: "r-1",
        changes: { extracted: { colors: ["#111"], fonts: ["Inter"], tags: ["blur-safe"] } } as Partial<ReferenceItem>,
      });
    });
    assert.equal(document.body.style.cursor, "grabbing");
    assert.equal(document.body.style.userSelect, "none");
    assert.equal(tracker.count(), 5, "all 5 window drag listeners attached during active drag");

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      // Subsequent Escape after blur must be a no-op (idempotent cleanup)
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(cancelCount, 1, "blur cancels once; subsequent Escape is a no-op");
    assert.equal(tracker.count(), 0, "blur removes all 5 window drag listeners");
    assert.equal(document.body.style.cursor, "default", "blur restores body cursor");
    assert.equal(document.body.style.userSelect, "auto", "blur restores body userSelect");
    const refAfterBlur = latestState.items.find((i) => i.id === "r-1") as ReferenceItem;
    assert.equal(refAfterBlur.x, 400, "blur restores original x");
    assert.equal(refAfterBlur.y, 80, "blur restores original y");
    assert.deepEqual(refAfterBlur.extracted?.tags, ["blur-safe"], "blur cancel preserves mid-drag tags");
    assert.equal(canRedoState(latestState), true, "blur cancel preserves pending Redo");

    // 4b. pointercancel mid-drag cleans up & preserves pending Redo
    await act(async () => {
      dragNoteEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 90, clientY: 70 }));
      window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
    });
    assert.equal(tracker.count(), 0, "pointercancel removes all window drag listeners");
    assert.equal(document.body.style.cursor, "default");
    assert.equal(document.body.style.userSelect, "auto");
    assert.equal((latestState.items[0] as NoteItem).x, 100);
    assert.equal(canRedoState(latestState), true, "pointercancel preserves pending Redo");

    // 4c. No-op drag back to exact origin preserves pending Redo & cleans up
    await act(async () => {
      dragNoteEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 80, clientY: 80 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    });
    assert.equal(tracker.count(), 0);
    assert.equal(document.body.style.cursor, "default");
    assert.equal(document.body.style.userSelect, "auto");
    assert.equal(canRedoState(latestState), true, "no-op drag back to origin preserves pending Redo");

    // 4d. Capture-phase Escape preemption: an earlier bubble-phase window keydown listener
    //     (simulating useCanvasKeyboard) must NOT see an un-prevented Escape during active drag.
    let bubbleEscapeFiredDuringDrag = 0;
    const simulatedCanvasKeyboardDrag = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        bubbleEscapeFiredDuringDrag += 1;
      }
    };
    window.addEventListener("keydown", simulatedCanvasKeyboardDrag);
    await act(async () => {
      dragNoteEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 90, clientY: 70 }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    window.removeEventListener("keydown", simulatedCanvasKeyboardDrag);
    assert.equal(
      bubbleEscapeFiredDuringDrag,
      0,
      "useDrag capture-phase Escape must preempt earlier bubble-phase window keydown listeners",
    );
    assert.equal((latestState.items[0] as NoteItem).x, 100, "Escape restores original x");
    assert.equal(canRedoState(latestState), true, "Escape preserves pending Redo");

    // 4e. Unmount mid-drag removes all window listeners & restores body style
    await act(async () => {
      dragNoteEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 80, clientY: 80 }));
    });
    assert.equal(document.body.style.cursor, "grabbing");
    assert.equal(document.body.style.userSelect, "none");
    assert.equal(tracker.count(), 5);
    await act(async () => {
      root.unmount();
    });
    assert.equal(tracker.count(), 0, `unmount mid-drag removes all listeners (leftover: ${tracker.snapshot().join(", ")})`);
    assert.equal(document.body.style.cursor, "default", "unmount mid-drag restores body cursor");
    assert.equal(document.body.style.userSelect, "auto", "unmount mid-drag restores body userSelect");

    tracker.restore();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    mount.remove();
    checks.push("4. useDrag cleanup on pointercancel/blur/Escape/unmount + PR #144 redo invariants");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. useResize cleanup on pointercancel/blur/Escape/unmount + history safety
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const tracker = instrumentWindowListeners([
      "pointermove",
      "pointerup",
      "pointercancel",
      "blur",
      "keydown",
    ]);

    const refItem: ReferenceItem = {
      id: "resize-ref",
      kind: "reference",
      x: 50,
      y: 60,
      width: 200,
      height: 100,
      zIndex: 1,
      locked: false,
      imageUrl: "https://example.com/r.png",
    };

    let latestState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [refItem],
    });
    let latestDispatch: React.Dispatch<Parameters<typeof canvasReducer>[1]> | null = null;

    function ResizeLifecycleHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, latestState);
      latestState = state;
      latestDispatch = dispatch;

      const itemsRef = React.useRef(state.items);
      itemsRef.current = state.items;
      const pushedRef = React.useRef(false);
      const startBoundsRef = React.useRef<{ x: number; y: number; width: number; height: number } | null>(null);

      const resize = useResize({
        zoom: 1,
        onResizeStart: (itemId) => {
          const item = itemsRef.current.find((i) => i.id === itemId);
          startBoundsRef.current = item
            ? { x: item.x, y: item.y, width: item.width, height: item.height }
            : null;
          pushedRef.current = false;
        },
        onResize: (itemId, bounds) => {
          if (!pushedRef.current) {
            pushedRef.current = true;
            dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
          }
          dispatch({ type: "UPDATE_ITEM", itemId, changes: bounds });
        },
        onResizeCancel: (itemId, originalBounds) => {
          const pushed = pushedRef.current;
          pushedRef.current = false;
          startBoundsRef.current = null;
          if (pushed) {
            dispatch({ type: "UPDATE_ITEM", itemId, changes: originalBounds });
            dispatch({ type: "DROP_NOOP_HISTORY" });
          }
        },
        onResizeEnd: (itemId, bounds) => {
          const start = startBoundsRef.current;
          const pushed = pushedRef.current;
          pushedRef.current = false;
          startBoundsRef.current = null;
          if (pushed) {
            dispatch({ type: "UPDATE_ITEM", itemId, changes: bounds });
            dispatch({ type: "DROP_NOOP_HISTORY" });
          } else if (
            !start ||
            Math.abs(bounds.x - start.x) > 0.01 ||
            Math.abs(bounds.y - start.y) > 0.01 ||
            Math.abs(bounds.width - start.width) > 0.01 ||
            Math.abs(bounds.height - start.height) > 0.01
          ) {
            dispatch({ type: "PUSH_HISTORY", description: "Resized reference" });
            dispatch({ type: "UPDATE_ITEM", itemId, changes: bounds });
          }
        },
      });

      const current = state.items[0] as ReferenceItem;
      return React.createElement("div", {
        "data-testid": "resize-handle-br",
        onPointerDown: (e: React.PointerEvent) =>
          resize.onHandlePointerDown(
            e,
            current.id,
            "bottom-right",
            current.x,
            current.y,
            current.width,
            current.height,
          ),
      });
    }

    document.body.style.cursor = "pointer";
    document.body.style.userSelect = "text";

    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root = createRoot(mount);
    await act(async () => {
      root.render(React.createElement(ResizeLifecycleHarness));
    });
    const handle = mount.querySelector('[data-testid="resize-handle-br"]') as HTMLDivElement;

    // 5a. 0px click on resize handle must NOT push history
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
    });
    assert.equal(document.body.style.cursor, "nwse-resize");
    assert.equal(document.body.style.userSelect, "none");
    await act(async () => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
    });
    assert.equal(tracker.count(), 0);
    assert.equal(document.body.style.cursor, "pointer");
    assert.equal(document.body.style.userSelect, "text");
    assert.equal(latestState.history.entries.length, 0, "0px resize handle click must push 0 history entries");

    // 5b. Resize + Escape cancels back to original bounds and drops no-op history
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 350, clientY: 210, shiftKey: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(tracker.count(), 0, "Escape removes all window resize listeners");
    assert.equal(document.body.style.cursor, "pointer");
    assert.equal(document.body.style.userSelect, "text");
    assert.equal(latestState.items[0]!.width, 200, "Escape restores original width");
    assert.equal(latestState.items[0]!.height, 100, "Escape restores original height");
    assert.equal(latestState.history.entries.length, 0, "Escape-cancelled resize leaves 0 history entries");

    // 5c. Resize + pointercancel restores bounds, cleans listeners & body styles
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 350, clientY: 210, shiftKey: true }));
      window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
    });
    assert.equal(tracker.count(), 0, "pointercancel removes all window resize listeners");
    assert.equal(document.body.style.cursor, "pointer");
    assert.equal(document.body.style.userSelect, "text");
    assert.equal(latestState.items[0]!.width, 200);
    assert.equal(latestState.history.entries.length, 0);

    // 5d. Resize + window blur restores bounds, cleans listeners & body styles
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 310, clientY: 200, shiftKey: true }));
      window.dispatchEvent(new Event("blur"));
    });
    assert.equal(tracker.count(), 0, "blur removes all window resize listeners");
    assert.equal(document.body.style.cursor, "pointer");
    assert.equal(document.body.style.userSelect, "text");
    assert.equal(latestState.items[0]!.width, 200);
    assert.equal(latestState.history.entries.length, 0);

    // 5e. Real resize commits 1 history entry; Undo restores pre-resize bounds; 0px click preserves Redo
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 350, clientY: 220, shiftKey: true }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 350, clientY: 220, shiftKey: true }));
    });
    assert.equal(latestState.items[0]!.width, 300);
    assert.equal(latestState.items[0]!.height, 160);
    assert.equal(canUndoState(latestState), true);
    await act(async () => {
      latestDispatch!({ type: "UNDO" });
    });
    assert.equal(latestState.items[0]!.width, 200);
    assert.equal(latestState.items[0]!.height, 100);
    assert.equal(canRedoState(latestState), true);
    // 0px handle click preserves pending Redo
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
    });
    assert.equal(canRedoState(latestState), true, "0px resize handle click must preserve pending Redo");

    // 5f. Capture-phase Escape preemption: earlier bubble-phase window keydown listener
    //     (simulating useCanvasKeyboard) must NOT fire un-prevented during active resize.
    let bubbleEscapeFiredDuringResize = 0;
    const simulatedCanvasKeyboardResize = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        bubbleEscapeFiredDuringResize += 1;
      }
    };
    window.addEventListener("keydown", simulatedCanvasKeyboardResize);
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 320, clientY: 200, shiftKey: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    window.removeEventListener("keydown", simulatedCanvasKeyboardResize);
    assert.equal(
      bubbleEscapeFiredDuringResize,
      0,
      "useResize capture-phase Escape must preempt earlier bubble-phase window keydown listeners",
    );
    assert.equal(latestState.items[0]!.width, 200, "Escape restores original width");
    assert.equal(latestState.items[0]!.height, 100, "Escape restores original height");

    // 5g. 0-delta pointermove (exact start coords) and MIN_SIZE-clamped inward move
    //     must NOT call onResize, push history, or truncate pending Redo.
    // Re-seed pending Redo first (after 5f pushed+dropped history, seed a fresh undoable resize)
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 330, clientY: 210, shiftKey: true }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 330, clientY: 210, shiftKey: true }));
    });
    await act(async () => {
      latestDispatch!({ type: "UNDO" });
    });
    assert.equal(canRedoState(latestState), true, "Redo pending before 0-delta pointermove test");
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      // Zero-delta pointermove (exact start coordinates)
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 250, clientY: 160, shiftKey: true }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 250, clientY: 160, shiftKey: true }));
    });
    assert.equal(canRedoState(latestState), true, "0-delta pointermove during resize must preserve pending Redo");

    // Shrink item to MIN_SIZE (40x40), then seed pending Redo at 40x40, then drag further inward
    await act(async () => {
      latestDispatch!({ type: "UPDATE_ITEM", itemId: "resize-ref", changes: { width: 40, height: 40 } });
      latestDispatch!({ type: "PUSH_HISTORY", description: "Seed redo at min size" });
      latestDispatch!({ type: "UPDATE_ITEM", itemId: "resize-ref", changes: { width: 80, height: 80 } });
      latestDispatch!({ type: "UNDO" });
    });
    assert.equal(latestState.items[0]!.width, 40);
    assert.equal(latestState.items[0]!.height, 40);
    assert.equal(canRedoState(latestState), true, "Redo pending at MIN_SIZE");
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 90, clientY: 100 }));
      // Drag further inward while already clamped at MIN_SIZE (40x40)
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 60, clientY: 70, shiftKey: true }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 60, clientY: 70, shiftKey: true }));
    });
    assert.equal(latestState.items[0]!.width, 40);
    assert.equal(latestState.items[0]!.height, 40);
    assert.equal(canRedoState(latestState), true, "MIN_SIZE-clamped inward resize must preserve pending Redo");

    // 5h. Unmount mid-resize removes all 5 window listeners & restores body style
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 250, clientY: 160 }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 300, clientY: 200, shiftKey: true }));
    });
    assert.equal(tracker.count(), 5);
    assert.equal(document.body.style.cursor, "nwse-resize");
    assert.equal(document.body.style.userSelect, "none");
    await act(async () => {
      root.unmount();
    });
    assert.equal(tracker.count(), 0, `unmount mid-resize removes all listeners (leftover: ${tracker.snapshot().join(", ")})`);
    assert.equal(document.body.style.cursor, "pointer", "unmount mid-resize restores body cursor");
    assert.equal(document.body.style.userSelect, "text", "unmount mid-resize restores body userSelect");

    tracker.restore();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    mount.remove();
    checks.push("5. useResize cleanup on pointercancel/blur/Escape/unmount + history safety");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. Overlapping gesture body-style ownership (non-clobbering stack)
  // ═══════════════════════════════════════════════════════════════════════════
  {
    document.body.style.cursor = "wait";
    document.body.style.userSelect = "auto";

    const releasePan = acquireBodyGestureStyle({ cursor: "grabbing", userSelect: "none" });
    assert.equal(document.body.style.cursor, "grabbing");
    assert.equal(document.body.style.userSelect, "none");

    const releaseResize = acquireBodyGestureStyle({ cursor: "ew-resize", userSelect: "none" });
    assert.equal(document.body.style.cursor, "ew-resize");
    assert.equal(document.body.style.userSelect, "none");

    // Releasing pan while resize is still active must NOT clobber resize's cursor/userSelect
    releasePan();
    releasePan(); // idempotent
    assert.equal(document.body.style.cursor, "ew-resize", "out-of-order release must not clobber active gesture cursor");
    assert.equal(document.body.style.userSelect, "none", "out-of-order release must not clobber active gesture userSelect");

    // Releasing final gesture restores original base values
    releaseResize();
    assert.equal(document.body.style.cursor, "wait", "final release restores pre-gesture body cursor");
    assert.equal(document.body.style.userSelect, "auto", "final release restores pre-gesture body userSelect");

    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    checks.push("6. acquireBodyGestureStyle non-clobbering stack & base restoration");
  }

  happyWindow.close();
  console.log(`\nPASS canvas-gestures-lifecycle-proof (${checks.length} checks):`);
  for (const c of checks) {
    console.log(`  ok  ${c}`);
  }
}

main().catch((err) => {
  console.error("FAIL canvas-gestures-lifecycle-proof:", err);
  process.exit(1);
});
