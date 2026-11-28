/**
 * Proof: canvas shortcuts leave keys to the inspector and other focused controls.
 *
 * Registers a happy-dom window as the global DOM, mounts a React harness with react-dom/client that
 * calls the real `useCanvasKeyboard` and `useCanvasGestures` on a real UnifiedCanvasState (an
 * artboard whose section has three siblings, the middle one selected) with a spy `dispatch`, plus
 * the real `ColorPickerPopover`. It focuses each target and fires real `keydown`/`keyup` events
 * from it. Checks:
 *
 *   (a) the classifier (`classifyKeyboardTarget`, `resolveKeyboardTarget`, `hasKeyboardFocus`,
 *       `shouldCanvasHandleKey`) puts each kind of element in the right scope;
 *   (b) from an inspector button, radio group, radio and select: Escape, Tab, arrows, Cmd+arrows,
 *       Delete and V do nothing, with keyboard or mouse focus; Cmd/Ctrl+Z undoes and Cmd+Shift+Z
 *       redoes;
 *   (c) from body: Escape, Tab, Cmd+Arrow and Delete each dispatch their canvas action;
 *   (d) from a design `<button data-node-id>` rendered on the canvas: Escape, Tab and Cmd+Arrow
 *       still dispatch canvas actions (design content is canvas, not a control);
 *   (e) from a keyboard-focused toolbar button: Tab, Escape and Enter do nothing; from a
 *       mouse-focused one they reach the canvas; V and Delete work either way;
 *   (f) from an input: nothing;
 *   (g) the color picker opened from the inspector carries the inspector marker, so its swatches
 *       pass nothing but undo/redo; opened elsewhere it does not; its Escape closes it without the
 *       canvas walking the selection up;
 *   (h) Space-to-pan (`useCanvasGestures`) holds only for Space the canvas owns; an inspector button
 *       keeps Space (no preventDefault), and keyup always clears the held state.
 *   (i) Arrow nudges use the effective breakpoint, preserve fractional positions, and coalesce
 *       only while the original undo entry is current.
 *
 * Focus modality comes from `installFocusModalityTracking` (installed by the hook), driven here by
 * real events: "mouse" focus dispatches pointerdown and mousedown on the element, then focuses it;
 * "keyboard" focus calls `.focus()` with no pointerdown, as Tab or roving focus does. (Real Chrome
 * turns `:focus-visible` on as soon as a key is pressed, so the module does not read it.)
 *
 * Runs offline with no browser. Run: npm run proof:canvas-keyboard-scope
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";

// ─── Global DOM ────────────────────────────────────────────────────────────────

const happyWindow = new Window({ url: "http://localhost:3000/canvas-v1" });
const globalKeys = [
  "window",
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLCanvasElement",
  "HTMLIFrameElement",
  "SVGElement",
  "Text",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "FocusEvent",
  "EventTarget",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;
for (const key of globalKeys) {
  const value = key === "window" ? happyWindow : (happyWindow as unknown as Record<string, unknown>)[key];
  if (value === undefined) continue;
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: happyWindow.navigator, configurable: true, writable: true });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });

// framer-motion drives happy-dom's Web Animations, whose cancel on unmount rejects with an unhandled
// AbortError. Without Element.animate it falls back to JS-driven values, which is all this proof needs.
delete (happyWindow.Element.prototype as unknown as { animate?: unknown }).animate;

type Action = { type: string; [key: string]: unknown };

async function main() {
  const React = await import("react");
  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { useCanvasKeyboard } = await import("../app/canvas-v1/hooks/useCanvasKeyboard");
  const { useCanvasGestures } = await import("../app/canvas-v1/hooks/useCanvasGestures");
  const { ColorPickerPopover } = await import("../app/canvas-v1/components/ColorPickerPopover");
  const {
    classifyKeyboardTarget,
    resolveKeyboardTarget,
    shouldCanvasHandleKey,
    hasKeyboardFocus,
    installFocusModalityTracking,
    STUDIO_INSPECTOR_ATTRIBUTE,
    STUDIO_INSPECTOR_SELECTOR,
  } = await import("../app/canvas-v1/hooks/canvas-keyboard-scope");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const { getNodeTree } = await import("../lib/canvas/canvas-item-conversion");
  const { findDesignNodeById } = await import("../lib/canvas/design-node");
  type ReducerState = ReturnType<typeof createInitialReducerState>;
  type State = import("../lib/canvas/unified-canvas-state").UnifiedCanvasState;
  type DesignNode = import("../lib/canvas/design-node").DesignNode;

  const doc = happyWindow.document as unknown as Document;
  let failures = 0;
  const check = async (label: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      console.log(`PASS  ${label}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL  ${label}\n      ${error instanceof Error ? error.message.split("\n").join("\n      ") : String(error)}`);
    }
  };

  // ─── Fixture DOM ──────────────────────────────────────────────────────────

  doc.body.innerHTML = `
    <div class="editor-shell" id="shell">
      <div id="toolbar"><button id="toolbar-button" type="button">Select</button></div>
      <div id="canvas" data-canvas-item-id="ab">
        <div data-node-id="root">
          <div data-node-id="section">
            <div data-node-id="a" id="design-text"><span id="design-span">A</span></div>
            <button data-node-id="b" id="design-button" type="button">B</button>
            <div data-node-id="c" id="design-editing" contenteditable="true">C</div>
          </div>
        </div>
      </div>
      <aside id="inspector" ${STUDIO_INSPECTOR_ATTRIBUTE}="" class="editor-inspector">
        <button id="inspector-button" type="button">Toggle</button>
        <div id="inspector-radiogroup" role="radiogroup" tabindex="0">
          <div id="inspector-radio" role="radio" aria-checked="true" tabindex="0">Row</div>
          <div role="radio" aria-checked="false" tabindex="-1">Column</div>
        </div>
        <select id="inspector-select"><option>Fixed</option><option>Hug</option></select>
        <div data-node-id="b" id="inspector-preview" tabindex="0">preview</div>
        <button id="inspector-swatch-anchor" type="button">Fill</button>
      </aside>
      <button id="toolbar-swatch-anchor" type="button">Text color</button>
      <input id="input" />
      <a id="link" href="#x">Docs</a>
      <div role="tree" id="layer-tree">
        <button id="layer-row" role="treeitem" type="button">Layer</button>
        <button id="layer-row-2" role="treeitem" type="button">Layer 2</button>
      </div>
      <div role="menu"><button id="menu-item" type="button">Rename</button></div>
      <div role="dialog"><button id="dialog-button" type="button">OK</button></div>
      <div role="slider" id="slider" tabindex="0"></div>
      <div contenteditable="true" id="editable-host">text
        <span contenteditable="false" id="editable-island"><button id="island-button" type="button">chip</button></span>
      </div>
      <div id="pan-container"></div>
      <div id="harness"></div>
      <div id="picker-harness"></div>
    </div>
  `;
  const byId = (id: string) => {
    const el = doc.getElementById(id);
    assert.ok(el, `missing #${id}`);
    return el as HTMLElement;
  };
  const focusWith = (el: HTMLElement | null, modality: "keyboard" | "mouse") => {
    const active = doc.activeElement as HTMLElement | null;
    if (active && active !== doc.body) active.blur();
    if (el && modality === "mouse") {
      el.dispatchEvent(new happyWindow.PointerEvent("pointerdown", { bubbles: true, cancelable: true }) as unknown as Event);
      el.dispatchEvent(new happyWindow.MouseEvent("mousedown", { bubbles: true, cancelable: true }) as unknown as Event);
    }
    if (el) el.focus();
    assert.equal(doc.activeElement, el ?? doc.body, `focus did not land on ${el?.id ?? "body"}`);
  };

  // ─── (a) classifier ───────────────────────────────────────────────────────

  await check("(a) classifier buckets each target", () => {
    const expected: Record<string, string> = {
      input: "text-entry",
      "inspector-select": "text-entry",
      "design-editing": "text-entry",
      "editable-host": "text-entry",
      "menu-item": "text-entry",
      "dialog-button": "text-entry",
      slider: "text-entry",
      "inspector-button": "inspector",
      "inspector-radiogroup": "inspector",
      "inspector-radio": "inspector",
      "inspector-preview": "inspector",
      "design-button": "canvas",
      "design-text": "canvas",
      "design-span": "canvas",
      canvas: "canvas",
      "editable-island": "canvas",
      "island-button": "control",
      "toolbar-button": "control",
      link: "control",
      "layer-row": "control",
    };
    for (const [id, scope] of Object.entries(expected)) {
      assert.equal(classifyKeyboardTarget(byId(id)), scope, `#${id}`);
    }
    assert.equal(classifyKeyboardTarget(doc.body), "canvas", "body");
    assert.equal(classifyKeyboardTarget(null), "canvas", "null");
  });

  await check("(a) target resolution falls back to the focused element", () => {
    focusWith(byId("inspector-button"), "keyboard");
    assert.equal(resolveKeyboardTarget(happyWindow as unknown as EventTarget, doc), byId("inspector-button"), "window target");
    assert.equal(resolveKeyboardTarget(doc as unknown as EventTarget, doc), byId("inspector-button"), "document target");
    assert.equal(resolveKeyboardTarget(doc.body, doc), byId("inspector-button"), "body target");
    assert.equal(resolveKeyboardTarget(byId("input"), doc), byId("input"), "element target wins");
    focusWith(null, "keyboard");
  });

  await check("(a) focus modality tracking: pointer vs keyboard focus, idempotent install", () => {
    focusWith(byId("toolbar-button"), "mouse");
    assert.equal(hasKeyboardFocus(byId("toolbar-button")), true, "no tracker installed: unknown counts as keyboard");
    const releaseA = installFocusModalityTracking(doc);
    const releaseB = installFocusModalityTracking(doc);
    try {
      focusWith(byId("toolbar-button"), "keyboard");
      assert.equal(hasKeyboardFocus(byId("toolbar-button")), true, "keyboard focus");
      focusWith(byId("toolbar-button"), "mouse");
      assert.equal(hasKeyboardFocus(byId("toolbar-button")), false, "mouse focus");
      byId("toolbar-button").click();
      assert.equal(hasKeyboardFocus(byId("toolbar-button")), false, "synthetic click keeps pointer focus");
      byId("layer-row").focus();
      assert.equal(hasKeyboardFocus(byId("layer-row")), true, "programmatic focus after pointer focus elsewhere");
      byId("layer-row").click();
      assert.equal(hasKeyboardFocus(byId("layer-row")), true, "synthetic click does not mark pointer focus");
      // Pointerdown on the already-focused element (no focusin follows): it is pointer-focused now.
      byId("layer-row").dispatchEvent(new happyWindow.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
      assert.equal(hasKeyboardFocus(byId("layer-row")), false, "pointerdown on the focused element");
      releaseA();
      releaseA();
      focusWith(byId("toolbar-button"), "mouse");
      assert.equal(hasKeyboardFocus(byId("toolbar-button")), false, "still tracking after one of two releases");
      releaseB();
      assert.equal(hasKeyboardFocus(byId("toolbar-button")), true, "tracker removed after the last release");
    } finally {
      releaseA();
      releaseB();
    }
    focusWith(null, "keyboard");
  });

  const releaseUnitTracker = installFocusModalityTracking(doc);
  await check("(a) shouldCanvasHandleKey per scope", () => {
    const ev = (target: EventTarget, key: string, mods: Partial<KeyboardEvent> = {}) =>
      ({ target, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;
    assert.equal(shouldCanvasHandleKey(ev(byId("input"), "z", { metaKey: true }), doc), false, "input: Cmd+Z");
    assert.equal(shouldCanvasHandleKey(ev(byId("inspector-button"), "z", { metaKey: true }), doc), true, "inspector: Cmd+Z");
    assert.equal(shouldCanvasHandleKey(ev(byId("inspector-button"), "Z", { ctrlKey: true, shiftKey: true }), doc), true, "inspector: Ctrl+Shift+Z");
    assert.equal(shouldCanvasHandleKey(ev(byId("inspector-button"), "d", { metaKey: true }), doc), false, "inspector: Cmd+D");
    assert.equal(shouldCanvasHandleKey(ev(byId("inspector-button"), "Delete"), doc), false, "inspector: Delete");
    const controlKeys = ["Escape", "Tab", "Enter", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];
    focusWith(byId("toolbar-button"), "keyboard");
    for (const key of controlKeys) {
      assert.equal(shouldCanvasHandleKey(ev(byId("toolbar-button"), key), doc), false, `keyboard-focused control: ${JSON.stringify(key)}`);
    }
    focusWith(byId("toolbar-button"), "mouse");
    for (const key of controlKeys) {
      assert.equal(shouldCanvasHandleKey(ev(byId("toolbar-button"), key), doc), true, `mouse-focused control: ${JSON.stringify(key)}`);
    }
    focusWith(byId("design-button"), "keyboard");
    for (const key of controlKeys) {
      assert.equal(shouldCanvasHandleKey(ev(byId("design-button"), key), doc), true, `design button: ${JSON.stringify(key)}`);
    }
    focusWith(byId("toolbar-button"), "keyboard");
    for (const key of ["v", "Delete", "Backspace"]) {
      assert.equal(shouldCanvasHandleKey(ev(byId("toolbar-button"), key), doc), true, `control: ${key}`);
    }
    assert.equal(shouldCanvasHandleKey(ev(byId("toolbar-button"), "d", { metaKey: true }), doc), true, "control: Cmd+D");
    focusWith(null, "keyboard");
  });

  releaseUnitTracker();
  focusWith(byId("toolbar-button"), "mouse");
  assert.equal(hasKeyboardFocus(byId("toolbar-button")), true, "tracker leaked past the unit checks");
  focusWith(null, "keyboard");

  // ─── Harness: the real hooks on a real canvas state (useCanvasKeyboard installs tracking) ────

  const node = (id: string, children?: DesignNode[]): DesignNode =>
    ({ id, type: children ? "frame" : "text", name: id, style: {}, ...(children ? { children } : { content: id }) }) as DesignNode;
  const state: State = {
    ...createEmptyCanvas(),
    items: [
      {
        id: "ab",
        kind: "artboard",
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        zIndex: 1,
        locked: false,
        siteId: "site",
        breakpoint: "desktop",
        name: "Desktop",
        pageTree: node("root", [node("section", [node("a"), node("b"), node("c")])]),
      },
    ],
    selection: { selectedItemIds: ["ab"], activeItemId: "ab", selectedNodeId: "b", selectedNodeIds: ["b"] },
  } as State;

  const dispatched: Action[] = [];
  const tools: string[] = [];
  const toggles: string[] = [];
  let gestures: ReturnType<typeof useCanvasGestures> | null = null;
  function Harness() {
    useCanvasKeyboard({
      state,
      dispatch: (action) => dispatched.push(action as Action),
      onToggleLayers: () => toggles.push("layers"),
      onToggleInspector: () => toggles.push("inspector"),
      onFocusPrompt: () => toggles.push("prompt"),
      onSetActiveTool: (tool) => tools.push(tool),
      zoomToFit: () => toggles.push("zoomToFit"),
      zoomToSelection: () => toggles.push("zoomToSelection"),
    });
    gestures = useCanvasGestures({ onPan: () => {}, onZoom: () => {}, currentZoom: 1, activeTool: "select" });
    return null;
  }
  const root = createRoot(byId("harness"));
  await act(async () => root.render(React.createElement(Harness)));
  assert.ok(gestures, "useCanvasGestures did not run");
  const gesturesOut = gestures as ReturnType<typeof useCanvasGestures>;
  (gesturesOut.containerRef as { current: HTMLDivElement | null }).current = byId("pan-container") as HTMLDivElement;

  type Press = { key: string; code?: string; meta?: boolean; ctrl?: boolean; shift?: boolean };
  type Focus = "keyboard" | "mouse";
  const label = (p: Press) => `${p.meta ? "Cmd+" : ""}${p.ctrl ? "Ctrl+" : ""}${p.shift ? "Shift+" : ""}${p.key === " " ? "Space" : p.key}`;
  const fire = (target: HTMLElement, type: "keydown" | "keyup", p: Press) => {
    const event = new happyWindow.KeyboardEvent(type, {
      key: p.key,
      code: p.code ?? "",
      metaKey: p.meta ?? false,
      ctrlKey: p.ctrl ?? false,
      shiftKey: p.shift ?? false,
      bubbles: true,
      cancelable: true,
    }) as unknown as KeyboardEvent;
    target.dispatchEvent(event);
    return event;
  };
  /** Focus `targetId` (or body) by keyboard or mouse, fire the key from it, return what reached the app. */
  const press = (targetId: string | null, p: Press, focus: Focus = "keyboard") => {
    dispatched.length = 0;
    tools.length = 0;
    toggles.length = 0;
    const target = targetId ? byId(targetId) : doc.body;
    focusWith(targetId ? target : null, focus);
    fire(target, "keydown", p);
    return { actions: dispatched.map((a) => a.type), tools: [...tools], toggles: [...toggles], raw: [...dispatched] };
  };
  const where = (targetId: string | null, focus: Focus) => `${targetId ? `#${targetId}` : "body"} (${focus} focus)`;
  const expectNothing = (targetId: string | null, keys: Press[], focus: Focus = "keyboard") => {
    for (const p of keys) {
      const out = press(targetId, p, focus);
      assert.deepEqual(
        { actions: out.actions, tools: out.tools, toggles: out.toggles },
        { actions: [], tools: [], toggles: [] },
        `${label(p)} from ${where(targetId, focus)} reached the canvas`,
      );
    }
  };
  const expectAction = (targetId: string | null, p: Press, type: string, extra: Record<string, unknown> = {}, focus: Focus = "keyboard") => {
    const out = press(targetId, p, focus);
    const hit = out.raw.find((a) => a.type === type);
    assert.ok(hit, `${label(p)} from ${where(targetId, focus)} dispatched [${out.actions.join(", ")}], expected ${type}`);
    for (const [k, v] of Object.entries(extra)) assert.equal(hit[k], v, `${label(p)}: ${type}.${k}`);
  };

  const navKeys: Press[] = [
    { key: "Escape" },
    { key: "Tab" },
    { key: "Tab", shift: true },
    { key: "ArrowLeft" },
    { key: "ArrowRight" },
    { key: "ArrowUp" },
    { key: "ArrowDown" },
  ];
  const cmdArrows: Press[] = [
    { key: "ArrowLeft", meta: true },
    { key: "ArrowRight", meta: true },
    { key: "ArrowUp", meta: true },
    { key: "ArrowDown", meta: true },
  ];

  await check("(c) from body: Escape, Tab, Cmd+Arrow and Delete dispatch canvas actions", () => {
    expectAction(null, { key: "Escape" }, "SELECT_NODE", { nodeId: "section" });
    expectAction(null, { key: "Tab" }, "SELECT_NODE", { nodeId: "c" });
    expectAction(null, { key: "Tab", shift: true }, "SELECT_NODE", { nodeId: "a" });
    expectAction(null, { key: "ArrowRight", meta: true }, "SELECT_NODE", { nodeId: "c" });
    expectAction(null, { key: "ArrowUp", meta: true }, "SELECT_NODE", { nodeId: "section" });
    expectAction(null, { key: "Delete" }, "DELETE_SECTION", { nodeId: "b" });
    expectAction(null, { key: "z", meta: true }, "UNDO");
    const tool = press(null, { key: "v" });
    assert.deepEqual(tool.tools, ["select"], "V from body");
  });

  await check("(b) from an inspector button: navigation, Delete and V do nothing (keyboard or mouse focus); undo/redo pass", () => {
    for (const focus of ["keyboard", "mouse"] as const) {
      expectNothing("inspector-button", [...navKeys, ...cmdArrows, { key: "Delete" }, { key: "Backspace" }, { key: "v" }, { key: "Enter" }, { key: " " }, { key: "d", meta: true }], focus);
      expectAction("inspector-button", { key: "z", meta: true }, "UNDO", {}, focus);
      expectAction("inspector-button", { key: "z", ctrl: true }, "UNDO", {}, focus);
      expectAction("inspector-button", { key: "z", meta: true, shift: true }, "REDO", {}, focus);
      expectAction("inspector-button", { key: "Z", ctrl: true, shift: true }, "REDO", {}, focus);
    }
  });

  await check("(b) from an inspector radio group, radio and select: arrows and Escape do nothing", () => {
    for (const id of ["inspector-radiogroup", "inspector-radio", "inspector-select"]) {
      expectNothing(id, [...navKeys, ...cmdArrows, { key: "Home" }, { key: "End" }, { key: "Delete" }]);
      expectNothing(id, [{ key: "Escape" }, { key: "ArrowRight" }], "mouse");
    }
    expectAction("inspector-radio", { key: "z", meta: true }, "UNDO");
    expectNothing("inspector-select", [{ key: "z", meta: true }]);
  });

  await check("(d) from a design <button data-node-id> on the canvas: canvas actions still fire", () => {
    for (const focus of ["keyboard", "mouse"] as const) {
      expectAction("design-button", { key: "Escape" }, "SELECT_NODE", { nodeId: "section" }, focus);
      expectAction("design-button", { key: "Tab" }, "SELECT_NODE", { nodeId: "c" }, focus);
      expectAction("design-button", { key: "ArrowLeft", meta: true }, "SELECT_NODE", { nodeId: "a" }, focus);
      expectAction("design-button", { key: "Delete" }, "DELETE_SECTION", { nodeId: "b" }, focus);
    }
  });

  await check("(d) from contenteditable design text: nothing (inline text editing owns keys)", () => {
    expectNothing("design-editing", [...navKeys, { key: "Delete" }, { key: "v" }, { key: "z", meta: true }]);
  });

  await check("(e) keyboard-focused toolbar button keeps Tab/Escape/Enter; V and Delete still work", () => {
    expectNothing("toolbar-button", [{ key: "Tab" }, { key: "Tab", shift: true }, { key: "Escape" }, { key: "Enter" }, { key: " " }, { key: "ArrowLeft" }], "keyboard");
    const tool = press("toolbar-button", { key: "v" }, "keyboard");
    assert.deepEqual(tool.tools, ["select"], "V from toolbar button");
    expectAction("toolbar-button", { key: "Delete" }, "DELETE_SECTION", { nodeId: "b" }, "keyboard");
    expectAction("toolbar-button", { key: "z", meta: true }, "UNDO", {}, "keyboard");
    expectNothing("layer-row", [{ key: "Escape" }, { key: "Tab" }], "keyboard");
  });

  await check("(e) mouse-focused toolbar button and layer row pass Escape/Tab to the canvas", () => {
    expectAction("toolbar-button", { key: "Escape" }, "SELECT_NODE", { nodeId: "section" }, "mouse");
    expectAction("toolbar-button", { key: "Tab" }, "SELECT_NODE", { nodeId: "c" }, "mouse");
    expectAction("toolbar-button", { key: "Delete" }, "DELETE_SECTION", { nodeId: "b" }, "mouse");
    const tool = press("toolbar-button", { key: "v" }, "mouse");
    assert.deepEqual(tool.tools, ["select"], "V from mouse-focused toolbar button");
    expectAction("layer-row", { key: "Escape" }, "SELECT_NODE", { nodeId: "section" }, "mouse");
    expectAction("layer-row", { key: "Tab", shift: true }, "SELECT_NODE", { nodeId: "a" }, "mouse");
  });

  await check("(e) mouse-clicked layer row, then the tree's keyboard path moves focus: that row owns Escape", () => {
    // The layers tree's ArrowDown does row.focus(); row.click() and stops propagation (LayersPanelV3).
    const tree = byId("layer-tree");
    const onTreeKey = (event: Event) => {
      if ((event as KeyboardEvent).key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      byId("layer-row-2").focus();
      byId("layer-row-2").click();
    };
    tree.addEventListener("keydown", onTreeKey);
    try {
      expectAction("layer-row", { key: "Escape" }, "SELECT_NODE", { nodeId: "section" }, "mouse");
      dispatched.length = 0;
      fire(byId("layer-row"), "keydown", { key: "ArrowDown" });
      assert.equal(doc.activeElement, byId("layer-row-2"), "tree ArrowDown did not move focus");
      assert.deepEqual(dispatched.map((a) => a.type), [], "tree ArrowDown reached the canvas");
      fire(byId("layer-row-2"), "keydown", { key: "Escape" });
      fire(byId("layer-row-2"), "keydown", { key: "Tab" });
      assert.deepEqual(dispatched.map((a) => a.type), [], "Escape/Tab from a keyboard-focused row reached the canvas");
      // Plain programmatic focus on another row after a mouse click elsewhere: keyboard focus too.
      focusWith(byId("toolbar-button"), "mouse");
      byId("layer-row").focus();
      dispatched.length = 0;
      fire(byId("layer-row"), "keydown", { key: "Escape" });
      assert.deepEqual(dispatched.map((a) => a.type), [], "Escape from a programmatically focused row reached the canvas");
    } finally {
      tree.removeEventListener("keydown", onTreeKey);
    }
  });

  await check("(f) from an input: nothing", () => {
    expectNothing("input", [...navKeys, ...cmdArrows, { key: "Delete" }, { key: "Backspace" }, { key: "v" }, { key: "z", meta: true }]);
  });

  // ─── (g) color picker portaled outside the inspector ──────────────────────

  let pickerClosed = 0;
  const pickerRoot = createRoot(byId("picker-harness"));
  const renderPicker = async (anchorId: string | null) => {
    pickerClosed = 0;
    await act(async () =>
      pickerRoot.render(
        anchorId
          ? React.createElement(ColorPickerPopover, {
              open: true,
              value: "#4B57DB",
              anchorEl: byId(anchorId),
              documentColors: ["#FF0000", "#00FF00"],
              onSelect: () => {},
              onClose: () => {
                pickerClosed += 1;
              },
            })
          : null,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const pickerPopover = () => {
    const canvasEl = byId("shell").querySelector(":scope > div canvas, :scope > [style*='fixed'] canvas");
    const popover = canvasEl?.closest("[style*='fixed']") as HTMLElement | null;
    assert.ok(popover, "color picker did not render into .editor-shell");
    assert.equal(popover.closest("#inspector"), null, "popover is expected to be portaled outside the inspector <aside>");
    return popover;
  };

  await check("(g) color picker opened from the inspector is inspector scope; opened elsewhere it is not", async () => {
    await renderPicker("inspector-swatch-anchor");
    const popover = pickerPopover();
    assert.ok(popover.matches(STUDIO_INSPECTOR_SELECTOR), "popover root lacks the inspector marker");
    const buttons = Array.from(popover.querySelectorAll("button")) as HTMLElement[];
    assert.ok(buttons.length >= 2, `expected swatch buttons in the picker, found ${buttons.length}`);
    const swatch = buttons[0];
    swatch.id = "picker-swatch";
    for (const focus of ["keyboard", "mouse"] as const) {
      expectNothing(
        "picker-swatch",
        [{ key: "Delete" }, { key: "Backspace" }, { key: "c" }, { key: "v" }, { key: "d", meta: true }, ...cmdArrows, { key: "ArrowLeft" }, { key: "Tab" }],
        focus,
      );
    }
    expectAction("picker-swatch", { key: "z", meta: true }, "UNDO");

    await renderPicker("toolbar-swatch-anchor");
    assert.equal(pickerPopover().matches(STUDIO_INSPECTOR_SELECTOR), false, "picker anchored outside the inspector carries the marker");
    await renderPicker(null);
  });

  await check("(g) picker Escape closes it and the canvas does not walk the selection up", async () => {
    await renderPicker("inspector-swatch-anchor");
    const out = press(null, { key: "Escape" });
    assert.equal(pickerClosed, 1, "picker onClose not called");
    assert.deepEqual(out.actions, [], `Escape with the picker open dispatched [${out.actions.join(", ")}]`);
    await renderPicker(null);
    expectAction(null, { key: "Escape" }, "SELECT_NODE", { nodeId: "section" });
  });

  // ─── (h) Space-to-pan ─────────────────────────────────────────────────────

  await check("(h) Space-to-pan holds only for canvas-owned Space; keyup always clears", () => {
    const space: Press = { key: " ", code: "Space" };
    const spaceFrom = (targetId: string | null, focus: Focus) => {
      const target = targetId ? byId(targetId) : doc.body;
      focusWith(targetId ? target : null, focus);
      const down = fire(target, "keydown", space);
      const held = gesturesOut.spaceHeldRef.current;
      fire(target, "keyup", space);
      return { prevented: down.defaultPrevented, held, afterUp: gesturesOut.spaceHeldRef.current };
    };
    assert.deepEqual(spaceFrom(null, "keyboard"), { prevented: true, held: true, afterUp: false }, "body");
    assert.deepEqual(spaceFrom("design-button", "mouse"), { prevented: true, held: true, afterUp: false }, "design button");
    assert.deepEqual(spaceFrom("inspector-button", "mouse"), { prevented: false, held: false, afterUp: false }, "inspector button");
    assert.deepEqual(spaceFrom("inspector-radio", "keyboard"), { prevented: false, held: false, afterUp: false }, "inspector radio");
    assert.deepEqual(spaceFrom("toolbar-button", "keyboard"), { prevented: false, held: false, afterUp: false }, "keyboard-focused toolbar button");
    assert.deepEqual(spaceFrom("input", "keyboard"), { prevented: false, held: false, afterUp: false }, "input");

    // Held on the canvas, released while focus sits in the inspector: still cleared.
    focusWith(null, "keyboard");
    fire(doc.body, "keydown", space);
    assert.equal(gesturesOut.spaceHeldRef.current, true, "Space on body did not hold");
    focusWith(byId("inspector-button"), "mouse");
    fire(byId("inspector-button"), "keyup", space);
    assert.equal(gesturesOut.spaceHeldRef.current, false, "keyup in the inspector left Space held");

    // ComposeDocumentViewV6 keeps its own space-held flag for hover suppression; it uses the same rule.
    const compose = readFileSync("app/canvas-v1/components/ComposeDocumentViewV6.tsx", "utf8");
    const spaceBlock = compose.slice(compose.indexOf("const spaceHeldRef = React.useRef(false);"), compose.indexOf("window.addEventListener(\"keyup\", onKeyUp);"));
    assert.ok(/if \(!shouldCanvasHandleKey\(e\)\) return;/.test(spaceBlock), "ComposeDocumentViewV6 Space keydown does not use shouldCanvasHandleKey");
    assert.ok(/onKeyUp = \(e: KeyboardEvent\) => \{\s*if \(e\.code === "Space"\) \{\s*spaceHeldRef\.current = false;/.test(spaceBlock), "ComposeDocumentViewV6 Space keyup is not unconditional");
  });

  await act(async () => pickerRoot.unmount());

  // Run the keyboard hook with the real reducer to check coordinates and history together.
  let nudgeState: ReducerState;
  function NudgeHarness({ initial }: { initial: State }) {
    const [current, dispatch] = React.useReducer(canvasReducer, initial, createInitialReducerState);
    nudgeState = current;
    const noop = () => {};
    useCanvasKeyboard({ state: current, dispatch, onToggleLayers: noop, onToggleInspector: noop, onFocusPrompt: noop });
    return null;
  }
  const renderNudge = async (key: string, initial: State) => {
    focusWith(null, "keyboard");
    await act(async () => root.render(React.createElement(NudgeHarness, { key, initial })));
  };
  const pressNudgeKey = async (p: Press) => {
    await act(async () => { fire(doc.body, "keydown", p); });
  };

  await check("(i) mobile nudges use the rendered position and change one axis", async () => {
    const artboard = state.items[0];
    assert.equal(artboard.kind, "artboard");
    const absoluteOnMobile = {
      ...node("b"),
      style: { position: "relative", x: 10, y: 20 } as const,
      responsiveOverrides: { mobile: { position: "absolute", x: 100.25, y: 200.5 } as const },
    };
    const mobileArtboard = { ...artboard, breakpoint: "mobile" as const, pageTree: node("root", [absoluteOnMobile]) };
    await renderNudge("mobile", { ...state, activeBreakpoint: "desktop", items: [mobileArtboard] });
    await pressNudgeKey({ key: "ArrowRight" });
    const tree = getNodeTree(nudgeState.items[0]);
    assert.ok(tree);
    const nudged = findDesignNodeById(tree, "b");
    assert.deepEqual(nudged?.style, absoluteOnMobile.style);
    assert.deepEqual(nudged?.responsiveOverrides?.mobile, { ...absoluteOnMobile.responsiveOverrides.mobile, x: 101.25 });
  });

  await check("(i) canvas nudge bursts preserve fractions and restart after undo or redo", async () => {
    const item = { ...state.items[0], x: 0.25, y: 2.5 };
    await renderNudge("history", {
      ...state,
      items: [item],
      selection: { selectedItemIds: [item.id], activeItemId: null, selectedNodeId: null, selectedNodeIds: [] },
    });
    const positions = () => nudgeState.items.map(({ x, y }) => [x, y]);
    const realNow = Date.now;
    let time = realNow();
    Date.now = () => time;
    const key = async (p: Press) => {
      time += 25;
      await pressNudgeKey(p);
    };
    const undo = { key: "z", meta: true };
    const redo = { ...undo, shift: true };
    try {
      await key({ key: "ArrowDown" });
      await key({ key: "ArrowRight", shift: true });
      assert.deepEqual(positions(), [[10.25, 3.5]]);
      await key(undo);
      assert.deepEqual(positions(), [[0.25, 2.5]], "one undo restores the whole burst");
      await key(redo);
      await key({ key: "ArrowUp" });
      await key(undo);
      assert.deepEqual(positions(), [[10.25, 3.5]], "a nudge after redo starts a new entry");
      await key(undo);
      await key({ key: "ArrowLeft" });
      assert.deepEqual(positions(), [[-0.75, 2.5]]);
      await key(undo);
      assert.deepEqual(positions(), [[0.25, 2.5]], "a nudge after undo starts a new entry");
    } finally {
      Date.now = realNow;
    }
  });

  await act(async () => root.unmount());
  await happyWindow.happyDOM.close();

  if (failures > 0) {
    console.error(`canvas-keyboard-scope proof FAILED: ${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("canvas-keyboard-scope proof: all checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("canvas-keyboard-scope proof FAILED:", error instanceof Error ? error.stack ?? error.message : error);
    process.exit(1);
  },
);
