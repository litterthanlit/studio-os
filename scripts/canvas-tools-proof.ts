/**
 * Proof gate — Canvas Tools (Pen, Ruler, Comment, Inspect) & Clickable Inspector Sections.
 *
 * Verifies:
 * 1. `buildBezierPathD` generates valid M/L/C/Z SVG path commands and `penPathToFrameItem`
 *    creates an editable `FrameItem` holding a sanitized `svg` `DesignNode`.
 * 2. `buildCanvasSummary` exposes open unresolved `variant: "comment"` pins and excludes
 *    resolved or empty comments.
 * 3. `EditorTransportBar` renders all dock tools (`Select`, `Hand`, `Frame`, `Text`, `Pen`,
 *    `Ruler`, `Comment`, `Inspect`, `Direction`), every icon through the shared `DockIcon` (one size,
 *    one stroke; the literal-size ban itself lives in proof:editor-icons).
 * 4. `InspectorDrawerSection` makes empty section titles clickable when `onEmptyClick` is
 *    provided while preserving `data-section-empty="true"` and sibling action buttons.
 *
 * Run: npm run proof:canvas-tools
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildBezierPathD, penPathToFrameItem } from "../lib/canvas/pen-path";
import { buildCanvasSummary } from "../lib/agent/canvas-agent-ops";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import { EditorTransportBar } from "../app/canvas-v1/components/EditorTransportBar";
import { InspectorDrawerSection } from "../app/canvas-v1/components/inspector/InspectorDrawerSection";
import { sanitizeSvgElements } from "../lib/canvas/safe-svg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function testRememberedChoice() {
  const { Window } = await import("happy-dom");
  const { createRoot } = await import("react-dom/client");
  const { useRememberedChoice } = await import("../app/canvas-v1/hooks/useRememberedChoice");
  const window = new Window({ url: "http://localhost/canvas" });
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });

  let choice: ReturnType<typeof useRememberedChoice>;
  const Probe = ({ storageKey }: { storageKey: string | null }) => {
    choice = useRememberedChoice(storageKey);
    return null;
  };
  const open = async (storageKey: string | null) => {
    const root = createRoot(window.document.createElement("div") as never);
    await React.act(async () => root.render(React.createElement(Probe, { storageKey })));
    return () => React.act(async () => root.unmount());
  };

  let close = await open("panel");
  assert.equal(choice![0], null, "no choice until the person makes one");
  await React.act(async () => choice[1](false));
  assert.equal(choice![0], false);
  await close();
  close = await open("panel");
  assert.equal(choice![0], false, "a closed panel is still closed on the next visit");
  await React.act(async () => choice[1](null));
  await close();
  assert.equal(window.localStorage.getItem("panel"), null);

  close = await open(null);
  await React.act(async () => choice[1](true));
  assert.equal(choice![0], true);
  assert.equal(window.localStorage.length, 0, "the embed never writes to the browser");
  await close();

  window.localStorage.setItem = () => { throw new Error("storage blocked"); };
  close = await open("panel");
  await React.act(async () => choice[1](true));
  assert.equal(choice![0], true, "the choice holds for the session when storage is blocked");
  await close();
  console.log("[PASS] 3b-remembered-choice: Panel and tool choices persist per browser and never throw");
}

async function main() {
  // 1. Bezier Pen path conversion
  const anchors = [
    { x: 100, y: 100 },
    { x: 200, y: 120, handleIn: { x: 170, y: 90 }, handleOut: { x: 230, y: 150 } },
    { x: 140, y: 220 },
  ];
  const rawD = buildBezierPathD(anchors, true);
  assert.ok(rawD.startsWith("M 100 100 "), "starts with MoveTo");
  assert.ok(rawD.includes(" C "), "includes cubic Bezier segment");
  assert.ok(rawD.endsWith(" Z"), "closed path ends with Z");

  const vectorFrame = penPathToFrameItem(anchors, true, []);
  assert.equal(vectorFrame.kind, "frame");
  assert.equal(vectorFrame.name, "Vector 1");
  assert.equal(vectorFrame.children.length, 1);
  const svgChild = vectorFrame.children[0];
  assert.equal(svgChild.type, "svg");
  const sanitized = sanitizeSvgElements(svgChild.content?.svgElements);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].tag, "path");
  console.log("[PASS] 1-pen-bezier: Bezier path builder and FrameItem/svg DesignNode output verified");

  // 2. Canvas comments exposed to agents cleanly
  const state = createEmptyCanvas();
  state.items.push(
    {
      id: "c1",
      kind: "note",
      x: 120,
      y: 240,
      width: 28,
      height: 28,
      zIndex: 10,
      locked: false,
      text: "Tighten hero spacing",
      color: "#4B57DB",
      variant: "comment",
      author: "Designer",
      replies: [{ id: "r1", author: "Designer", text: "Match 24px gap", createdAt: 1 }],
    },
    {
      id: "c2",
      kind: "note",
      x: 300,
      y: 240,
      width: 28,
      height: 28,
      zIndex: 11,
      locked: false,
      text: "Already fixed",
      color: "#4B57DB",
      variant: "comment",
      resolved: true,
    },
    {
      id: "c3",
      kind: "note",
      x: 400,
      y: 240,
      width: 28,
      height: 28,
      zIndex: 12,
      locked: false,
      text: "   ",
      color: "#4B57DB",
      variant: "comment",
    },
  );
  const summary = buildCanvasSummary(state);
  assert.equal(summary.openCommentCount, 1);
  assert.equal(summary.comments.length, 1);
  assert.equal(summary.comments[0].id, "c1");
  assert.equal(summary.comments[0].replies?.length, 1);
  console.log("[PASS] 2-comments-summary: Unresolved canvas comment threads exposed to agent summary");

  // 3. Dock tool icons & Inspect / Pen / Ruler / Comment buttons
  const dockHtml = renderToStaticMarkup(
    React.createElement(EditorTransportBar, {
      activeTool: "select",
      onToolChange: () => {},
      inspectMode: false,
      onToggleInspect: () => {},
      promptOpen: false,
      onTogglePrompt: () => {},
      unresolvedCommentCount: 2,
    }),
  );
  for (const label of [
    "Select (V)",
    "Hand (H)",
    "Frame (F)",
    "Text (T)",
    "Pen (P)",
    "Sketch (B)",
    "Ruler (R)",
    "Comment (C)",
    "Inspect (⇧D)",
    "Direction (K)",
    "Send feedback",
  ]) {
    assert.ok(dockHtml.includes(label), `Dock missing button "${label}"`);
  }
  const barSrc = readFileSync(
    join(root, "app/canvas-v1/components/EditorTransportBar.tsx"),
    "utf8",
  );
  // The dock used to pin 21px here. Icons now share one size and stroke via DockIcon (18px).
  assert.ok(barSrc.includes("const DOCK_ICON_SIZE = 18;"), "Dock icons share one 18px size");
  const dockSvgs = dockHtml.match(/<svg [^>]*>/g) ?? [];
  assert.equal(dockSvgs.length, 11, "Dock renders its ten tools plus the feedback icon");
  assert.match(dockHtml, /aria-label="Send feedback"[^>]+aria-haspopup="dialog"/, "Feedback opens a dialog");
  assert.equal(new Set(dockSvgs.map((tag) => /width="([^"]+)"/.exec(tag)?.[1])).size, 1, "Every dock icon renders at one size");
  assert.equal(new Set(dockSvgs.map((tag) => /stroke-width="([^"]+)"/.exec(tag)?.[1])).size, 1, "Every dock icon renders at one stroke");
  assert.ok(dockHtml.includes('data-testid="direction-dock-badge"'), "Direction badge renders");
  const openDockHtml = renderToStaticMarkup(
    React.createElement(EditorTransportBar, {
      activeTool: "select",
      onToolChange: () => {},
      inspectMode: false,
      onToggleInspect: () => {},
      promptOpen: true,
      onTogglePrompt: () => {},
    }),
  );
  assert.ok(
    openDockHtml.includes("bg-[var(--ed-ink)] text-[var(--ed-ink-text)]") && openDockHtml.includes("<span>Direction</span>"),
    "Open Direction cell fills with the editor ink and its label inherits the ink text color",
  );
  const calmDock = (activeTool: string) => renderToStaticMarkup(
    React.createElement(EditorTransportBar, {
      activeTool,
      onToolChange: () => {},
      inspectMode: false,
      onToggleInspect: () => {},
      promptOpen: false,
      onTogglePrompt: () => {},
      onAskForIdeas: () => {},
      showAllTools: false,
      onToggleAllTools: () => {},
    }),
  );
  const labels = (html: string) => [...html.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(
    labels(calmDock("select")),
    ["Canvas tools", "Select (V)", "Hand (H)", "Comment (C)", "More tools"],
    "The simple dock keeps three tools and one way to the rest",
  );
  assert.ok(calmDock("select").includes("Ask for ideas"));
  assert.ok(labels(calmDock("pen")).includes("Pen (P)"), "A tool reached by its shortcut shows while it is in use");
  console.log("[PASS] 3-dock-tools: All 8 primary tools + Inspect + Direction K + feedback at one shared icon size and stroke");

  await testRememberedChoice();

  // 4. Clickable empty section titles in InspectorDrawerSection
  const emptySectionHtml = renderToStaticMarkup(
    React.createElement(InspectorDrawerSection, {
      title: "Border",
      empty: true,
      onEmptyClick: () => {},
      actions: React.createElement("button", { type: "button", "aria-label": "Add border" }, "+"),
    }),
  );
  assert.ok(emptySectionHtml.includes('data-section-empty="true"'));
  assert.ok(emptySectionHtml.includes("<button type=\"button\""), "Empty section renders clickable title button");
  assert.ok(emptySectionHtml.includes('aria-label="Add border"'), "Sibling Add border button preserved");
  console.log("[PASS] 4-clickable-sections: Empty inspector sections expose clickable title buttons");

  console.log("[proof:canvas-tools] ok (4/4 checks passed)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
