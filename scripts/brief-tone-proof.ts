/**
 * Proof — harness fix 3: the brief wins tone conflicts with its references.
 *
 * Benchmark v2, CR-1: "A playful, colorful landing page for a children's science museum"
 * with moody editorial references produced a monochrome editorial page. References drive
 * form (layout, type scale, grid, palette structure); they never set tone against the brief.
 *
 * 1. The prompt's tone is read per axis; an aside describing the references is ignored.
 * 2. Moody, dark, desaturated references read as serious / dark / muted.
 * 3. The brief records the conflicts (source "brief", the brief's option wins) and its
 *    directives: one HARD explicit tone rule, no reference mood or imagery mood, and the
 *    measured palette demoted to a SOFT structure hint. Layout and type stay measured HARD.
 * 4. The layered compile replaces tone fields of the derived profile (adjectives, saturation,
 *    avoid rules) and leaves form fields untouched; the compiled mood directive is the brief's.
 * 5. Tokens: a muted accent is brought up to a vivid one, hue kept.
 * 6. The Intent Card says the brief won ("Tone: playful, not the references' serious").
 * 7. No conflict when the prompt agrees with the references, or states no tone.
 * 8. A tone word must describe the design, not the audience, industry or product, and match a
 *    whole word outside hyphenated compounds (PR 40 review: "third-party" read as playful).
 *    A list of product attributes, a tone verb about people, a name ("Playful Pets",
 *    "Moody's") or a word attached to a product noun ("monochrome laser printer") is no tone.
 *    A table of prompts with the expected reading; the third-party prompt with a refined
 *    reference gets no HARD tone rule and keeps the reference's adjectives and mood.
 *
 * Run: npm run proof:brief-tone
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { briefToDirectives, buildDesignBrief } from "../lib/intent/brief";
import { detectToneConflicts, readPromptTone, readReferenceTone } from "../lib/intent/tone";
import type { ReferencePerception } from "../lib/intent/perceive";
import { compileLayeredDirectives, compileLayeredTaste, layeredTokens } from "../lib/taste/compile";
import { intentCardModel } from "../lib/intent/reference-actions";
import { chroma, hexToRgb, rgbToOklab } from "../lib/intent/measure/color";

const CR1 = "A playful, colorful landing page for a children's science museum (the references are a moody editorial magazine).";

function swatch(hex: string, area: number, role: any) {
  return { hex, oklab: rgbToOklab(...hexToRgb(hex)), area, role };
}

function moodyReference(id: string): ReferencePerception {
  return {
    assetId: id,
    composition: { referenceType: "editorial", density: "sparse" } as any,
    qualities: [
      { dimension: "mood", label: "moody, dramatic editorial atmosphere", evidence: [{ bbox: [0, 0, 1, 1] }], confidence: 0.8 },
      { dimension: "imagery", label: "high-contrast black-and-white portraits", evidence: [{ bbox: [0, 0, 1, 1] }], confidence: 0.8 },
    ] as any,
    measured: {
      palette: { swatches: [swatch("#111111", 0.6, "background"), swatch("#EDEDED", 0.25, "text"), swatch("#5A5550", 0.15, "accent")], sampleCount: 9216, confidence: 0.9 },
      grid: { columns: 12, gutter: 24, marginLeft: 80, width: 1440, confidence: 0.85 } as any,
      type: { accepted: true, ratio: 1.5, named: "perfect fifth", sizes: [16, 24, 36, 54, 81], confidence: 0.8 } as any,
    },
    mode: "dark",
    confidence: 0.8,
  } as any;
}

const derivedTaste: any = {
  summary: "Moody editorial",
  adjectives: ["moody", "editorial", "austere"],
  archetypeMatch: "editorial-brand",
  archetypeConfidence: 0.8,
  layoutBias: { density: "spacious", rhythm: "asymmetric", heroStyle: "full-bleed", sectionFlow: "editorial-grid", gridBehavior: "editorial", whitespaceIntent: "dramatic" },
  typographyTraits: { scale: "dramatic", headingTone: "editorial", bodyTone: "literary", contrast: "high", casePreference: "mixed", recommendedPairings: ["Bespoke Serif", "Geist"] },
  colorBehavior: { mode: "dark", palette: "monochromatic", accentStrategy: "no-accent", saturation: "desaturated", temperature: "cool", suggestedColors: { background: "#111111", surface: "#1C1C1C", text: "#EDEDED", accent: "#5A5550" } },
  imageTreatment: { style: "editorial", sizing: "full-bleed", treatment: "high-contrast", cornerRadius: "none", borders: false, shadow: "none", aspectPreference: "portrait" },
  ctaTone: { style: "editorial", shape: "sharp", hierarchy: "text-link-preferred" },
  avoid: ["bright saturated colors", "playful illustrations", "rounded bubbly shapes"],
  confidence: 0.8,
  referenceCount: 2,
  dominantReferenceType: "photography",
  warnings: [],
};

const intentProfile: any = { outputType: "marketing-site", confidence: 0.9, mustInclude: [], mustAvoid: [] };

function brief(prompt: string, options: { unlabeled?: boolean } = {}) {
  // Unlabeled: the vision pass returned no mood words (energy unread); palette and mode stay measured.
  const reference = (id: string) => (options.unlabeled ? { ...moodyReference(id), qualities: [] } : moodyReference(id));
  const perceptions = { "ref-1": reference("ref-1"), "ref-2": reference("ref-2") };
  const draft = buildDesignBrief({
    prompt,
    intentProfile,
    references: [
      { id: "ref-1", weight: "primary" },
      { id: "ref-2", weight: "default", roles: ["color", "mood"] },
    ],
    perceptions,
  });
  return { draft, directives: briefToDirectives(draft, perceptions) };
}

function testReadings() {
  const said = readPromptTone(CR1);
  assert.equal(said.energy, "playful");
  assert.equal(said.saturation, "colorful");
  assert.equal(said.mode, undefined, "the prompt states no mode");
  const shown = readReferenceTone([moodyReference("a"), moodyReference("b")]);
  assert.deepEqual(shown, { energy: "serious", saturation: "muted", mode: "dark" });
  assert.deepEqual(detectToneConflicts(said, shown).map((c) => c.axis), ["energy", "saturation"]);
  assert.equal(readPromptTone("A moody and playful page").energy, undefined, "both poles → no statement");
  console.log("[proof] 1-2. prompt: playful + colorful (reference aside ignored); references: serious, muted, dark");
}

function testBrief() {
  const { draft, directives } = brief(CR1);
  const tone = draft.conflicts.filter((c) => c.source === "brief");
  assert.deepEqual(tone.map((c) => [c.dimension, c.resolution]), [["tone-energy", "playful"], ["tone-saturation", "colorful"]]);
  assert.equal(draft.questions.length, 0, "a brief-won conflict is not a question");
  const toneRule = directives.find((d) => d.dimension === "tone");
  assert.ok(toneRule && toneRule.hardness === "hard" && toneRule.provenance.source === "explicit", "one HARD explicit tone rule");
  assert.match(toneRule!.rule, /References set layout, type scale and grid only/);
  assert.ok(!directives.some((d) => d.dimension === "mood" || d.dimension === "imagery"), "no reference mood or imagery mood");
  const color = directives.find((d) => d.dimension === "color")!;
  assert.equal(color.hardness, "soft", "the contradicted palette is a soft structure hint");
  assert.match(color.rule, /colorful palette/);
  for (const dim of ["layout", "typography"] as const) {
    const d = directives.find((entry) => entry.dimension === dim)!;
    assert.equal(d.hardness, "hard", `${dim} stays measured HARD (references drive form)`);
  }
  console.log(`[proof] 3. brief: ${tone.length} tone conflicts won by the brief; tone rule HARD; palette soft; layout + type HARD`);
  return { draft, directives };
}

const toneRuleOf = (directives: ReturnType<typeof briefToDirectives>) => directives.find((d) => d.dimension === "tone")?.rule ?? "";

function testCompile(directives: ReturnType<typeof briefToDirectives>) {
  const layered = compileLayeredTaste({ derived: derivedTaste, briefDirectives: directives });
  const taste = layered.tasteProfile!;
  assert.deepEqual(taste.adjectives, ["playful", "colorful"]);
  assert.equal(taste.colorBehavior.saturation, "vivid");
  assert.equal(taste.colorBehavior.accentStrategy, "multi-accent");
  assert.ok(!taste.avoid.some((rule) => /bright saturated|playful/.test(rule)), "avoid rules against the brief's tone are dropped");
  assert.ok(taste.avoid.includes("rounded bubbly shapes"), "other avoid rules stay");
  assert.deepEqual(taste.layoutBias, derivedTaste.layoutBias, "layout untouched");
  assert.deepEqual(taste.typographyTraits, derivedTaste.typographyTraits, "typography untouched");

  const compiled = compileLayeredDirectives(layered, "balanced");
  const mood = [...compiled.hard, ...compiled.soft].filter((d) => d.dimension === "mood");
  assert.ok(mood.length > 0 && mood.every((d) => !/moody|austere/.test(d.rule)), `mood directives come from the brief: ${mood.map((d) => d.rule).join(" | ")}`);
  assert.ok(compiled.hard.some((d) => d.dimension === "mood" && /playful/.test(d.rule)), "the brief's tone is HARD");

  const tokens: any = { colors: { primary: "#111111", secondary: "#1C1C1C", accent: "#5A5550", background: "#111111", surface: "#1C1C1C", text: "#EDEDED", textMuted: "#9A9A9A", border: "#2A2A2A" }, typography: {}, spacing: {}, radii: {}, shadows: {} };
  const out = layeredTokens(tokens, layered);
  const before = chroma(rgbToOklab(...hexToRgb(tokens.colors.accent)));
  const after = chroma(rgbToOklab(...hexToRgb(out.colors.accent)));
  assert.ok(after >= 0.12 && after > before * 3, `accent chroma ${before.toFixed(3)} → ${after.toFixed(3)}`);
  // A colorful page has a second saturated hue, not one accent on grey (benchmark CR-1).
  const hue = (hex: string) => { const [, a, b] = rgbToOklab(...hexToRgb(hex)); return Math.atan2(b, a); };
  assert.ok(chroma(rgbToOklab(...hexToRgb(out.colors.secondary))) >= 0.1, `secondary is saturated (${out.colors.secondary})`);
  const gap = Math.abs(((hue(out.colors.secondary) - hue(out.colors.accent) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
  assert.ok(gap > Math.PI / 3, "the secondary is a different hue from the accent");
  assert.match(toneRuleOf(directives), /at least three bold hues/, "the tone rule says what colorful means");
  // The editor's own accent never ships for a colorful brief (CR-1 shipped #4B57DB-blue).
  const fromDefault = layeredTokens({ ...tokens, colors: { ...tokens.colors, accent: "#4B57DB" } }, layered);
  assert.notEqual(fromDefault.colors.accent.toUpperCase(), "#4B57DB", "the editor accent is replaced");
  // Measured reference colors apply first; the brief's tone is not undone by a muted measured accent.
  const withMeasured = { ...layered, measured: [...layered.measured, { dimension: "color", rule: "", value: [{ hex: "#6B6660", role: "accent" }], hardness: "hard", provenance: { source: "measured", confidence: 0.95 } }] } as typeof layered;
  assert.ok(chroma(rgbToOklab(...hexToRgb(layeredTokens(tokens, withMeasured).colors.accent))) >= 0.12, "a muted measured accent cannot undo a colorful brief");
  console.log(`[proof] 4-5. compile: adjectives ${JSON.stringify(taste.adjectives)}, saturation vivid, form untouched; accent ${tokens.colors.accent} → ${out.colors.accent}, secondary ${out.colors.secondary}; editor accent replaced; tone applied after measured colors`);
}

function testIntentCard(draft: ReturnType<typeof brief>["draft"], directives: ReturnType<typeof briefToDirectives>) {
  const model = intentCardModel({ references: draft.references, conflicts: draft.conflicts, questions: draft.questions, directives });
  const rows = model.rows.filter((row) => row.source === "brief wins").map((row) => row.text);
  assert.deepEqual(rows, ["Tone: playful, not the references' serious", "Color: colorful, not the references' muted"]);
  assert.ok(!model.rows.some((row) => row.id === "d-tone"), "the tone rule is not repeated as a directive row");
  console.log(`[proof] 6. Intent Card: ${rows.join(" / ")}`);
}

function testNoConflict() {
  const agree = brief("A moody editorial landing page for a photography magazine");
  assert.equal(agree.draft.conflicts.filter((c) => c.source === "brief").length, 0, "agreeing prompt → no tone conflict");
  assert.ok(!agree.directives.some((d) => d.dimension === "tone"));
  assert.ok(agree.directives.some((d) => d.dimension === "mood"), "reference mood still applies when the brief agrees");
  const silent = brief("A landing page for a photography magazine");
  assert.equal(silent.draft.conflicts.filter((c) => c.source === "brief").length, 0, "no stated tone → references keep it");
  const layered = compileLayeredTaste({ derived: derivedTaste, briefDirectives: silent.directives });
  assert.deepEqual(layered.tasteProfile!.adjectives, derivedTaste.adjectives);
  // References whose labels say nothing about energy (QA: vision labels vary run to run): the
  // brief's playful still applies, without inventing a conflict row.
  const unlabeled = brief("A playful, colorful landing page for a children's science museum", { unlabeled: true });
  assert.ok(!unlabeled.draft.conflicts.some((c) => c.dimension === "tone-energy"), "no energy conflict without a reading");
  const unlabeledTone = unlabeled.directives.find((d) => d.dimension === "tone");
  assert.ok(unlabeledTone && /playful/.test(unlabeledTone.rule) && (unlabeledTone.value as { energy?: string }).energy === "playful", `the stated playful still applies (${unlabeledTone?.rule ?? "no tone rule"})`);
  console.log("[proof] 7. agreeing or tone-less prompts keep the references' tone; a stated tone the references don't read still applies");
}

type Expected = { energy?: string; saturation?: string; mode?: string };

/** Prompts and the tone they state. `{}`: no tone, so the references keep mood as well as form. */
const READINGS: Array<[string, Expected]> = [
  // PR 40 review: audience, industry and product nouns are not a design tone.
  ["landing page for a third-party risk management platform", {}],
  ["Billing dashboard for a children's hospital", {}],
  ["Pricing page for Kids Fund, a nonprofit that pays for school supplies", {}],
  ["Homepage for a toy store", {}],
  ["Kindergarten sign-up form for a public school", {}],
  ["Kids clothing store with seasonal sale banners", {}],
  ["Baby registry page for a department store", {}],
  ["Funding round tracker for early-stage founders", {}],
  ["Cloud cost dashboard for DevOps teams", {}],
  ["Display advertising tool for media buyers", {}],
  ["Pop-up shop announcement page for a sneaker brand", {}],
  ["Popular products page for a hardware store", {}],
  ["Party supplies shop homepage", {}],
  ["Landing page for a law firm", {}],
  ["Luxury hotel booking page", {}],
  ["Severe weather alerts dashboard for county officials", {}],
  ["Film noir festival schedule page", {}],
  ["Neon sign shop homepage", {}],
  ["Online shop selling colorful yarn", {}],
  ["Elegant Weddings venue booking site", {}],
  ["Settings page with a dark mode toggle", {}],
  // Hyphenated compounds never match a tone word inside them.
  ["After-party RSVP page for a design conference", {}],
  ["Party-line voting tracker for a newsroom", {}],
  ["Fun-run registration page for a charity 5k", {}],
  ["Playbook library for sales teams", {}],
  // PR 40 second review. A list of product attributes after a label, or about the subject, is not a brief.
  ["Product page for a dishwasher. Features: fast, secure, quiet.", {}],
  ["Car listing: powerful, quiet, efficient.", {}],
  ["Hotel listing where rooms are calm, quiet and clean.", {}],
  ["Toy store: fun, colorful, educational toys", {}],
  ["Restaurant menu page. Dishes: vibrant, seasonal, local.", {}],
  // A tone verb counts only when its subject is the design, not people.
  ["Study app that teaches students to stay calm during exams", {}],
  ["Savings app for parents who look serious about college funds", {}],
  // Names, possessives and words attached to a product noun.
  ["Homepage for Moody's Analytics credit ratings", {}],
  ["Product page for Whimsical, the diagramming tool", {}],
  ["Website for Playful Pets, a dog grooming salon", {}],
  ["Landing page for Austere Capital, a VC firm", {}],
  ["Moody Blues tribute band site", {}],
  ["Shop for brooding hens and chicken coops", {}],
  ["Monochrome laser printer comparison page", {}],
  ["Store selling grayscale photography prints", {}],
  ["Airy Hostel booking website", {}],
  ["Calm Screens: a screen-time app for parents", {}],
  ["Elegant Theme shop for WordPress", {}],
  // A mode phrase as a subject or a feature.
  ["Contrast checker for text on a dark background", {}],
  ["Admin screen to configure light mode and dark mode", {}],
  // Genuine tone briefs: still read.
  ["Something lively and energetic for a gym", { energy: "playful" }],
  ["Saturated hues everywhere on the homepage", { saturation: "colorful" }],
  ["A cheerful and inviting homepage for a bakery", { energy: "playful" }],
  ["Make the colors more vibrant", { saturation: "colorful" }],
  ["Neon cyberpunk aesthetic for a gaming site", { saturation: "colorful" }],
  ["A refined, quiet portfolio for an architect", { energy: "serious" }],
  ["A loud, colorful poster-style landing page", { energy: "playful", saturation: "colorful" }],
  ["Landing page, very elegant.", { energy: "serious" }],
  ["It should look calm and trustworthy", { energy: "serious" }],
  [CR1, { energy: "playful", saturation: "colorful" }],
  ["A moody editorial landing page for a photography magazine", { energy: "serious" }],
  ["A moody and playful page", {}],
  ["Make it playful and loud", { energy: "playful" }],
  ["A calm, minimal feel for a meditation app landing page", { energy: "serious" }],
  ["Investor relations page, serious and corporate.", { energy: "serious" }],
  ["Make it fun and friendly", { energy: "playful" }],
  ["Fun and friendly screens for a kids' reading app", { energy: "playful" }],
  ["A playful feel for a third-party risk management platform", { energy: "playful" }],
  ["Third-party risk platform, but make it playful and colorful", { energy: "playful", saturation: "colorful" }],
  ["The design should feel elegant and refined", { energy: "serious" }],
  ["Vibrant, colorful landing page for a music festival", { saturation: "colorful" }],
  ["A muted, monochrome palette for an architecture studio", { saturation: "muted" }],
  ["Dark mode landing page for a synth plugin", { mode: "dark" }],
  ["Bright and airy homepage for a bakery", { mode: "light" }],
  ["Tone: whimsical. A storybook shop for a children's bookstore", { energy: "playful" }],
  ["Pricing page for Kids Fund with a cheerful look", { energy: "playful" }],
];
// Left missed on purpose: reading them would need a tone word to reach a design noun past a
// subject word, which also reads "severe weather page" or "calm app page" as a tone.
//   "Energetic sports app onboarding screens" (energetic ... screens, three words apart)
//   "Somber memorial site for veterans" (somber is attached to "memorial", as "monochrome" is to "laser printer")

function testReadingTable() {
  const failures: string[] = [];
  for (const [prompt, expected] of READINGS) {
    const { words, ...reading } = readPromptTone(prompt);
    const got = JSON.stringify(reading);
    if (got !== JSON.stringify(expected)) failures.push(`  "${prompt}": expected ${JSON.stringify(expected)}, got ${got} (words ${JSON.stringify(words)})`);
  }
  assert.equal(failures.length, 0, `${failures.length}/${READINGS.length} prompts misread:\n${failures.join("\n")}`);
  console.log(`[proof] 8a. ${READINGS.length} prompts read as expected (${READINGS.filter(([, e]) => Object.keys(e).length === 0).length} with no tone)`);
}

function refinedReference(id: string): ReferencePerception {
  const base = moodyReference(id) as any;
  return {
    ...base,
    qualities: [
      { dimension: "mood", label: "refined, understated corporate atmosphere", evidence: [{ bbox: [0, 0, 1, 1] }], confidence: 0.8 },
      { dimension: "imagery", label: "calm architectural photography", evidence: [{ bbox: [0, 0, 1, 1] }], confidence: 0.8 },
    ],
    measured: { ...base.measured, palette: { swatches: [swatch("#FAFAF8", 0.6, "background"), swatch("#1A1A1A", 0.25, "text"), swatch("#3A4A5C", 0.15, "accent")], sampleCount: 9216, confidence: 0.9 } },
    mode: "light",
  };
}

function testThirdPartyEndToEnd() {
  const prompt = "landing page for a third-party risk management platform";
  const perceptions = { "ref-1": refinedReference("ref-1") };
  const draft = buildDesignBrief({ prompt, intentProfile, references: [{ id: "ref-1", weight: "primary", roles: ["layout", "mood"] }], perceptions });
  const directives = briefToDirectives(draft, perceptions);
  assert.equal(draft.conflicts.filter((c) => c.source === "brief").length, 0, "no tone conflict for an industry noun");
  assert.ok(!directives.some((d) => d.dimension === "tone"), `no HARD brief-tone rule (got: ${directives.find((d) => d.dimension === "tone")?.rule ?? ""})`);
  assert.ok(directives.some((d) => d.dimension === "mood" && /refined/.test(d.rule)), "the reference's mood directive stays");
  const refinedTaste = { ...derivedTaste, adjectives: ["refined", "understated", "corporate"] };
  const layered = compileLayeredTaste({ derived: refinedTaste, briefDirectives: directives });
  assert.deepEqual(layered.tasteProfile!.adjectives, refinedTaste.adjectives, "the reference's adjectives are kept");
  console.log("[proof] 8b. third-party prompt + refined reference: no tone rule, reference mood kept, adjectives", JSON.stringify(layered.tasteProfile!.adjectives));
}

const { draft, directives } = (testReadings(), testBrief());
testCompile(directives);
testIntentCard(draft, directives);
testNoConflict();
testReadingTable();
testThirdPartyEndToEnd();
console.log("brief-tone proof passed");
