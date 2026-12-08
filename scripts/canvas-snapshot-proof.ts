/**
 * Proof gate — Plan 035 Phase 2: Spatial & Eyes Vision on `get_render`.
 *
 * Offline, zero-network, deterministic verification covering:
 *  1. `computeRenderStageBounds` for `sketchId` (target union + nearby items + null on missing)
 *  2. `computeRenderStageBounds` for `region` (accurate spatial filtering + hidden sketch exclusion)
 *  3. `findVisibleSketchesForItem` (attached + overlapping visible sketches; excludes hidden)
 *  4. `buildCanvasCompositeDocument`:
 *     - CSP `script-src 'none'` (`renderCspMetaTag("design")`)
 *     - HTML-escaping of malicious `<script>` payloads across note, CodeItem, sketch label, reference annotation
 *     - Safe static wireframe card for `CodeItem` (zero raw `<script>` tags)
 *     - Grouped `<g opacity="0.35">` for highlighter strokes + paths derived strictly from quantized `points` (ignores forged `pathD`)
 *     - Attached sketch renders above target even when `target.zIndex > sketch.zIndex`
 *     - ReferenceItem X-ray lasso boxes + role badges + resolved data URL image
 *  5. `buildSpatialEyesContext` (`includedItems`, unresolved `openComments` only, weighted `activeReferences`, compiled `tasteSummary`)
 *  6. `buildCanvasSummary` & `buildAgentDesignBrief` include `sketches` & `sketchCount`
 *  7. MCP `get_render` tool schema & forwarding of `sketchId`, `region`, `includeSketches`, `includeEyesContext` via `dispatch`
 *
 * Run: npm run proof:canvas-snapshot
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { buildCanvasSummary } from "../lib/agent/canvas-agent-ops";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import type { EffectiveAgentDesignState } from "../lib/agent/effective-design-state";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import type { DesignNode } from "../lib/canvas/design-node";
import {
  createDefaultVariableStore,
  type DesignVariableStore,
} from "../lib/canvas/design-variables";
import {
  SKETCH_HIGHLIGHTER_OPACITY,
  buildSmoothSketchPathD,
  createSketchItemFromStroke,
  appendStrokeToSketch,
} from "../lib/canvas/sketch-path";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type ArrowItem,
  type CanvasItem,
  type CodeItem,
  type NoteItem,
  type ReferenceItem,
  type SketchItem,
} from "../lib/canvas/unified-canvas-state";
import {
  DEFAULT_SKETCH_PAD,
  MAX_ITEM_OVERLAY_STAGE_HEIGHT,
  buildCanvasComposite,
  buildCanvasCompositeDocument,
  buildSpatialEyesContext,
  computeItemOverlayStageBounds,
  computeRenderStageBounds,
  findVisibleSketchesForItem,
  resolveItemWorldRect,
} from "../lib/render/canvas-snapshot";
import { renderCspMetaTag } from "../lib/render/render";
import { compileLayeredTaste } from "../lib/taste/compile";
import type { TasteProfile } from "../types/taste-profile";

const SAMPLE_TREE: DesignNode = {
  id: "page-root",
  type: "frame",
  name: "Hero Page",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 24,
    padding: { top: 48, right: 48, bottom: 48, left: 48 },
    background: "#FAFAF8",
    width: 1200,
  },
  children: [
    {
      id: "hero-sec",
      type: "frame",
      name: "Hero Section",
      style: { display: "flex", flexDirection: "column", gap: 12 },
      children: [
        {
          id: "hero-title",
          type: "text",
          name: "Hero Title",
          style: { fontFamily: "Instrument Serif", fontSize: 56, foreground: "#1A1A1A" },
          content: { text: "Craft with spatial clarity" },
        },
      ],
    },
  ],
};

const SAMPLE_TASTE: TasteProfile = {
  summary: "Minimal Swiss editorial system with sharp grid alignment and restrained warm neutrals.",
  adjectives: ["minimal", "editorial", "precise"],
  archetypeMatch: "editorial-magazine",
  archetypeConfidence: 0.88,
  layoutBias: {
    density: "spacious",
    rhythm: "asymmetric",
    heroStyle: "split",
    sectionFlow: "editorial-grid",
    gridBehavior: "strict",
    whitespaceIntent: "breathing",
  },
  typographyTraits: {
    scale: "dramatic",
    headingTone: "editorial",
    bodyTone: "neutral",
    contrast: "high",
    casePreference: "mixed",
    recommendedPairings: ["Instrument Serif", "Geist"],
  },
  colorBehavior: {
    mode: "light",
    palette: "neutral-plus-accent",
    accentStrategy: "single-pop",
    saturation: "muted",
    temperature: "warm",
    suggestedColors: {
      background: "#fafaf8",
      surface: "#f5f5f0",
      text: "#1a1a1a",
      accent: "#4b57db",
      secondary: "#6b6b6b",
    },
  },
  imageTreatment: {
    style: "editorial",
    sizing: "contained",
    treatment: "raw",
    cornerRadius: "subtle",
    borders: true,
    shadow: "none",
    aspectPreference: "landscape",
  },
  ctaTone: {
    style: "understated",
    shape: "subtle-radius",
    hierarchy: "primary-dominant",
  },
  avoid: ["generic purple gradients"],
  userOverrides: {
    headingFont: "Instrument Serif",
    bodyFont: "Geist",
    palette: ["#fafaf8", "#1a1a1a", "#4b57db"],
  },
  confidence: 0.92,
  referenceCount: 2,
  dominantReferenceType: "ui-screenshot",
  warnings: [],
  spacingSystem: "8px base",
  typeScale: { display: 56, heading: 28, body: 16 },
  typeScaleSource: "measured",
};

function buildFixtureCanvas(): {
  artboard: ArtboardItem;
  attachedSketch: SketchItem;
  overlappingFreeSketch: SketchItem;
  hiddenSketch: SketchItem;
  nearbyRef: ReferenceItem;
  farPrimaryRef: ReferenceItem;
  mutedRef: ReferenceItem;
  codeCard: CodeItem;
  openComment: NoteItem;
  resolvedComment: NoteItem;
  stickyNote: NoteItem;
  arrow: ArrowItem;
  items: CanvasItem[];
} {
  const artboard: ArtboardItem = {
    id: "art-hero",
    kind: "artboard",
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Landing Hero",
    x: 100,
    y: 100,
    width: 1200,
    height: 760,
    // Intentionally higher zIndex than the attached sketch to prove sketch renders above target!
    zIndex: 25,
    locked: false,
    pageTree: SAMPLE_TREE,
  };

  const nearbyRef: ReferenceItem = {
    id: "ref-nearby",
    kind: "reference",
    x: 1320,
    y: 120,
    width: 320,
    height: 240,
    zIndex: 3,
    locked: false,
    imageUrl: "https://example.com/ref-nearby.png",
    title: "Swiss Editorial Ref",
    weight: "default",
    roles: ["layout", "typography"],
    annotation: 'Keep hero rhythm <script>alert("ref-xss")</script>',
    regions: [
      { bbox: [0.1, 0.15, 0.6, 0.35], role: "typography" },
      { bbox: [0.2, 0.55, 0.5, 0.3], role: "layout" },
    ],
  };

  const farPrimaryRef: ReferenceItem = {
    id: "ref-far-primary",
    kind: "reference",
    x: 3400,
    y: 2200,
    width: 300,
    height: 200,
    zIndex: 4,
    locked: false,
    imageUrl: "https://example.com/ref-primary.png",
    title: "Starred Palette Ref",
    weight: "primary",
    roles: ["color"],
    annotation: "Warm off-white surface",
  };

  const mutedRef: ReferenceItem = {
    id: "ref-muted",
    kind: "reference",
    x: 1320,
    y: 400,
    width: 280,
    height: 180,
    zIndex: 5,
    locked: false,
    imageUrl: "https://example.com/ref-muted.png",
    title: "Ignored Old Ref",
    weight: "muted",
    roles: ["ignore"],
    annotation: "Do not use",
  };

  const codeCard: CodeItem = {
    id: "code-proto",
    kind: "code",
    name: "Interactive Header <script>x</script>",
    language: "html",
    viewMode: "preview",
    previewUrl: "https://preview.studio-os.test/demo",
    content: [
      "<!doctype html>",
      '<script>window.__XSS_PWNED__ = true; alert("pwn")</script>',
      "<div class=\"hero\">Hello</div>",
      "line 4",
      "line 5",
      "line 6",
      "line 7",
      "line 8",
      "line 9 should be truncated",
    ].join("\n"),
    x: 1320,
    y: 420,
    width: 360,
    height: 260,
    zIndex: 6,
    locked: false,
  };

  const openComment: NoteItem = {
    id: "comment-open",
    kind: "note",
    variant: "comment",
    text: 'Tighten hero spacing <script>alert("comment-xss")</script>',
    color: "#FFFFFF",
    author: "Nick",
    resolved: false,
    targetItemId: "art-hero",
    x: 180,
    y: 160,
    width: 220,
    height: 110,
    zIndex: 30,
    locked: false,
    replies: [
      { id: "rep-1", author: "Claude", text: "Will tighten by 16px", createdAt: 1700000001 },
    ],
  };

  const resolvedComment: NoteItem = {
    id: "comment-resolved",
    kind: "note",
    variant: "comment",
    text: "Already fixed alignment",
    color: "#FFFFFF",
    author: "Nick",
    resolved: true,
    targetItemId: "art-hero",
    x: 240,
    y: 220,
    width: 220,
    height: 100,
    zIndex: 31,
    locked: false,
  };

  const stickyNote: NoteItem = {
    id: "sticky-1",
    kind: "note",
    variant: "sticky",
    text: 'Keep 2-column rhythm <script>alert("note-xss")</script>',
    color: "#FAF3D8",
    x: 1330,
    y: 60,
    width: 200,
    height: 100,
    zIndex: 7,
    locked: false,
  };

  const arrow: ArrowItem = {
    id: "arrow-1",
    kind: "arrow",
    color: "#4B57DB",
    x: 1280,
    y: 200,
    width: 80,
    height: 24,
    zIndex: 8,
    locked: false,
  };

  const baseItems: CanvasItem[] = [
    artboard,
    nearbyRef,
    farPrimaryRef,
    mutedRef,
    codeCard,
    openComment,
    resolvedComment,
    stickyNote,
    arrow,
  ];

  // Create attached sketch over artboard with 2 highlighter strokes + 1 redline ink stroke.
  let attachedSketch = createSketchItemFromStroke({
    id: "sketch-redline",
    name: "Hero Redline",
    label: 'Make headline bolder <script>alert("sketch-xss")</script>',
    targetItemId: artboard.id,
    points: [
      { x: 160, y: 180 },
      { x: 420, y: 185 },
      { x: 640, y: 182 },
    ],
    color: "#D97706",
    strokeWidth: 16,
    style: "highlighter",
    existingItems: baseItems,
  });
  attachedSketch = appendStrokeToSketch(
    attachedSketch,
    [
      { x: 180, y: 220 },
      { x: 460, y: 225 },
      { x: 660, y: 218 },
    ],
    { color: "#D97706", strokeWidth: 16, style: "highlighter" },
    baseItems,
  );
  attachedSketch = appendStrokeToSketch(
    attachedSketch,
    [
      { x: 200, y: 260 },
      { x: 520, y: 300 },
      { x: 680, y: 280 },
    ],
    { color: "#DC2626", strokeWidth: 3, style: "pen" },
    baseItems,
  );
  // Deliberately lower zIndex than artboard (25) to test z-order elevation.
  attachedSketch = { ...attachedSketch, zIndex: 5 };
  // Inject a forged malicious `pathD` property on a stroke to verify composite ignores it.
  (attachedSketch.strokes[0] as unknown as Record<string, unknown>).pathD =
    'M 0 0" onload="alert(1)" data-forged="true';

  const overlappingFreeSketch = createSketchItemFromStroke({
    id: "sketch-free-overlap",
    name: "Free Overlap",
    targetItemId: null,
    points: [
      { x: 1180, y: 150 },
      { x: 1360, y: 190 },
    ],
    color: "#4B57DB",
    strokeWidth: 4,
    style: "marker",
    existingItems: baseItems,
  });

  const hiddenSketch: SketchItem = {
    ...createSketchItemFromStroke({
      id: "sketch-hidden",
      name: "Hidden Draft",
      targetItemId: artboard.id,
      points: [
        { x: 220, y: 320 },
        { x: 420, y: 360 },
      ],
      color: "#059669",
      strokeWidth: 2.5,
      style: "pen",
      existingItems: baseItems,
    }),
    visible: false,
  };

  return {
    artboard,
    attachedSketch,
    overlappingFreeSketch,
    hiddenSketch,
    nearbyRef,
    farPrimaryRef,
    mutedRef,
    codeCard,
    openComment,
    resolvedComment,
    stickyNote,
    arrow,
    items: [...baseItems, attachedSketch, overlappingFreeSketch, hiddenSketch],
  };
}

function testStageBoundsAndSketchDiscovery() {
  const f = buildFixtureCanvas();

  // 1. computeRenderStageBounds for sketchId unions attached target + nearby items, null on missing
  const missing = computeRenderStageBounds(f.items, { sketchId: "does-not-exist" });
  assert.equal(missing, null, "missing sketchId must return null");

  const bySketch = computeRenderStageBounds(f.items, { sketchId: f.attachedSketch.id });
  assert.ok(bySketch, "valid sketchId must return stage bounds");
  assert.equal(bySketch.anchorItemId, f.artboard.id, "attached sketch anchorItemId should be target artboard");
  assert.equal(bySketch.bounds.x, f.artboard.x - DEFAULT_SKETCH_PAD);
  assert.equal(bySketch.bounds.y, f.artboard.y - DEFAULT_SKETCH_PAD);
  assert.ok(
    bySketch.bounds.width >= f.artboard.width + DEFAULT_SKETCH_PAD * 2,
    "bounds width should cover target artboard + padding",
  );
  const bySketchIds = new Set(bySketch.intersectingItems.map((i) => i.id));
  assert.ok(bySketchIds.has(f.artboard.id), "should include target artboard");
  assert.ok(bySketchIds.has(f.attachedSketch.id), "should include requested sketch");
  assert.ok(bySketchIds.has(f.nearbyRef.id), "should include nearby reference overlapping padded stage");
  assert.ok(bySketchIds.has(f.openComment.id), "should include open comment");
  assert.ok(!bySketchIds.has(f.resolvedComment.id), "should exclude resolved comment from sketchId stage");
  assert.ok(bySketchIds.has(f.stickyNote.id), "should include nearby sticky note");
  assert.ok(!bySketchIds.has(f.hiddenSketch.id), "should exclude unrelated hidden sketch");
  assert.ok(!bySketchIds.has(f.farPrimaryRef.id), "should exclude faraway reference");

  // Explicitly requesting a hidden sketch still includes it.
  const hiddenExplicit = computeRenderStageBounds(f.items, { sketchId: f.hiddenSketch.id });
  assert.ok(hiddenExplicit, "explicit hidden sketchId should still resolve");
  assert.ok(
    hiddenExplicit.intersectingItems.some((i) => i.id === f.hiddenSketch.id),
    "explicitly requested hidden sketch must be included",
  );

  // 2. computeRenderStageBounds for region filters intersecting items accurately
  const byRegion = computeRenderStageBounds(f.items, {
    region: { x: 1300, y: 100, width: 420, height: 620 },
  });
  assert.ok(byRegion, "valid region must return stage bounds");
  const regionIds = new Set(byRegion.intersectingItems.map((i) => i.id));
  assert.ok(regionIds.has(f.nearbyRef.id), "region includes nearbyRef");
  assert.ok(regionIds.has(f.codeCard.id), "region includes codeCard");
  assert.ok(regionIds.has(f.overlappingFreeSketch.id), "region includes overlappingFreeSketch");
  assert.ok(!regionIds.has(f.artboard.id), "region excludes non-overlapping artboard");
  assert.ok(!regionIds.has(f.farPrimaryRef.id), "region excludes faraway ref");
  assert.ok(!regionIds.has(f.hiddenSketch.id), "region excludes hidden sketch");

  // Region directly covering resolvedComment must still exclude it (and include openComment)
  const commentRegion = computeRenderStageBounds(f.items, {
    region: { x: 150, y: 140, width: 350, height: 220 },
  });
  assert.ok(commentRegion, "comment region must resolve");
  const commentRegionIds = new Set(commentRegion.intersectingItems.map((i) => i.id));
  assert.ok(commentRegionIds.has(f.openComment.id), "comment region includes open comment");
  assert.ok(!commentRegionIds.has(f.resolvedComment.id), "comment region excludes resolved comment");

  // Invalid region returns null
  assert.equal(
    computeRenderStageBounds(f.items, { region: { x: 0, y: 0, width: -10, height: 100 } }),
    null,
    "negative region width returns null",
  );

  // 3. findVisibleSketchesForItem returns attached & overlapping visible sketches, excludes hidden
  const visibleForHero = findVisibleSketchesForItem(f.items, f.artboard.id);
  const visibleHeroIds = visibleForHero.map((s) => s.id);
  assert.ok(visibleHeroIds.includes(f.attachedSketch.id), "includes attached visible sketch");
  assert.ok(visibleHeroIds.includes(f.overlappingFreeSketch.id), "includes overlapping free visible sketch");
  assert.ok(!visibleHeroIds.includes(f.hiddenSketch.id), "excludes hidden sketch");

  // 4. Tall artboard (height: 4800) + custom narrow width (390) bounds helper
  const tallArtboard: ArtboardItem = {
    ...f.artboard,
    id: "art-tall",
    x: 100,
    y: 200,
    width: 1440,
    height: 4800,
  };
  const topSketch = createSketchItemFromStroke({
    id: "sketch-tall-top",
    targetItemId: tallArtboard.id,
    points: [
      { x: 130, y: 240 },
      { x: 340, y: 290 },
    ],
    color: "#DC2626",
    strokeWidth: 3,
    style: "pen",
    existingItems: [tallArtboard],
  });
  const tallItems: CanvasItem[] = [tallArtboard, topSketch];
  const narrowTallBounds = computeItemOverlayStageBounds(tallItems, tallArtboard, [topSketch], {
    renderWidth: 390,
    maxStageHeight: MAX_ITEM_OVERLAY_STAGE_HEIGHT,
  });
  assert.ok(
    narrowTallBounds.y <= tallArtboard.y,
    `tall artboard stage y (${narrowTallBounds.y}) must stay pinned <= target.y (${tallArtboard.y})`,
  );
  assert.equal(
    narrowTallBounds.width,
    390,
    `narrow width override must tight-fit 390px, got ${narrowTallBounds.width}`,
  );
  assert.equal(
    narrowTallBounds.height,
    4800,
    `tall artboard height (4800) must not be prematurely clipped to 4000, got ${narrowTallBounds.height}`,
  );

  // Verify route wiring for clipSelector and computeItemOverlayStageBounds
  const renderRouteSrc = readFileSync(
    path.join(process.cwd(), "app/api/agent/render/route.ts"),
    "utf8",
  );
  assert.match(
    renderRouteSrc,
    /clipSelector:\s*'\[data-canvas-stage="true"\]'/,
    "spatial render must pass clipSelector for tight small-region clipping",
  );
  assert.match(
    renderRouteSrc,
    /computeItemOverlayStageBounds\(/,
    "standard item mode with sketches must use computeItemOverlayStageBounds",
  );
  assert.ok(
    (renderRouteSrc.match(/variableStore:\s*canvasState\.variables/g) ?? []).length >= 2,
    "render route must pass canvasState.variables into composite and renderDesignTree paths",
  );

  console.log("  ✓ computeRenderStageBounds, computeItemOverlayStageBounds & findVisibleSketchesForItem");
}

function testCompositeDocumentSecurityAndRendering() {
  const f = buildFixtureCanvas();
  const bounds = { x: 60, y: 40, width: 1680, height: 860 };
  const sampleTinyPngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  const resolvedRefs = new Map<string, string>([[f.nearbyRef.id, sampleTinyPngDataUrl]]);
  const html = buildCanvasCompositeDocument({
    items: f.items,
    stageItems: f.items.filter((i) => i.id !== f.hiddenSketch.id && i.id !== f.farPrimaryRef.id),
    components: [],
    bounds,
    resolvedReferenceDataUrls: resolvedRefs,
    annotateLabels: true,
  });

  // CSP script-src 'none'
  assert.ok(html.includes(renderCspMetaTag("design")), "must include renderCspMetaTag('design')");
  assert.ok(html.includes("script-src 'none'"), "must enforce script-src 'none'");

  // ZERO raw <script tags anywhere in the composite document!
  assert.equal(/<script\b/i.test(html), false, "composite document must NEVER contain raw <script> tags");
  assert.ok(html.includes("&lt;script&gt;"), "malicious <script> payloads must be HTML-escaped");
  assert.ok(html.includes("window.__XSS_PWNED__"), "CodeItem escaped code preview should appear safely");
  assert.ok(!html.includes("line 9 should be truncated"), "CodeItem preview should cap at ~8 lines");
  assert.ok(html.includes("preview.studio-os.test"), "CodeItem card should display previewUrl hostname");

  // Resolved comments must be skipped, open comments rendered
  assert.ok(html.includes("Tighten hero spacing"), "open comment should render");
  assert.ok(html.includes("Will tighten by 16px"), "open comment replies should render");
  assert.ok(!html.includes("Already fixed alignment"), "resolved comment must be skipped");

  // ReferenceItem image + X-ray lasso boxes + role badges + bottom pill
  assert.ok(html.includes(`src="${sampleTinyPngDataUrl}"`), "resolved reference data URL should render");
  assert.ok(html.includes('data-xray-region-role="typography"'), "X-ray typography region box must render");
  assert.ok(html.includes('data-xray-region-role="layout"'), "X-ray layout region box must render");
  assert.ok(html.includes("border:2px dashed #4B57DB"), "X-ray box must use dashed #4B57DB");

  // Sketch highlighter grouping: ONE <g opacity="0.35"> for the 2 highlighter strokes on attachedSketch
  const highlighterTag = `<g opacity="${SKETCH_HIGHLIGHTER_OPACITY}">`;
  const sketchBlockStart = html.indexOf(`data-canvas-item-id="${f.attachedSketch.id}"`);
  assert.ok(sketchBlockStart > 0, "attached sketch must render in composite HTML");
  const sketchBlockSlice = html.slice(sketchBlockStart, sketchBlockStart + 2500);
  const highlighterCount = sketchBlockSlice.split(highlighterTag).length - 1;
  assert.equal(highlighterCount, 1, "highlighter strokes in a sketch must share ONE <g opacity=\"0.35\">");

  // Forged pathD ignored; smooth path derived strictly from quantized points
  assert.ok(!html.includes('data-forged="true"'), "forged pathD must NEVER be trusted");
  assert.ok(!html.includes('onload="alert(1)"'), "forged pathD attributes must NEVER appear");
  const expectedDerivedD = buildSmoothSketchPathD(f.attachedSketch.strokes[0]!.points);
  assert.ok(html.includes(`d="${expectedDerivedD}"`), "stroke path must be derived from quantized points");

  // Effective z-order: attached sketch (zIndex 5) must appear AFTER artboard (zIndex 25) and have z-index >= 26
  const artboardIdx = html.indexOf(`data-canvas-item-id="${f.artboard.id}"`);
  assert.ok(artboardIdx > 0 && sketchBlockStart > artboardIdx, "attached sketch must render after target artboard in DOM");
  assert.match(
    html.slice(sketchBlockStart, sketchBlockStart + 220),
    /z-index:26/,
    "attached sketch must elevate z-index above target artboard (25 + 1 = 26)",
  );

  // DesignNode data-node-id preserved for nodeId cropping
  assert.ok(html.includes('data-node-id="hero-title"'), "DesignNode data-node-id attributes must be preserved");
  // Corner labels present when annotateLabels !== false
  assert.ok(html.includes("[Artboard: Landing Hero]"), "artboard label tag");
  assert.ok(html.includes("[Sketch: Hero Redline]"), "sketch label tag");
  assert.ok(html.includes("[Ref: Swiss Editorial Ref]"), "reference label tag");
  assert.ok(html.includes("[Code: Interactive Header"), "code card label tag");

  // Default buildCanvasComposite hides visible:false sketches unless explicitly passed in stageItems
  const defaultComposite = buildCanvasComposite({
    items: f.items,
    components: [],
    bounds,
  });
  assert.ok(
    !defaultComposite.html.includes(`data-canvas-item-id="${f.hiddenSketch.id}"`),
    "default buildCanvasComposite must exclude hidden sketches",
  );
  const explicitHiddenComposite = buildCanvasComposite({
    items: f.items,
    stageItems: [f.artboard, f.hiddenSketch],
    components: [],
    bounds,
  });
  assert.ok(
    explicitHiddenComposite.html.includes(`data-canvas-item-id="${f.hiddenSketch.id}"`),
    "explicit stageItems must allow rendering a requested hidden sketch",
  );

  // Guard malformed reference region with non-string role
  const malformedRef: ReferenceItem = {
    ...f.nearbyRef,
    id: "ref-malformed-role",
    regions: [
      { bbox: [0.1, 0.1, 0.4, 0.4], role: undefined as unknown as "layout" },
    ],
  };
  const malformedHtml = buildCanvasCompositeDocument({
    items: [malformedRef],
    bounds: { x: 1300, y: 100, width: 400, height: 300 },
  });
  assert.ok(
    malformedHtml.includes('data-xray-region-role=""'),
    "non-string region.role must degrade safely to empty string",
  );

  console.log("  ✓ buildCanvasCompositeDocument (CSP, XSS escaping, static CodeItem, grouped highlighter, z-order, X-ray)");
}

function testCompositeDocumentDesignVariablesAndDarkMode() {
  const baseStore = createDefaultVariableStore();
  const lightStore: DesignVariableStore = {
    ...baseStore,
    activeModeId: "light",
    variables: [
      ...baseStore.variables,
      {
        id: "color-brand-ink",
        name: "Brand Ink",
        cssVar: "--color-brand-ink",
        type: "color",
        scope: "color",
        values: { light: "#1C2434", dark: "#D7E1F5" },
      },
    ],
  };
  const darkStore: DesignVariableStore = {
    ...lightStore,
    activeModeId: "dark",
  };

  const boundTree: DesignNode = {
    id: "vars-root",
    type: "frame",
    name: "Tokenized Artboard",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1200,
      background: "#FAFAF8",
      foreground: "#111111",
      borderColor: "#E5E5E0",
      borderWidth: 1,
      borderRadius: 10,
      gap: 16,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      tokenBindings: {
        background: "color-background",
        foreground: "color-text",
        borderColor: "color-border",
        borderRadius: "radius-md",
        gap: "space-md",
        padding: "space-lg",
      },
    },
    children: [
      {
        id: "vars-heading",
        type: "text",
        name: "Tokenized Heading",
        style: {
          fontFamily: "Geist",
          fontSize: 40,
          foreground: "#1C2434",
          tokenBindings: { foreground: "color-brand-ink" },
        },
        content: { text: "Live Dark Mode Snapshot" },
      },
    ],
  };

  const boundArtboard: ArtboardItem = {
    id: "art-vars",
    kind: "artboard",
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Tokenized Screen",
    x: 0,
    y: 0,
    width: 1200,
    height: 760,
    zIndex: 1,
    locked: false,
    pageTree: boundTree,
  };
  const bounds = { x: 0, y: 0, width: 1200, height: 760 };

  // 1. Light mode active
  const lightHtml = buildCanvasCompositeDocument({
    items: [boundArtboard],
    components: [],
    variableStore: lightStore,
    bounds,
  });
  const lightRootBlock = lightHtml.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.ok(lightRootBlock.includes("--color-background: #FAFAF8;"), "light snapshot :root emits light background");
  assert.ok(lightRootBlock.includes("--color-text: #111111;"), "light snapshot :root emits light text");
  assert.ok(lightRootBlock.includes("--color-brand-ink: #1C2434;"), "light snapshot :root emits custom light token");
  assert.ok(lightRootBlock.includes("--space-md: 16px;"), "light snapshot :root emits spacing token");
  assert.ok(lightRootBlock.includes("--radius-md: 10px;"), "light snapshot :root emits radius token");
  assert.ok(lightHtml.includes("var(--color-background, #FAFAF8)"), "light snapshot emits bound background var()");
  assert.ok(lightHtml.includes("var(--color-brand-ink, #1C2434)"), "light snapshot emits bound custom token var()");
  assert.ok(lightHtml.includes("var(--radius-md, 10px)"), "light snapshot emits bound radius var()");
  assert.ok(lightHtml.includes("var(--space-md, 16px)"), "light snapshot emits bound gap var()");
  assert.ok(lightHtml.includes("var(--space-lg, 24px)"), "light snapshot emits bound padding var()");

  // 2. Switched active Dark mode
  const darkHtml = buildCanvasCompositeDocument({
    items: [boundArtboard],
    components: [],
    variableStore: darkStore,
    bounds,
  });
  const darkRootBlock = darkHtml.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? "";
  assert.ok(darkRootBlock.includes("--color-background: #111114;"), "dark snapshot :root emits active dark background");
  assert.ok(darkRootBlock.includes("--color-text: #F4F4F6;"), "dark snapshot :root emits active dark text");
  assert.ok(darkRootBlock.includes("--color-border: #2E2E38;"), "dark snapshot :root emits active dark border");
  assert.ok(darkRootBlock.includes("--color-brand-ink: #D7E1F5;"), "dark snapshot :root emits active dark custom token");
  assert.ok(!darkRootBlock.includes("--color-background: #FAFAF8;"), "dark snapshot :root must not emit light background");
  assert.ok(darkHtml.includes('[data-theme="light"] {'), "dark snapshot emits secondary light mode block");
  assert.ok(darkHtml.includes("var(--color-background, #111114)"), "dark snapshot emits dark fallback in var()");
  assert.ok(darkHtml.includes("var(--color-text, #F4F4F6)"), "dark snapshot emits dark text fallback in var()");
  assert.ok(darkHtml.includes("var(--color-brand-ink, #D7E1F5)"), "dark snapshot emits dark custom token fallback in var()");

  // 3. Defense-in-depth sanitization of hostile variableStore payloads
  const hostileStore = {
    modes: [{ id: "dark", name: "Dark" }],
    activeModeId: "dark",
    variables: [
      {
        id: "color-background",
        name: "Evil BG",
        cssVar: "--color-background",
        type: "color",
        scope: "color",
        values: { dark: "#111114; }</style><script>alert(1)</script>" },
      },
    ],
  } as unknown as DesignVariableStore;
  const hostileHtml = buildCanvasCompositeDocument({
    items: [boundArtboard],
    components: [],
    variableStore: hostileStore,
    bounds,
  });
  assert.equal(/<script\b/i.test(hostileHtml), false, "hostile variableStore must never inject <script> tags");

  console.log("  ✓ buildCanvasCompositeDocument Design Variables & Dark Mode switching");
}

function testSpatialEyesContext() {
  const f = buildFixtureCanvas();
  const stage = computeRenderStageBounds(f.items, { sketchId: f.attachedSketch.id })!;
  const layeredTaste = compileLayeredTaste({ derived: SAMPLE_TASTE });
  const effectiveDesignState: EffectiveAgentDesignState = {
    design: {
      tasteProfile: SAMPLE_TASTE,
      designTokens: defaultDesignTokens(),
      storedDesignTokens: null,
      source: { tasteProfile: "project", designTokens: "default" },
    },
    layeredTaste,
    effectiveTaste: SAMPLE_TASTE,
    effectiveTokens: defaultDesignTokens(),
  };

  const ctx = buildSpatialEyesContext({
    items: f.items,
    bounds: stage.bounds,
    effectiveDesignState,
    includedItems: stage.intersectingItems,
  });

  // includedItems
  const sketchEntry = ctx.includedItems.find((i) => i.id === f.attachedSketch.id);
  assert.ok(sketchEntry, "includedItems must contain attached sketch");
  assert.equal(sketchEntry.strokeCount, 3, "sketch strokeCount must match");
  assert.equal(sketchEntry.targetItemId, f.artboard.id, "sketch targetItemId must match");
  assert.deepEqual(
    sketchEntry.bounds,
    resolveItemWorldRect(f.attachedSketch, f.items),
    "sketch bounds must be resolved world rect",
  );
  assert.ok(
    !ctx.includedItems.some((i) => i.id === f.resolvedComment.id),
    "resolved comment must not appear in spatialContext.includedItems",
  );

  // Default buildSpatialEyesContext filter (without explicit includedItems) also excludes resolved comments
  const defaultCtx = buildSpatialEyesContext({
    items: f.items,
    bounds: stage.bounds,
    effectiveDesignState,
  });
  assert.ok(
    !defaultCtx.includedItems.some((i) => i.id === f.resolvedComment.id),
    "default buildSpatialEyesContext must exclude resolved comments from includedItems",
  );

  // openComments: only unresolved comments
  assert.equal(ctx.openComments.length, 1, "only unresolved open comments should be returned");
  assert.equal(ctx.openComments[0]!.id, f.openComment.id);
  assert.equal(ctx.openComments[0]!.replies?.length, 1);

  // activeReferences: overlapping first, then primary, muted excluded
  assert.equal(ctx.activeReferences.length, 2, "muted reference must be excluded");
  assert.equal(ctx.activeReferences[0]!.id, f.nearbyRef.id, "overlapping reference must sort first");
  assert.equal(ctx.activeReferences[0]!.overlapping, true);
  assert.equal(ctx.activeReferences[0]!.regionCount, 2);
  assert.equal(ctx.activeReferences[1]!.id, f.farPrimaryRef.id, "non-overlapping primary ref follows");
  assert.equal(ctx.activeReferences[1]!.overlapping, false);
  assert.equal(ctx.activeReferences[1]!.weight, "primary");

  // tasteSummary
  assert.ok(ctx.tasteSummary, "tasteSummary should be populated");
  assert.equal(ctx.tasteSummary.hasTasteProfile, true);
  assert.ok(ctx.tasteSummary.palette.includes("#4b57db"), "palette includes accent color");
  assert.equal(ctx.tasteSummary.fonts.heading, "Instrument Serif");
  assert.equal(ctx.tasteSummary.fonts.body, "Geist");
  assert.equal(ctx.tasteSummary.density, "spacious");
  assert.equal(ctx.tasteSummary.colorMode, "light");
  assert.ok(
    ctx.tasteSummary.hardDirectives.length > 0 && ctx.tasteSummary.hardDirectives.length <= 10,
    "hardDirectives populated and capped to 10",
  );

  console.log("  ✓ buildSpatialEyesContext");
}

function testSummaryAndDesignBriefSketches() {
  const f = buildFixtureCanvas();
  const state = createEmptyCanvas();
  state.items = f.items;

  const summary = buildCanvasSummary(state);
  assert.equal(summary.sketchCount, 3, "buildCanvasSummary must report all 3 sketches");
  assert.equal(summary.sketches.length, 3);
  const redlineSummary = summary.sketches.find((s) => s.id === f.attachedSketch.id);
  assert.ok(redlineSummary, "redline sketch must be in buildCanvasSummary.sketches");
  assert.equal(redlineSummary.strokeCount, 3);
  assert.equal(redlineSummary.targetItemId, f.artboard.id);
  assert.equal(redlineSummary.visible, true);
  assert.deepEqual(
    redlineSummary.worldBounds,
    resolveItemWorldRect(f.attachedSketch, f.items),
    "summary worldBounds must be target-resolved world coords",
  );

  const brief = buildAgentDesignBrief({
    tasteProfile: SAMPLE_TASTE,
    designTokens: defaultDesignTokens(),
    references: summary.references,
    existingScreens: summary.artboards,
    sketches: summary.sketches,
    pendingDirections: summary.pendingDirections,
  });
  assert.equal(brief.sketchCount, 3, "buildAgentDesignBrief must report sketchCount");
  assert.equal(brief.sketches.length, 3);
  assert.equal(brief.sketches[0]!.id, summary.sketches[0]!.id);

  // Backwards compatibility when sketches is omitted
  const briefDefault = buildAgentDesignBrief({
    tasteProfile: SAMPLE_TASTE,
    designTokens: defaultDesignTokens(),
  });
  assert.equal(briefDefault.sketchCount, 0);
  assert.deepEqual(briefDefault.sketches, []);

  console.log("  ✓ buildCanvasSummary & buildAgentDesignBrief sketches");
}

async function testMcpGetRenderSpatialForwarding() {
  type ToolRegistration = {
    config: { inputSchema: Record<string, unknown>; description: string };
    handler: (
      args: Record<string, unknown>,
      extra: Record<string, unknown>,
    ) => Promise<{ content: Array<Record<string, unknown>>; isError?: boolean }>;
  };

  const tools = new Map<string, ToolRegistration>();
  const fakeServer = {
    registerTool(
      name: string,
      config: ToolRegistration["config"],
      handler: ToolRegistration["handler"],
    ) {
      tools.set(name, { config, handler });
    },
  } as unknown as McpServer;

  let dispatchedPath = "";
  let dispatchedBody: Record<string, unknown> = {};

  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.test",
    headers: { Authorization: "Bearer test-token" },
    defaultProjectId: "proj_spatial",
    dispatch: async (path, init) => {
      dispatchedPath = path;
      dispatchedBody = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          projectId: "proj_spatial",
          mode: "sketch",
          sketchId: "sketch-redline",
          itemId: "art-hero",
          revision: 9,
          width: 800,
          height: 600,
          mimeType: "image/png",
          imageBase64: "iVBORw0KGgo=",
          truncated: false,
          bounds: { x: 52, y: 52, width: 1296, height: 856 },
          spatialContext: {
            includedItems: [],
            openComments: [],
            activeReferences: [],
            tasteSummary: null,
          },
          canvasUrl: "https://studio-os.test/canvas?project=proj_spatial&item=art-hero",
          fonts: [],
          ms: 42,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  }));

  const getRender = tools.get("get_render");
  assert.ok(getRender, "get_render must be registered");
  assert.ok("sketchId" in getRender.config.inputSchema, "inputSchema must expose sketchId");
  assert.ok("region" in getRender.config.inputSchema, "inputSchema must expose region");
  assert.ok("includeSketches" in getRender.config.inputSchema, "inputSchema must expose includeSketches");
  assert.ok("includeEyesContext" in getRender.config.inputSchema, "inputSchema must expose includeEyesContext");

  const result = await getRender.handler(
    {
      sketchId: "sketch-redline",
      region: { x: 10, y: 20, width: 640, height: 480 },
      includeSketches: true,
      includeEyesContext: true,
    },
    {},
  );

  assert.equal(result.isError, undefined, "get_render spatial dispatch should succeed");
  assert.equal(dispatchedPath, "/api/agent/render");
  assert.equal(dispatchedBody.projectId, "proj_spatial");
  assert.equal(dispatchedBody.sketchId, "sketch-redline");
  assert.deepEqual(dispatchedBody.region, { x: 10, y: 20, width: 640, height: 480 });
  assert.equal(dispatchedBody.includeSketches, true);
  assert.equal(dispatchedBody.includeEyesContext, true);

  assert.equal(result.content.length, 2, "must return native image + text blocks");
  assert.equal(result.content[0]!.type, "image");
  const parsedMeta = JSON.parse(String(result.content[1]!.text)) as Record<string, unknown>;
  assert.equal(parsedMeta.mode, "sketch");
  assert.equal(parsedMeta.sketchId, "sketch-redline");
  assert.ok(parsedMeta.spatialContext, "spatialContext must be preserved in text metadata");

  console.log("  ✓ MCP get_render spatial schema & dispatch forwarding");
}

async function main() {
  console.log("[proof:canvas-snapshot] running...");
  testStageBoundsAndSketchDiscovery();
  testCompositeDocumentSecurityAndRendering();
  testCompositeDocumentDesignVariablesAndDarkMode();
  testSpatialEyesContext();
  testSummaryAndDesignBriefSketches();
  await testMcpGetRenderSpatialForwarding();
  console.log("[proof:canvas-snapshot] ok");
}

main().catch((error) => {
  console.error("[proof:canvas-snapshot] FAILED:", error);
  process.exit(1);
});
