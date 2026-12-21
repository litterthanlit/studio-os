/**
 * Proof gate — Sprint B, Task B1:
 *   1. V6 Inspector content editing (button Label/Link, image Source/Upload/Alt/Link, text Link + `+` Kicker/Subtext),
 *      inline button label editing on canvas (including component instance children), and Editor Subtraction
 *      (no permanent TasteTip banner, single BreakpointBadge reflecting activeBreakpoint, live useProjectDesignState,
 *      preserving unsent prompt draft on Refine).
 *   2. Mobile breakpoint inspector fixes (Position, Size Fixed/Hug/Fill, Transform rotate preserving mobile scale,
 *      resolveInheritedTypography, multi-select compare* helpers, and classifyMultiSelect with input).
 *   3. Component instance child selection in InspectorPanelV3, node.hidden across reducer/canvas/HTML/TSX,
 *      nested Cmd+D at arbitrary depth, and zoom keyboard shortcuts aligned 1-to-1 with MiniRail.
 *   4. 767px mobile media query & 390px default mobile artboard width (preserving stored 375px artboards),
 *      multi-screen ExportTab screen selection & mobile default, cover/scrim/URL/inline-override TSX parity,
 *      and Starter Canvas layout and persistence invariants.
 *
 * Run: npm run proof:editor-b1
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { compile } from "tailwindcss";
import ts from "typescript";

// ─── Global Happy-DOM setup (must run before importing React / client components) ──
const happyWindow = new Window({ url: "http://localhost:3000/canvas-v1" });
const globalKeys = [
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLSpanElement",
  "HTMLDivElement",
  "HTMLCanvasElement",
  "HTMLIFrameElement",
  "SVGElement",
  "Text",
  "Blob",
  "File",
  "FileReader",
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
delete (happyWindow.Element.prototype as unknown as { animate?: unknown }).animate;

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function reactPropsOf(el: Element): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  assert.ok(key, `missing __reactProps$ on <${el.tagName.toLowerCase()}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key]!;
}

import { createRequire } from "node:module";

async function main() {
  const requireCjs = createRequire(import.meta.url);
  const React = await import("react");
  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { ConvexProvider, ConvexReactClient } = requireCjs("convex/react") as typeof import("convex/react");

  const { BREAKPOINT_WIDTHS, MOBILE_MEDIA_MAX_WIDTH } = await import("../lib/canvas/compose");
  const {
    canvasReducer,
    createInitialReducerState,
    responsiveSyncArtboardIds,
  } = await import("../lib/canvas/canvas-reducer");
  const { createEmptyCanvas, loadSavedUnifiedCanvas, saveUnifiedCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { CanvasAssetUploadContext } = await import("../lib/canvas/use-canvas-asset-upload");
  const { findDesignNodeById } = await import("../lib/canvas/design-node");
  const { resolveBreakpointTree } = await import("../lib/canvas/responsive-tree");
  const { resolveCoverScrimBackground } = await import("../lib/canvas/node-content-style");
  const { designNodeToHTML } = await import("../lib/canvas/design-node-to-html");
  const { designNodeToTSX } = await import("../lib/canvas/design-node-to-tsx");
  const {
    STARTER_CANVAS_PROJECT_ID,
    createStarterCanvasProject,
    hydrateStarterCanvas,
    persistStarterCanvas,
  } = await import("../lib/canvas/starter-canvas");
  const { deleteProject, getProjectById, saveProject, upsertProjectState } = await import("../lib/project-store");
  const { resolveCritiqueViewport } = await import("../lib/agent/agent-critique");

  const {
    compareNodes,
    compareProperty,
    compareSizeProperties,
    compareTypographyProperties,
    compareVisualProperties,
    resolveEffectiveStyle,
  } = await import("../app/canvas-v1/lib/property-comparison");
  const {
    DesignNodeInspector,
    classifyMultiSelect,
    resolveInheritedTypography,
  } = await import("../app/canvas-v1/components/inspector/DesignNodeInspector");
  const { ExportTab } = await import("../app/canvas-v1/components/inspector/ExportTab");
  const { InspectorPanelV3 } = await import("../app/canvas-v1/components/InspectorPanelV3");
  const { LayersPanelV3 } = await import("../app/canvas-v1/components/LayersPanelV3");
  const { ComposeDocumentViewV6 } = await import("../app/canvas-v1/components/ComposeDocumentViewV6");
  const { useCanvasKeyboard } = await import("../app/canvas-v1/hooks/useCanvasKeyboard");

  type DesignNode = import("../lib/canvas/design-node").DesignNode;
  type ComponentMaster = import("../lib/canvas/design-node").ComponentMaster;
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type FrameItem = import("../lib/canvas/unified-canvas-state").FrameItem;
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type TasteProfile = import("../types/taste-profile").TasteProfile;

  const convexClient = new ConvexReactClient("https://placeholder.convex.cloud", {
    unsavedChangesWarning: false,
  });

  const checks: string[] = [];

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. V6 Inspector Content Editing (button, image + upload, text + kicker/subtext)
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const makeSectionChildren = (): DesignNode[] => [
      {
        id: "cta-btn",
        type: "button",
        name: "Primary CTA",
        style: { background: "#4B57DB", foreground: "#FFFFFF", padding: { top: 10, right: 18, bottom: 10, left: 18 } },
        content: { label: "Start now", text: "Start now", href: "/signup" },
      },
      {
        id: "hero-img",
        type: "image",
        name: "Hero media",
        style: { width: 320, height: 180 },
        content: { src: "https://images.example.com/initial.jpg", alt: "Initial", href: "" },
      },
      {
        id: "hero-copy",
        type: "text",
        name: "Headline",
        style: {
          position: "absolute",
          x: 10,
          y: 20,
          width: 400,
          height: 200,
          fontSize: 40,
          transform: { rotate: 0, scale: { x: 1.2, y: 1.2 } },
        },
        responsiveOverrides: {
          mobile: {
            x: 4,
            y: 8,
            width: "fill",
            height: "hug",
            fontSize: 24,
            transform: { rotate: 15, scale: { x: 0.85, y: 0.85 } },
          },
        },
        content: { text: "Precision tools for product teams" },
      },
    ];

    const makePage = (id: string): DesignNode => ({
      id,
      type: "frame",
      name: "Page",
      style: { display: "flex", flexDirection: "column", width: "fill", foreground: "#111111", fontSize: 16 },
      responsiveOverrides: { mobile: { foreground: "#334455", fontSize: 14 } },
      children: [
        {
          id: "hero-sec",
          type: "frame",
          name: "Hero",
          style: { display: "flex", flexDirection: "column", gap: 16, padding: { top: 32, right: 32, bottom: 32, left: 32 } },
          children: makeSectionChildren(),
        },
      ],
    });

    const deskArtboard: ArtboardItem = {
      id: "ab-desk",
      kind: "artboard",
      siteId: "site-main",
      name: "Home",
      breakpoint: "desktop",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: makePage("root-desk"),
    };
    const mobArtboard: ArtboardItem = {
      id: "ab-mob",
      kind: "artboard",
      siteId: "site-main",
      name: "Home",
      breakpoint: "mobile",
      x: 1600,
      y: 0,
      width: 390,
      height: 900,
      zIndex: 2,
      locked: false,
      pageTree: makePage("root-mob"),
    };

    const actionLog: string[] = [];
    let current = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [deskArtboard, mobArtboard],
    });
    let inspectedNodeId = "cta-btn";
    let inspectedItemId = "ab-desk";
    let rerenderInspector = () => {};

    let uploadedCount = 0;
    const mockUploader = {
      serverBacked: true,
      transport: null,
      upload: async () => {
        uploadedCount += 1;
        return {
          imageUrl: "https://cdn.example.com/uploaded-asset.png",
          storageId: "st-1" as never,
          contentHash: "abc123",
          width: 640,
          height: 360,
        };
      },
    };

    const tasteProfile = {
      summary: "Minimal editorial",
      spacingSystem: "8px base grid",
      colorBehavior: { mode: "light", suggestedColors: { background: "#FAFAF8", text: "#111111", accent: "#4B57DB" } },
    } as unknown as TasteProfile;

    function InspectorHarness() {
      const [state, baseDispatch] = React.useReducer((s: CanvasReducerState, a: CanvasAction) => {
        actionLog.push(a.type);
        return canvasReducer(s, a);
      }, current);
      current = state;
      const [, bump] = React.useState(0);
      rerenderInspector = () => bump((n) => n + 1);
      const artboard = state.items.find((i): i is ArtboardItem => i.id === inspectedItemId && i.kind === "artboard")!;
      const node = findDesignNodeById(artboard.pageTree as DesignNode, inspectedNodeId)!;
      return React.createElement(
        CanvasAssetUploadContext.Provider,
        { value: mockUploader },
        React.createElement(
          CanvasContext.Provider,
          { value: { state, dispatch: baseDispatch, canUndo: false, canRedo: false, agentPresence: null } },
          React.createElement(DesignNodeInspector, {
            key: `${inspectedItemId}:${inspectedNodeId}`,
            artboard,
            nodes: [node],
            documentColors: [],
            tasteProfile,
          }),
        ),
      );
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(InspectorHarness)));

    const setInputValue = async (ariaLabel: string, nextValue: string) => {
      const input = host.querySelector(`input[aria-label="${ariaLabel}"]`) as HTMLInputElement | null;
      assert.ok(input, `expected input[aria-label="${ariaLabel}"]`);
      const props = reactPropsOf(input);
      const fakeTarget = { value: nextValue, blur() {} };
      await act(async () => {
        (props.onFocus as ((e: unknown) => void) | undefined)?.({ target: fakeTarget, currentTarget: fakeTarget });
        (props.onChange as ((e: unknown) => void) | undefined)?.({ target: fakeTarget, currentTarget: fakeTarget });
        (props.onBlur as ((e: unknown) => void) | undefined)?.({ target: fakeTarget, currentTarget: fakeTarget });
      });
    };

    const inspectorSectionTitles = () =>
      Array.from(host.querySelectorAll("[data-inspector-section]")).map((el) => el.getAttribute("data-inspector-section")!);

    // Button Label + Link editing & responsive sync + PUSH_HISTORY order + top-of-inspector placement
    assert.equal(inspectorSectionTitles()[0], "Button", "button node surfaces Button content section first");
    assert.equal(inspectorSectionTitles().at(-1), "Selection colours", "button node keeps Selection colours last");
    actionLog.length = 0;
    await setInputValue("Button label", "Launch workspace");
    assert.equal(actionLog[0], "PUSH_HISTORY", "button label edit pushes history before mutation");
    assert.ok(actionLog.includes("UPDATE_NODE"), "button label edit dispatches UPDATE_NODE");
    const deskBtn = findDesignNodeById((current.items[0] as ArtboardItem).pageTree as DesignNode, "cta-btn")!;
    const mobBtn = findDesignNodeById((current.items[1] as ArtboardItem).pageTree as DesignNode, "cta-btn")!;
    assert.equal(deskBtn.content?.label, "Launch workspace", "button label updated on desktop");
    assert.equal(deskBtn.content?.text, "Launch workspace", "button legacy text kept in sync when present");
    assert.equal(mobBtn.content?.label, "Launch workspace", "button label synced to paired mobile artboard");

    await setInputValue("Button link", "https://studio-os.io/pricing");
    assert.equal(
      findDesignNodeById((current.items[1] as ArtboardItem).pageTree as DesignNode, "cta-btn")!.content?.href,
      "https://studio-os.io/pricing",
      "button href synced to paired mobile artboard",
    );

    // Subtraction: zero [data-taste-tip] banner inside DesignNodeInspector
    assert.equal(host.querySelector("[data-taste-tip]"), null, "permanent instructional taste banner removed");

    // Image Source, Alt, Fit, Link, and File Upload (surfaced first, Image fit rendered once)
    inspectedNodeId = "hero-img";
    await act(async () => rerenderInspector());
    assert.equal(inspectorSectionTitles()[0], "Image", "image node surfaces Image content section first");
    assert.equal(inspectorSectionTitles().at(-1), "Selection colours", "image node keeps Selection colours last");
    assert.equal(
      host.querySelectorAll('[data-inspector-segmented="Image fit"]').length,
      1,
      "Image fit control rendered once inside Image section",
    );
    await setInputValue("Image alt text", "Editorial product overview");
    await setInputValue("Image link", "/features");
    const fileInput = host.querySelector('input[aria-label="Upload image file"]') as HTMLInputElement | null;
    assert.ok(fileInput, "image file upload input rendered");
    assert.ok(host.querySelector('button[aria-label="Upload image"]'), "compact Upload button rendered");
    actionLog.length = 0;
    const sampleFile = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    await act(async () => {
      await (reactPropsOf(fileInput).onChange as (e: unknown) => Promise<void>)({
        target: { files: [sampleFile], value: "C:\\fakepath\\shot.png" },
      });
    });
    assert.equal(uploadedCount, 1, "upload handler invoked CanvasImageUploader.upload");
    assert.equal(actionLog[0], "PUSH_HISTORY", "image upload pushes history before updating content.src");
    const deskImg = findDesignNodeById((current.items[0] as ArtboardItem).pageTree as DesignNode, "hero-img")!;
    const mobImg = findDesignNodeById((current.items[1] as ArtboardItem).pageTree as DesignNode, "hero-img")!;
    assert.equal(deskImg.content?.src, "https://cdn.example.com/uploaded-asset.png");
    assert.equal(mobImg.content?.src, "https://cdn.example.com/uploaded-asset.png", "uploaded image src synced to mobile artboard");
    assert.equal(deskImg.content?.alt, "Editorial product overview");
    assert.equal(deskImg.content?.href, "/features");

    // Text Link, Kicker & Subtext collapsed behind `+` (Typography first, Content second)
    inspectedNodeId = "hero-copy";
    await act(async () => rerenderInspector());
    assert.equal(inspectorSectionTitles()[0], "Typography", "text node keeps Typography first");
    assert.equal(inspectorSectionTitles()[1], "Content", "text node surfaces Content right after Typography");
    assert.equal(inspectorSectionTitles().at(-1), "Selection colours", "text node keeps Selection colours last");
    assert.equal(host.querySelector('input[aria-label="Text link"]'), null, "Link collapsed behind + on plain text node");
    assert.equal(host.querySelector('input[aria-label="Text kicker"]'), null, "Kicker collapsed behind + on plain text node");
    assert.equal(host.querySelector('input[aria-label="Text subtext"]'), null, "Subtext collapsed behind + on plain text node");
    const expandBtn = host.querySelector('button[aria-label="Add link, kicker or subtext"]') as HTMLButtonElement | null;
    assert.ok(expandBtn, "Content + button rendered");
    await act(async () => {
      expandBtn.click();
    });
    assert.ok(host.querySelector('input[aria-label="Text link"]'), "text Link field revealed after clicking +");
    await setInputValue("Text link", "#overview");
    await setInputValue("Text kicker", "RELEASE 2.4");
    await setInputValue("Text subtext", "Built for high-craft teams");
    const deskCopy = findDesignNodeById((current.items[0] as ArtboardItem).pageTree as DesignNode, "hero-copy")!;
    assert.equal(deskCopy.content?.href, "#overview");
    assert.equal(deskCopy.content?.kicker, "RELEASE 2.4");
    assert.equal(deskCopy.content?.subtext, "Built for high-craft teams");

    // 2. Mobile Breakpoint Inspector Fixes (Position, Size, Transform, Inherited Typography)
    inspectedItemId = "ab-mob";
    inspectedNodeId = "hero-copy";
    await act(async () => rerenderInspector());
    // No duplicate BreakpointBadge inside DesignNodeInspector on mobile artboard
    assert.equal(host.querySelector("[data-breakpoint-badge]"), null, "no duplicate BreakpointBadge inside DesignNodeInspector");
    assert.equal(host.textContent?.includes("MOBILE · 390PX"), false, "DesignNodeInspector omits duplicate mobile badge");

    const xInput = host.querySelector('input[aria-label="X"]') as HTMLInputElement;
    const yInput = host.querySelector('input[aria-label="Y"]') as HTMLInputElement;
    const wMode = host.querySelector('select[aria-label="Width sizing"]') as HTMLSelectElement;
    const hMode = host.querySelector('select[aria-label="Height sizing"]') as HTMLSelectElement;
    const rotInput = host.querySelector('input[aria-label="Rotation"]') as HTMLInputElement;
    const scaleInput = host.querySelector('input[aria-label="Scale X"]') as HTMLInputElement;
    assert.equal(xInput.value, "4", "mobile Position X reads effectiveStyle.x (4), not desktop 10");
    assert.equal(yInput.value, "8", "mobile Position Y reads effectiveStyle.y (8), not desktop 20");
    assert.equal(wMode.value, "fill", "mobile Width unit dropdown reads effectiveStyle.width (fill)");
    assert.equal(hMode.value, "hug", "mobile Height unit dropdown reads effectiveStyle.height (hug)");
    assert.equal(rotInput.value, "15", "mobile Rotation reads effectiveStyle.transform.rotate (15)");
    assert.equal(scaleInput.value, "0.85", "mobile Scale X reads effectiveStyle.transform.scale.x (0.85)");

    // Editing mobile rotate MUST preserve mobile scale ({ x: 0.85, y: 0.85 }), never clobbering with desktop scale (1.2)
    await setInputValue("Rotation", "30");
    const mobCopyAfterRot = findDesignNodeById((current.items[1] as ArtboardItem).pageTree as DesignNode, "hero-copy")!;
    assert.deepEqual(
      mobCopyAfterRot.responsiveOverrides?.mobile?.transform,
      { rotate: 30, scale: { x: 0.85, y: 0.85 } },
      "updateTransform merges effectiveStyle.transform, preserving mobile scale 0.85",
    );

    const mobTreeForInherit = (current.items[1] as ArtboardItem).pageTree as DesignNode;
    const mobCtaNode = findDesignNodeById(mobTreeForInherit, "cta-btn")!;
    const inheritedMobile = resolveInheritedTypography(mobCtaNode, mobTreeForInherit, "mobile");
    assert.equal(inheritedMobile.fontSize, 14, "resolveInheritedTypography reads ancestor mobile fontSize (14), not desktop 16");
    assert.equal(inheritedMobile.isInherited.fontSize, true);

    await act(async () => root.unmount());
    host.remove();
    checks.push("1 & 2. V6 content editing (button/image/upload/text), subtraction, and mobile effectiveStyle Position/Size/Transform verified");
  }

  // ── Multi-select mobile comparisons & input classification ────────────────
  {
    const n1: DesignNode = {
      id: "ms-1",
      type: "text",
      name: "T1",
      style: { width: 200, fontSize: 32, background: "#FFFFFF", opacity: 1 },
      responsiveOverrides: { mobile: { width: "fill", fontSize: 18, background: "#111111", opacity: 0.8 } },
      content: { text: "One" },
    };
    const n2: DesignNode = {
      id: "ms-2",
      type: "input",
      name: "Input",
      style: { width: 320, fontSize: 16, background: "#EEEEEE", opacity: 0.5 },
      responsiveOverrides: { mobile: { width: "fill", fontSize: 18, background: "#111111", opacity: 0.8 } },
      content: { inputType: "email", placeholder: "you@company.com" },
    };
    const cls = classifyMultiSelect([n1, n2]);
    assert.equal(cls.showTypography, true, "classifyMultiSelect includes input in showTypography");
    assert.equal(cls.showSpacing, true, "classifyMultiSelect includes input in showSpacing");

    assert.equal(compareSizeProperties([n1, n2], "desktop").width?.status, "mixed");
    assert.equal(compareSizeProperties([n1, n2], "mobile").width?.sharedValue, "fill", "compareSizeProperties reads mobile effective width");
    assert.equal(compareTypographyProperties([n1, n2], "mobile").fontSize?.sharedValue, 18, "compareTypographyProperties reads mobile effective fontSize");
    assert.equal(compareVisualProperties([n1, n2], "mobile").background?.sharedValue, "#111111", "compareVisualProperties reads mobile effective background");
    assert.equal(
      compareProperty([n1, n2], (n) => resolveEffectiveStyle(n, "mobile").opacity).sharedValue,
      0.8,
      "compareProperty with resolveEffectiveStyle reads mobile effective opacity",
    );
    assert.equal(compareNodes([n1, n2], "mobile").style.opacity?.sharedValue, 0.8, "compareNodes reads mobile effective opacity");
    checks.push("2b. Multi-select comparison helpers read mobile effectiveStyle and classifyMultiSelect includes input");
  }

  // ── Inline button label editing on V6 canvas (regular + component instance child) ──
  {
    const master: ComponentMaster = {
      id: "m-card",
      name: "CTA Card",
      category: "card",
      source: "user",
      version: 1,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
      tree: {
        id: "m-root",
        type: "frame",
        name: "Card",
        style: { display: "flex", flexDirection: "row" },
        children: [
          { id: "inner-btn", type: "button", name: "Inner CTA", style: {}, content: { label: "Master CTA" } },
        ],
      },
    };
    const tree: DesignNode = {
      id: "canvas-root",
      type: "frame",
      name: "Root",
      style: { display: "flex", flexDirection: "column", width: 800 },
      children: [
        { id: "direct-btn", type: "button", name: "Direct CTA", style: {}, content: { label: "Click me" } },
        { id: "inst-1", type: "frame", name: "Card Instance", style: {}, componentRef: { masterId: "m-card", masterVersion: 1, overrides: {} } },
      ],
    };

    const events: string[] = [];
    let selectedId: string | null = "direct-btn";
    let rerenderCanvas = () => {};
    function CanvasEditHarness() {
      const [, bump] = React.useState(0);
      rerenderCanvas = () => bump((n) => n + 1);
      return React.createElement(ComposeDocumentViewV6, {
        tree,
        components: [master],
        interactive: true,
        itemId: "ab-1",
        selectedNodeId: selectedId,
        selectedNodeIds: selectedId ? [selectedId] : [],
        onSelectNode: (id) => {
          selectedId = id;
          rerenderCanvas();
        },
        onPushHistory: (desc) => events.push(`history:${desc}`),
        onUpdateContent: (nodeId, key, val) => events.push(`update:${nodeId}:${key}:${val}`),
      });
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(CanvasEditHarness)));

    const directBtnEl = host.querySelector('button[data-node-id="direct-btn"]') as HTMLButtonElement;
    assert.ok(directBtnEl, "direct button rendered");
    await act(async () => {
      (reactPropsOf(directBtnEl).onDoubleClick as (e: unknown) => void)({
        preventDefault() {},
        stopPropagation() {},
      });
    });
    const editSpan = directBtnEl.querySelector('[data-v6-text-editing="true"]') as HTMLSpanElement | null;
    assert.ok(editSpan, "double-clicking button mounts inline contentEditable span");
    editSpan.textContent = "Updated CTA";
    await act(async () => {
      editSpan.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    assert.deepEqual(events, ["history:Edit text", "update:direct-btn:label:Updated CTA"]);

    // Instance child inline button edit must NOT be immediately cancelled by raw tree lookup
    events.length = 0;
    selectedId = "inst-1::inner-btn";
    await act(async () => rerenderCanvas());
    const instBtnEl = host.querySelector('button[data-node-id="inst-1::inner-btn"]') as HTMLButtonElement;
    assert.ok(instBtnEl, "instance child button rendered");
    await act(async () => {
      (reactPropsOf(instBtnEl).onDoubleClick as (e: unknown) => void)({
        preventDefault() {},
        stopPropagation() {},
      });
    });
    const instEditSpan = instBtnEl.querySelector('[data-v6-text-editing="true"]') as HTMLSpanElement | null;
    assert.ok(instEditSpan, "instance child button stays in inline edit mode (resolvedTree lookup)");
    instEditSpan.textContent = "Instance Override CTA";
    await act(async () => {
      instEditSpan.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    assert.deepEqual(events, ["history:Edit text", "update:inst-1::inner-btn:label:Instance Override CTA"]);

    await act(async () => root.unmount());
    host.remove();
    checks.push("1b. Inline button label editing works on V6 canvas for both direct buttons and component instance children");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. InspectorPanelV3: Instance Child Selection, Active Breakpoint Header,
  //    Live useProjectDesignState, and Non-Destructive Refine Draft
  // ═══════════════════════════════════════════════════════════════════════════
  {
    const projectId = "b1-live-project";
    const master: ComponentMaster = {
      id: "m-nav",
      name: "Navbar",
      category: "navigation",
      source: "user",
      version: 1,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
      tree: {
        id: "m-nav-root",
        type: "frame",
        name: "Navbar",
        style: { display: "flex", flexDirection: "row" },
        children: [
          { id: "nav-cta", type: "button", name: "Nav CTA", style: { background: "#4B57DB", borderRadius: 12, width: 120, height: 36 }, content: { label: "Sign in" } },
        ],
      },
    };
    const artboard: ArtboardItem = {
      id: "ab-panel",
      kind: "artboard",
      siteId: "site-panel",
      name: "Landing",
      breakpoint: "desktop",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: {
        id: "p-root",
        type: "frame",
        name: "Page",
        style: { display: "flex", flexDirection: "column", width: 1440 },
        children: [
          { id: "nav-inst", type: "frame", name: "Navbar Instance", style: {}, componentRef: { masterId: "m-nav", masterVersion: 1, overrides: {} } },
        ],
      },
    };

    let panelState = createInitialReducerState({
      ...createEmptyCanvas(),
      activeBreakpoint: "mobile",
      components: [master],
      items: [artboard],
      selection: {
        selectedItemIds: ["ab-panel"],
        activeItemId: "ab-panel",
        selectedNodeId: "nav-inst::nav-cta",
        selectedNodeIds: ["nav-inst::nav-cta"],
      },
      prompt: {
        ...createEmptyCanvas().prompt,
        value: "Keep my custom user draft intact",
        isOpen: false,
      },
    });

    let openedGenerateCount = 0;
    function PanelHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, panelState);
      panelState = state;
      return React.createElement(
        ConvexProvider,
        { client: convexClient },
        React.createElement(
          CanvasContext.Provider,
          { value: { state, dispatch, canUndo: false, canRedo: false, agentPresence: null } },
          React.createElement(InspectorPanelV3, {
            projectId,
            onOpenGenerate: () => {
              openedGenerateCount += 1;
            },
          }),
        ),
      );
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(PanelHarness)));

    // Instance child opens DesignNodeInspector (with Button label input), NOT ArtboardInspector!
    assert.ok(
      host.querySelector('input[aria-label="Button label"]'),
      "selecting inst::child opens DesignNodeInspector in isInstanceChild mode",
    );
    // Header meta reflects state.activeBreakpoint ("MOBILE") even on a desktop artboard, with exactly ONE mobile badge
    assert.ok(
      host.textContent?.includes("Button · mobile"),
      `InspectorPanelV3 header reflects activeBreakpoint MOBILE (got: ${host.textContent?.slice(0, 140)})`,
    );
    const mobileBadges = host.querySelectorAll("[data-breakpoint-badge]");
    assert.equal(mobileBadges.length, 1, "exactly one BreakpointBadge rendered for mobile inspection");
    assert.equal(mobileBadges[0]?.textContent?.trim(), "MOBILE · 390PX", "BreakpointBadge displays MOBILE · 390PX");

    // Live useProjectDesignState update without remounting InspectorPanelV3
    assert.equal(host.querySelector('[data-taste-token="Accent"]'), null, "no taste token before taste extraction");
    await act(async () => {
      upsertProjectState(projectId, {
        canvas: {
          tasteProfile: {
            summary: "Sharp SaaS",
            adjectives: ["sharp", "minimal"],
            archetypeMatch: "premium-saas-product",
            archetypeConfidence: 0.9,
            layoutBias: {
              density: "balanced",
              rhythm: "progressive",
              heroStyle: "contained",
              sectionFlow: "stacked",
              gridBehavior: "strict",
              whitespaceIntent: "structural",
            },
            typographyTraits: {
              scale: "expanded",
              headingTone: "editorial",
              bodyTone: "neutral",
              contrast: "high",
              casePreference: "mixed",
              recommendedPairings: ["Inter"],
            },
            colorBehavior: {
              mode: "light",
              palette: "neutral-plus-accent",
              accentStrategy: "single-pop",
              saturation: "muted",
              temperature: "neutral",
              suggestedColors: { background: "#FFFFFF", surface: "#FAFAF8", text: "#111111", accent: "#4B57DB" },
            },
            imageTreatment: {
              style: "product",
              sizing: "contained",
              treatment: "raw",
              cornerRadius: "subtle",
              borders: true,
              shadow: "none",
              aspectPreference: "mixed",
            },
            ctaTone: {
              style: "understated",
              shape: "subtle-radius",
              hierarchy: "balanced",
            },
            avoid: [],
            confidence: 0.9,
            referenceCount: 1,
            dominantReferenceType: "ui-screenshot",
            warnings: [],
          },
        },
      });
    });
    assert.ok(
      host.querySelector('[data-taste-token="Accent"]'),
      "InspectorPanelV3 live-updates when project tasteProfile is extracted",
    );

    // Clicking "Refine" preserves existing non-empty prompt draft
    const refineBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Refine");
    assert.ok(refineBtn, "Refine button rendered");
    await act(async () => {
      refineBtn.click();
    });
    assert.equal(openedGenerateCount, 1, "Refine triggers onOpenGenerate");
    assert.equal(
      panelState.prompt.value,
      "Keep my custom user draft intact",
      "Refine does not clobber an existing unsent user draft",
    );

    await act(async () => root.unmount());
    host.remove();
    checks.push("3a. InspectorPanelV3 resolves instance children, reflects activeBreakpoint, live-subscribes to design state, and preserves prompt drafts");
  }

  // ── Nested Cmd+D (DUPLICATE_SECTION at arbitrary depth) & TOGGLE_NODE_HIDDEN ──
  {
    const makeScreenTree = (prefix: string, copy: string): DesignNode => ({
      id: `${prefix}-root`,
      type: "frame",
      name: "Page",
      style: { display: "flex", flexDirection: "column", width: "fill" },
      children: [
        {
          id: "sec-1",
          type: "frame",
          name: "Section",
          style: { display: "flex", flexDirection: "column" },
          children: [
            {
              id: "row-1",
              type: "frame",
              name: "Row",
              style: { display: "flex", flexDirection: "row", gap: 12 },
              children: [
                {
                  id: "card-a",
                  type: "frame",
                  name: "Card A",
                  style: { display: "flex", flexDirection: "column" },
                  children: [{ id: "leaf-a", type: "text", name: "Leaf A", style: {}, content: { text: copy } }],
                },
                {
                  id: "card-b",
                  type: "button",
                  name: "Card B",
                  style: {},
                  content: { label: "Action" },
                },
              ],
            },
          ],
        },
      ],
    });

    const screen1Desk: ArtboardItem = {
      id: "s1-desk",
      kind: "artboard",
      siteId: "site-landing",
      name: "Overview — Desktop",
      breakpoint: "desktop",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: makeScreenTree("s1d", "Overview metric"),
    };
    const screen1Mob: ArtboardItem = {
      id: "s1-mob",
      kind: "artboard",
      siteId: "site-landing",
      name: "Overview — Mobile",
      breakpoint: "mobile",
      x: 1500,
      y: 0,
      width: 390,
      height: 900,
      zIndex: 2,
      locked: false,
      pageTree: makeScreenTree("s1m", "Overview metric"),
    };
    const appSetScreenA: ArtboardItem = {
      id: "app-a",
      kind: "artboard",
      siteId: "app-set-1",
      name: "Overview",
      screenRole: "overview",
      breakpoint: "desktop",
      x: 2000,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 3,
      locked: false,
      pageTree: makeScreenTree("aa", "App overview"),
    };
    const appSetScreenB: ArtboardItem = {
      id: "app-b",
      kind: "artboard",
      siteId: "app-set-1",
      name: "Settings",
      screenRole: "settings",
      breakpoint: "desktop",
      x: 3600,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 4,
      locked: false,
      pageTree: makeScreenTree("ab", "Workspace billing settings"),
    };

    assert.deepEqual(
      [...responsiveSyncArtboardIds([screen1Desk, screen1Mob, appSetScreenA, appSetScreenB], screen1Desk)].sort(),
      ["s1-desk", "s1-mob"],
      "responsiveSyncArtboardIds syncs desktop+mobile responsive pair",
    );
    assert.deepEqual(
      [...responsiveSyncArtboardIds([appSetScreenA, appSetScreenB], appSetScreenA)],
      ["app-a"],
      "responsiveSyncArtboardIds isolates multi-screen app screen sets",
    );

    let state = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [screen1Desk, screen1Mob, appSetScreenA, appSetScreenB],
      selection: {
        selectedItemIds: ["s1-desk"],
        activeItemId: "s1-desk",
        selectedNodeId: "card-a",
        selectedNodeIds: ["card-a", "card-b"],
      },
    });

    // Multi-select duplicate at depth 3 (card-a and card-b inside sec-1 > row-1)
    state = canvasReducer(state, {
      type: "DUPLICATE_SECTION",
      itemId: "s1-desk",
      nodeId: "card-a",
    });
    const s1dRow = findDesignNodeById((state.items[0] as ArtboardItem).pageTree as DesignNode, "row-1")!;
    const s1mRow = findDesignNodeById((state.items[1] as ArtboardItem).pageTree as DesignNode, "row-1")!;
    assert.equal(s1dRow.children?.length, 4, "nested Cmd+D duplicated both depth-3 siblings in parent row");
    assert.equal(s1mRow.children?.length, 4, "nested Cmd+D synced to paired mobile artboard");
    assert.equal(state.selection.selectedNodeIds.length, 2, "duplicated nodes become the active selection");
    const dupCardA = s1dRow.children![1]!;
    assert.notEqual(dupCardA.id, "card-a", "duplicated frame gets a fresh id");
    assert.notEqual(dupCardA.children![0]!.id, "leaf-a", "duplicated descendant gets a fresh recursive id");

    // App screen-set nested Cmd+D stays isolated to app-a (never leaks into app-b)
    state = canvasReducer(
      {
        ...state,
        selection: {
          selectedItemIds: ["app-a"],
          activeItemId: "app-a",
          selectedNodeId: "card-b",
          selectedNodeIds: ["card-b"],
        },
      },
      {
        type: "DUPLICATE_SECTION",
        itemId: "app-a",
        nodeId: "card-b",
      },
    );
    assert.equal(
      findDesignNodeById((state.items[2] as ArtboardItem).pageTree as DesignNode, "row-1")!.children?.length,
      3,
      "nested Cmd+D works on app-a",
    );
    assert.equal(
      findDesignNodeById((state.items[3] as ArtboardItem).pageTree as DesignNode, "row-1")!.children?.length,
      2,
      "nested Cmd+D on app-a did NOT leak into app-b",
    );

    // TOGGLE_NODE_HIDDEN syncs across paired responsive artboards and honors hidden on canvas, HTML, and TSX
    state = canvasReducer(state, {
      type: "TOGGLE_NODE_HIDDEN",
      itemId: "s1-desk",
      nodeId: "card-b",
      breakpoint: "mobile",
    });
    const deskCardB = findDesignNodeById((state.items[0] as ArtboardItem).pageTree as DesignNode, "card-b")!;
    const mobCardB = findDesignNodeById((state.items[1] as ArtboardItem).pageTree as DesignNode, "card-b")!;
    assert.deepEqual(deskCardB.hidden, { mobile: true }, "TOGGLE_NODE_HIDDEN sets mobile hidden on desktop artboard");
    assert.deepEqual(mobCardB.hidden, { mobile: true }, "TOGGLE_NODE_HIDDEN syncs mobile hidden to mobile artboard");

    // Verify hidden behavior across V6 Canvas, HTML export, and TSX export
    const visibilityTree: DesignNode = {
      id: "vis-root",
      type: "frame",
      name: "Root",
      style: { display: "flex", flexDirection: "column", width: 1200 },
      children: [
        { id: "only-desk", type: "frame", name: "DeskOnly", hidden: { mobile: true }, style: { display: "flex", height: 40, shadow: "0px 4px 8px #000000" }, children: [{ id: "od-t", type: "text", name: "T", style: {}, content: { text: "Desktop banner" } }] },
        { id: "only-mob", type: "frame", name: "MobOnly", hidden: { desktop: true }, style: { display: "flex", height: 40 }, children: [{ id: "om-t", type: "text", name: "T", style: {}, content: { text: "Mobile drawer" } }] },
        { id: "both-hidden", type: "text", name: "HiddenBoth", hidden: { desktop: true, mobile: true }, style: {}, content: { text: "Secret" } },
      ],
    };

    const visHost = document.createElement("div");
    document.body.appendChild(visHost);
    const visRoot = createRoot(visHost);
    await act(async () => visRoot.render(React.createElement(ComposeDocumentViewV6, { tree: visibilityTree, breakpoint: "desktop" })));
    assert.ok(visHost.querySelector('[data-node-id="only-desk"]'), "desktop canvas renders mobile-hidden node");
    assert.equal(visHost.querySelector('[data-node-id="only-mob"]'), null, "desktop canvas omits desktop-hidden node");
    assert.equal(visHost.querySelector('[data-node-id="both-hidden"]'), null, "desktop canvas omits both-hidden node");

    await act(async () => visRoot.render(React.createElement(ComposeDocumentViewV6, { tree: visibilityTree, breakpoint: "mobile" })));
    assert.equal(visHost.querySelector('[data-node-id="only-desk"]'), null, "mobile canvas omits mobile-hidden node");
    assert.ok(visHost.querySelector('[data-node-id="only-mob"]'), "mobile canvas renders desktop-hidden node");

    const zoomedProps = { tree: visibilityTree, breakpoint: "desktop" as const, interactive: true, zoom: 4 };
    await act(async () => visRoot.render(React.createElement(ComposeDocumentViewV6, zoomedProps)));
    const zoomedCard = visHost.querySelector<HTMLElement>('[data-node-id="only-desk"]')!;
    await act(async () => zoomedCard.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })));
    assert.ok(zoomedCard.style.outline, "hover draws the editor's outline before selection");
    await act(async () => visRoot.render(React.createElement(ComposeDocumentViewV6, {
      ...zoomedProps,
      selectedNodeId: "only-desk",
      selectedNodeIds: ["only-desk"],
    })));
    assert.ok(visHost.querySelector('[data-selection-outline="true"] rect[vector-effect="non-scaling-stroke"]'), "a zoomed selection draws a hairline even without resize callbacks");
    assert.equal(zoomedCard.style.outline, "", "the old hover outline is cleared when the overlay takes over");
    await act(async () => visRoot.render(React.createElement(ComposeDocumentViewV6, {
      ...zoomedProps,
      selectedNodeId: "od-t",
      selectedNodeIds: ["od-t", "only-desk"],
    })));
    assert.match(zoomedCard.style.boxShadow, /inset .*0px 4px 8px/, "secondary selection preserves the authored shadow alongside the highlight");

    await act(async () => visRoot.unmount());
    visHost.remove();

    const visHtml = designNodeToHTML(visibilityTree, { outputMode: "fragment" });
    assert.ok(!visHtml.includes("Secret"), "both-hidden node omitted from HTML export");
    assert.match(visHtml, /@media \(max-width: 767px\)[\s\S]*display: none !important/, "mobile-hidden node gets mobile display: none rule in HTML");
    assert.match(visHtml, /display: none[\s\S]*Mobile drawer/, "desktop-hidden node has inline display: none on desktop in HTML");
    assert.match(visHtml, /@media \(max-width: 767px\)[\s\S]*display: revert !important/, "desktop-hidden wrapper reverts display: none on mobile in HTML");

    const visTsx = designNodeToTSX(visibilityTree);
    assert.ok(!visTsx.includes("Secret"), "both-hidden node omitted from TSX export");
    assert.match(visTsx, /\[@media\(max-width:767px\)\]:!hidden[\s\S]*Desktop banner/, "mobile-hidden node gets [@media(max-width:767px)]:!hidden in TSX");
    assert.match(visTsx, /hidden[\s\S]*\[@media\(max-width:767px\)\]:flex[\s\S]*Mobile drawer/, "desktop-hidden flex frame gets hidden [@media(max-width:767px)]:flex in TSX");

    // Resolved mobile artboard flattens hidden cleanly (no responsive rules needed)
    const resolvedMobVis = resolveBreakpointTree(visibilityTree, "mobile");
    const mobVisHtml = designNodeToHTML(resolvedMobVis, { outputMode: "fragment" });
    assert.ok(!mobVisHtml.includes("Desktop banner") && mobVisHtml.includes("Mobile drawer"), "resolveBreakpointTree materializes mobile hidden state");
    checks.push("3b. Nested Cmd+D, breakpoint visibility, and high-zoom canvas selection verified");
  }

  // ── Keyboard Shortcuts (⌘+ / ⌘= / ⌘- / ⌘0 / ⇧1 / ⌘1) & MiniRail 1-to-1 ──
  {
    const calls: string[] = [];
    const kbState = createInitialReducerState(createEmptyCanvas());
    function KeyboardHarness() {
      useCanvasKeyboard({
        state: kbState,
        dispatch: () => {},
        onToggleLayers: () => {},
        onToggleInspector: () => {},
        onFocusPrompt: () => {},
        zoomToFit: () => calls.push("fitToView"),
        zoomToSelection: () => calls.push("zoomToSelection"),
        zoomTo100: () => calls.push("zoomTo100"),
        zoomIn: () => calls.push("zoomIn"),
        zoomOut: () => calls.push("zoomOut"),
      });
      return React.createElement("div");
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(KeyboardHarness)));

    const fireKey = async (init: KeyboardEventInit) => {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
      });
    };

    await fireKey({ key: "+", metaKey: true });
    await fireKey({ key: "=", metaKey: true });
    await fireKey({ key: "-", metaKey: true });
    await fireKey({ key: "0", metaKey: true });
    await fireKey({ key: "1", code: "Digit1", shiftKey: true });
    await fireKey({ key: "1", code: "Digit1", metaKey: true });

    assert.deepEqual(calls, ["zoomIn", "zoomIn", "zoomOut", "zoomTo100", "fitToView", "zoomToSelection"]);

    const miniRailSrc = readFileSync(join(repoRoot, "app/canvas-v1/components/MiniRail.tsx"), "utf8");
    for (const expected of ["⌘+", "⌘-", "⌘0", "⇧1", "⌘1", "Zoom to selection"]) {
      assert.ok(miniRailSrc.includes(expected), `MiniRail.tsx contains ${expected}`);
    }
    const kbSrc = readFileSync(join(repoRoot, "app/canvas-v1/hooks/useCanvasKeyboard.ts"), "utf8");
    const bracketHandlers = kbSrc.match(/Cmd\+\[ \/ Cmd\+\]/g) ?? [];
    assert.ok(bracketHandlers.length <= 2 && !kbSrc.includes("Unreachable duplicate"), "removed unreachable duplicate Cmd+[/Cmd+] dead code in useCanvasKeyboard.ts");
    assert.equal((kbSrc.match(/e\.code === "BracketLeft"/g) ?? []).length <= 1, true, "at most one BracketLeft/BracketRight z-order handler block");

    await act(async () => root.unmount());
    host.remove();
    checks.push("3c. Zoom keyboard shortcuts (Cmd+/=, Cmd-, Cmd+0, Shift+1, Cmd+1) aligned 1-to-1 with MiniRail and dead code removed");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. 767px/390px Breakpoints, Multi-Screen ExportTab, Cover/Scrim/URL/Inline
  //    TSX Parity, & Starter Canvas v9 Craft
  // ═══════════════════════════════════════════════════════════════════════════
  {
    assert.equal(BREAKPOINT_WIDTHS.mobile, 390, "BREAKPOINT_WIDTHS.mobile is 390");
    assert.equal(MOBILE_MEDIA_MAX_WIDTH, 767, "MOBILE_MEDIA_MAX_WIDTH is 767");

    // ADD_ARTBOARD defaults new mobile artboards to 390px while stored 375px artboards keep 375px
    const s0 = createInitialReducerState(createEmptyCanvas());
    const sAdded = canvasReducer(s0, { type: "ADD_ARTBOARD", x: 0, y: 0, name: "Mobile Screen", breakpoint: "mobile" });
    const addedMob = sAdded.items.find((i): i is ArtboardItem => i.kind === "artboard")!;
    assert.equal(addedMob.width, 390, "new mobile artboard defaults to 390px");
    const legacy375: ArtboardItem = { ...addedMob, id: "legacy-375", width: 375 };
    assert.deepEqual(resolveCritiqueViewport(legacy375, undefined, "mobile"), { width: 375, breakpoint: "mobile" });

    // Multi-screen ExportTab: exports selected Screen 2 (not Screen 1) and defaults to "active" on mobile artboards
    const mkScreenArtboard = (id: string, name: string, role: string, bp: "desktop" | "mobile", text: string): ArtboardItem => ({
      id,
      kind: "artboard",
      siteId: "multi-app",
      name,
      screenRole: role,
      breakpoint: bp,
      x: 0,
      y: 0,
      width: bp === "mobile" ? 390 : 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: {
        id: `${id}-root`,
        type: "frame",
        name: "Page",
        style: { display: "flex", flexDirection: "column", width: bp === "mobile" ? 390 : 1440 },
        children: [
          {
            id: `${id}-sec`,
            type: "frame",
            name: "Main",
            style: { display: "flex", flexDirection: "column", padding: { top: 24, right: 24, bottom: 24, left: 24 } },
            responsiveOverrides: { mobile: { padding: { top: 12, right: 12, bottom: 12, left: 12 } } },
            children: [{ id: `${id}-txt`, type: "text", name: "Title", style: { fontSize: 28 }, content: { text } }],
          },
        ],
      },
    });

    const s1Desk = mkScreenArtboard("s1-d", "Dashboard — Desktop", "dashboard", "desktop", "Monthly active revenue");
    const s1Mob = mkScreenArtboard("s1-m", "Dashboard — Mobile", "dashboard", "mobile", "Monthly active revenue");
    const s2Desk = mkScreenArtboard("s2-d", "Billing — Desktop", "billing", "desktop", "Workspace billing settings");
    const s2Mob = mkScreenArtboard("s2-m", "Billing — Mobile", "billing", "mobile", "Workspace billing settings");
    const allArtboards = [s1Desk, s1Mob, s2Desk, s2Mob];

    const expHost = document.createElement("div");
    document.body.appendChild(expHost);
    const expRoot = createRoot(expHost);
    await act(async () =>
      expRoot.render(
        React.createElement(
          ConvexProvider,
          { client: convexClient },
          React.createElement(ExportTab, {
            artboard: s2Desk,
            artboards: allArtboards,
            components: [],
            selectedNodeId: null,
          }),
        ),
      ),
    );
    const previewDesktop = expHost.querySelector("pre")?.textContent ?? "";
    assert.ok(previewDesktop.includes("Workspace billing settings"), "ExportTab exports selected Screen 2");
    assert.ok(previewDesktop.includes("padding: 24px") || previewDesktop.includes("padding-top: 24px"), "ExportTab desktop artboard uses desktop 24px padding");
    assert.ok(previewDesktop.includes("@media (max-width: 767px)"), "ExportTab desktop artboard includes 767px mobile media query");
    assert.ok(!previewDesktop.includes("Monthly active revenue"), "ExportTab does not export Screen 1 when Screen 2 is selected");

    // Switch to Screen 2 Mobile artboard -> breakpointSource switches to "active" (flattened mobile export, no @media / [@media(max-width:767px)]: rules)
    await act(async () =>
      expRoot.render(
        React.createElement(
          ConvexProvider,
          { client: convexClient },
          React.createElement(ExportTab, {
            artboard: s2Mob,
            artboards: allArtboards,
            components: [],
            selectedNodeId: null,
          }),
        ),
      ),
    );
    const previewMobile = expHost.querySelector("pre")?.textContent ?? "";
    assert.ok(previewMobile.includes("Workspace billing settings"), "ExportTab mobile artboard exports Screen 2");
    assert.ok(
      (previewMobile.includes("padding: 12px") || previewMobile.includes("padding-top: 12px")) &&
        !previewMobile.includes("@media (max-width: 767px)"),
      "ExportTab defaults breakpointSource to active on mobile artboard (HTML)",
    );
    const tsxFormatBtn = Array.from(expHost.querySelectorAll("button")).find((b) => b.textContent?.trim() === "React + Tailwind");
    assert.ok(tsxFormatBtn, "React + Tailwind format button rendered");
    await act(async () => {
      tsxFormatBtn.click();
    });
    const previewMobileTsx = expHost.querySelector("pre")?.textContent ?? "";
    assert.ok(
      !previewMobileTsx.includes("[@media(max-width:767px)]:") &&
        previewMobileTsx.includes("Workspace billing settings"),
      "ExportTab mobile TSX strips leftover [@media(max-width:767px)]: overrides",
    );
    await act(async () => expRoot.unmount());
    expHost.remove();
    checks.push("4a. 390px/767px breakpoints and multi-screen ExportTab screen selection + mobile active default verified");
  }

  // ── Cover-frame flex/grid children, custom scrim, URL sanitization, empty img, & mobile inline TSX overrides ──
  {
    const parityTree: DesignNode = {
      id: "parity-root",
      type: "frame",
      name: "Page",
      style: { display: "flex", flexDirection: "column", width: 1440 },
      children: [
        {
          id: "cover-hero",
          type: "frame",
          name: "Hero Cover",
          style: {
            display: "flex",
            flexDirection: "row",
            justifyContent: "space-between",
            padding: { top: 48, right: 48, bottom: 48, left: 48 },
            coverImage: "https://images.example.com/cover.jpg",
            foreground: "#FFFFFF",
            scrimEnabled: true,
            scrimColor: "#1E293B",
            scrimOpacity: 65,
          },
          children: [
            { id: "c-left", type: "text", name: "Left", style: { fontSize: 36 }, content: { text: "Left column", href: "javascript:alert(1)" } },
            { id: "c-right", type: "button", name: "Right", style: {}, content: { label: "Right CTA", href: "javascript:evil()" } },
            { id: "c-empty-img", type: "image", name: "Empty", style: { width: 80, height: 80 }, content: { src: "" } },
            { id: "c-bad-img", type: "image", name: "Bad", style: { width: 80, height: 80 }, content: { src: "javascript:alert(2)", href: "javascript:alert(3)" } },
          ],
        },
        {
          id: "inline-mob",
          type: "frame",
          name: "Mobile Inline Overrides",
          style: {
            display: "grid",
            gridTemplate: "1fr 1fr 1fr",
            fontFamily: "Inter",
            letterSpacing: -0.5,
            shadow: "0 2px 8px rgba(0,0,0,0.08)",
            transform: { rotate: 0, scale: { x: 1, y: 1 } },
            gradient: {
              type: "linear",
              angle: 90,
              stops: [
                { color: "#FFFFFF", position: 0 },
                { color: "#F5F5F0", position: 100 },
              ],
            },
          },
          responsiveOverrides: {
            mobile: {
              gridTemplate: "1fr",
              fontFamily: "IBM Plex Mono",
              letterSpacing: 1.2,
              shadow: "0 12px 32px rgba(0,0,0,0.2)",
              transform: { rotate: 4, scale: { x: 0.96, y: 0.96 } },
              gradient: {
                type: "linear",
                angle: 180,
                stops: [
                  { color: "#4B57DB", position: 0 },
                  { color: "#1E293B", position: 100 },
                ],
              },
            },
          },
          children: [{ id: "im-cell", type: "text", name: "Cell", style: { fontSize: 16 }, content: { text: "Grid item" } }],
        },
      ],
    };

    const customScrim = resolveCoverScrimBackground(parityTree.children![0]!.style);
    assert.match(customScrim, /rgba\(30,\s*41,\s*59,/, "resolveCoverScrimBackground uses custom scrimColor #1E293B");
    assert.ok(customScrim.includes("0.65)"), "resolveCoverScrimBackground uses custom scrimOpacity 65%");

    const outHtml = designNodeToHTML(parityTree, { outputMode: "fragment" });
    const outTsx = designNodeToTSX(parityTree);

    // Cover-frame parity & custom scrim across HTML, TSX, and V6 Canvas
    assert.ok(!outTsx.includes('<div className="relative z-[1]"'), "TSX has NO wrapper div around cover children");
    assert.ok(outTsx.includes("overflow-hidden"), "TSX cover frame carries overflow-hidden");
    assert.ok(outHtml.includes("overflow: hidden"), "HTML cover frame carries overflow: hidden");
    assert.ok(outHtml.includes(customScrim), "HTML cover scrim uses custom scrim background");
    assert.ok(outTsx.includes(customScrim), "TSX cover scrim uses custom scrim background");

    const scrimHost = document.createElement("div");
    document.body.appendChild(scrimHost);
    const scrimRoot = createRoot(scrimHost);
    await act(async () => scrimRoot.render(React.createElement(ComposeDocumentViewV6, { tree: parityTree })));
    assert.match(scrimHost.innerHTML, /rgba\(30,\s*41,\s*59,/, "V6 canvas CoverScrim uses custom scrim background");
    assert.equal(scrimHost.querySelectorAll("img").length, 1, "empty and javascript: image nodes omitted on V6 canvas");
    await act(async () => scrimRoot.unmount());
    scrimHost.remove();

    // URL sanitization & empty <img src=""> omission in HTML & TSX
    assert.ok(!outHtml.includes("javascript:"), "HTML strips javascript: URLs");
    assert.ok(!outTsx.includes("javascript:"), "TSX strips javascript: URLs");
    assert.equal(outHtml.match(/<img\b/g)?.length ?? 0, 1, "HTML omits empty/unsafe image nodes (only cover img remains)");
    assert.equal(outTsx.match(/<img\b/g)?.length ?? 0, 1, "TSX omits empty/unsafe image nodes (only cover img remains)");

    // Mobile inline-mapped overrides in TSX compile in TypeScript AND Tailwind v4
    for (const expectedFragment of [
      "grid-template-columns",
      "font-family",
      "letter-spacing",
      "box-shadow",
      "transform",
      "background:linear-gradient",
    ]) {
      assert.ok(outTsx.includes(expectedFragment), `TSX emits mobile arbitrary override for ${expectedFragment}`);
    }
    const transpile = ts.transpileModule(outTsx, {
      fileName: "ExportedPage.tsx",
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
    });
    assert.deepEqual(transpile.diagnostics ?? [], [], "exported TSX compiles with zero TypeScript diagnostics");

    const allClassTokens = [...outTsx.matchAll(/className="([^"]+)"/g)]
      .flatMap((m) => m[1]!.split(/\s+/))
      .filter(Boolean);
    const twCompiler = await compile("@theme { --spacing: 0.25rem; }\n@tailwind utilities;");
    const twCss = twCompiler.build(allClassTokens);
    assert.match(twCss, /@media\s*\(max-width:\s*767px\)/, "Tailwind v4 builds inclusive max-width: 767px mobile media rules");
    assert.doesNotMatch(twCss, /width\s*<\s*767px/, "Tailwind v4 emits zero exclusive width < 767px media queries");
    assert.match(twCss, /grid-template-columns:/, "Tailwind v4 builds mobile grid-template-columns rule");
    assert.match(twCss, /box-shadow:/, "Tailwind v4 builds mobile box-shadow rule");
    assert.match(twCss, /transform:/, "Tailwind v4 builds mobile transform rule");
    checks.push("4b. Cover direct-child layout, custom scrim, URL sanitization, empty img omission, and mobile inline TSX overrides verified");
  }

  // ── Starter Canvas v12 & Globals CSS Craft ────────────────────────────────
  {
    const { canvasState } = createStarterCanvasProject();
    assert.deepEqual(
      canvasState.selection,
      { selectedItemIds: [], activeItemId: null, selectedNodeId: null, selectedNodeIds: [] },
      "starter opens with nothing selected"
    );
    assert.deepEqual(canvasState.viewport, { pan: { x: 250, y: 189 }, zoom: 0.33 }, "starter viewport fits moodboard, system column and the whole desktop artboard between the Layers panel and inspector at 1440x900");

    const heroFrame = canvasState.items.find((i): i is FrameItem => i.id === "starter-frame-hero")!;
    assert.equal(heroFrame.style.background, "#FFFFFF", "01 / Cover has crisp solid #FFFFFF paper background for dark-mode legibility");
    assert.equal(heroFrame.style.borderWidth, 1, "01 / Cover has 1px paper card border");
    assert.ok(Boolean(heroFrame.style.borderColor), "01 / Cover sets borderColor");
    assert.ok(Number(heroFrame.style.borderRadius ?? 0) <= 6, "01 / Cover respects 6px radius ceiling");
    assert.deepEqual(heroFrame.style.padding, { top: 24, right: 24, bottom: 24, left: 24 }, "01 / Cover uses 24px card padding");
    assert.ok(heroFrame.height >= 316, "01 / Cover height >= 316px so subtitle never overflows");

    const typeFrame = canvasState.items.find((i): i is FrameItem => i.id === "starter-frame-type-system")!;
    const layoutFrame = canvasState.items.find((i): i is FrameItem => i.id === "starter-frame-layout-tokens")!;
    const synthesisFrame = canvasState.items.find((i): i is FrameItem => i.id === "starter-frame-synthesis")!;
    const desktopProof = canvasState.items.find((i): i is ArtboardItem => i.id === "starter-desktop-proof")!;
    for (const [innerWidth, innerHeight] of [[320, 568], [390, 844], [820, 390], [920, 1024]]) {
      const { pan, zoom } = createStarterCanvasProject({ innerWidth, innerHeight }).canvasState.viewport;
      const left = pan.x + desktopProof.x * zoom;
      const top = pan.y + desktopProof.y * zoom;
      assert.ok(left > 0 && left + desktopProof.width * zoom < innerWidth, "fresh starter fits the phone width");
      assert.ok(top >= (innerWidth < 640 ? 102 : 68) && top + desktopProof.height * zoom <= innerHeight - 72,
        "fresh starter clears both floating toolbars");
    }
    assert.ok(typeFrame.y - (heroFrame.y + heroFrame.height) >= 24, "02 / Type System has >= 24px vertical gap below 01 / Cover");
    assert.ok(layoutFrame.y - (heroFrame.y + heroFrame.height) >= 24, "03 / Layout Tokens has >= 24px vertical gap below 01 / Cover");
    assert.ok(synthesisFrame.y - (typeFrame.y + typeFrame.height) >= 24, "04 / System Map has >= 24px vertical gap below 02 / Type System");
    assert.ok(desktopProof.x >= layoutFrame.x + layoutFrame.width + 80, "Desktop Proof sits right of the system column (03 / Layout Tokens) with >= 80px gutter");
    assert.equal(desktopProof.y, heroFrame.y, "Desktop Proof top lines up with 01 / Cover top");

    assert.equal(typeFrame.height, 212, "02 / Type System frame height is 212px (unclipped)");
    const typeRoot: DesignNode = { id: "tf", type: "frame", name: "TF", style: typeFrame.style, children: typeFrame.children };
    const sansSpecimen = findDesignNodeById(typeRoot, "starter-type-sans")!;
    assert.equal(sansSpecimen.style.fontSize, 18, "starter-type-sans fontSize is 18px so Neutral Sans fits without wrapping/clipping");
    const paletteStrip = findDesignNodeById(typeRoot, "starter-type-palette")!;
    assert.equal(paletteStrip.style.overflow, "hidden", "starter-type-palette clips swatch corners cleanly");
    for (const swatch of paletteStrip.children ?? []) {
      assert.equal(swatch.style.height, 22, `${swatch.id} matches 22px palette strip height`);
    }

    // Geometry: every non-arrow item gets a 24px title-label band on top.
    const LABEL_BAND = 24;
    const boxes = canvasState.items
      .filter((i) => i.kind !== "arrow")
      .map((i) => ({ id: i.id, kind: i.kind, x: i.x, y: i.y - LABEL_BAND, r: i.x + i.width, b: i.y + i.height }));
    for (let a = 0; a < boxes.length; a++) {
      for (let c = a + 1; c < boxes.length; c++) {
        const A = boxes[a], B = boxes[c];
        const overlapX = A.x < B.r && B.x < A.r;
        const overlapY = A.y < B.b && B.y < A.b;
        assert.ok(!(overlapX && overlapY), `starter items ${A.id} and ${B.id} overlap (including 24px label band)`);
        // References share the moodboard's internal 24px grid; every other pair needs an 80px gutter.
        if (A.kind === "reference" || B.kind === "reference") continue;
        const gap = overlapX
          ? Math.max(B.y - A.b, A.y - B.b)
          : overlapY
            ? Math.max(B.x - A.r, A.x - B.r)
            : Math.max(B.x - A.r, A.x - B.r, B.y - A.b, A.y - B.b);
        assert.ok(gap >= 80, `starter items ${A.id} and ${B.id} have a ${gap}px gutter, need >= 80px`);
      }
    }
    const expectedArrows: Record<string, [string, string]> = {
      "starter-arrow-refs-cover": ["starter-ref-components", "starter-frame-hero"],
      "starter-arrow-map-desktop": ["starter-frame-synthesis", "starter-desktop-proof"],
      "starter-arrow-desktop-mobile": ["starter-desktop-proof", "starter-frame-mobile-proof"],
    };
    const arrows = canvasState.items.filter((i) => i.kind === "arrow");
    assert.deepEqual(arrows.map((a) => a.id).sort(), Object.keys(expectedArrows).sort(), "starter has exactly the three connecting arrows");
    for (const arrow of arrows) {
      const [fromId, toId] = expectedArrows[arrow.id]!;
      const from = canvasState.items.find((i) => i.id === fromId)!;
      const to = canvasState.items.find((i) => i.id === toId)!;
      const cy = arrow.y + arrow.height / 2;
      assert.equal(arrow.x, from.x + from.width, `${arrow.id} starts on the right edge of ${fromId}`);
      assert.equal(arrow.x + arrow.width, to.x, `${arrow.id} ends on the left edge of ${toId}`);
      assert.ok(cy >= from.y && cy <= from.y + from.height, `${arrow.id} line (y ${cy}) is within ${fromId}'s height`);
      assert.ok(cy >= to.y && cy <= to.y + to.height, `${arrow.id} line (y ${cy}) is within ${toId}'s height`);
    }
    const translucent: string[] = [];
    type FillNode = { id: string; style?: object; children?: FillNode[] };
    const scanFills = (node: FillNode) => {
      for (const key of ["background", "backgroundColor"] as const) {
        const value = (node.style as Record<string, unknown> | undefined)?.[key];
        if (typeof value === "string" && /rgba\(/i.test(value)) translucent.push(`${node.id}.${key}=${value}`);
      }
      for (const child of node.children ?? []) scanFills(child);
    };
    for (const item of canvasState.items) {
      if (item.kind === "frame") scanFills(item);
      if (item.kind === "artboard") scanFills(item.pageTree as FillNode);
    }
    assert.deepEqual(translucent, [], "no starter node uses a translucent rgba( fill (it would turn grey on the dark canvas)");

    const versionKey = "studio-os:starter-canvas-layout-version";
    assert.ok(hydrateStarterCanvas(STARTER_CANVAS_PROJECT_ID, createEmptyCanvas()).items.length > 0, "a missing starter receives the current layout");
    assert.equal(persistStarterCanvas(), STARTER_CANVAS_PROJECT_ID);
    assert.ok(loadSavedUnifiedCanvas(STARTER_CANVAS_PROJECT_ID)?.items.some((i) => i.id === heroFrame.id), "opening a new starter persists the example");
    const starter = getProjectById(STARTER_CANVAS_PROJECT_ID)!;
    saveProject({ ...starter, name: "My starter" });
    window.localStorage.setItem(versionKey, "10");
    const movedCover = {
      ...canvasState,
      items: canvasState.items.map((i) => (i.id === "starter-frame-hero" ? { ...i, x: i.x + 400, y: i.y + 200 } : i)),
    };
    saveUnifiedCanvas(STARTER_CANVAS_PROJECT_ID, movedCover);
    assert.equal(hydrateStarterCanvas(STARTER_CANVAS_PROJECT_ID, movedCover), movedCover, "an older saved starter keeps its edits");
    persistStarterCanvas();
    assert.equal(loadSavedUnifiedCanvas(STARTER_CANVAS_PROJECT_ID)?.items.find((i) => i.id === heroFrame.id)?.x, heroFrame.x + 400, "reopening from Home or Welcome leaves the user's layout intact");
    assert.equal(getProjectById(STARTER_CANVAS_PROJECT_ID)?.name, "My starter");
    const emptyStarter = { ...canvasState, items: [] };
    saveUnifiedCanvas(STARTER_CANVAS_PROJECT_ID, emptyStarter);
    assert.equal(hydrateStarterCanvas(STARTER_CANVAS_PROJECT_ID, emptyStarter), emptyStarter, "deleting every item leaves a saved starter blank");
    persistStarterCanvas();
    assert.equal(loadSavedUnifiedCanvas(STARTER_CANVAS_PROJECT_ID)?.items.length, 0, "reopening a saved blank starter leaves it blank");
    deleteProject(STARTER_CANVAS_PROJECT_ID);
    window.localStorage.removeItem(versionKey);

    const mobileProof = canvasState.items.find((i): i is FrameItem => i.id === "starter-frame-mobile-proof")!;
    assert.equal(mobileProof.width, 390, "Starter Mobile Proof frame is 390px wide");
    assert.equal(mobileProof.name, "Mobile Proof - 390px");
    assert.ok(Number(mobileProof.style.borderRadius ?? 0) <= 6, "Starter Mobile Proof respects 6px radius ceiling");

    const globalsCss = readFileSync(join(repoRoot, "app/globals.css"), "utf8");
    assert.ok(globalsCss.includes('[data-text-edit-target="true"]::selection'), "selection highlight moved to app/globals.css");
    const v6Src = readFileSync(join(repoRoot, "app/canvas-v1/components/ComposeDocumentViewV6.tsx"), "utf8");
    assert.ok(!v6Src.includes("selectionColorStyles"), "per-node inline <style> selection injection removed from ComposeDocumentViewV6");
    assert.ok(!v6Src.includes("#FF69B4") && !v6Src.includes("255, 105, 180"), "hot-pink distance guides replaced with #4B57DB accent");
    checks.push("4c. Starter Canvas (01 / Cover #FFFFFF paper card, no overlaps with 24px label bands, >= 80px gutters, connected arrows, opaque fills, saved edits preserved, unclipped 02 / Type System, 390px Mobile Proof, viewport framing) and globals.css verified");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. B1-Fixup: TSX Breakout/Specificity/Divider Parity (Real Tailwind v4),
  //    Component Instance Root Overrides / AcceptUpdate / Cmd+D / ExportTab,
  //    Layers Context-Menu Breakpoint, Summary Meta, Shortcuts, & Safe Scrim
  // ═══════════════════════════════════════════════════════════════════════════
  {
    // 5a. TSX mobile breakout x/y, un-breakout [left:auto]! / [top:auto]!, inline-style !important specificity, & divider <hr> parity
    const specificityTree: DesignNode = {
      id: "spec-root",
      type: "frame",
      name: "Page",
      style: { display: "flex", flexDirection: "column", width: 1440, position: "relative" },
      children: [
        {
          id: "breakout-keep",
          type: "frame",
          name: "Floating Badge",
          style: { position: "absolute", x: 120, y: 80, width: "50%" as unknown as number, height: "40vh" as unknown as number, zIndex: 100 },
          responsiveOverrides: {
            mobile: { x: 16, y: 0, width: "fill", height: 240, zIndex: 10 },
          },
          children: [],
        },
        {
          id: "breakout-to-flow",
          type: "text",
          name: "Unbroken Callout",
          style: { position: "absolute", x: 200, y: 140, fontSize: 18 },
          responsiveOverrides: {
            mobile: { position: "relative", fontSize: 15 },
          },
          content: { text: "Moves into flow on mobile" },
        },
        {
          id: "shorthand-card",
          type: "frame",
          name: "Gradient Card",
          style: {
            display: "flex",
            flexDirection: "column",
            borderRadius: "12 12 0 0",
            maxWidth: "80ch",
            gradient: {
              type: "linear",
              angle: 135,
              stops: [
                { color: "#4B57DB", position: 0 },
                { color: "#1E293B", position: 100 },
              ],
            },
          },
          responsiveOverrides: {
            mobile: {
              borderRadius: 6,
              maxWidth: 340,
              background: "#111827",
              gradient: { type: "linear", stops: [] },
            },
          },
          children: [],
        },
        {
          id: "same-solid-bg-clear-grad",
          type: "frame",
          name: "Same Solid BG Clear Gradient",
          style: {
            background: "#0F172A",
            gradient: {
              type: "linear",
              angle: 90,
              stops: [
                { color: "#4B57DB", position: 0 },
                { color: "#0F172A", position: 100 },
              ],
            },
          },
          responsiveOverrides: {
            mobile: {
              gradient: { type: "linear", stops: [] },
            },
          },
          children: [],
        },
        {
          id: "mob-divider",
          type: "divider",
          name: "Section Rule",
          style: { borderWidth: 1, borderColor: "#CCCCCC" },
          responsiveOverrides: {
            mobile: { borderWidth: 3, borderColor: "#4B57DB" },
          },
        },
      ],
    };

    const specTsx = designNodeToTSX(specificityTree, { nodeIdAttributes: true });
    assert.doesNotMatch(specTsx, /max-\[767px\]:/, "zero exclusive max-[767px]: classes emitted in TSX");

    const tagForId = (id: string) => {
      const m = new RegExp(`<[^>]*data-node-id="${id}"[^>]*>`).exec(specTsx);
      assert.ok(m, `expected tag for data-node-id="${id}"`);
      return m[0]!;
    };

    const breakoutKeepTag = tagForId("breakout-keep");
    assert.ok(breakoutKeepTag.includes("absolute"), "breakout node keeps desktop absolute class");
    assert.ok(!breakoutKeepTag.includes("[@media(max-width:767px)]:relative"), "breakout node with mobile x/y does NOT reset position to relative");
    assert.ok(breakoutKeepTag.includes("[@media(max-width:767px)]:![left:16px]"), "mobile x=16 emits ![left:16px] over inline left: 120px");
    assert.ok(breakoutKeepTag.includes("[@media(max-width:767px)]:!top-0"), "mobile y=0 emits !top-0 over inline top: 80px");
    assert.ok(breakoutKeepTag.includes("[@media(max-width:767px)]:!w-full"), "mobile width=fill emits !w-full over inline width: 50%");
    assert.ok(breakoutKeepTag.includes("[@media(max-width:767px)]:!h-[240px]"), "mobile height=240 emits !h-[240px] over inline height: 40vh");
    assert.ok(breakoutKeepTag.includes("z-[100]"), "desktop zIndex=100 emits arbitrary Tailwind z-[100]");
    assert.ok(!breakoutKeepTag.includes("zIndex:"), "desktop zIndex=100 does not stay inline");
    assert.ok(breakoutKeepTag.includes("[@media(max-width:767px)]:z-10"), "mobile zIndex=10 overrides desktop z-[100]");

    const breakoutToFlowTag = tagForId("breakout-to-flow");
    assert.ok(breakoutToFlowTag.includes("[@media(max-width:767px)]:relative"), "mobile position=relative emits [@media(max-width:767px)]:relative");
    assert.ok(breakoutToFlowTag.includes("[@media(max-width:767px)]:![left:auto]"), "mobile position=relative resets desktop left with ![left:auto]");
    assert.ok(breakoutToFlowTag.includes("[@media(max-width:767px)]:![top:auto]"), "mobile position=relative resets desktop top with ![top:auto]");

    const shorthandCardTag = tagForId("shorthand-card");
    assert.ok(shorthandCardTag.includes("[@media(max-width:767px)]:!bg-[#111827]"), "mobile background over desktop inline gradient gets leading !important");
    assert.ok(shorthandCardTag.includes("[@media(max-width:767px)]:![background-image:none]"), "cleared mobile gradient emits ![background-image:none]");
    assert.ok(shorthandCardTag.includes("[@media(max-width:767px)]:!rounded-[6px]"), "mobile borderRadius over desktop per-corner inline radius gets leading !important");
    assert.ok(shorthandCardTag.includes("[@media(max-width:767px)]:!max-w-[340px]"), "mobile maxWidth over desktop string inline maxWidth gets leading !important");

    const sameSolidBgClearGradTag = tagForId("same-solid-bg-clear-grad");
    assert.ok(
      sameSolidBgClearGradTag.includes("[@media(max-width:767px)]:!bg-[#0F172A]"),
      "clearing desktop gradient while keeping identical solid background emits [@media(max-width:767px)]:!bg-[#0F172A]",
    );
    assert.ok(
      sameSolidBgClearGradTag.includes("[@media(max-width:767px)]:![background-image:none]"),
      "clearing desktop gradient while keeping identical solid background emits [@media(max-width:767px)]:![background-image:none]",
    );

    const dividerTag = tagForId("mob-divider");
    assert.ok(dividerTag.startsWith("<hr"), "divider renders <hr>");
    assert.ok(!/\bborder-\[#CCCCCC\]/.test(dividerTag), "divider <hr> omits 4-sided box border class");
    assert.ok(dividerTag.includes("[@media(max-width:767px)]:![border-top:3px_solid_#4B57DB]"), "divider <hr> emits mobile border-top override with leading !important");

    // Empty/unsafe image root falls back to valid `return (null);`, quoted attributes compile, and linked <img> puts box layout on <a>
    const emptyImageRootTsx = designNodeToTSX({
      id: "empty-img",
      type: "image",
      name: "Empty",
      style: { width: 200, height: 120 },
      content: { src: "javascript:alert(1)" },
    });
    assert.ok(emptyImageRootTsx.includes("null"), "empty/unsafe image root returns null");
    const emptyImgDiag = ts.transpileModule(emptyImageRootTsx, {
      fileName: "EmptyImg.tsx",
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
    });
    assert.deepEqual(emptyImgDiag.diagnostics ?? [], [], "empty/unsafe image root TSX compiles cleanly");

    const quotedLinkedImgTsx = designNodeToTSX({
      id: "quoted-img",
      type: "image",
      name: "Linked Photo",
      style: { position: "absolute", x: 24, y: 32, width: 320, height: 180, objectFit: "cover" },
      content: { src: "https://example.com/hero.jpg", alt: 'Say "hi" to Studio', href: "https://example.com/docs" },
    }, { nodeIdAttributes: true });
    assert.match(quotedLinkedImgTsx, /<a data-node-id="quoted-img"[^>]*absolute[^>]*><img[^>]*alt=\{"Say \\"hi\\" to Studio"\}[^>]*w-full h-full object-cover/, "linked image places layout classes on <a> and safely quotes alt");
    const quotedDiag = ts.transpileModule(quotedLinkedImgTsx, {
      fileName: "QuotedLinkedImg.tsx",
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
    });
    assert.deepEqual(quotedDiag.diagnostics ?? [], [], "quoted linked image TSX compiles cleanly");

    const specTranspile = ts.transpileModule(specTsx, {
      fileName: "SpecificityPage.tsx",
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
    });
    assert.deepEqual(specTranspile.diagnostics ?? [], [], "specificity TSX compiles cleanly in TypeScript");

    const specTokens = [...specTsx.matchAll(/className="([^"]+)"/g)]
      .flatMap((m) => m[1]!.split(/\s+/))
      .filter(Boolean);
    const twSpecCompiler = await compile("@theme { --spacing: 0.25rem; }\n@tailwind utilities;");
    const specCss = twSpecCompiler.build(specTokens);
    assert.doesNotMatch(specCss, /width\s*<\s*767px/, "real Tailwind v4 compiler emits zero exclusive width < 767px rules");
    for (const expectedCss of [
      /@media\s*\(max-width:\s*767px\)/,
      /left:\s*16px\s*!important/,
      /top:\s*calc\(var\(--spacing\)\s*\*\s*0\)\s*!important/,
      /left:\s*auto\s*!important/,
      /top:\s*auto\s*!important/,
      /width:\s*100%\s*!important/,
      /height:\s*240px\s*!important/,
      /z-index:\s*100\b/,
      /z-index:\s*10\b/,
      /background-color:\s*#111827\s*!important/,
      /background-color:\s*#0f172a\s*!important/i,
      /background-image:\s*none\s*!important/,
      /border-radius:\s*6px\s*!important/,
      /max-width:\s*340px\s*!important/,
      /border-top:\s*3px solid #4B57DB\s*!important/i,
    ]) {
      assert.match(specCss, expectedCss, `Tailwind v4 compiled CSS matches ${expectedCss}`);
    }
    assert.ok(
      specCss.indexOf("z-index: 100") < specCss.indexOf("z-index: 10;"),
      "Tailwind v4 emits mobile @media z-index: 10 after desktop z-index: 100",
    );
    checks.push("5a. TSX mobile inclusive 767px media rule, breakout x/y + ![left:auto] / ![top:auto], v3+v4 leading !important specificity, quoted attrs, linked-image <a> box, and divider <hr> verified with real Tailwind v4 compiler");

    // 5b. Component instance root content edits, handleAcceptUpdate across all content types, Cmd+D on instance root + unselected nodeId guard, & ExportTab resolution order
    const btnMaster: ComponentMaster = {
      id: "m-btn",
      name: "Primary Button",
      category: "Buttons",
      source: "user",
      version: 1,
      createdAt: "2026-11-24T00:00:00Z",
      updatedAt: "2026-11-24T00:00:00Z",
      tree: {
        id: "m-btn-root",
        type: "button",
        name: "Action Button",
        style: { background: "#4B57DB", foreground: "#FFFFFF", padding: { top: 10, right: 18, bottom: 10, left: 18 } },
        content: { label: "Default CTA", text: "Default CTA", href: "/start" },
      },
    };

    const richCardMasterV2: ComponentMaster = {
      id: "m-rich",
      name: "Rich Card",
      category: "Cards",
      source: "user",
      version: 2,
      createdAt: "2026-11-24T00:00:00Z",
      updatedAt: "2026-11-24T00:00:00Z",
      tree: {
        id: "mr-root",
        type: "frame",
        name: "Rich Card Root",
        style: { display: "flex", flexDirection: "column", gap: 12, padding: { top: 24, right: 24, bottom: 24, left: 24 } },
        responsiveOverrides: { mobile: { padding: { top: 10, right: 10, bottom: 10, left: 10 } } },
        children: [
          { id: "mr-txt", type: "text", name: "Title", style: { fontSize: 22 }, responsiveOverrides: { mobile: { fontSize: 15 } }, content: { text: "Master title" } },
          { id: "mr-btn", type: "button", name: "CTA", style: {}, content: { label: "Master button" } },
          { id: "mr-img", type: "image", name: "Thumb", style: { width: 120, height: 80 }, content: { src: "https://images.example.com/master.jpg", alt: "Master" } },
          { id: "mr-ico", type: "icon", name: "Glyph", style: { width: 18, height: 18 }, content: { iconName: "Sparkles" } },
          { id: "mr-inp", type: "input", name: "Email", style: {}, content: { inputType: "email", placeholder: "you@domain.com" } },
          { id: "mr-svg", type: "svg", name: "Mark", style: { width: 24, height: 24 }, content: { svgViewBox: "0 0 24 24", svgMarkup: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" stroke="currentColor" /></svg>' } },
          { id: "mr-desk-only", type: "text", name: "Desktop Badge", hidden: { mobile: true }, style: { fontSize: 12 }, content: { text: "Desktop-only badge inside component" } },
          { id: "mr-frame", type: "frame", name: "Inner Frame", style: { display: "flex" }, children: [] },
        ],
      },
    };

    const makeCompTree = (rootId: string): DesignNode => ({
      id: rootId,
      type: "frame",
      name: "Page",
      style: { display: "flex", flexDirection: "column", width: "fill" },
      children: [
        {
          id: "btn-inst",
          type: "button",
          name: "Primary Button Instance",
          style: {},
          componentRef: { masterId: "m-btn", masterVersion: 1, overrides: {} },
        },
        {
          id: "rich-inst",
          type: "frame",
          name: "Rich Card Instance",
          style: {},
          componentRef: {
            masterId: "m-rich",
            masterVersion: 1, // stale relative to version 2!
            overrides: {
              "mr-txt": { content: { text: "Custom title" } },
              "mr-btn": { content: { label: "Custom CTA" } },
              "mr-img": { content: { src: "https://images.example.com/custom.jpg", alt: "Custom alt" } },
              "mr-ico": { content: { iconName: "Check" } },
              "mr-inp": { content: { placeholder: "team@studio.io", value: "nick@studio.io" } },
              "mr-svg": { content: { svgViewBox: "0 0 16 16" } },
              "mr-frame": { content: { text: "Invalid frame content" } },
              "mr-orphan": { content: { text: "Removed from master" } },
            },
          },
        },
        { id: "plain-a", type: "frame", name: "Plain A", style: { display: "flex" }, children: [] },
        { id: "plain-b", type: "frame", name: "Plain B", style: { display: "flex" }, children: [] },
        { id: "plain-c", type: "frame", name: "Plain C", style: { display: "flex" }, children: [] },
      ],
    });

    const compDesk: ArtboardItem = {
      id: "comp-desk",
      kind: "artboard",
      siteId: "comp-site",
      name: "Components Desktop",
      breakpoint: "desktop",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: makeCompTree("comp-desk-root"),
    };
    const compMob: ArtboardItem = {
      id: "comp-mob",
      kind: "artboard",
      siteId: "comp-site",
      name: "Components Mobile",
      breakpoint: "mobile",
      x: 1600,
      y: 0,
      width: 390,
      height: 900,
      zIndex: 2,
      locked: false,
      pageTree: makeCompTree("comp-mob-root"),
    };

    let compState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [compDesk, compMob],
      components: [btnMaster, richCardMasterV2],
      selection: {
        selectedItemIds: ["comp-desk"],
        activeItemId: "comp-desk",
        selectedNodeId: "btn-inst::m-btn-root",
        selectedNodeIds: ["btn-inst::m-btn-root"],
      },
    });

    const { resolveTree } = await import("../lib/canvas/component-resolver");
    let compInspectedId = "btn-inst::m-btn-root";
    let bumpComp = () => {};
    function CompInspectorHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, compState);
      compState = state;
      const [, setTick] = React.useState(0);
      bumpComp = () => setTick((t) => t + 1);
      const ab = state.items.find((i): i is ArtboardItem => i.id === "comp-desk" && i.kind === "artboard")!;
      const resolved = resolveTree(ab.pageTree as DesignNode, state.components);
      const node = findDesignNodeById(resolved, compInspectedId) ?? findDesignNodeById(ab.pageTree as DesignNode, compInspectedId)!;
      return React.createElement(
        CanvasContext.Provider,
        { value: { state, dispatch, canUndo: false, canRedo: false, agentPresence: null } },
        React.createElement(DesignNodeInspector, {
          key: compInspectedId,
          artboard: ab,
          nodes: [node],
          documentColors: [],
          tasteProfile: null,
        }),
      );
    }

    const compHost = document.createElement("div");
    document.body.appendChild(compHost);
    const compRoot = createRoot(compHost);
    await act(async () => compRoot.render(React.createElement(CompInspectorHarness)));

    // Edit Label on button instance root ("btn-inst::m-btn-root") -> routes through UPDATE_INSTANCE_OVERRIDE
    const btnRootLabelInput = compHost.querySelector('input[aria-label="Button label"]') as HTMLInputElement | null;
    assert.ok(btnRootLabelInput, "Button label input rendered for button instance root");
    const btnInputProps = reactPropsOf(btnRootLabelInput);
    const fakeBtnTarget = { value: "Overridden Root CTA", blur() {} };
    await act(async () => {
      (btnInputProps.onFocus as ((e: unknown) => void) | undefined)?.({ target: fakeBtnTarget, currentTarget: fakeBtnTarget });
      (btnInputProps.onChange as ((e: unknown) => void) | undefined)?.({ target: fakeBtnTarget, currentTarget: fakeBtnTarget });
      (btnInputProps.onBlur as ((e: unknown) => void) | undefined)?.({ target: fakeBtnTarget, currentTarget: fakeBtnTarget });
    });
    const updatedBtnInst = findDesignNodeById((compState.items[0] as ArtboardItem).pageTree as DesignNode, "btn-inst")!;
    assert.equal(
      updatedBtnInst.componentRef?.overrides["m-btn-root"]?.content?.label,
      "Overridden Root CTA",
      "editing content on instance root writes UPDATE_INSTANCE_OVERRIDE on master.tree.id",
    );

    // Select stale rich-inst::mr-root and click "Accept Update" -> preserves image, icon, input, svg, text, button content overrides!
    compInspectedId = "rich-inst::mr-root";
    await act(async () => bumpComp());
    const acceptBtn = Array.from(compHost.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Accept Update");
    assert.ok(acceptBtn, "Accept Update button rendered on stale instance root");
    await act(async () => {
      acceptBtn.click();
    });
    const acceptedRich = findDesignNodeById((compState.items[0] as ArtboardItem).pageTree as DesignNode, "rich-inst")!;
    assert.equal(acceptedRich.componentRef?.masterVersion, 2, "handleAcceptUpdate bumps masterVersion to 2");
    const keptOverrides = acceptedRich.componentRef?.overrides ?? {};
    assert.equal(keptOverrides["mr-txt"]?.content?.text, "Custom title", "handleAcceptUpdate preserves text content override");
    assert.equal(keptOverrides["mr-btn"]?.content?.label, "Custom CTA", "handleAcceptUpdate preserves button content override");
    assert.equal(keptOverrides["mr-img"]?.content?.src, "https://images.example.com/custom.jpg", "handleAcceptUpdate preserves image content override");
    assert.equal(keptOverrides["mr-ico"]?.content?.iconName, "Check", "handleAcceptUpdate preserves icon content override");
    assert.equal(keptOverrides["mr-inp"]?.content?.value, "nick@studio.io", "handleAcceptUpdate preserves input content override");
    assert.equal(keptOverrides["mr-svg"]?.content?.svgViewBox, "0 0 16 16", "handleAcceptUpdate preserves svg content override");
    assert.equal(keptOverrides["mr-frame"], undefined, "handleAcceptUpdate drops unsupported content override on frame");
    assert.equal(keptOverrides["mr-orphan"], undefined, "handleAcceptUpdate drops orphaned masterNodeId override");

    await act(async () => compRoot.unmount());
    compHost.remove();

    // Cmd+D (DUPLICATE_SECTION) on composite instance root "rich-inst::mr-root" duplicates the instance!
    const beforeCount = ((compState.items[0] as ArtboardItem).pageTree as DesignNode).children!.length;
    compState = canvasReducer(
      {
        ...compState,
        selection: {
          selectedItemIds: ["comp-desk"],
          activeItemId: "comp-desk",
          selectedNodeId: "rich-inst::mr-root",
          selectedNodeIds: ["rich-inst::mr-root"],
        },
      },
      { type: "DUPLICATE_SECTION", itemId: "comp-desk", nodeId: "rich-inst::mr-root" },
    );
    const deskKidsAfterInstDup = ((compState.items[0] as ArtboardItem).pageTree as DesignNode).children!;
    const mobKidsAfterInstDup = ((compState.items[1] as ArtboardItem).pageTree as DesignNode).children!;
    assert.equal(deskKidsAfterInstDup.length, beforeCount + 1, "Cmd+D on composite instance root duplicates the instance on desktop");
    assert.equal(mobKidsAfterInstDup.length, beforeCount + 1, "Cmd+D on composite instance root syncs duplicate to mobile");
    assert.ok(compState.selection.selectedNodeId?.endsWith("::mr-root"), "duplicated instance selects composite root id for canvas/inspector parity");

    // Interior child ("rich-inst::mr-txt") is still safely skipped by DUPLICATE_SECTION
    const stateBeforeInterior = compState;
    const stateAfterInterior = canvasReducer(compState, {
      type: "DUPLICATE_SECTION",
      itemId: "comp-desk",
      nodeId: "rich-inst::mr-txt",
    });
    assert.equal(stateAfterInterior, stateBeforeInterior, "DUPLICATE_SECTION on interior instance child remains a safe no-op");

    // Multi-select guard: when ["plain-a", "plain-b"] are selected, dispatching DUPLICATE_SECTION for unselected "plain-c" duplicates ONLY "plain-c"
    const beforeUnselectedDup = ((compState.items[0] as ArtboardItem).pageTree as DesignNode).children!.length;
    compState = canvasReducer(
      {
        ...compState,
        selection: {
          selectedItemIds: ["comp-desk"],
          activeItemId: "comp-desk",
          selectedNodeId: "plain-a",
          selectedNodeIds: ["plain-a", "plain-b"],
        },
      },
      { type: "DUPLICATE_SECTION", itemId: "comp-desk", nodeId: "plain-c" },
    );
    const afterUnselectedKids = ((compState.items[0] as ArtboardItem).pageTree as DesignNode).children!;
    assert.equal(afterUnselectedKids.length, beforeUnselectedDup + 1, "DUPLICATE_SECTION on unselected nodeId duplicates only that single node, not unrelated multi-selection");

    // ExportTab on mobile artboard resolves component instances BEFORE resolveBreakpointTree
    const compExpHost = document.createElement("div");
    document.body.appendChild(compExpHost);
    const compExpRoot = createRoot(compExpHost);
    const latestMobArtboard = compState.items.find((i): i is ArtboardItem => i.id === "comp-mob" && i.kind === "artboard")!;
    await act(async () =>
      compExpRoot.render(
        React.createElement(
          ConvexProvider,
          { client: convexClient },
          React.createElement(ExportTab, {
            artboard: latestMobArtboard,
            artboards: [compState.items[0] as ArtboardItem, latestMobArtboard],
            components: compState.components,
            selectedNodeId: null,
          }),
        ),
      ),
    );
    const mobCompHtml = compExpHost.querySelector("pre")?.textContent ?? "";
    assert.ok(!mobCompHtml.includes("Desktop-only badge inside component"), "ExportTab mobile HTML omits hidden.mobile child inside expanded component");
    assert.ok(mobCompHtml.includes("font-size: 15px"), "ExportTab mobile HTML resolves responsiveOverrides.mobile on expanded component child");
    const mobCompTsxBtn = Array.from(compExpHost.querySelectorAll("button")).find((b) => b.textContent?.trim() === "React + Tailwind")!;
    await act(async () => {
      mobCompTsxBtn.click();
    });
    const mobCompTsx = compExpHost.querySelector("pre")?.textContent ?? "";
    assert.ok(!mobCompTsx.includes("Desktop-only badge inside component"), "ExportTab mobile TSX omits hidden.mobile child inside expanded component");
    assert.ok(mobCompTsx.includes("text-[15px]"), "ExportTab mobile TSX resolves responsiveOverrides.mobile on expanded component child");
    await act(async () => compExpRoot.unmount());
    compExpHost.remove();
    checks.push("5b. Component instance root content overrides, handleAcceptUpdate (image/icon/input/svg), Cmd+D on instance roots + unselected guard, and ExportTab mobile component resolution verified");

    // 5c. LayersPanelV3 context-menu visibility breakpoint, InspectorPanelV3 selection summary FRAME / STACK / GRID effective style, & EditorShortcutsModal
    const summaryDeskArtboard: ArtboardItem = {
      id: "sum-desk",
      kind: "artboard",
      siteId: "sum-site",
      name: "Summary Desktop",
      breakpoint: "desktop",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: {
        id: "sum-root",
        type: "frame",
        name: "Page",
        style: { display: "flex", flexDirection: "column", width: 1440 },
        children: [
          {
            id: "adaptive-sec",
            type: "frame",
            name: "Adaptive Layout",
            style: { display: "flex", flexDirection: "row" },
            responsiveOverrides: { mobile: { display: "grid", gridTemplate: "1fr 1fr" } },
            children: [],
          },
          {
            id: "plain-box",
            type: "frame",
            name: "Plain Box",
            style: { position: "absolute", x: 10, y: 10, width: 100, height: 100 },
            children: [],
          },
        ],
      },
    };

    let uiState = createInitialReducerState({
      ...createEmptyCanvas(),
      items: [summaryDeskArtboard],
      activeBreakpoint: "desktop",
      selection: {
        selectedItemIds: ["sum-desk"],
        activeItemId: "sum-desk",
        selectedNodeId: "adaptive-sec",
        selectedNodeIds: ["adaptive-sec"],
      },
    });
    let dispatchUi: (a: CanvasAction) => void = () => {};

    function UiPanelsHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, uiState);
      uiState = state;
      dispatchUi = dispatch;
      return React.createElement(
        ConvexProvider,
        { client: convexClient },
        React.createElement(
          CanvasContext.Provider,
          { value: { state, dispatch, canUndo: false, canRedo: false, agentPresence: null } },
          React.createElement(
            "div",
            { className: "editor-shell" },
            React.createElement(LayersPanelV3, { embedded: true }),
            React.createElement(InspectorPanelV3, { projectId: undefined }),
          ),
        ),
      );
    }

    const uiHost = document.createElement("div");
    document.body.appendChild(uiHost);
    const uiRoot = createRoot(uiHost);
    await act(async () => uiRoot.render(React.createElement(UiPanelsHarness)));

    assert.ok(uiHost.textContent?.includes("Stack · desktop"), "InspectorPanelV3 summary shows Stack · desktop for flex frame on desktop");

    // Select plain positioning frame -> FRAME · DESKTOP
    await act(async () => {
      dispatchUi({ type: "SELECT_NODE", itemId: "sum-desk", nodeId: "plain-box" });
    });
    assert.ok(uiHost.textContent?.includes("Frame · desktop"), "InspectorPanelV3 summary shows Frame · desktop for non-flex/non-grid frame");

    // Switch activeBreakpoint to "mobile" on desktop artboard & select adaptive-sec -> Grid · mobile!
    await act(async () => {
      dispatchUi({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" });
      dispatchUi({ type: "SELECT_NODE", itemId: "sum-desk", nodeId: "adaptive-sec" });
    });
    assert.ok(
      uiHost.textContent?.includes("Grid · mobile"),
      "InspectorPanelV3 summary reads resolveEffectiveStyle(node, artboardBreakpoint) -> Grid · mobile",
    );

    // Right-click "adaptive-sec" row in LayersPanelV3 while activeBreakpoint === "mobile" -> context menu hides on mobile (not desktop!)
    const adaptiveLayerRow = Array.from(uiHost.querySelectorAll("*")).find(
      (el) => el.textContent?.trim() === "Adaptive Layout" && el.closest("[role='treeitem'], [data-layer-id], div"),
    );
    assert.ok(adaptiveLayerRow, "found Adaptive Layout row in LayersPanelV3");
    let ctxTarget: Element | null = adaptiveLayerRow;
    while (ctxTarget && !Object.keys(ctxTarget).some((k) => k.startsWith("__reactProps$") && typeof (ctxTarget as unknown as Record<string, Record<string, unknown>>)[k]?.onContextMenu === "function")) {
      ctxTarget = ctxTarget.parentElement;
    }
    assert.ok(ctxTarget, "found layer row element with onContextMenu handler");
    const rowProps = reactPropsOf(ctxTarget);
    await act(async () => {
      (rowProps.onContextMenu as (e: unknown) => void)({
        preventDefault() {},
        stopPropagation() {},
        clientX: 100,
        clientY: 120,
      });
    });
    const hideOnMobileBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Hide on mobile"),
    );
    assert.ok(hideOnMobileBtn, "LayersPanelV3 context menu targets mobile breakpoint when desktop artboard is viewed at activeBreakpoint=mobile");
    await act(async () => {
      hideOnMobileBtn.click();
    });
    const toggledAdaptive = findDesignNodeById((uiState.items[0] as ArtboardItem).pageTree as DesignNode, "adaptive-sec")!;
    assert.deepEqual(toggledAdaptive.hidden, { mobile: true }, "LayersPanelV3 context menu toggles hidden.mobile");

    await act(async () => uiRoot.unmount());
    uiHost.remove();

    const shortcutsSrc = readFileSync(join(repoRoot, "app/canvas-v1/components/EditorShortcutsModal.tsx"), "utf8");
    assert.ok(
      shortcutsSrc.includes("Send backward / bring forward (⇧ for back / front)") &&
        !shortcutsSrc.includes("(⌥ for back / front)"),
      "EditorShortcutsModal documents ⇧ for send-to-back / bring-to-front",
    );
    checks.push("5c. LayersPanelV3 context-menu breakpoint, InspectorPanelV3 FRAME / STACK / GRID effective summary meta, and EditorShortcutsModal label verified");

    // 5d. Safe scrim parsing (never emits raw unvalidated CSS) + Remove image fill clears scrimColor & scrimOpacity
    const hostileScrim = resolveCoverScrimBackground({
      scrimColor: "url(http://127.0.0.1/leak); } </style><script>alert(1)</script>",
      scrimOpacity: 50,
    });
    assert.equal(
      hostileScrim,
      "linear-gradient(to bottom, rgba(0,0,0,0.125) 0%, rgba(0,0,0,0.5) 100%)",
      "unrecognized/hostile scrimColor falls back safely to [0, 0, 0] rgba gradient",
    );
    assert.equal(
      resolveCoverScrimBackground({ scrimColor: "constructor", scrimOpacity: 50 }),
      "linear-gradient(to bottom, rgba(0,0,0,0.125) 0%, rgba(0,0,0,0.5) 100%)",
      "Object.prototype key 'constructor' falls back safely to [0, 0, 0]",
    );
    assert.equal(
      resolveCoverScrimBackground({ scrimColor: "__proto__", scrimOpacity: 50 }),
      "linear-gradient(to bottom, rgba(0,0,0,0.125) 0%, rgba(0,0,0,0.5) 100%)",
      "Object.prototype key '__proto__' falls back safely to [0, 0, 0]",
    );
    assert.match(resolveCoverScrimBackground({ scrimColor: "#f0a", scrimOpacity: 40 }), /rgba\(255,0,170,/, "3-digit hex supported");
    assert.match(resolveCoverScrimBackground({ scrimColor: "#1E293B80", scrimOpacity: 40 }), /rgba\(30,41,59,/, "8-digit hex supported");
    assert.match(resolveCoverScrimBackground({ scrimColor: "rgba(12, 34, 56, 0.8)", scrimOpacity: 40 }), /rgba\(12,34,56,/, "rgba() supported");

    // Mount DesignNodeInspector on a frame with coverImage + scrimColor + scrimOpacity and click "Remove image fill"
    const coverArtboard: ArtboardItem = {
      id: "cov-ab",
      kind: "artboard",
      siteId: "cov-site",
      name: "Cover Test",
      breakpoint: "desktop",
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      zIndex: 1,
      locked: false,
      pageTree: {
        id: "cov-root",
        type: "frame",
        name: "Page",
        style: {
          display: "flex",
          flexDirection: "column",
          width: 1440,
          coverImage: "https://images.example.com/hero.jpg",
          coverSize: "contain",
          coverPosition: "top",
          scrimEnabled: true,
          scrimColor: "#1E293B",
          scrimOpacity: 70,
        },
        children: [],
      },
    };
    let covState = createInitialReducerState({ ...createEmptyCanvas(), items: [coverArtboard] });
    function CoverInspectorHarness() {
      const [state, dispatch] = React.useReducer(canvasReducer, covState);
      covState = state;
      const ab = state.items[0] as ArtboardItem;
      return React.createElement(
        CanvasContext.Provider,
        { value: { state, dispatch, canUndo: false, canRedo: false, agentPresence: null } },
        React.createElement(DesignNodeInspector, {
          artboard: ab,
          nodes: [ab.pageTree as DesignNode],
          documentColors: [],
          tasteProfile: null,
        }),
      );
    }
    const covHost = document.createElement("div");
    document.body.appendChild(covHost);
    const covRoot = createRoot(covHost);
    await act(async () => covRoot.render(React.createElement(CoverInspectorHarness)));
    const removeCoverBtn = covHost.querySelector('button[aria-label="Remove image fill"]') as HTMLButtonElement | null;
    assert.ok(removeCoverBtn, "Remove image fill button rendered");
    await act(async () => {
      removeCoverBtn.click();
    });
    const clearedStyle = ((covState.items[0] as ArtboardItem).pageTree as DesignNode).style;
    assert.equal(clearedStyle.coverImage, undefined, "Remove image fill clears coverImage");
    assert.equal(clearedStyle.scrimEnabled, undefined, "Remove image fill clears scrimEnabled");
    assert.equal(clearedStyle.scrimColor, undefined, "Remove image fill clears scrimColor");
    assert.equal(clearedStyle.scrimOpacity, undefined, "Remove image fill clears scrimOpacity");
    await act(async () => covRoot.unmount());
    covHost.remove();
    checks.push("5d. Safe scrim RGB fallback (zero raw CSS passthrough) and Remove image fill clearing scrimColor/scrimOpacity verified");
  }

  // 5e. Linked image mobile objectFit (desktop contain + mobile fill) applies to <img>, NOT <a>
  {
    const linkedImgTree: DesignNode = {
      id: "linked-img-root",
      type: "frame",
      name: "Root",
      style: { display: "flex", flexDirection: "column", width: 1440 },
      children: [
        {
          id: "linked-hero-img",
          type: "image",
          name: "Hero Linked Image",
          style: { width: 320, height: 240, objectFit: "contain" },
          responsiveOverrides: {
            mobile: { objectFit: "fill" },
          },
          content: {
            src: "https://images.example.com/hero.jpg",
            alt: "Linked hero",
            href: "https://example.com/story",
          },
        },
      ],
    };
    const tsx = designNodeToTSX(linkedImgTree, { componentName: "LinkedImgFit" });
    const anchorMatch = tsx.match(/<a\b[^>]*>/);
    const imgMatch = tsx.match(/<img\b[^>]*\/>/);
    assert.ok(anchorMatch, "linked image exports an <a> wrapper");
    assert.ok(imgMatch, "linked image exports an <img> child");
    assert.ok(
      !anchorMatch[0].includes("object-") && !anchorMatch[0].includes("object-fit"),
      `<a> must not carry objectFit classes, got: ${anchorMatch[0]}`,
    );
    assert.ok(
      imgMatch[0].includes("object-contain"),
      `<img> must carry desktop object-contain, got: ${imgMatch[0]}`,
    );
    assert.ok(
      imgMatch[0].includes("[@media(max-width:767px)]:object-fill"),
      `<img> must carry mobile object-fill rule, got: ${imgMatch[0]}`,
    );
    checks.push("5e. Linked image desktop contain + mobile fill applies to <img> (never <a>) in TSX export");
  }

  await convexClient.close();
  for (const c of checks) {
    console.log(`  ok ${c}`);
  }
  console.log(`\neditor-b1 proof: ${checks.length}/${checks.length} passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
