/**
 * Proof: the inspector's taste layer (inspector rebuild, step 4) shows only what the taste
 * profile supports, hints palette and radius only where the generator's taste gate would flag the
 * element too, never invents a source, and never blocks an edit or shifts the panel.
 *
 * Part 1 runs the pure module lib/taste/inspector-taste.ts. Part 2 mounts the real
 * DesignNodeInspector with react-dom/client on the in-memory DOM from
 * scripts/lib/fake-inspector-dom.ts, under a CanvasContext whose state comes from the real
 * canvasReducer, and calls the handlers React stores on each DOM node. Checks:
 *
 *   (a) measured profile: palette tokens by role, the "Display" token, dots on padding/gap
 *       multiples of the spacing base, the scale; a section's vertical padding off the base gets
 *       the nearest multiples (other sides kept); a nested frame gets no section hint;
 *   (a2) radius uses the gate's range (tasteTargets → deriveDesignKnobs → targetRadiusForKnob):
 *       sharp → 0–8 (sharp buttons at 0/2px: no hint; 12 → "Use 8"); a learned knobs radius 0
 *       correction turns a pill range into 0–8 (0 is on taste); `imageTreatment.cornerRadius` pill
 *       does not drive it (a 16px card under a 6–24 gate range: no hint); 999 is never offered;
 *       only elements the gate measures (an opaque background colour without a gradient, a border
 *       with a width above 0, or an image; not a section; not fill width; ≥ 24px; < 90% of the
 *       page); a radius of half the shorter side or more reads as 999, as the gate reads it;
 *   (b) palette: a non-empty userOverrides.palette is the whole palette (a suggested colour gets a
 *       hint and no token); hints only for plain hex (the gate reads only hex) outside the gate's
 *       exceptions (light neutrals on minor roles, white/black text), outside status UI; the
 *       explicit palette is parsed with the gate's extractHexList; translucent colours get no
 *       token; without an explicit palette nothing is flagged; differential: every colour the
 *       inspector hints is in computeDesignNodeTasteMetrics(..., resolveEffectivePalette(...))
 *       .offPaletteColors for that node;
 *   (c) fallback, legacy and unsupported values show nothing; no profile → nothing;
 *   (d) no fabricated provenance;
 *   (e) mounted: the tip, tokens and dots (aria-describedby → visually hidden source text), the
 *       hints (role="status", named fixes) and the scale as a labelled group of buttons;
 *   (f) fixes and picks write through the real reducer as one undo step; typing an off-taste value
 *       still writes it;
 *   (g) on mobile the fix writes only responsiveOverrides.mobile; on an instance child only its
 *       override map;
 *   (h) no profile and a multi-selection render nothing; a fallback profile shows no type token;
 *   (i) no layout jumps: the tip stays mounted across a padding nudge that removes the last mark;
 *       the font size field keeps one grid template and its token slot (px or the token) while
 *       the size moves on and off a scale step;
 *   (j) scale picks: top and bottom on a section with split padding (labelled), all four sides on
 *       any other node; a child of a canvas-level frame is never a section;
 *   (k) mounted under a strict palette: a "Status: error" node and its descendant get no colour
 *       hint; the same colour outside status UI does;
 *   (l) radius differential (Chromium; skipped with STUDIO_OS_DISABLE_SCREENSHOT=true, like
 *       proof:taste-check Part B): for cards across sharp, pill and 6–24 profiles, the inspector
 *       hints a radius exactly when checkTaste on the rendered artboard reports a radius issue for
 *       that node.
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
  const { tasteTargets } = await import("../lib/taste-check/targets");
  const { checkTaste } = await import("../lib/taste-check/check-taste");
  const { collectStatusNodeIds, computeDesignNodeTasteMetrics, resolveEffectivePalette } = await import("../lib/canvas/design-node-taste-validator");
  const { canvasItemToDesignNode } = await import("../lib/canvas/canvas-item-conversion");
  const { DesignNodeInspector } = await import("../app/canvas-v1/components/inspector/DesignNodeInspector");
  type CanvasAction = import("../lib/canvas/canvas-reducer").CanvasAction;
  type CanvasReducerState = import("../lib/canvas/canvas-reducer").CanvasReducerState;
  type ArtboardItem = import("../lib/canvas/unified-canvas-state").ArtboardItem;
  type DesignNode = import("../lib/canvas/design-node").DesignNode;
  type ComponentMaster = import("../lib/canvas/design-node").ComponentMaster;
  type TasteProfile = import("../types/taste-profile").TasteProfile;
  type DesignNodeStyleT = import("../lib/canvas/design-node").DesignNodeStyle;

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

  // A profile whose gate range is wider (a learned knobs correction to 0.5 → 6–24px).
  const withKnobs = (base: TasteProfile, radius: number): TasteProfile => ({
    ...base,
    userOverrides: { ...base.userOverrides, knobs: { components: { radius } } },
  });
  const ctaShape = (shape: TasteProfile["ctaTone"]["shape"]): TasteProfile => ({ ...measured, ctaTone: { ...measured.ctaTone, shape } });
  const card = (borderRadius: DesignNodeStyleT["borderRadius"], extra: Partial<DesignNodeStyleT> = {}): DesignNodeStyleT => ({
    background: "#FFFFFF",
    borderRadius,
    ...extra,
  });

  // ── (a) measured profile ──────────────────────────────────────────────────
  {
    const t = inspectorTaste(
      { background: "#fafaf8", borderColor: "rgba(229, 229, 224, 0.5)", padding: { top: 32, right: 24, bottom: 32, left: 20 }, gap: "16 12" },
      "frame",
      measured,
      { isSection: true },
    );
    assert.deepEqual(t.tokens.map((k) => [k.field, k.name]), [["background", "Background"]], "palette tokens by role; a translucent border gets none");
    assert.equal(inspectorTaste({ borderColor: "#E5E5E0" }, "frame", measured).tokens[0]?.name, "Secondary", "the same colour opaque is named");
    assert.deepEqual(t.marks.map((m) => m.field).sort(), ["gapRow", "paddingBottom", "paddingRight", "paddingTop"].sort(), "dots on padding/gap multiples of 8 only");
    assert.equal(t.marks.find((m) => m.field === "paddingTop")!.source, "on your 8px spacing scale", "spacing dot says the scale, not a provenance");
    assert.equal(t.hints.length, 0, "no hints when every value is on taste");
    assert.deepEqual(t.spacingScale, { base: 8, steps: [8, 16, 24, 32, 48, 64], label: "multiples of 8px" }, "scale from the 8px base");

    const text = inspectorTaste({ fontSize: 56, foreground: "#1A1A1A" }, "text", measured);
    assert.deepEqual(text.tokens.map((k) => [k.field, k.name]), [["foreground", "Text"], ["fontSize", "Display"]], "Text and Display tokens");
    assert.equal(text.typeScale, true, "a measured type scale keeps the token slot");
    assert.equal(inspectorTaste({ fontSize: 55 }, "text", measured).tokens.length, 0, "a size off the scale has no token");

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
  results.push("(a) measured profile: palette and Display tokens, spacing dots, the 8px scale, section padding hints with the nearest multiples");

  // ── (a2) radius from the gate's range ─────────────────────────────────────
  {
    const gate = (p: TasteProfile) => tasteTargets(p).targets.radius;
    assert.deepEqual(gate(measured), { min: 0, max: 8 }, "sharp CTA → the gate's 0–8px");
    const high = inspectorTaste(card(12), "frame", measured);
    assert.equal(high.hints.length, 1, "a 12px card drifts from 0–8px");
    assert.deepEqual(high.hints[0]!.patch, { borderRadius: 8 }, "fix to the gate's upper bound");
    assert.equal(high.hints[0]!.fixLabel, "Use 8");
    assert.equal(high.hints[0]!.fixAccessibleLabel, "Use 8px, from your taste profile");
    assert.equal(high.hints[0]!.message, "Profile corners are 0–8px.", "the hint states the gate's range");
    assert.match(inspectorTaste(card(6), "frame", measured).marks.find((m) => m.field === "borderRadius")!.source, /within your taste profile's range \(0–8px\)/, "in range: a dot");

    for (const r of [0, 2, "2 2 2 2"] as const) {
      assert.equal(inspectorTaste(card(r), "button", measured).hints.length, 0, `sharp buttons at ${r}: no hint`);
    }

    const pill = ctaShape("pill");
    assert.deepEqual(gate(pill), { min: 18, max: 999 }, "pill CTA → 18px or more");
    assert.deepEqual(inspectorTaste(card(0), "frame", pill).hints[0]?.patch, { borderRadius: 18 }, "without a correction, 0 under a pill range → Use 18");
    const corrected = withKnobs(pill, 0);
    assert.deepEqual(gate(corrected), { min: 0, max: 8 }, "a learned knobs radius 0 correction → 0–8px");
    assert.equal(inspectorTaste(card(0), "frame", corrected).hints.length, 0, "the learned correction suppresses the hint at 0");
    assert.equal(inspectorTaste(card(1200), "frame", pill).hints.length, 0, "999 is never offered as a fix");

    const pillImages: TasteProfile = withKnobs({ ...measured, imageTreatment: { ...measured.imageTreatment, cornerRadius: "pill" } }, 0.5);
    assert.deepEqual(gate(pillImages), { min: 6, max: 24 }, "this profile's gate range is 6–24px");
    assert.equal(inspectorTaste(card(16), "frame", pillImages).hints.length, 0, "a pill image treatment does not hint a 16px card (the gate reads ctaTone and knobs)");
    assert.equal(inspectorTaste(card(16), "image", pillImages).hints.length, 0, "nor a 16px image");
    const shortCard = { width: 160, height: 40 };
    for (const r of ["12%", "12% 12% 12% 12%"] as const) {
      assert.ok(inspectorTaste(card(r, shortCard), "frame", measured).marks.some((m) => m.field === "borderRadius"), `${r} reads as 4.8px, which is within 0–8px`);
    }
    assert.equal(inspectorTaste(card("49.98%", shortCard), "frame", pillImages).hints.length, 1, "a percentage radius within the gate's pill tolerance reads as a pill");
    assert.equal(inspectorTaste(card("49.9%", shortCard), "frame", pillImages).hints.length, 0, "a percentage outside the pill tolerance remains in the numeric range");
    assert.equal(inspectorTaste(card("75%", { width: "hug", height: 40 }), "frame", measured).hints.length, 0, "percentage without both dimensions is unknown");
    assert.equal(inspectorTaste(card("12% 12 12 12", shortCard), "frame", measured).hints.length, 0, "equal numbers with mixed units are not uniform corners");

    // Only the elements the gate measures.
    assert.equal(inspectorTaste({ borderRadius: 12 }, "frame", measured).hints.length, 0, "no fill, border or image: not measured");
    assert.equal(inspectorTaste({ borderRadius: 12 }, "image", measured).hints.length, 1, "an image is measured");
    assert.equal(inspectorTaste({ borderRadius: 12, borderColor: "#E5E5E0", borderWidth: 1 }, "frame", measured).hints.length, 1, "a bordered frame is measured");
    assert.equal(inspectorTaste({ borderRadius: 12, borderColor: "#E5E5E0", borderWidth: 0 }, "frame", measured).hints.length, 0, "a zero-width border is no border");
    assert.equal(inspectorTaste({ borderRadius: 12, borderColor: "#E5E5E0" }, "frame", measured).hints.length, 0, "a border colour with no width draws no border");
    const gradient = { type: "linear" as const, angle: 90, stops: [{ color: "#000000", position: 0 }, { color: "#FFFFFF", position: 100 }] };
    assert.equal(inspectorTaste({ borderRadius: 12, background: "#FFFFFF", gradient }, "frame", measured).hints.length, 0, "a gradient clears the background colour: not measured");
    assert.equal(inspectorTaste({ borderRadius: 12, coverImage: "https://example.com/a.png" }, "frame", measured).hints.length, 0, "a cover image is a child <img>, not a fill");
    assert.equal(inspectorTaste(card(12, { width: "fill" }), "frame", measured).hints.length, 0, "a fill-width card (page-wide in a section) is not measured");
    assert.equal(inspectorTaste(card(12, { width: "hug" }), "frame", measured).hints.length, 1, "hug passes through");
    assert.equal(inspectorTaste(card(14, { width: 120, height: 28 }), "button", pill).hints.length, 0, "pill: a 28px-tall button at 14 reads as 999, on taste");
    const wide = inspectorTaste(card(24, shortCard), "button", pillImages);
    assert.deepEqual(wide.hints[0]?.patch, { borderRadius: 19 }, "6–24: the fix stays below the pill threshold on a 40px-tall button");
    assert.ok(inspectorTaste({ ...card(24, shortCard), ...wide.hints[0]?.patch }, "button", pillImages).marks.some((m) => m.field === "borderRadius"), "the fix reads within the range");
    assert.equal(inspectorTaste(card(12), "frame", measured, { isSection: true }).hints.length, 0, "sections are not measured");
    assert.equal(inspectorTaste(card(12, { width: 20 }), "frame", measured).hints.length, 0, "under 24px: not measured");
    assert.equal(inspectorTaste(card(12, { width: 1400 }), "frame", measured, { pageWidth: 1440 }).hints.length, 0, "90% of the page or wider: not measured");
    assert.equal(inspectorTaste(card("2 2 9 9"), "frame", measured).hints.length, 0, "per-corner radii get no rule");
    assert.equal(inspectorTaste(card(undefined), "frame", measured).hints.length, 0, "an unset radius has not drifted");
  }
  results.push("(a2) radius: the gate's range (sharp 0–8, pill 18+, a learned 0 correction), sharp buttons at 0/2px and pill image treatment unhinted, no 999 fix, only gate-measured elements (no width-less border, gradient, cover image or fill width), half the shorter side reads as 999");

  // ── (b) palette ───────────────────────────────────────────────────────────
  {
    const off = inspectorTaste({ background: "#FAFAF8", foreground: "#FFFFFF", borderColor: "#EEEEEE" }, "frame", strict);
    assert.deepEqual(off.hints.map((h) => h.field), ["background"], "a suggested colour under a strict palette drifts");
    assert.equal(off.tokens.find((k) => k.field === "background"), undefined, "and gets no token");
    assert.deepEqual(off.hints[0]!.patch, { background: "#EEEEEE" }, "nearest colour of the explicit palette");
    assert.equal(off.tokens.find((k) => k.field === "borderColor")?.name, "Palette", "an explicit palette colour is a Palette token");
    assert.ok(!off.tokens.some((k) => k.name !== "Palette"), "no role tokens under a strict palette");
    assert.deepEqual(inspectorTaste({ background: "#123456" }, "frame", strict).hints[0]!.patch, { background: "#111111" }, "nearest palette colour");
    assert.equal(inspectorTaste({ background: "rgba(18, 52, 86, 0.5)" }, "frame", strict).hints.length, 0, "the gate reads only hex: no hint on rgba");
    assert.equal(inspectorTaste({ foreground: "#F5F5F5", borderColor: "#E5E5E5" }, "frame", strict).hints.length, 0, "light neutrals on minor roles are gate exceptions");
    assert.equal(inspectorTaste({ background: "#F5F5F5" }, "frame", strict).hints.length, 1, "on a frame's fill (a major role) they are not");
    assert.equal(inspectorTaste({ foreground: "#000000" }, "text", strict).hints.length, 0, "black text is a gate exception");
    assert.equal(inspectorTaste({ background: "#123456" }, "frame", measured).hints.length, 0, "no explicit palette: no colour hint");
    assert.equal(inspectorTaste({ background: "#DC2626" }, "frame", strict, { isStatus: true }).hints.length, 0, "status UI keeps its colours");
    assert.equal(inspectorTaste({ background: "#123456" }, "frame", strict).hints.length, 1, "outside status UI the same rule applies");
    const notHex: TasteProfile = { ...measured, userOverrides: { palette: ["ink", "paper"] } };
    assert.equal(inspectorTaste({ background: "#123456" }, "frame", notHex).hints.length, 0, "a palette with no hex is not strict (the gate's extractHexList)");
    assert.equal(inspectorTaste({ background: "#FAFAF8" }, "frame", notHex).tokens[0]?.name, "Background", "and the roles still name colours");
    const rgbPalette: TasteProfile = { ...measured, userOverrides: { palette: ["rgb(17, 17, 17)"] } };
    assert.equal(inspectorTaste({ background: "#123456" }, "frame", rgbPalette).hints.length, 0, "an rgb() entry is not in the gate's hex list: not strict");
    const shortAlphaOnly = { ...measured, userOverrides: { palette: ["#abcd"] } };
    const noCandidates = inspectorTaste({ background: "#FAFAF8" }, "frame", shortAlphaOnly);
    assert.equal(noCandidates.hints.length, 0, "a stored four-digit hex leaves no fix candidate and never throws");
    assert.equal(noCandidates.tokens.length, 0, "an explicit palette with no opaque entries does not fall back to suggested roles");
    const alphaOnly = { ...strict, userOverrides: { palette: ["#abcd", "#11223344"] } };
    assert.equal(inspectorTaste({ background: "#123456" }, "frame", alphaOnly).hints.length, 0, "an alpha-only palette neither throws nor offers an opaque replacement");
    assert.equal(inspectorTaste({ background: "#112233" }, "frame", alphaOnly).tokens.length, 0, "an alpha-bearing entry does not name the opaque colour");
    const shortHex = { ...strict, userOverrides: { palette: ["#abcd", "#11223344", "#abc"] } };
    const replacement = inspectorTaste({ background: "#112233" }, "frame", shortHex).hints[0]?.patch;
    assert.deepEqual(replacement, { background: "#AABBCC" }, "fix uses the supported shorthand palette entry");
    const fixed: DesignNode = { id: "fixed", type: "frame", name: "Fixed", style: { ...replacement } };
    const shortTargets = tasteTargets(shortHex);
    const shortPalette = resolveEffectivePalette(shortTargets.directives, shortTargets.knobs, shortHex);
    assert.deepEqual(computeDesignNodeTasteMetrics(fixed, shortPalette).offPaletteColors, [], "the gate accepts the expanded shorthand fix");
    assert.equal(inspectorTaste({ background: "#123456 " }, "frame", strict).hints.length, 0, "the gate does not trim: a padded hex is not read");

    // Differential: every colour the inspector hints, the gate counts as off-palette on that node.
    const { directives, knobs } = tasteTargets(strict);
    const gatePalette = resolveEffectivePalette(directives, knobs, strict);
    const styles: Array<[DesignNode["type"], DesignNodeStyleT, string]> = [
      ["frame", { background: "#123456", foreground: "#FFFFFF", borderColor: "#E5E5E5", borderWidth: 1 }, "Card"],
      ["frame", { background: "#F5F5F5", foreground: "#F5F5F5" }, "Panel"],
      ["button", { background: "#3355FF", foreground: "#000000" }, "CTA"],
      ["text", { foreground: "#444444", background: "#EEEEEE" }, "Body"],
      ["frame", { background: "#DC2626", borderColor: "#AA0000", borderWidth: 1 }, "Status: error"],
      ["frame", { background: "rgba(18, 52, 86, 0.5)", borderColor: "#FAFAF8", borderWidth: 2 }, "Glass"],
    ];
    let hinted = 0;
    for (const [type, style, name] of styles) {
      const node = { id: "n", type, name, style, ...(type === "text" ? { content: { text: "x" } } : { children: [] }) } as DesignNode;
      const tree: DesignNode = { id: "root", type: "frame", name: "Page", style: {}, children: [node] };
      const off = new Set(computeDesignNodeTasteMetrics(tree, gatePalette).offPaletteColors.map((c) => c.toLowerCase()));
      const isStatus = collectStatusNodeIds(tree).has("n");
      for (const hint of inspectorTaste(style, type, strict, { isStatus }).hints) {
        hinted += 1;
        const color = String(style[hint.field as "background"]).toLowerCase();
        assert.ok(off.has(color), `${name}: the inspector hints ${color} (${hint.field}); the gate's offPaletteColors has it too`);
      }
    }
    assert.ok(hinted >= 4, `the differential exercised real hints (${hinted})`);
  }
  results.push("(b) palette: an explicit palette (the gate's extractHexList) is the whole palette; raw hex only; the gate's exceptions; status UI exempt; every hinted colour is in the gate's offPaletteColors");

  // ── (c) fallback, legacy and no profile ───────────────────────────────────
  {
    const fb = inspectorTaste({ fontSize: 56, padding: { top: 30, right: 30, bottom: 30, left: 30 }, gap: 16 }, "frame", fallback, { isSection: true });
    assert.equal(fb.tokens.length, 0, "fallback type scale: no token");
    assert.equal(fb.typeScale, false, "no token slot");
    assert.equal(fb.hints.length, 0, "no spacing base: no hints");
    assert.equal(fb.marks.length, 0, "no marks");
    assert.equal(fb.spacingScale, null, "no scale");
    const legacy = { ...measured, typeScaleSource: undefined };
    assert.equal(inspectorTaste({ fontSize: 56 }, "text", legacy).tokens.length, 0, "absent typeScaleSource: no token");
    assert.equal(inspectorTaste({ fontSize: 56, borderRadius: 30, background: "#FAFAF8" }, "frame", null), NO_TASTE, "no profile: nothing");
    assert.equal(inspectorTaste({ fontSize: 56 }, "frame", undefined), NO_TASTE, "undefined profile: nothing");
  }
  results.push("(c) fallback or legacy type scale and a base-less spacing system show nothing; no profile shows nothing");

  // ── (d) provenance ────────────────────────────────────────────────────────
  {
    const outputs = [
      inspectorTaste({ background: "#FAFAF8", borderRadius: 6, fontSize: 56, padding: { top: 30, right: 8, bottom: 30, left: 8 }, gap: 8 }, "frame", measured, { isSection: false }),
      inspectorTaste({ background: "#123456", fontSize: 56 }, "text", strict),
      inspectorTaste({ background: "#FAFAF8", fontSize: 56 }, "text", fallback),
    ];
    for (const out of outputs) {
      const text = JSON.stringify(out);
      assert.ok(!text.includes(REFERENCE_NAME), "no output names a reference");
      for (const entry of [...out.marks, ...out.tokens]) {
        assert.match(entry.source, /your taste profile|measured from your references|^on your \d+px spacing scale$/, `"${entry.source}" names a real source`);
      }
    }
    const measuredSources = [...outputs[0]!.marks, ...outputs[0]!.tokens].filter((e) => /measured/.test(e.source)).map((e) => e.field);
    assert.deepEqual(measuredSources, ["fontSize"], "only the measured type scale says measured");
    assert.ok(!JSON.stringify(outputs[2]).includes("measured"), "a fallback profile never says measured");
  }
  results.push("(d) provenance: no reference names, every source is the profile, the measured references or the spacing scale; measured only for a measured type scale");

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
    style: { background: "#FAFAF8", padding: { top: 30, right: 24, bottom: 30, left: 24 }, gap: 16 },
    children: [
      { id: `${id}-hero`, type: "text", name: "Hero", content: { text: "Hello" }, style: { fontSize: 56, foreground: "#1A1A1A" } },
      { id: `${id}-card`, type: "frame", name: "Card", style: { background: "#FFFFFF", borderRadius: 12, padding: { top: 8, right: 16, bottom: 8, left: 16 } }, children: [] },
      { id: `${id}-nudge`, type: "frame", name: "Nudge", style: { padding: { top: 8, right: 8, bottom: 8, left: 8 } }, children: [] },
      { id: `${id}-wide`, type: "frame", name: "Wide card", style: { width: 360, height: 80, background: "#FFFFFF", borderRadius: 12 }, children: [] },
    ],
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
      children: [{ id: "master-child", type: "frame", name: "Inner", style: { background: "#FFFFFF", borderRadius: 12 }, children: [] }],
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
        {
          id: "status",
          type: "frame",
          name: "Status: error",
          style: { background: "#DC2626" },
          children: [{ id: "status-msg", type: "text", name: "Message", content: { text: "Failed" }, style: { foreground: "#DC2626" } }],
        },
        { id: "plain-red", type: "frame", name: "Red", style: { background: "#DC2626" }, children: [] },
      ]),
      artboard("mob", "mobile", [section("m-sec")]),
      {
        id: "cf",
        kind: "frame",
        name: "Canvas frame",
        x: 4000,
        y: 0,
        width: 320,
        height: 200,
        zIndex: 5,
        locked: false,
        style: { background: "#FAFAF8" },
        children: [{ id: "cf-child", type: "frame", name: "Child", style: { padding: { top: 30, right: 20, bottom: 30, left: 20 } }, children: [] }],
      },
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
    const found = state.items.find((i) => i.id === target.itemId)!;
    // Canvas-level frame items: a synthetic artboard around the item's node, as InspectorPanelV3 builds.
    const item: ArtboardItem =
      found.kind === "frame" || found.kind === "text"
        ? ({ ...found, kind: "artboard", siteId: found.id, breakpoint: "desktop", pageTree: canvasItemToDesignNode(found as never) } as unknown as ArtboardItem)
        : (found as ArtboardItem);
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
  assert.equal(first(container, byAttr("data-taste-tip")), null, "permanent instructional tip banner is subtracted");
  assert.ok(first(container, byAttr("data-taste-token", "Background")), "Background token beside the fill hex");
  assert.equal(description("Fill colour"), "Background: background colour from your taste profile", "fill hex is described by its token's source");
  assert.equal(description("Column gap"), "On your 8px spacing scale", "gap dot described");
  assert.ok(description("Right padding"), "Right padding 24 carries a dot");
  assert.equal(description("Top padding"), null, "Top padding 30 carries none");
  const padHint = first(container, byAttr("data-taste-hint", "paddingTop"));
  assert.equal(reactProps(padHint!).role, "status", "the hint is a status line");
  assert.equal(need("Use 32px section padding, from your taste profile", "BUTTON").textContent, "Use 32", "padding fix");
  assert.ok(find("Use 8px, from your taste profile", "BUTTON") === null, "a section's radius is not the gate's business");
  const scale = first(container, byAttr("data-taste-scale"));
  assert.ok(scale, "scale picks render");
  assert.equal(reactProps(scale).role, "group", "scale is a group");
  assert.equal(reactProps(scale)["aria-label"], "Spacing scale, multiples of 8px, from your taste profile", "scale group label");
  const steps = all(scale, (el) => el.tagName === "BUTTON");
  assert.deepEqual(steps.map((b) => reactProps(b)["aria-label"]), [8, 16, 24, 32, 48, 64].map((v) => `Padding ${v}px, top and bottom`), "each pick is a named button");
  assert.ok(steps.every((b) => reactProps(b)["aria-pressed"] === false), "30 matches no pick");

  await show("desk", ["sec-card"]);
  assert.equal(description("Corner radius"), null, "an off-taste radius carries no dot");
  const radiusFix = need("Use 8px, from your taste profile", "BUTTON");
  assert.equal(radiusFix.textContent, "Use 8", "radius fix shows Use 8");
  assert.ok(first(container, byAttr("data-taste-hint", "borderRadius"))?.textContent.includes("Profile corners are 0–8px."), "radius hint states the gate's range");

  await show("desk", ["sec-hero"]);
  assert.ok(first(container, byAttr("data-taste-token", "Display")), "Display token beside font size");
  assert.equal(description("Font size"), "Display: type scale display (56px), measured from your references", "font size described");
  assert.ok(first(container, byAttr("data-taste-token", "Text")), "Text token beside the text fill");
  results.push("(e) mounted: no permanent tip banner, tokens and dots with aria-describedby to hidden source text, status hints with named fixes, a labelled group of scale buttons");

  // ── (f) fixes go through the real reducer, one undo step each; edits never blocked ──
  await show("desk", ["sec-card"]);
  let before = pushes;
  await click("Use 8px, from your taste profile");
  assert.equal(nodeOf("desk", "sec-card").style.borderRadius, 8, "Use 8 writes borderRadius 8");
  assert.equal(pushes, before + 1, "one history entry");
  assert.ok(!find("Use 8px, from your taste profile", "BUTTON"), "the hint is gone once on taste");
  assert.ok(description("Corner radius")?.includes("within your taste profile's range"), "the radius now carries a dot");
  await undo();
  assert.equal(nodeOf("desk", "sec-card").style.borderRadius, 12, "one UNDO restores 12");
  await typeInto("Corner radius", "20");
  assert.equal(nodeOf("desk", "sec-card").style.borderRadius, 20, "typing an off-taste radius still writes it");
  assert.ok(find("Use 8px, from your taste profile", "BUTTON"), "and the hint only informs");

  await show("desk", ["sec"]);
  before = pushes;
  await click("Use 32px section padding, from your taste profile");
  assert.deepEqual(nodeOf("desk", "sec").style.padding, { top: 32, right: 24, bottom: 32, left: 24 }, "padding fix keeps left/right");
  assert.equal(pushes, before + 1, "padding fix: one history entry");
  await undo();
  assert.deepEqual(nodeOf("desk", "sec").style.padding, { top: 30, right: 24, bottom: 30, left: 24 }, "one UNDO restores the padding");
  await typeInto("Top padding", "13");
  assert.equal(nodeOf("desk", "sec").style.padding?.top, 13, "typing any padding still writes it");
  results.push("(f) Use 8 and the padding fix write through the reducer as one undo step (UNDO restores); off-taste typing is never blocked");

  // ── (g) mobile override and instance child ────────────────────────────────
  await show("mob", ["m-sec-card"]);
  before = pushes;
  await click("Use 8px, from your taste profile");
  assert.equal(nodeOf("mob", "m-sec-card").responsiveOverrides?.mobile?.borderRadius, 8, "mobile fix writes the override");
  assert.equal(nodeOf("mob", "m-sec-card").style.borderRadius, 12, "mobile fix leaves the base");
  assert.equal(pushes, before + 1, "mobile fix: one history entry");
  await show("mob", ["m-sec"]);
  await click("Use 32px section padding, from your taste profile");
  assert.deepEqual(nodeOf("mob", "m-sec").responsiveOverrides?.mobile?.padding, { top: 32, right: 24, bottom: 32, left: 24 }, "mobile padding fix in the override");
  assert.deepEqual(nodeOf("mob", "m-sec").style.padding, { top: 30, right: 24, bottom: 30, left: 24 }, "base padding untouched");

  await show("desk", ["sec-wide"]);
  assert.ok(find("Use 8px, from your taste profile", "BUTTON"), "a 360px card is in radius scope at the desktop breakpoint");
  await act(async () => dispatchRef({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" }));
  assert.ok(!find("Use 8px, from your taste profile", "BUTTON"), "the same artboard in mobile mode excludes the card as page-wide");
  await act(async () => dispatchRef({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "desktop" }));
  assert.ok(find("Use 8px, from your taste profile", "BUTTON"), "returning to desktop restores the radius hint");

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
  results.push("(g) mobile and instance fixes write their overrides in one step; the active viewport sets radius scope");

  // ── (i) no layout jumps ───────────────────────────────────────────────────
  await show("desk", ["sec-nudge"]);
  assert.equal(first(container, byAttr("data-taste-tip")), null, "no tip banner on a node with dots");
  const padField = () => first(container, byAttr("data-inspector-field", "Padding, all sides"))!;
  const padShape = () => ({
    row: (padField().parentNode as FakeElement).getAttribute("class"),
    input: need("Padding, all sides", "INPUT").getAttribute("class"),
  });
  const padOnScale = padShape();
  assert.ok(description("Padding, all sides"), "padding 8 carries a dot");
  await typeInto("Padding, all sides", "9");
  assert.equal(nodeOf("desk", "sec-nudge").style.padding?.top, 9, "the nudge wrote 9");
  assert.equal(all(container, (el) => el.hasAttribute("data-taste-mark") || el.hasAttribute("data-taste-token")).length, 0, "no dot or token is left");
  assert.deepEqual(padShape(), padOnScale, "removing the last dot leaves row and input classes unchanged");
  await typeInto("Padding, all sides", "8");
  assert.deepEqual(padShape(), padOnScale, "restoring the dot leaves row and input classes unchanged");

  await show("desk", ["sec-hero"]);
  const sizeField = () => first(container, byAttr("data-inspector-field", "Font size"))!;
  const sizeRow = () => sizeField().parentNode as FakeElement;
  const shape = () => ({
    row: sizeRow().getAttribute("class"),
    slot: first(sizeField(), byAttr("data-token-slot"))?.getAttribute("class") ?? null,
    input: need("Font size", "INPUT").getAttribute("class"),
  });
  const onStep = shape();
  assert.ok(onStep.slot, "the size field has a token slot");
  assert.ok(first(sizeField(), byAttr("data-token-slot"))!.textContent.includes("Display"), "the slot holds the token on a step");
  await typeInto("Font size", "57");
  assert.deepEqual(shape(), onStep, "off the step: same row template, slot and input classes");
  assert.equal(first(sizeField(), byAttr("data-token-slot"))!.textContent, "px", "the slot holds the unit off the step");
  await typeInto("Font size", "56");
  assert.deepEqual(shape(), onStep, "back on the step: unchanged");
  results.push("(i) no layout jumps: removing or restoring dots keeps row/input classes unchanged; the font size row keeps one template and its token slot (px or the token)");

  // ── (j) scale picks: sections split top & bottom, everything else all sides ──
  await show("desk", ["sec"]);
  assert.ok(first(container, (el) => el.textContent === "Padding · taste scale · top & bottom"), "a split section's picks say top & bottom");
  before = pushes;
  await click("Padding 48px, top and bottom");
  assert.deepEqual(nodeOf("desk", "sec").style.padding, { top: 48, right: 24, bottom: 48, left: 24 }, "section pick writes top and bottom");
  assert.equal(pushes, before + 1, "section pick: one history entry");
  assert.equal(reactProps(need("Padding 48px, top and bottom", "BUTTON"))["aria-pressed"], true, "the pick shows pressed");
  await click("Padding 48px, top and bottom");
  assert.equal(pushes, before + 1, "repeating the split pick adds no history entry");

  await show("desk", ["sec-card"]);
  assert.ok(first(container, (el) => el.textContent === "Padding · taste scale"), "a non-section's picks carry no top & bottom");
  assert.ok(find("Padding 24px, all sides", "BUTTON"), "non-section picks name all sides, even with split padding");
  before = pushes;
  await click("Padding 24px, all sides");
  assert.deepEqual(nodeOf("desk", "sec-card").style.padding, { top: 24, right: 24, bottom: 24, left: 24 }, "non-section pick writes all four sides");
  assert.equal(pushes, before + 1, "non-section pick: one history entry");
  await click("Padding 24px, all sides");
  assert.equal(pushes, before + 1, "repeating the all-side pick adds no history entry");

  await show("mob", ["m-sec-nudge"]);
  before = pushes;
  await click("Padding 8px, all sides");
  assert.equal(pushes, before, "picking the inherited value adds no history entry");
  assert.equal(nodeOf("mob", "m-sec-nudge").responsiveOverrides?.mobile, undefined, "picking the inherited value creates no override");

  await show("cf", ["cf-child"]);
  assert.ok(first(container, byAttr("data-taste-scale")), "the canvas frame child gets the scale");
  assert.ok(find("Use 32px section padding, from your taste profile", "BUTTON") === null, "a child of a canvas frame is not a section: no section padding hint");
  assert.ok(find("Padding 8px, all sides", "BUTTON"), "and its picks write all sides");
  results.push("(j) scale picks: top and bottom on a split section, all four sides elsewhere; repeat or inherited picks make no edit");

  // ── (k) status UI keeps its colours under a strict palette ────────────────
  profile = strict;
  await show("desk", ["status"]);
  assert.ok(!first(container, byAttr("data-taste-hint")), "Status: error with #DC2626: no hint");
  await show("desk", ["status-msg"]);
  assert.ok(!first(container, byAttr("data-taste-hint")), "its descendant's #DC2626 text: no hint");
  await show("desk", ["plain-red"]);
  assert.ok(first(container, byAttr("data-taste-hint", "background")), "the same red outside status UI: a hint");
  profile = measured;
  results.push("(k) mounted under a strict palette: a status node and its descendants get no colour hint; the same colour elsewhere does");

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
  assert.ok(first(first(container, byAttr("data-inspector-field", "Font size"))!, byAttr("data-token-slot")) === null, "fallback profile: no token slot");
  results.push("(h) no profile and multi-select render no taste element; a fallback profile shows no type token or slot");

  await act(async () => root.unmount());

  // ── (l) radius differential against the rendering gate (Chromium) ─────────
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("  SKIP (l) radius differential against checkTaste (needs Chromium; STUDIO_OS_DISABLE_SCREENSHOT=true)");
  } else {
    type Case = { id: string; type: DesignNode["type"]; style: DesignNodeStyleT };
    const cards = (profileName: string, cases: Case[]) => ({
      profileName,
      cases,
      tree: {
        id: "rd-root",
        type: "frame",
        name: "Page",
        style: { width: 1440, display: "flex", flexDirection: "column", background: "#FAFAF8" },
        children: [
          {
            id: "rd-sec",
            type: "frame",
            name: "Section",
            style: { width: "fill", display: "flex", flexDirection: "column", gap: 24, padding: { top: 48, right: 48, bottom: 48, left: 48 }, background: "#FAFAF8" },
            children: [
              { id: "rd-h", type: "text", name: "Headline", style: { fontSize: 32, foreground: "#1A1A1A" }, content: { text: "Corners" } },
              ...cases.map((c) => ({
                id: c.id,
                type: c.type,
                name: c.id,
                style: c.style,
                ...(c.type === "button" ? { content: { label: "Go" } } : c.type === "image" ? { content: { src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" } } : { children: [] }),
              })),
            ],
          },
        ],
      } as DesignNode,
    });
    const sized = { width: 200, height: 80 };
    const runs = [
      {
        profile: measured,
        ...cards("sharp (0–8)", [
          { id: "rd-fill-12", type: "frame", style: { ...sized, background: "#FFFFFF", borderRadius: 12 } },
          { id: "rd-fill-6", type: "frame", style: { ...sized, background: "#FFFFFF", borderRadius: 6 } },
          { id: "rd-percent-12", type: "frame", style: { width: 160, height: 40, background: "#FFFFFF", borderRadius: "12%" } },
          { id: "rd-percent-30", type: "frame", style: { width: 160, height: 40, background: "#FFFFFF", borderRadius: "30% 30% 30% 30%" } },
          { id: "rd-border-nowidth", type: "frame", style: { ...sized, borderColor: "#E5E5E0", borderRadius: 12 } },
          { id: "rd-border", type: "frame", style: { ...sized, borderColor: "#E5E5E0", borderWidth: 1, borderRadius: 12 } },
          { id: "rd-gradient", type: "frame", style: { ...sized, gradient: { type: "linear", angle: 90, stops: [{ color: "#000000", position: 0 }, { color: "#FFFFFF", position: 100 }] }, borderRadius: 12 } },
          { id: "rd-fillwidth", type: "frame", style: { width: "fill", height: 80, background: "#FFFFFF", borderRadius: 12 } },
          { id: "rd-bare", type: "frame", style: { ...sized, borderRadius: 12 } },
        ]),
      },
      {
        profile: ctaShape("pill"),
        ...cards("pill (18+)", [
          { id: "rd-pill-btn", type: "button", style: { width: 120, height: 28, background: "#4B57DB", foreground: "#FFFFFF", borderRadius: 14 } },
          { id: "rd-pill-card", type: "frame", style: { ...sized, background: "#FFFFFF", borderRadius: 10 } },
        ]),
      },
      {
        profile: withKnobs(measured, 0.5),
        ...cards("6–24", [
          { id: "rd-wide-btn", type: "button", style: { width: 160, height: 40, background: "#4B57DB", foreground: "#FFFFFF", borderRadius: 24 } },
          { id: "rd-mid", type: "frame", style: { ...sized, background: "#FFFFFF", borderRadius: 16 } },
        ]),
      },
    ];
    let agreed = 0;
    for (const run of runs) {
      const result = await checkTaste({ taste: run.profile, source: { kind: "artboard", tree: run.tree, width: 1440 } });
      const flagged = new Set(result.issues.filter((i) => i.id.startsWith("radius:")).flatMap((i) => i.elements.map((e) => e.nodeId)));
      for (const c of run.cases) {
        const hint = inspectorTaste(c.style, c.type, run.profile, { pageWidth: 1440 }).hints.some((h) => h.field === "borderRadius");
        assert.equal(hint, flagged.has(c.id), `${run.profileName} ${c.id}: inspector hint ${hint}, gate flags ${flagged.has(c.id)}`);
        agreed += 1;
      }
    }
    const pillRun = runs[2]!;
    const pillCase = pillRun.cases[0]!;
    const patch = inspectorTaste(pillCase.style, pillCase.type, pillRun.profile).hints.find((h) => h.field === "borderRadius")?.patch;
    assert.ok(patch, "the pill on a short button has a valid one-click fix");
    const fixed = cards(pillRun.profileName, [{ ...pillCase, style: { ...pillCase.style, ...patch } }]);
    const checkedFix = await checkTaste({ taste: pillRun.profile, source: { kind: "artboard", tree: fixed.tree, width: 1440 } });
    assert.ok(!checkedFix.issues.some((i) => i.id.startsWith("radius:") && i.elements.some((e) => e.nodeId === pillCase.id)), "the rendered gate accepts the pill fix");
    results.push(`(l) radius differential: the inspector's hint matches the rendering gate's radius issues on ${agreed} elements across sharp, pill and 6–24 profiles`);
  }
  for (const line of results) console.log(`  ok ${line}`);
  console.log(`\ninspector-taste proof: ${results.length}/${results.length} passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
