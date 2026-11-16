/**
 * Proof — harness fix 4: looser directives when there are no references.
 *
 * Benchmark v2: raw Sonnet beat the harness on originality almost everywhere and the judge
 * kept calling harnessed output "clean but generic" / "template-like". With no references
 * the prompt still handed the model a complete example page to "adapt", the product grammar's
 * Studio OS primitive recipes (fixed hex and radii), hard bans, and the editor's own tokens
 * (#4B57DB on #FAFAF8, Geist) as the design's palette.
 *
 * A prompt-only run (no taste, no measured or learned rules, no composition blueprint):
 * 1. gets no HARD directives, no example page, no "adapt this composition", no primitive
 *    recipes, and "patterns to avoid" instead of bans — for every archetype;
 * 2. chooses its own palette and type when the tokens are the editor defaults, and keeps
 *    tokens a designer actually set;
 * 3. keeps craft: an originality-with-craft section and the knobs as a starting guess.
 * 4. Runs with taste are unchanged: example, bans, tokens and directives all stay.
 *
 * Run: npm run proof:prompt-only-directives
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { buildDesignTreePromptParts, looseArchetypeGrammar } from "../lib/canvas/design-tree-prompt";
import { defaultDesignTokens, isDefaultDesignTokens } from "../lib/agent/default-design-tokens";

const ARCHETYPES: Array<{ archetype: string; outputType: string; breakpoint?: "desktop" | "mobile" }> = [
  { archetype: "premium-saas", outputType: "marketing-site" },
  { archetype: "editorial-brand", outputType: "marketing-site" },
  { archetype: "creative-portfolio", outputType: "marketing-site" },
  { archetype: "culture-brand", outputType: "marketing-site" },
  { archetype: "app-dashboard", outputType: "web-app-ui" },
  { archetype: "app-mobile", outputType: "mobile-app-ui", breakpoint: "mobile" },
];

function intent(outputType: string): any {
  return {
    summary: "A page", businessGoal: "conversion", outputType, contentPriority: [], mustInclude: [], mustAvoid: [],
    referenceRoles: [], literalness: "balanced", copyTone: "warm", successCriteria: [], userLanguage: "en", confidence: 0.9, warnings: [],
  };
}

const tasteFor = (archetype: string): any => ({
  summary: "Stored taste", adjectives: ["editorial"], archetypeMatch: archetype, archetypeConfidence: 0.9,
  layoutBias: { density: "spacious", rhythm: "asymmetric", heroStyle: "full-bleed", sectionFlow: "editorial-grid", gridBehavior: "editorial", whitespaceIntent: "dramatic" },
  typographyTraits: { scale: "dramatic", headingTone: "editorial", bodyTone: "literary", contrast: "high", casePreference: "mixed", recommendedPairings: ["Bespoke Serif", "Geist"] },
  colorBehavior: { mode: "light", palette: "restrained", accentStrategy: "single-pop", saturation: "muted", temperature: "warm", suggestedColors: { background: "#FAF9F6", surface: "#F1EEE8", text: "#1A1A1A", accent: "#8A6F4D" } },
  imageTreatment: { style: "editorial", sizing: "full-bleed", treatment: "raw", cornerRadius: "subtle", borders: false, shadow: "none", aspectPreference: "mixed" },
  ctaTone: { style: "editorial", shape: "sharp", hierarchy: "text-link-preferred" },
  avoid: [], confidence: 0.8, referenceCount: 2, dominantReferenceType: "photography", warnings: [],
});

const TEMPLATE_MARKERS = [/COMPOSITION EXAMPLE/, /Adapt this composition/, /Adapt shell nav labels/, /\[\{"id":"/, /PRODUCT UI PRIMITIVES/, /same hex and radii/];

function testPromptOnly() {
  const tokens = defaultDesignTokens();
  assert.ok(isDefaultDesignTokens(tokens));
  for (const { archetype, outputType, breakpoint } of ARCHETYPES) {
    const { suffix } = buildDesignTreePromptParts(tokens, "A page for an independent bakery", "Bakery", {
      intentProfile: intent(outputType),
      breakpoint,
      // A designer-free archetype guess: prompt-only runs have no taste profile.
    });
    const label = `${archetype} (prompt-only)`;
    for (const marker of TEMPLATE_MARKERS) assert.ok(!marker.test(suffix), `${label}: no ${marker}`);
    assert.ok(!/HARD CONSTRAINTS/.test(suffix), `${label}: no HARD directives`);
    assert.ok(!/BANNED STRUCTURAL PATTERNS/.test(suffix), `${label}: no hard bans`);
    assert.ok(/STARTING POINT \(a guess from the brief, not a template\)/.test(suffix), `${label}: grammar is a starting point`);
    assert.ok(/Palette and Type \(your choice\)/.test(suffix), `${label}: chooses its own palette`);
    assert.ok(!/## Design Tokens/.test(suffix) && !/#4B57DB/i.test(suffix), `${label}: editor tokens are not the design's palette`);
    assert.ok(/Originality With Craft/.test(suffix) && /starting guess from the brief alone/.test(suffix), `${label}: craft and loose knobs`);
  }
  console.log(`[proof] 1-3. ${ARCHETYPES.length} archetypes, prompt-only: no example page, recipes, bans, HARD rules or editor tokens; own palette; craft kept`);
}

function testDesignerTokensKept() {
  const tokens = { ...defaultDesignTokens(), colors: { ...defaultDesignTokens().colors, accent: "#C2410C", background: "#FFF7ED" } };
  assert.equal(isDefaultDesignTokens(tokens), false);
  const { suffix } = buildDesignTreePromptParts(tokens as any, "A page for an independent bakery", "Bakery", { intentProfile: intent("marketing-site") });
  assert.ok(/## Design Tokens/.test(suffix) && /accent: #C2410C/.test(suffix), "tokens a designer set stay");
  assert.ok(/STARTING POINT/.test(suffix), "grammar is still loose without taste");
  console.log("[proof] 2. designer-set tokens stay in a prompt-only run");
}

function testWithTasteUnchanged() {
  const tokens = defaultDesignTokens();
  const { suffix } = buildDesignTreePromptParts(tokens, "An editorial landing page", "Press", {
    intentProfile: intent("marketing-site"),
    tasteProfile: tasteFor("editorial-brand"),
  });
  assert.ok(/COMPLETE EDITORIAL COMPOSITION EXAMPLE/.test(suffix), "with taste: the example stays");
  assert.ok(/HARD CONSTRAINTS/.test(suffix), "with taste: HARD directives stay");
  assert.ok(/## Design Tokens/.test(suffix), "with taste: tokens stay");
  assert.ok(!/STARTING POINT/.test(suffix) && !/Originality With Craft/.test(suffix), "with taste: nothing loosened");
  assert.ok(/Use these as continuous targets/.test(suffix));
  const saas = buildDesignTreePromptParts(tokens, "A SaaS landing page", "Acme", { intentProfile: intent("marketing-site"), tasteProfile: tasteFor("premium-saas") }).suffix;
  assert.ok(/PRODUCT UI PRIMITIVES/.test(saas), "with a SaaS taste: primitive recipes stay");
  console.log("[proof] 4. runs with taste keep example, HARD rules, tokens and recipes");
}

function testEveryGrammar() {
  const all = ["premium-saas", "editorial-brand", "minimal-tech", "creative-portfolio", "culture-brand", "culture-event", "experimental", "app-dashboard", "app-mobile"];
  for (const archetype of all) {
    const grammar = looseArchetypeGrammar(archetype);
    for (const marker of TEMPLATE_MARKERS) assert.ok(!marker.test(grammar), `${archetype}: no ${marker}`);
    assert.ok(grammar.length > 300, `${archetype}: keeps its craft guidance (${grammar.length} chars)`);
  }
  assert.match(looseArchetypeGrammar("editorial-brand"), /PAGE-LEVEL COMPOSITION RULES/, "editorial keeps its composition rules");
  console.log(`[proof] 1. all ${all.length} archetype grammars lose their example page and keep their rules`);
}

testEveryGrammar();
testPromptOnly();
testDesignerTokensKept();
testWithTasteUnchanged();
console.log("prompt-only-directives proof passed");
