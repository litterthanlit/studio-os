/**
 * Proof: the inspector's taste layer (inspector rebuild, step 4) shows only what the taste
 * profile supports, never invents a source, and never blocks an edit.
 *
 * Part 1 runs the pure module lib/taste/inspector-taste.ts. Part 2 mounts the real
 * DesignNodeInspector with react-dom/client on the in-memory DOM from
 * scripts/lib/fake-inspector-dom.ts, under a CanvasContext whose state comes from the real
 * canvasReducer, and calls the handlers React stores on each DOM node. Checks:
 *
 *   (a) measured profile: palette tokens by role, the "Display" type-scale token, marks on a radius
 *       inside the profile's corner range and on padding/gap multiples of the spacing base, the
 *       scale picks; hints for a radius outside the range (fix to the nearest bound) and for a
 *       section's vertical padding off the base (nearest multiple, other sides kept); a non-section
 *       gets no padding hint;
 *   (b) palette rule: a colour outside an explicit palette (userOverrides.palette) gets a hint with
 *       the nearest palette colour, keeping its alpha; white is exempt; without an explicit palette
 *       an unknown colour gets nothing;
 *   (c) fallback, legacy and unsupported values show nothing: a "fallback" or absent typeScaleSource
 *       gives no type token, a spacing system with no px base no scale, an unknown corner style
 *       no radius rule; no profile → nothing at all;
 *   (d) no fabricated provenance: no output names a reference (the profile records none), and
 *       "measured" appears only for a measured type scale;
 *   (e) mounted with a profile: the tip, the Background token and the Display token (each input's
 *       aria-describedby points at visually hidden text naming the source), dots on gap and padding,
 *       the radius and padding hints with their accessible fix names, and the scale as a labelled
 *       group of buttons with aria-pressed;
 *   (f) "Use 8" writes borderRadius through the real reducer as one undo step (history pushed
 *       first, UNDO restores 12); the padding fix and a scale pick are one step each and keep the
 *       left/right sides; typing an off-taste value still writes it;
 *   (g) on a mobile artboard the fix writes only responsiveOverrides.mobile; on an instance child
 *       it lands in the instance's override map;
 *   (h) without a profile, and for a multi-selection, no taste element renders.
 *
 * Run: npm run proof:inspector-taste
 */
import assert from "node:assert/strict";
import {
  type FakeElement,
  all,
  byAttr,
  document,
  first,
  noopEvent,
  reactProps,
} from "./lib/fake-inspector-dom";

async function main() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { canvasReducer, createInitialReducerState } = await import("../lib/canvas/canvas-reducer");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { CanvasContext } = await import("../lib/canvas/canvas-context");
  const { findDesignNodeById } = await import("../lib/canvas/design-node");
  const { resolveInstance } = await import("../lib/canvas/component-resolver");
  const { inspectorTaste, NO_TASTE } = await import("../lib/taste/inspector-taste");
  const { DesignNodeInspector } = await import("../app/canvas-v1/components/inspector/DesignNodeInspector");
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type DesignNode = import("../lib/canvas/design-node").DesignNode;
  type ComponentMaster = import("../lib/canvas/design-node").ComponentMaster;
  type TasteProfile = import("../types/taste-profile").TasteProfile;

  const results: string[] = [];
  const REFERENCE_NAME = "Premium SaaS Landing";

  const measured: TasteProfile = {
    summary: `Restrained SaaS, like ${REFERENCE_NAME}.`,
    adjectives: ["restrained"],
    archetypeMatch: "premium-saas-product",
    archetypeConfidence: 0.9,
    layoutBias: { density: "balanced", rhythm: "uniform", heroStyle: "contained", sectionFlow: "stacked", gridBehavior: "strict", whitespaceIntent: "structural" },
    typographyTraits: { scale: "expanded", headingTone: "editorial", bodyTone: "neutral", contrast: "high", casePreference: "mixed", recommendedPairings: ["Inter", "Inter"] },
    colorBehavior: {
      mode: "light",
      palette: "neutral-plus-accent",
      accentStrategy: "single-pop",
      saturation: "muted",
      temperature: "neutral",
      suggestedColors: { background: "#FAFAF8", surface: "#FFFFFF", text: "#1A1A1A", accent: "#4B57DB", secondary: "#E5E5E0" },
    },
    imageTreatment: { style: "product", sizing: "contained", treatment: "raw", cornerRadius: "subtle", borders: true, shadow: "none", aspectPreference: "mixed" },
    ctaTone: { style: "understated", shape: "sharp", hierarchy: "balanced" },
    avoid: [],
    confidence: 0.85,
    referenceCount: 3,
    dominantReferenceType: "ui-screenshot",
    warnings: [`Measured from ${REFERENCE_NAME}`],
    spacingSystem: "8px base",
    typeScale: { display: 56, heading: 32, body: 16 },
    typeScaleSource: "measured",
  };
  const fallback: TasteProfile = {
    ...measured,
    typeScaleSource: "fallback",
    spacingSystem: "organic spacing",
    imageTreatment: { ...measured.imageTreatment, cornerRadius: "bevelled" as never },
  };
  const strict: TasteProfile = { ...measured, userOverrides: { palette: ["#111111", "#eeeeee"] } };

  // ── (a) measured profile ──────────────────────────────────────────────────
  {
    const t = inspectorTaste(
      { background: "#fafaf8", borderColor: "rgba(229, 229, 224, 0.5)", borderRadius: 6, padding: { top: 32, right: 24, bottom: 32, left: 20 }, gap: "16 12" },
      "frame",
      measured,
      { isSection: true },
    );
    assert.deepEqual(t.tokens.map((k) => [k.field, k.name]), [["background", "Background"], ["borderColor", "Secondary"]], "palette tokens by role (alpha ignored)");
    assert.deepEqual(t.marks.map((m) => m.field).sort(), ["borderRadius", "gapRow", "paddingBottom", "paddingRight", "paddingTop"].sort(), "marks: radius in 4–8, padding/gap multiples of 8 only");
    assert.equal(t.hints.length, 0, "no hints when every value is on taste");
    assert.deepEqual(t.spacingScale, { base: 8, steps: [8, 16, 24, 32, 48, 64], label: "multiples of 8px" }, "scale from the 8px base");
    assert.match(t.marks.find((m) => m.field === "borderRadius")!.source, /subtle corners \(4–8px\)/, "radius source names the corner range");

    const text = inspectorTaste({ fontSize: 56, foreground: "#1A1A1A" }, "text", measured);
    assert.deepEqual(text.tokens.map((k) => [k.field, k.name]), [["foreground", "Text"], ["fontSize", "Display"]], "Text and Display tokens");
    assert.equal(inspectorTaste({ fontSize: 55 }, "text", measured).tokens.length, 0, "a size off the scale has no token");

    const high = inspectorTaste({ borderRadius: 12 }, "frame", measured);
    assert.equal(high.hints.length, 1, "radius 12 drifts from subtle");
    assert.deepEqual(high.hints[0]!.patch, { borderRadius: 8 }, "fix to the upper bound");
    assert.equal(high.hints[0]!.fixLabel, "Use 8");
    assert.equal(high.hints[0]!.fixAccessibleLabel, "Use 8px, from your taste profile");
    assert.deepEqual(inspectorTaste({ borderRadius: "2 2 2 2" }, "button", measured).hints[0]!.patch, { borderRadius: 4 }, "four equal corners read as one radius; fix to the lower bound");
    assert.equal(inspectorTaste({ borderRadius: "2 2 9 9" }, "frame", measured).hints.length, 0, "per-corner radii get no rule");
    assert.equal(inspectorTaste({ borderRadius: 20 }, "text", measured).hints.length, 0, "no radius rule on text");
    assert.equal(inspectorTaste({}, "frame", measured).hints.length, 0, "an unset radius has not drifted");

    const pad = inspectorTaste({ padding: { top: 30, right: 20, bottom: 52, left: 20 } }, "frame", measured, { isSection: true });
    assert.equal(pad.hints.length, 1, "section padding off the base");
    assert.deepEqual(pad.hints[0]!.patch, { padding: { top: 32, right: 20, bottom: 56, left: 20 } }, "nearest multiples, sides kept");
    assert.equal(pad.hints[0]!.fixLabel, "Use 32 / 56");
    assert.equal(
      inspectorTaste({ padding: { top: 30, right: 20, bottom: 30, left: 20 } }, "frame", measured).hints.length,
      0,
      "a nested frame's padding gets no section hint",
    );
  }
  results.push("(a) measured profile: palette and Display tokens, radius/padding/gap marks, the 8px scale, radius and section padding hints with the nearest on-taste fix");

  // ── (b) palette rule only for an explicit palette ─────────────────────────
  {
    const off = inspectorTaste({ background: "rgba(18, 52, 86, 0.5)", foreground: "#FFFFFF", borderColor: "#EEEEEE" }, "frame", strict);
    assert.deepEqual(off.hints.map((h) => h.field), ["background"], "only the off-palette colour drifts (white exempt)");
    assert.deepEqual(off.hints[0]!.patch, { background: "rgba(17, 17, 17, 0.5)" }, "nearest palette colour, alpha kept");
    assert.equal(off.tokens.find((k) => k.field === "borderColor")?.name, "Palette", "an explicit palette colour is a Palette token");
    assert.equal(inspectorTaste({ background: "#123456" }, "frame", measured).hints.length, 0, "no explicit palette: no colour hint");
  }
  results.push("(b) palette: a hint only against an explicit palette, nearest colour with its alpha; white exempt; suggested colours alone never flag");

  // ── (c) fallback, legacy and no profile ───────────────────────────────────
  {
    const fb = inspectorTaste({ fontSize: 56, borderRadius: 30, padding: { top: 30, right: 30, bottom: 30, left: 30 }, gap: 16 }, "frame", fallback, { isSection: true });
    assert.equal(fb.tokens.length, 0, "fallback type scale: no token");
    assert.equal(fb.hints.length, 0, "no spacing base, unknown corners: no hints");
    assert.equal(fb.marks.length, 0, "no marks");
    assert.equal(fb.spacingScale, null, "no scale");
    const legacy = { ...measured, typeScaleSource: undefined };
    assert.equal(inspectorTaste({ fontSize: 56 }, "text", legacy).tokens.length, 0, "absent typeScaleSource: no token");
    assert.equal(inspectorTaste({ fontSize: 56, borderRadius: 30, background: "#FAFAF8" }, "frame", null), NO_TASTE, "no profile: nothing");
    assert.equal(inspectorTaste({ fontSize: 56 }, "frame", undefined), NO_TASTE, "undefined profile: nothing");
  }
  results.push("(c) fallback or legacy type scale, a base-less spacing system and unknown corners show nothing; no profile shows nothing");

  // ── (d) provenance ────────────────────────────────────────────────────────
  {
    const outputs = [
      inspectorTaste({ background: "#FAFAF8", borderRadius: 30, fontSize: 56, padding: { top: 30, right: 8, bottom: 30, left: 8 }, gap: 8 }, "frame", measured, { isSection: true }),
      inspectorTaste({ background: "#123456", fontSize: 56 }, "text", strict),
      inspectorTaste({ background: "#FAFAF8", fontSize: 56 }, "text", fallback),
    ];
    for (const out of outputs) {
      const text = JSON.stringify(out);
      assert.ok(!text.includes(REFERENCE_NAME), "no output names a reference");
      for (const entry of [...out.marks, ...out.tokens]) {
        assert.match(entry.source, /your taste profile|measured from your references/, `"${entry.source}" names a real source`);
      }
    }
    const measuredSources = [...outputs[0]!.marks, ...outputs[0]!.tokens].filter((e) => /measured/.test(e.source)).map((e) => e.field);
    assert.deepEqual(measuredSources, ["fontSize"], "only the measured type scale says measured");
    assert.ok(!JSON.stringify(outputs[2]).includes("measured"), "a fallback profile never says measured");
  }
  results.push("(d) provenance: no reference names, every source is the profile or the measured references, measured only for a measured type scale");

  // ── Mounted inspector ─────────────────────────────────────────────────────
  const artboard = (id: string, breakpoint: "desktop" | "mobile", children: DesignNode[]): ArtboardItem => ({
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: breakpoint === "mobile" ? 375 : 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site",
    breakpoint,
    name: id,
    pageTree: { id: `${id}-root`, type: "frame", name: "Page", style: { width: "fill" }, children },
  });
  const section = (id: string): DesignNode => ({
    id,
    type: "frame",
    name: "Section",
    style: { background: "#FAFAF8", borderRadius: 12, padding: { top: 30, right: 24, bottom: 30, left: 24 }, gap: 16 },
    children: [{ id: `${id}-hero`, type: "text", name: "Hero", content: { text: "Hello" }, style: { fontSize: 56, foreground: "#1A1A1A" } }],
  });
  const master: ComponentMaster = {
    id: "master-1",
    name: "Card",
    category: "card",
    source: "user",
    tree: {
      id: "master-root",
      type: "frame",
      name: "Card",
      style: {},
      children: [{ id: "master-child", type: "frame", name: "Inner", style: { borderRadius: 12 }, children: [] }],
    },
    version: 1,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
  };
  const initial = {
    ...createEmptyCanvas(),
    viewport: { pan: { x: 0, y: 0 }, zoom: 1 },
    components: [master],
    items: [
      artboard("desk", "desktop", [
        section("sec"),
        { id: "inst", type: "frame", name: "Card instance", style: {}, componentRef: { masterId: "master-1", masterVersion: 1, overrides: {} } },
      ]),
      artboard("mob", "mobile", [section("m-sec")]),
    ],
  };

  let current: CanvasReducerState = createInitialReducerState(initial as never);
  type Target = { itemId: string; nodeIds: string[]; resolve?: (state: CanvasReducerState) => DesignNode };
  let target: Target = { itemId: "desk", nodeIds: ["sec"] };
  let profile: TasteProfile | null = measured;
  let rerender: () => void = () => {};
  let dispatchRef: (action: CanvasAction) => void = () => {};
  let pushes = 0;
  const countingReducer = (state: CanvasReducerState, action: CanvasAction): CanvasReducerState => {
    const next = canvasReducer(state, action) as CanvasReducerState;
    const moves = action.type === "UNDO" || action.type === "REDO" || action.type === "DROP_NOOP_HISTORY";
    if (!moves && next.history.entries.at(-1) !== state.history.entries.at(-1) && next.history.entries.length > 0) pushes += 1;
    return next;
  };

  function Harness() {
    const [state, dispatch] = React.useReducer(countingReducer, current);
    current = state;
    const [, force] = React.useState(0);
    rerender = () => force((n) => n + 1);
    dispatchRef = dispatch;
    const item = state.items.find((i) => i.id === target.itemId) as ArtboardItem;
    const nodes = target.resolve
      ? [target.resolve(state)]
      : target.nodeIds.map((id) => findDesignNodeById(item.pageTree as DesignNode, id)!);
    const value = { state, dispatch, canUndo: false, canRedo: false, agentPresence: null };
    return React.createElement(
      CanvasContext.Provider,
      { value },
      React.createElement(DesignNodeInspector, {
        key: `${target.itemId}/${target.nodeIds.join(",")}`,
        artboard: item,
        nodes,
        documentColors: [],
        tasteProfile: profile,
      }),
    );
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container as unknown as globalThis.HTMLElement);
  await act(async () => root.render(React.createElement(Harness)));

  const show = async (itemId: string, nodeIds: string[], resolve?: Target["resolve"]) => {
    target = { itemId, nodeIds, resolve };
    await act(async () => rerender());
  };
  const nodeOf = (itemId: string, nodeId: string) => {
    const item = current.items.find((i) => i.id === itemId) as ArtboardItem;
    return findDesignNodeById(item.pageTree as DesignNode, nodeId)!;
  };
  const hasProps = (el: FakeElement) => Object.keys(el).some((k) => k.startsWith("__reactProps$"));
  const find = (label: string, tag?: string) =>
    first(container, (el) => (!tag || el.tagName === tag) && hasProps(el) && reactProps(el)["aria-label"] === label);
  const need = (label: string, tag?: string) => {
    const el = find(label, tag);
    assert.ok(el, `"${label}" renders`);
    return el;
  };
  const click = async (label: string) => {
    const el = need(label, "BUTTON");
    await act(async () => (reactProps(el).onClick as (e: unknown) => void)({ ...noopEvent }));
  };
  const typeInto = async (label: string, value: string) => {
    const fire = async (handler: string) => {
      const el = need(label, "INPUT");
      const t = { value, blur() {} };
      await act(async () => (reactProps(el)[handler] as ((e: unknown) => void) | undefined)?.({ ...noopEvent, target: t, currentTarget: t, nativeEvent: {} }));
    };
    await fire("onFocus");
    await fire("onChange");
    await fire("onBlur");
  };
  /** The visually hidden text an input's aria-describedby points at. */
  const description = (label: string, tag = "INPUT") => {
    const id = reactProps(need(label, tag))["aria-describedby"] as string | undefined;
    if (!id) return null;
    const el = first(container, (e) => e.getAttribute("id") === id);
    assert.ok(el, `${label}: aria-describedby ${id} resolves`);
    assert.ok(el.getAttribute("class")?.includes("sr-only"), `${label}: the description is visually hidden text`);
    return el.textContent;
  };
  const tasteElements = () =>
    all(container, (el) => ["data-taste-mark", "data-taste-token", "data-taste-hint", "data-taste-scale", "data-taste-tip"].some((a) => el.hasAttribute(a)));
  const undo = async () => act(async () => dispatchRef({ type: "UNDO" }));

  // ── (e) what renders, with accessible names ───────────────────────────────
  await show("desk", ["sec"]);
  assert.ok(first(container, byAttr("data-taste-tip")), "the tip line renders");
  assert.ok(first(container, byAttr("data-taste-token", "Background")), "Background token beside the fill hex");
  assert.equal(description("Fill colour"), "Background: background colour from your taste profile", "fill hex is described by its token's source");
  assert.equal(description("Column gap"), "From taste: spacing scale, multiples of 8px from your taste profile", "gap dot described");
  assert.ok(description("Right padding"), "Right padding 24 carries a dot");
  assert.equal(description("Top padding"), null, "Top padding 30 carries none");
  assert.equal(description("Corner radius"), null, "an off-taste radius carries no dot");
  const radiusFix = need("Use 8px, from your taste profile", "BUTTON");
  assert.equal(radiusFix.textContent, "Use 8", "radius fix shows Use 8");
  assert.ok(first(container, byAttr("data-taste-hint", "borderRadius"))?.textContent.includes("Profile corners are subtle (4–8px)."), "radius hint says what the profile says");
  assert.equal(need("Use 32px section padding, from your taste profile", "BUTTON").textContent, "Use 32", "padding fix");
  const scale = first(container, byAttr("data-taste-scale"));
  assert.ok(scale, "scale picks render");
  assert.equal(reactProps(scale).role, "group", "scale is a group");
  assert.equal(reactProps(scale)["aria-label"], "Spacing scale, multiples of 8px, from your taste profile", "scale group label");
  const steps = all(scale, (el) => el.tagName === "BUTTON");
  assert.deepEqual(steps.map((b) => reactProps(b)["aria-label"]), [8, 16, 24, 32, 48, 64].map((v) => `Padding ${v}px, top and bottom`), "each pick is a named button");
  assert.ok(steps.every((b) => reactProps(b)["aria-pressed"] === false), "30 matches no pick");
  await show("desk", ["sec-hero"]);
  assert.ok(first(container, byAttr("data-taste-token", "Display")), "Display token beside font size");
  assert.equal(description("Font size"), "Display: type scale display (56px), measured from your references", "font size described");
  assert.ok(first(container, byAttr("data-taste-token", "Text")), "Text token beside the text fill");
  results.push("(e) mounted: tip, Background/Text/Display tokens and dots with aria-describedby to hidden source text, named hint fixes, a labelled group of scale buttons");

  // ── (f) fixes go through the real reducer, one undo step each; edits never blocked ──
  await show("desk", ["sec"]);
  let before = pushes;
  await click("Use 8px, from your taste profile");
  assert.equal(nodeOf("desk", "sec").style.borderRadius, 8, "Use 8 writes borderRadius 8");
  assert.equal(pushes, before + 1, "one history entry");
  assert.ok(!find("Use 8px, from your taste profile", "BUTTON"), "the hint is gone once on taste");
  assert.ok(description("Corner radius")?.includes("subtle corners"), "the radius now carries a dot");
  await undo();
  assert.equal(nodeOf("desk", "sec").style.borderRadius, 12, "one UNDO restores 12");

  before = pushes;
  await click("Use 32px section padding, from your taste profile");
  assert.deepEqual(nodeOf("desk", "sec").style.padding, { top: 32, right: 24, bottom: 32, left: 24 }, "padding fix keeps left/right");
  assert.equal(pushes, before + 1, "padding fix: one history entry");
  await undo();
  assert.deepEqual(nodeOf("desk", "sec").style.padding, { top: 30, right: 24, bottom: 30, left: 24 }, "one UNDO restores the padding");

  before = pushes;
  await click("Padding 48px, top and bottom");
  assert.deepEqual(nodeOf("desk", "sec").style.padding, { top: 48, right: 24, bottom: 48, left: 24 }, "scale pick writes top and bottom");
  assert.equal(pushes, before + 1, "scale pick: one history entry");
  assert.equal(reactProps(need("Padding 48px, top and bottom", "BUTTON"))["aria-pressed"], true, "the pick shows pressed");

  await typeInto("Corner radius", "20");
  assert.equal(nodeOf("desk", "sec").style.borderRadius, 20, "typing an off-taste radius still writes it");
  assert.ok(find("Use 8px, from your taste profile", "BUTTON"), "and the hint only informs");
  await typeInto("Top padding", "13");
  assert.equal(nodeOf("desk", "sec").style.padding?.top, 13, "typing any padding still writes it");
  results.push("(f) Use 8, the padding fix and a scale pick each write through the reducer as one undo step (UNDO restores); off-taste typing is never blocked");

  // ── (g) mobile override and instance child ────────────────────────────────
  await show("mob", ["m-sec"]);
  before = pushes;
  await click("Use 8px, from your taste profile");
  assert.equal(nodeOf("mob", "m-sec").responsiveOverrides?.mobile?.borderRadius, 8, "mobile fix writes the override");
  assert.equal(nodeOf("mob", "m-sec").style.borderRadius, 12, "mobile fix leaves the base");
  assert.equal(pushes, before + 1, "mobile fix: one history entry");
  await click("Use 32px section padding, from your taste profile");
  assert.deepEqual(nodeOf("mob", "m-sec").responsiveOverrides?.mobile?.padding, { top: 32, right: 24, bottom: 32, left: 24 }, "mobile padding fix in the override");
  assert.deepEqual(nodeOf("mob", "m-sec").style.padding, { top: 30, right: 24, bottom: 30, left: 24 }, "base padding untouched");

  const instanceChild = (state: CanvasReducerState): DesignNode => {
    const item = state.items.find((i) => i.id === "desk") as ArtboardItem;
    const inst = findDesignNodeById(item.pageTree as DesignNode, "inst")!;
    return findDesignNodeById(resolveInstance(inst, state.components[0]), "inst::master-child")!;
  };
  await show("desk", ["inst::master-child"], instanceChild);
  before = pushes;
  await click("Use 8px, from your taste profile");
  const overrides = nodeOf("desk", "inst").componentRef?.overrides["master-child"]?.style as Record<string, unknown> | undefined;
  assert.equal(overrides?.borderRadius, 8, "instance child fix lands in the override map");
  assert.equal(current.components[0]!.tree.children![0]!.style.borderRadius, 12, "the master keeps 12");
  assert.equal(pushes, before + 1, "instance fix: one history entry");
  results.push("(g) on mobile the fix writes only responsiveOverrides.mobile; on an instance child only its override map; one step each");

  // ── (h) nothing without a profile, nothing for a multi-selection ──────────
  profile = null;
  await show("desk", ["sec"]);
  assert.equal(tasteElements().length, 0, "no profile: no taste element");
  assert.equal(description("Fill colour"), null, "no profile: no description");
  profile = measured;
  await show("desk", ["sec", "sec-hero"]);
  assert.equal(tasteElements().length, 0, "multi-select: no taste element");
  profile = fallback;
  await show("desk", ["sec-hero"]);
  assert.ok(!first(container, byAttr("data-taste-token", "Display")), "fallback profile: no Display token");
  results.push("(h) no profile and multi-select render no taste element; a fallback profile shows no type token");

  await act(async () => root.unmount());
  for (const line of results) console.log(`  ok ${line}`);
  console.log(`\ninspector-taste proof: ${results.length}/${results.length} passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
