/**
 * Proof — deterministic taste check (`lib/taste-check`, plan 031).
 *
 * Part A (always runs, no browser): 23 rule, target, verdict, ordering, cap,
 * artboard-fix, structure, determinism, and diff cases on hand-written PageFacts.
 *
 * Part B (Chromium): fixtures, fix-loop round trips, DesignNode artboard checks,
 * structure findings, selector validation, determinism, timing, and prerender lockdown.
 * Only STUDIO_OS_DISABLE_SCREENSHOT=true skips Part B (with one SKIP line).
 *
 * Run: npm run proof:taste-check
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { TasteProfile } from "../types/taste-profile";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import {
  extractEffectiveReferenceHints,
  loadEffectiveAgentDesignState,
} from "../lib/agent/effective-design-state";
import type { DesignNode } from "../lib/canvas/design-node";
import type { CanvasItem } from "../lib/canvas/unified-canvas-state";
import type { DesignMemorySnapshot } from "../lib/design-memory/types";
import { ANALYZER_VERSION } from "../lib/engine/types";
import { hexToRgb, rgbToOklab } from "../lib/intent/measure/color";
import { launchRenderBrowser, lockDownPage, setContentAndWaitForIdle } from "../lib/render/browser";
import { withRenderCsp } from "../lib/render/render";
import { parseColor } from "../lib/verify/color";
import { checkTaste } from "../lib/taste-check/check-taste";
import { measurePage } from "../lib/taste-check/load-page";
import { judgeTaste } from "../lib/taste-check/rules";
import { tasteTargets } from "../lib/taste-check/targets";
import {
  TasteCheckRefusal,
  type PageElement,
  type PageFacts,
  type PageSection,
  type TasteCheckResult,
} from "../lib/taste-check/types";

const FIXTURES_DIR = path.resolve(__dirname, "fixtures", "taste-check");

function log(message: string) {
  console.log(`[proof:taste-check] ${message}`);
}

function readFixture(name: string): string {
  return readFileSync(path.join(FIXTURES_DIR, name), "utf8");
}

const baseTaste: TasteProfile = {
  summary: "Minimal technical design with warm off-white surface, serif headings, and violet accent.",
  adjectives: ["minimal", "precise", "clear"],
  archetypeMatch: "minimal-tech",
  archetypeConfidence: 0.9,
  layoutBias: {
    density: "spacious",
    rhythm: "uniform",
    heroStyle: "contained",
    sectionFlow: "stacked",
    gridBehavior: "strict",
    whitespaceIntent: "breathing",
  },
  typographyTraits: {
    scale: "moderate",
    headingTone: "editorial",
    bodyTone: "technical",
    contrast: "high",
    casePreference: "mixed",
    recommendedPairings: ["Georgia", "Arial"],
  },
  colorBehavior: {
    mode: "light",
    palette: "restrained",
    accentStrategy: "single-pop",
    saturation: "muted",
    temperature: "neutral",
    suggestedColors: {
      background: "#FAFAF8",
      surface: "#FFFFFF",
      text: "#1A1A1A",
      accent: "#4B57DB",
    },
  },
  imageTreatment: {
    style: "product",
    sizing: "contained",
    treatment: "raw",
    cornerRadius: "subtle",
    borders: false,
    shadow: "none",
    aspectPreference: "landscape",
  },
  ctaTone: {
    style: "technical",
    shape: "subtle-radius",
    hierarchy: "primary-dominant",
  },
  avoid: [],
  confidence: 0.9,
  referenceCount: 3,
  dominantReferenceType: "ui-screenshot",
  warnings: [],
};

function makeEl(overrides: Partial<PageElement> & { key: string }): PageElement {
  return {
    tag: "div",
    box: { x: 0, y: 0, width: 200, height: 100 },
    textLength: 0,
    inHeading: false,
    fillUndecided: false,
    fontFamily: "Arial",
    fontFailed: false,
    fontSize: 16,
    radius: 0,
    hasBorder: false,
    hasShadow: false,
    isImage: false,
    ...overrides,
  };
}

function makeSection(index: number, spaceAbove = 80, spaceBelow = 80): PageSection {
  return {
    key: `body>div>main>section:nth-of-type(${index})`,
    box: { x: 0, y: (index - 1) * 300, width: 1440, height: 300 },
    spaceAbove,
    spaceBelow,
  };
}

/** Baseline on-taste PageFacts: 4 sections, 3 cards (radius 8), Georgia headings, Arial body. */
function makeOnTasteFacts(overrides: Partial<PageFacts> = {}): PageFacts {
  const elements: PageElement[] = [
    makeEl({
      key: "body>div",
      box: { x: 0, y: 0, width: 1440, height: 1200 },
      fill: "rgba(250, 250, 248, 1)",
    }),
    makeEl({
      key: "body>div>main>section:nth-of-type(1)>h1",
      tag: "h1",
      box: { x: 48, y: 80, width: 600, height: 48 },
      textLength: 24,
      text: "Calm systems for clarity",
      inHeading: true,
      color: "rgba(26, 26, 26, 1)",
      fontFamily: "Georgia",
      fontSize: 40,
    }),
    makeEl({
      key: "body>div>main>section:nth-of-type(1)>p",
      tag: "p",
      box: { x: 48, y: 144, width: 600, height: 24 },
      textLength: 100,
      text: "Every surface stays anchored.",
      color: "rgba(26, 26, 26, 1)",
      fontFamily: "Arial",
      fontSize: 16,
    }),
    ...[1, 2, 3].map((i) =>
      makeEl({
        key: `body>div>main>section:nth-of-type(2)>div>article:nth-of-type(${i})`,
        tag: "article",
        box: { x: 48 + (i - 1) * 320, y: 380, width: 300, height: 140 },
        fill: "rgba(255, 255, 255, 1)",
        hasBorder: true,
        radius: 8,
      }),
    ),
  ];

  return {
    viewport: { width: 1440 },
    document: { width: 1440, height: 1200 },
    root: { x: 0, y: 0, width: 1440, height: 1200 },
    elements,
    sections: [makeSection(1), makeSection(2), makeSection(3), makeSection(4)],
    truncated: false,
    ...overrides,
  };
}

async function checkWithFacts(
  facts: PageFacts,
  opts: { taste?: TasteProfile; previousIssueIds?: string[] } = {},
): Promise<TasteCheckResult> {
  return checkTaste({
    taste: opts.taste ?? baseTaste,
    source: { kind: "html", html: "<div id=\"root\"><p>stub</p></div>", widths: [1440] },
    previousIssueIds: opts.previousIssueIds,
    measure: async () => ({ facts, overflow: [] }),
  });
}

function assertNoForbiddenKeys(value: unknown, pathSoFar = "$"): void {
  const forbidden = new Set(["score", "impact", "pass", "total"]);
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoForbiddenKeys(item, `${pathSoFar}[${idx}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      assert.ok(!forbidden.has(key), `forbidden key "${key}" found at ${pathSoFar}.${key}`);
      assertNoForbiddenKeys(child, `${pathSoFar}.${key}`);
    }
  }
}

function assertApprox(actual: number | undefined, expected: number, label: string) {
  assert.ok(actual !== undefined, `${label}: share was undefined`);
  assert.ok(
    Math.abs(actual - expected) <= 1e-9,
    `${label}: expected ${expected}, got ${actual}`,
  );
}

// ─── Part A: pure rule cases (no browser) ───────────────────────────────────

async function runPartA() {
  // Base taste targets assertion
  const { targets } = tasteTargets(baseTaste);
  assert.deepEqual(targets.palette, ["#fafaf8", "#ffffff", "#1a1a1a", "#4b57db"]);
  assert.deepEqual(targets.sectionPadding, { min: 56, max: 180 });
  assert.deepEqual(targets.radius, { min: 0, max: 12 });
  assert.equal(targets.headingFont, "Georgia");
  assert.equal(targets.bodyFont, "Arial");
  assert.equal(targets.noShadow, true);
  log("A0. base taste yields expected targets (palette, padding 56-180, radius 0-12, Georgia/Arial, noShadow)");

  // 1. On taste
  {
    const facts = makeOnTasteFacts();
    const res = await checkWithFacts(facts);
    assert.equal(res.verdict, "on-taste");
    assert.equal(res.readings.length, 4);
    assert.ok(res.readings.every((r) => r.state === "match"));
    assert.equal(res.issues.length, 0);
    log("A1. on taste -> verdict on-taste, 4 match readings, 0 issues");
  }

  // 2. One off-palette fill covering a quarter of the fill area
  {
    const facts = makeOnTasteFacts({
      root: { x: 0, y: 0, width: 1000, height: 1000 },
      elements: [
        makeEl({ key: "body>div>div:nth-of-type(1)", box: { x: 0, y: 0, width: 1000, height: 750 }, fill: "rgba(250, 250, 248, 1)" }),
        makeEl({ key: "body>div>div:nth-of-type(2)", box: { x: 0, y: 750, width: 1000, height: 250 }, fill: "rgba(253, 230, 138, 1)" }),
        makeEl({ key: "body>div>h1", tag: "h1", box: { x: 0, y: 0, width: 400, height: 48 }, textLength: 20, inHeading: true, color: "rgba(26, 26, 26, 1)", fontFamily: "Georgia", fontSize: 36 }),
        makeEl({ key: "body>div>p", tag: "p", box: { x: 0, y: 60, width: 400, height: 24 }, textLength: 60, color: "rgba(26, 26, 26, 1)", fontFamily: "Arial", fontSize: 16 }),
        ...[1, 2, 3].map((i) => makeEl({ key: `body>div>article:nth-of-type(${i})`, box: { x: 0, y: 0, width: 200, height: 100 }, hasBorder: true, radius: 8 })),
      ],
    });
    const judged = judgeTaste(facts, targets, "html");
    assertApprox(judged.shares.palette, 0.875, "quarter off-palette fill");
    assert.equal(judged.readings[0]!.state, "near");
    assert.ok(
      judged.readings[0]!.reading.startsWith("75% of filled area and all text"),
      `unexpected palette reading: ${judged.readings[0]!.reading}`,
    );
    assert.deepEqual(judged.issues.map((i) => i.id), ["palette-fill:#fde68a"]);
    const res = await checkWithFacts(facts);
    assert.equal(res.verdict, "close");
    log("A2. quarter off-palette fill -> share 0.875, near, verdict close");
  }

  // 3. The same with no text on the page
  {
    const facts = makeOnTasteFacts({
      root: { x: 0, y: 0, width: 1000, height: 1000 },
      elements: [
        makeEl({ key: "body>div>div:nth-of-type(1)", box: { x: 0, y: 0, width: 1000, height: 750 }, fill: "rgba(250, 250, 248, 1)" }),
        makeEl({ key: "body>div>div:nth-of-type(2)", box: { x: 0, y: 750, width: 1000, height: 250 }, fill: "rgba(253, 230, 138, 1)" }),
        ...[1, 2, 3].map((i) => makeEl({ key: `body>div>article:nth-of-type(${i})`, box: { x: 0, y: 0, width: 200, height: 100 }, hasBorder: true, radius: 8 })),
      ],
    });
    const judged = judgeTaste(facts, targets, "html");
    assertApprox(judged.shares.palette, 0.75, "quarter off-palette fill without text");
    assert.equal(judged.readings[0]!.state, "near");
    assert.ok(!judged.readings[0]!.reading.includes("text"), `expected no text clause: ${judged.readings[0]!.reading}`);
    log("A3. quarter off-palette fill without text -> share 0.75, near, no text clause");
  }

  // 4. Off-palette fill over 70% of the fill area, text on palette
  {
    const facts = makeOnTasteFacts({
      root: { x: 0, y: 0, width: 1000, height: 1000 },
      elements: [
        makeEl({ key: "body>div>div:nth-of-type(1)", box: { x: 0, y: 0, width: 1000, height: 300 }, fill: "rgba(250, 250, 248, 1)" }),
        makeEl({ key: "body>div>div:nth-of-type(2)", box: { x: 0, y: 300, width: 1000, height: 700 }, fill: "rgba(253, 230, 138, 1)" }),
        makeEl({ key: "body>div>h1", tag: "h1", box: { x: 0, y: 0, width: 400, height: 48 }, textLength: 20, inHeading: true, color: "rgba(26, 26, 26, 1)", fontFamily: "Georgia", fontSize: 36 }),
        makeEl({ key: "body>div>p", tag: "p", box: { x: 0, y: 60, width: 400, height: 24 }, textLength: 60, color: "rgba(26, 26, 26, 1)", fontFamily: "Arial", fontSize: 16 }),
      ],
    });
    const judged = judgeTaste(facts, targets, "html");
    assertApprox(judged.shares.palette, 0.65, "70% off-palette fill");
    assert.equal(judged.readings[0]!.state, "off");
    const res = await checkWithFacts(facts);
    assert.equal(res.verdict, "off-taste");
    log("A4. 70% off-palette fill -> share 0.65, off, verdict off-taste");
  }

  // 5. Fix colours
  {
    const cases: Array<{ rgba: string; hex: string; expected: string[] }> = [
      { rgba: "rgba(51, 85, 255, 1)", hex: "#3355ff", expected: ["#4b57db"] },
      { rgba: "rgba(102, 102, 102, 1)", hex: "#666666", expected: ["#1a1a1a"] },
      { rgba: "rgba(34, 34, 34, 1)", hex: "#222222", expected: ["#1a1a1a"] },
      { rgba: "rgba(238, 238, 238, 1)", hex: "#eeeeee", expected: ["#fafaf8", "#ffffff"] },
    ];
    for (const c of cases) {
      const facts = makeOnTasteFacts({
        elements: [
          makeEl({ key: "body>div>div", box: { x: 0, y: 0, width: 200, height: 200 }, fill: c.rgba }),
        ],
      });
      const judged = judgeTaste(facts, targets, "html");
      const issue = judged.issues.find((i) => i.id === `palette-fill:${c.hex}`);
      assert.ok(issue, `expected issue for ${c.hex}`);
      assert.ok(targets.palette.includes(issue.expected), `${c.hex} fix ${issue.expected} must be in palette`);
      assert.ok(c.expected.includes(issue.expected), `${c.hex}: expected one of ${c.expected.join("/")}, got ${issue.expected}`);
    }
    log("A5. fix colours match chroma-aware nearest palette colour");
  }

  // 6. 60% of body characters in Verdana, headings right
  {
    const facts = makeOnTasteFacts({
      elements: [
        makeEl({ key: "body>div", box: { x: 0, y: 0, width: 1440, height: 1200 }, fill: "rgba(250, 250, 248, 1)" }),
        makeEl({ key: "body>div>h1", tag: "h1", box: { x: 0, y: 0, width: 400, height: 48 }, textLength: 40, inHeading: true, color: "rgba(26, 26, 26, 1)", fontFamily: "Georgia", fontSize: 36 }),
        makeEl({ key: "body>div>p:nth-of-type(1)", tag: "p", box: { x: 0, y: 60, width: 400, height: 24 }, textLength: 60, color: "rgba(26, 26, 26, 1)", fontFamily: "Verdana", fontSize: 16 }),
        makeEl({ key: "body>div>p:nth-of-type(2)", tag: "p", box: { x: 0, y: 90, width: 400, height: 24 }, textLength: 40, color: "rgba(26, 26, 26, 1)", fontFamily: "Arial", fontSize: 16 }),
        ...[1, 2, 3].map((i) => makeEl({ key: `body>div>article:nth-of-type(${i})`, box: { x: 0, y: 0, width: 200, height: 100 }, fill: "rgba(255, 255, 255, 1)", radius: 8 })),
      ],
    });
    const judged = judgeTaste(facts, targets, "html");
    assert.deepEqual(judged.issues.map((i) => i.id), ["font-body:Verdana"]);
    assertApprox(judged.shares.typography, 0.7, "60% body Verdana");
    assert.equal(judged.readings[1]!.state, "near");
    log("A6. 60% body Verdana -> font-body:Verdana, share 0.7, near");
  }

  // 7. Every body character in Verdana, headings right
  {
    const facts = makeOnTasteFacts({
      elements: [
        makeEl({ key: "body>div", box: { x: 0, y: 0, width: 1440, height: 1200 }, fill: "rgba(250, 250, 248, 1)" }),
        makeEl({ key: "body>div>h1", tag: "h1", box: { x: 0, y: 0, width: 400, height: 48 }, textLength: 40, inHeading: true, color: "rgba(26, 26, 26, 1)", fontFamily: "Georgia", fontSize: 36 }),
        makeEl({ key: "body>div>p", tag: "p", box: { x: 0, y: 60, width: 400, height: 24 }, textLength: 100, color: "rgba(26, 26, 26, 1)", fontFamily: "Verdana", fontSize: 16 }),
        ...[1, 2, 3].map((i) => makeEl({ key: `body>div>article:nth-of-type(${i})`, box: { x: 0, y: 0, width: 200, height: 100 }, fill: "rgba(255, 255, 255, 1)", radius: 8 })),
      ],
    });
    const judged = judgeTaste(facts, targets, "html");
    assertApprox(judged.shares.typography, 0.5, "100% body Verdana");
    assert.equal(judged.readings[1]!.state, "off");
    const res = await checkWithFacts(facts);
    assert.equal(res.verdict, "off-taste");
    assert.equal(res.readings[0]!.state, "match");
    assert.equal(res.readings[2]!.state, "match");
    assert.equal(res.readings[3]!.state, "match");
    log("A7. 100% body Verdana -> share 0.5, off, verdict off-taste even with other 3 match");
  }

  // 8. Heading family declared and failed
  {
    const facts = makeOnTasteFacts();
    facts.elements[1]!.fontFailed = true;
    const judged = judgeTaste(facts, targets, "html");
    assert.deepEqual(judged.issues.map((i) => i.id), ["font-not-loaded:Georgia"]);
    assert.equal(judged.issues[0]!.fixes.length, 0);
    log("A8. declared heading font failed -> font-not-loaded:Georgia with no fix");
  }

  // 9. Two of four sections tighter than minimum
  {
    const facts = makeOnTasteFacts({
      sections: [makeSection(1, 20, 20), makeSection(2, 24, 24), makeSection(3, 80, 80), makeSection(4, 96, 96)],
    });
    const judged = judgeTaste(facts, targets, "html");
    assert.equal(judged.readings[2]!.state, "off");
    assert.ok(
      judged.readings[2]!.reading.startsWith("2 of 4 sections have between 56 and 180 px"),
      `unexpected spacing reading: ${judged.readings[2]!.reading}`,
    );
    assert.equal(judged.issues.length, 2);
    for (const issue of judged.issues) {
      assert.equal(issue.fixes.length, 1);
      assert.equal(issue.fixes[0]!.kind, "css");
      if (issue.fixes[0]!.kind === "css") {
        assert.deepEqual(issue.fixes[0]!.declarations, { "padding-top": "56px", "padding-bottom": "56px" });
      }
    }
    log("A9. 2 of 4 tight sections -> off, reading matches, fixes set both paddings to 56px");
  }

  // 10. 16 px radius on three cards
  {
    const facts = makeOnTasteFacts();
    for (const el of facts.elements) {
      if (el.tag === "article") el.radius = 16;
    }
    const judged = judgeTaste(facts, targets, "html");
    assert.deepEqual(judged.issues.map((i) => i.id), ["radius:16"]);
    assert.equal(judged.issues[0]!.count, 3);
    log("A10. 16px radius on 3 cards -> radius:16 with count 3");
  }

  // 11. Shadows on two cards
  {
    const facts = makeOnTasteFacts();
    const cards = facts.elements.filter((el) => el.tag === "article");
    cards[0]!.hasShadow = true;
    cards[1]!.hasShadow = true;
    const judged = judgeTaste(facts, targets, "html");
    assert.deepEqual(judged.issues.map((i) => i.id), ["shadow"]);
    assert.ok((judged.shares.shape ?? 1) < 1);
    assert.ok(judged.readings[3]!.reading.includes("2 elements have a shadow; your taste uses none."));
    log("A11. shadows on two cards -> shadow issue, share < 1, reading includes shadow sentence");
  }

  // 12. Shadow on full-width header only, no other shadows
  {
    const facts = makeOnTasteFacts();
    facts.elements.push(
      makeEl({
        key: "body>div>header",
        tag: "header",
        box: { x: 0, y: 0, width: 1440, height: 64 },
        fill: "rgba(250, 250, 248, 1)",
        hasShadow: true,
      }),
    );
    const judged = judgeTaste(facts, targets, "html");
    assert.deepEqual(judged.issues.map((i) => i.id), ["shadow"]);
    assert.ok((judged.shares.shape ?? 1) < 1);
    log("A12. shadow on full-width header only -> shadow issue, shape share < 1");
  }

  // 13. White text on an accent fill
  {
    const facts = makeOnTasteFacts();
    facts.elements.push(
      makeEl({
        key: "body>div>button",
        tag: "button",
        box: { x: 48, y: 200, width: 160, height: 44 },
        fill: "rgba(75, 87, 219, 1)",
        color: "rgba(255, 255, 255, 1)",
        textLength: 13,
        text: "Start project",
        fontFamily: "Arial",
        fontSize: 14,
        radius: 6,
      }),
    );
    const judged = judgeTaste(facts, targets, "html");
    assert.equal(judged.issues.filter((i) => i.dimension === "palette").length, 0);
    log("A13. white text on accent fill -> no palette issue");
  }

  // 14. Backdrop colour off the palette
  {
    const facts = makeOnTasteFacts({
      backdrop: "rgba(220, 38, 38, 1)",
    });
    const judged = judgeTaste(facts, targets, "html");
    const issue = judged.issues.find((i) => i.id === "palette-fill:#dc2626");
    assert.ok(issue, "expected backdrop palette-fill:#dc2626 issue");
    assert.equal(issue.elements[0]?.key, "body");
    log("A14. off-palette backdrop -> palette-fill:#dc2626 on element key body");
  }

  // 15. Empty palette
  {
    const emptyPaletteTaste: TasteProfile = {
      ...baseTaste,
      colorBehavior: {
        ...baseTaste.colorBehavior,
        suggestedColors: { background: "", surface: "", text: "", accent: "" },
      },
    };
    const res = await checkWithFacts(makeOnTasteFacts(), { taste: emptyPaletteTaste });
    assert.equal(res.readings[0]!.state, "skipped");
    assert.ok(res.readings[0]!.reading.length > 0);
    assert.equal(res.verdict, "on-taste");
    log("A15. empty palette -> palette omitted with reason, verdict comes from other three");
  }

  // 16. Nothing measurable
  {
    const emptyTargets = {
      palette: [],
      headingFont: null,
      bodyFont: null,
      sectionPadding: { min: 56, max: 180 },
      radius: { min: 0, max: 12 },
      noShadow: false,
    };
    const emptyFacts = makeOnTasteFacts({ elements: [], sections: [] });
    assert.throws(
      () => judgeTaste(emptyFacts, emptyTargets, "html"),
      (err: unknown) =>
        err instanceof TasteCheckRefusal &&
        err.message === "The taste profile has nothing this check can measure",
    );
    log("A16. nothing measurable -> throws TasteCheckRefusal");
  }

  // 17. Order: 60% wrong body font before 10%; ties sort by id
  {
    const facts = makeOnTasteFacts({
      elements: [
        makeEl({ key: "body>div", box: { x: 0, y: 0, width: 1440, height: 1200 }, fill: "rgba(250, 250, 248, 1)" }),
        makeEl({ key: "body>div>p:nth-of-type(1)", tag: "p", box: { x: 0, y: 0, width: 200, height: 24 }, textLength: 10, color: "rgba(26, 26, 26, 1)", fontFamily: "Courier", fontSize: 16 }),
        makeEl({ key: "body>div>p:nth-of-type(2)", tag: "p", box: { x: 0, y: 30, width: 200, height: 24 }, textLength: 60, color: "rgba(26, 26, 26, 1)", fontFamily: "Verdana", fontSize: 16 }),
        makeEl({ key: "body>div>p:nth-of-type(3)", tag: "p", box: { x: 0, y: 60, width: 200, height: 24 }, textLength: 10, color: "rgba(26, 26, 26, 1)", fontFamily: "Brush", fontSize: 16 }),
        makeEl({ key: "body>div>p:nth-of-type(4)", tag: "p", box: { x: 0, y: 90, width: 200, height: 24 }, textLength: 20, color: "rgba(26, 26, 26, 1)", fontFamily: "Arial", fontSize: 16 }),
      ],
    });
    const judged = judgeTaste(facts, targets, "html");
    assert.deepEqual(
      judged.issues.map((i) => i.id),
      ["font-body:Verdana", "font-body:Brush", "font-body:Courier"],
    );
    log("A17. issue order: 60% wrong font before 10%; ties broken by id");
  }

  // 18. No grade
  {
    const facts = makeOnTasteFacts();
    facts.elements.push(
      makeEl({ key: "body>div>aside", box: { x: 0, y: 0, width: 300, height: 200 }, fill: "rgba(253, 230, 138, 1)", radius: 24, hasShadow: true }),
    );
    const res = await checkWithFacts(facts);
    for (const r of res.readings) {
      assert.ok(!/score/i.test(r.reading), `reading contains "score": ${r.reading}`);
      assert.ok(!r.reading.includes("/100"), `reading contains "/100": ${r.reading}`);
    }
    assertNoForbiddenKeys(res);
    log("A18. no grade: readings have no score or /100; result has no forbidden keys at any depth");
  }

  // 19. Issue cap (40 distinct off-palette colours)
  {
    const els: PageElement[] = [];
    for (let i = 0; i < 40; i++) {
      // Spread hues across distinct saturated colours well away from the base palette.
      const r = 180 + (i % 7) * 10;
      const g = 30 + Math.floor(i / 7) * 35;
      const b = 20 + (i % 5) * 15;
      els.push(
        makeEl({
          key: `body>div>div:nth-of-type(${i + 1})`,
          box: { x: (i % 8) * 100, y: Math.floor(i / 8) * 100, width: 80, height: 80 },
          fill: `rgba(${r}, ${g}, ${b}, 1)`,
          radius: 8,
        }),
      );
    }
    const facts = makeOnTasteFacts({ elements: els });
    const judged = judgeTaste(facts, targets, "html");
    assert.equal(judged.issues.length, 25);
    assert.equal(judged.moreIssues, 15);
    assert.equal(judged.allIssueIds.length, 40);
    log("A19. issue cap: 40 distinct off-palette fills -> 25 issues, moreIssues 15, 40 allIssueIds");
  }

  // 20. Artboard mode fixes
  {
    const facts = makeOnTasteFacts({
      elements: [
        makeEl({ key: "body>div>div:nth-of-type(1)", nodeId: "node-card-1", box: { x: 0, y: 0, width: 200, height: 100 }, fill: "rgba(51, 85, 255, 1)", radius: 8 }),
        makeEl({ key: "body>div>div:nth-of-type(2)", box: { x: 220, y: 0, width: 200, height: 100 }, fill: "rgba(51, 85, 255, 1)", radius: 8 }),
      ],
    });
    const judged = judgeTaste(facts, targets, "artboard");
    assert.equal(judged.issues.length, 1);
    assert.equal(judged.issues[0]!.count, 2);
    assert.equal(judged.issues[0]!.fixes.length, 1);
    assert.deepEqual(judged.issues[0]!.fixes[0], {
      kind: "patch_node",
      nodeId: "node-card-1",
      style: { background: "#4b57db" },
    });
    assert.ok(judged.issues.every((i) => i.fixes.every((f) => f.kind !== "css")));
    log("A20. artboard mode: nodeId gets patch_node fix, missing nodeId gets none, no css fix");
  }

  // 21. Verdict and structure
  {
    const softTree: DesignNode = {
      id: "root",
      type: "frame",
      name: "Page",
      style: { width: 1440, display: "flex", flexDirection: "column", background: "#FAFAF8" },
      children: [
        {
          id: "sec-1",
          type: "frame",
          name: "Hero",
          style: { width: "fill", padding: { top: 80, right: 48, bottom: 80, left: 48 }, background: "#FAFAF8" },
          children: [
            { id: "h1", type: "text", name: "H1", style: { fontFamily: "Georgia", fontSize: 36, foreground: "#1A1A1A" }, content: { text: "No button CTA triggers soft cta finding" } },
          ],
        },
      ],
    };
    const softRes = await checkTaste({
      taste: baseTaste,
      source: { kind: "artboard", tree: softTree, width: 1440 },
      measure: async () => ({ facts: makeOnTasteFacts(), overflow: [] }),
    });
    assert.ok(softRes.readings.every((r) => r.state === "match"));
    assert.ok(softRes.structure.length > 0 && softRes.structure.every((s) => s.severity === "soft"));
    assert.equal(softRes.verdict, "close");

    const hardTaste: TasteProfile = { ...baseTaste, avoid: ["pricing"] };
    const hardTree: DesignNode = {
      ...softTree,
      children: [
        {
          id: "sec-pricing",
          type: "frame",
          name: "Pricing",
          style: { width: "fill", padding: { top: 80, right: 48, bottom: 80, left: 48 }, background: "#FAFAF8" },
          children: [
            { id: "p-title", type: "text", name: "Pricing", style: { fontFamily: "Georgia", fontSize: 36, foreground: "#1A1A1A" }, content: { text: "Pricing plans" } },
          ],
        },
      ],
    };
    const hardRes = await checkTaste({
      taste: hardTaste,
      source: { kind: "artboard", tree: hardTree, width: 1440 },
      measure: async () => ({ facts: makeOnTasteFacts(), overflow: [] }),
    });
    assert.ok(hardRes.readings.every((r) => r.state === "match"));
    assert.ok(hardRes.structure.some((s) => s.severity === "hard"));
    assert.equal(hardRes.verdict, "off-taste");
    log("A21. verdict + structure: all 4 match + soft structure -> close; hard structure -> off-taste");
  }

  // 22. Determinism
  {
    const facts = makeOnTasteFacts();
    facts.elements.push(
      makeEl({ key: "body>div>aside", box: { x: 0, y: 0, width: 300, height: 200 }, fill: "rgba(253, 230, 138, 1)", radius: 24 }),
    );
    const first = judgeTaste(facts, targets, "html");
    const second = judgeTaste(facts, targets, "html");
    assert.deepEqual(first, second);
    log("A22. determinism: judging identical facts twice gives deeply equal results");
  }

  // 23. Compared
  {
    const twoIssueFacts = makeOnTasteFacts({
      sections: [makeSection(1, 20, 20), makeSection(2, 80, 80), makeSection(3, 80, 80), makeSection(4, 80, 80)],
    });
    twoIssueFacts.elements.push(
      makeEl({ key: "body>div>aside", box: { x: 0, y: 0, width: 200, height: 100 }, fill: "rgba(253, 230, 138, 1)", radius: 8 }),
    );
    const first = await checkWithFacts(twoIssueFacts);
    const firstIds = first.issues.map((i) => i.id);
    assert.equal(firstIds.length, 2);

    // Fix only the palette issue; keep section 1 tight.
    const oneFixedFacts = makeOnTasteFacts({
      sections: [makeSection(1, 20, 20), makeSection(2, 80, 80), makeSection(3, 80, 80), makeSection(4, 80, 80)],
    });
    const longPrevId = "x".repeat(400);
    const second = await checkWithFacts(oneFixedFacts, {
      previousIssueIds: [...firstIds, longPrevId],
    });
    assert.ok(second.compared);
    assert.deepEqual(second.compared.resolved, ["palette-fill:#fde68a"]);
    assert.deepEqual(second.compared.remaining, ["section-padding:body>div>main>section:nth-of-type(1)"]);
    assert.deepEqual(second.compared.added, []);
    log("A23. compared: resolved holds only fixed issue; 400-char previous id dropped without refusal");
  }

  // 24. Empty fontFamily never matches expected fonts
  {
    const facts = makeOnTasteFacts();
    facts.elements[1]!.fontFamily = "";
    facts.elements[2]!.fontFamily = "   ";
    const judged = judgeTaste(facts, targets, "html");
    assert.ok(judged.issues.some((i) => i.id === "font-heading:"));
    assert.ok(judged.issues.some((i) => i.id === "font-body:   "));
    assertApprox(judged.shares.typography, 0, "empty fontFamily typography share");
    log("A24. empty fontFamily does not match expected heading or body font");
  }

  // 25. Tailwind CDN script preceded by data-src attribute is still refused
  {
    const maskedHtml = `<!DOCTYPE html><html><head><script data-src="foo" src="https://cdn.tailwindcss.com"></script></head><body><div id="root"><h1>Hi</h1></div></body></html>`;
    await assert.rejects(
      () =>
        checkTaste({
          taste: baseTaste,
          source: { kind: "html", html: maskedHtml },
          measure: async () => {
            throw new Error("should not load page");
          },
        }),
      (err: unknown) =>
        err instanceof TasteCheckRefusal &&
        err.message === "this page relies on the Tailwind CDN script, which does not run here; send compiled CSS",
    );
    log("A25. <script data-src=... src=cdn.tailwindcss.com> refused before loading");
  }

  // 26. Cross-tool taste target parity when project has canvas references (Bug #20)
  {
    const refUrl = "https://cdn.example.com/studio-editorial-ref.png";
    const refHash = createHash("sha256").update(refUrl).digest("hex");
    const canvasItems: CanvasItem[] = [
      {
        id: "ref-editorial-1",
        kind: "reference",
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        zIndex: 0,
        locked: false,
        imageUrl: refUrl,
        contentHash: refHash,
        weight: "primary",
        roles: ["color", "typography", "layout"],
      },
    ];

    const makeSwatch = (hex: string, area: number, role: "background" | "text" | "accent") => ({
      hex,
      oklab: rgbToOklab(...hexToRgb(hex)),
      area,
      role,
    });

    const snapshot: DesignMemorySnapshot = {
      projectId: "proj-parity",
      brief: {
        id: "brief-1",
        projectId: "proj-parity",
        version: 1,
        createdAt: 1735689600000,
        goal: "Minimal studio portfolio",
        outputType: "marketing-site",
        outputTypeConfidence: 0.9,
        references: [
          {
            assetId: "ref-editorial-1",
            weight: "primary",
            roles: ["color", "typography", "layout"],
          },
        ],
        constraints: [],
        conflicts: [],
        questions: [],
      },
      preferences: [],
      tasteLayers: [],
      tokenSets: [],
      referenceAnalyses: [
        {
          assetHash: refHash,
          analyzerVersion: ANALYZER_VERSION,
          confidence: 0.92,
          measured: {
            palette: {
              swatches: [
                makeSwatch("#F6F1E7", 0.62, "background"),
                makeSwatch("#161614", 0.24, "text"),
                makeSwatch("#C84B31", 0.14, "accent"),
              ],
              sampleCount: 9216,
              confidence: 0.92,
            },
          },
          perceived: {
            assetId: refHash,
            composition: { referenceType: "editorial", density: "sparse" },
            qualities: [],
            mode: "light",
            confidence: 0.92,
          },
        },
      ],
    };

    const sharedDeps = {
      auth: {},
      projectId: "proj-parity",
      loadDesignState: async () => ({
        tasteProfile: baseTaste,
        designTokens: defaultDesignTokens(),
        tasteUpdatedAt: null,
        tokensUpdatedAt: null,
        updatedAt: 0,
      }),
      loadPreferences: async () => [],
      loadSnapshot: async () => snapshot,
      loadReferenceAnalysis: async () => null,
    };

    // Without references (old bug): reference-measured palette is lost.
    const withoutRefs = await loadEffectiveAgentDesignState(sharedDeps);
    const targetsWithoutRefs = tasteTargets(withoutRefs.effectiveTaste!, {
      layered: withoutRefs.layeredTaste,
    }).targets;
    assert.ok(
      !targetsWithoutRefs.palette.includes("#c84b31"),
      "without canvas references, reference-measured accent is missing",
    );

    // Sync references (check-taste artboardId / critique-design)
    const hints = extractEffectiveReferenceHints(canvasItems);
    const artboardState = await loadEffectiveAgentDesignState({
      ...sharedDeps,
      references: hints,
    });
    const artboardTargets = tasteTargets(artboardState.effectiveTaste!, {
      layered: artboardState.layeredTaste,
    }).targets;

    // Async references (design-brief / check-taste targetsOnly / check-taste html)
    const briefState = await loadEffectiveAgentDesignState({
      ...sharedDeps,
      fidelityMode: "balanced",
      references: Promise.resolve(hints),
    });
    const brief = buildAgentDesignBrief({
      tasteProfile: briefState.effectiveTaste,
      designTokens: briefState.effectiveTokens,
      tokensAlreadyLayered: true,
      layeredTaste: briefState.layeredTaste,
      fidelityMode: "balanced",
    });

    const targetsOnlyState = await loadEffectiveAgentDesignState({
      ...sharedDeps,
      references: Promise.resolve(hints),
    });
    const targetsOnlyTargets = tasteTargets(targetsOnlyState.effectiveTaste!, {
      layered: targetsOnlyState.layeredTaste,
    }).targets;

    const htmlState = await loadEffectiveAgentDesignState({
      ...sharedDeps,
      references: Promise.resolve(hints),
    });
    const htmlTargets = tasteTargets(htmlState.effectiveTaste!, {
      layered: htmlState.layeredTaste,
    }).targets;

    assert.ok(
      artboardTargets.palette.includes("#c84b31"),
      "canvas reference measured accent #c84b31 is reflected in tasteTargets",
    );
    assert.deepEqual(brief.targets, artboardTargets, "design-brief matches check-taste(artboardId)");
    assert.deepEqual(targetsOnlyTargets, artboardTargets, "check-taste(targetsOnly) matches check-taste(artboardId)");
    assert.deepEqual(htmlTargets, artboardTargets, "check-taste(html) matches check-taste(artboardId)");

    // Graceful fallback when project has no canvas (empty or rejected references promise)
    const noCanvasState = await loadEffectiveAgentDesignState({
      ...sharedDeps,
      references: Promise.reject(new Error("no canvas")).catch(() => []),
    });
    assert.ok(noCanvasState.effectiveTaste, "handles missing canvas gracefully with empty references");

    // Verify route wiring: design-brief and ALL branches of check-taste pass references into loadEffectiveAgentDesignState.
    const briefRouteSrc = readFileSync(
      path.join(process.cwd(), "app/api/agent/design-brief/route.ts"),
      "utf8",
    );
    const checkTasteRouteSrc = readFileSync(
      path.join(process.cwd(), "app/api/agent/check-taste/route.ts"),
      "utf8",
    );
    assert.match(briefRouteSrc, /extractEffectiveReferenceHints\(/, "design-brief extracts canvas reference hints");
    assert.match(
      briefRouteSrc,
      /loadEffectiveAgentDesignState\(\{[\s\S]*?references:/,
      "design-brief passes references to loadEffectiveAgentDesignState",
    );
    assert.match(checkTasteRouteSrc, /extractEffectiveReferenceHints\(/, "check-taste extracts canvas reference hints");
    const checkTasteCalls = [...checkTasteRouteSrc.matchAll(/loadEffectiveAgentDesignState\(\{[\s\S]*?\}\)/g)];
    assert.equal(checkTasteCalls.length, 2, "check-taste has both artboard and targetsOnly/html loadEffectiveAgentDesignState calls");
    for (const match of checkTasteCalls) {
      assert.match(match[0], /\breferences:/, "every check-taste loadEffectiveAgentDesignState call passes references");
    }

    log("A26. design-brief, check-taste(targetsOnly/html/artboardId) compute identical taste targets with canvas references");
  }
}

// ─── Part B: browser cases ──────────────────────────────────────────────────

function applyCssFixesToHtml(html: string, result: TasteCheckResult): string {
  const rules: string[] = [];
  for (const issue of result.issues) {
    for (const fix of issue.fixes) {
      if (fix.kind !== "css") continue;
      const decls = Object.entries(fix.declarations)
        .map(([prop, val]) => `${prop}: ${val} !important;`)
        .join(" ");
      rules.push(`${fix.selector} { ${decls} }`);
    }
  }
  const styleBlock = `<style>\n${rules.join("\n")}\n</style>`;
  return html.includes("</head>") ? html.replace("</head>", `${styleBlock}\n</head>`) : `${html}\n${styleBlock}`;
}

function patchNodeInTree(tree: DesignNode, nodeId: string, style: Record<string, unknown>): DesignNode {
  const clone = structuredClone(tree);
  const walk = (node: DesignNode) => {
    if (node.id === nodeId) {
      node.style = { ...node.style, ...style };
    }
    node.children?.forEach(walk);
  };
  walk(clone);
  return clone;
}

async function assertUniqueSelectorsInBrowser(html: string, keys: string[]): Promise<void> {
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await lockDownPage(page, "design");
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    await setContentAndWaitForIdle(page, withRenderCsp(html, "design"), 15_000);
    const counts = await page.evaluate(
      (selectors: string[]) => selectors.map((sel) => ({ sel, count: document.querySelectorAll(sel).length })),
      keys,
    );
    for (const { sel, count } of counts) {
      assert.equal(count, 1, `selector "${sel}" matched ${count} elements instead of 1`);
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const res = await fn();
  const elapsedMs = Date.now() - started;
  assert.ok(elapsedMs < 10_000, `${label} took ${elapsedMs}ms (>= 10,000ms)`);
  return res;
}

async function runPartB() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    log("SKIP Part B (browser cases) because STUDIO_OS_DISABLE_SCREENSHOT=true");
    return;
  }

  const captured: { facts: PageFacts | null } = { facts: null };
  const spyMeasure: typeof measurePage = async (args) => {
    const res = await measurePage(args);
    captured.facts = res.facts;
    return res;
  };

  // B1. on-taste.html
  {
    const html = readFixture("on-taste.html");
    const res = await timed("on-taste.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html }, measure: spyMeasure }),
    );
    assert.equal(res.verdict, "on-taste");
    assert.equal(res.issues.length, 0);
    assert.equal(captured.facts?.sections.length, 4, "expected 4 sections in on-taste.html");
    assert.equal(res.responsive.length, 0);
    log("B1. on-taste.html -> on-taste, 0 issues, 4 sections, 0 responsive entries");
  }

  // B2. off-palette.html
  let offPaletteFirst: TasteCheckResult;
  {
    const html = readFixture("off-palette.html");
    offPaletteFirst = await timed("off-palette.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    assert.ok(offPaletteFirst.issues.length > 0);
    assert.ok(offPaletteFirst.issues.every((i) => i.dimension === "palette"));
    assert.equal(offPaletteFirst.verdict, "off-taste");
    const keys = offPaletteFirst.issues.flatMap((i) => i.elements.map((e) => e.key));
    await assertUniqueSelectorsInBrowser(html, keys);
    log("B2. off-palette.html -> palette issues only, off-taste, every key matches 1 element");
  }

  // B3. wrong-font.html
  let wrongFontFirst: TasteCheckResult;
  {
    const html = readFixture("wrong-font.html");
    wrongFontFirst = await timed("wrong-font.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    assert.ok(wrongFontFirst.issues.length > 0);
    assert.ok(wrongFontFirst.issues.every((i) => i.dimension === "typography"));
    assert.equal(wrongFontFirst.verdict, "off-taste");
    log("B3. wrong-font.html -> typography issues only, off-taste");
  }

  // B4. tight.html
  let tightFirst: TasteCheckResult;
  {
    const html = readFixture("tight.html");
    tightFirst = await timed("tight.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    assert.ok(tightFirst.issues.length > 0);
    assert.ok(tightFirst.issues.every((i) => i.dimension === "spacing"));
    assert.equal(tightFirst.verdict, "off-taste");
    log("B4. tight.html -> spacing issues only, off-taste");
  }

  // B5. nested.html
  {
    const html = readFixture("nested.html");
    const res = await timed("nested.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html }, measure: spyMeasure }),
    );
    assert.equal(captured.facts?.sections.length, 4);
    assert.equal(captured.facts?.elements[0]?.key, "body");
    assert.equal(res.verdict, "on-taste");
    log("B5. nested.html -> 4 sections found two wrappers deep, root is body");
  }

  // B6. oklch.html
  {
    const html = readFixture("oklch.html");
    const res = await timed("oklch.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html }, measure: spyMeasure }),
    );
    assert.equal(res.issues.filter((i) => i.dimension === "palette").length, 0);
    const facts = captured.facts;
    assert.ok(facts && facts.elements.length > 0);
    for (const el of facts.elements) {
      if (el.textLength > 0) {
        assert.ok(el.color && parseColor(el.color), `unread text color on ${el.key}: ${el.color}`);
      }
      if (el.fill) {
        assert.ok(parseColor(el.fill), `unread fill color on ${el.key}: ${el.fill}`);
      }
    }
    assert.equal(res.verdict, "on-taste");
    log("B6. oklch.html -> oklch() and color-mix() decoded cleanly, no palette issue");
  }

  // B7. backdrop.html
  {
    const html = readFixture("backdrop.html");
    const res = await timed("backdrop.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    const backdropIssue = res.issues.find((i) => i.dimension === "palette" && i.elements.some((e) => e.key === "body"));
    assert.ok(backdropIssue, "expected palette issue on body for backdrop.html");
    log("B7. backdrop.html -> palette issue on element key body");
  }

  // B8. font-failed.html
  {
    const html = readFixture("font-failed.html");
    const res = await timed("font-failed.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    const failedIssue = res.issues.find((i) => i.id === "font-not-loaded:Georgia");
    assert.ok(failedIssue, `expected font-not-loaded:Georgia, got ${res.issues.map((i) => i.id).join(", ")}`);
    assert.equal(failedIssue.fixes.length, 0);
    log("B8. font-failed.html -> font-not-loaded:Georgia with no fix");
  }

  // B9. overflow.html
  {
    const html = readFixture("overflow.html");
    const res = await timed("overflow.html", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    assert.deepEqual(
      res.responsive.map((r) => r.width),
      [768, 390],
    );
    for (const entry of res.responsive) {
      assert.ok(entry.overflowPx > 0);
      assert.equal(entry.element, "body>div>main>section:nth-of-type(1)>div");
    }
    log("B9. overflow.html -> responsive entries at 768 and 390 only, exact key for 900px block");
  }

  // B10. script-only.html
  {
    const html = readFixture("script-only.html");
    await assert.rejects(
      () => timed("script-only.html", () => checkTaste({ taste: baseTaste, source: { kind: "html", html } })),
      (err: unknown) =>
        err instanceof TasteCheckRefusal &&
        err.message.includes("the page rendered empty; scripts do not run here"),
    );
    log("B10. script-only.html -> refused with rendered-empty message");
  }

  // B11. tailwind-cdn.html & meta-refresh.html (refused before loading)
  {
    let measureCalled = false;
    const failIfCalled: typeof measurePage = async () => {
      measureCalled = true;
      throw new Error("should not load page");
    };
    await assert.rejects(
      () =>
        checkTaste({
          taste: baseTaste,
          source: { kind: "html", html: readFixture("tailwind-cdn.html") },
          measure: failIfCalled,
        }),
      (err: unknown) =>
        err instanceof TasteCheckRefusal &&
        err.message === "this page relies on the Tailwind CDN script, which does not run here; send compiled CSS",
    );
    await assert.rejects(
      () =>
        checkTaste({
          taste: baseTaste,
          source: { kind: "html", html: readFixture("meta-refresh.html") },
          measure: failIfCalled,
        }),
      (err: unknown) =>
        err instanceof TasteCheckRefusal && err.message === "meta refresh is not allowed",
    );
    assert.equal(measureCalled, false);
    log("B11. tailwind-cdn.html and meta-refresh.html -> refused before loading with exact messages");
  }

  // B12. Bad selectors
  {
    const html = readFixture("on-taste.html");
    await assert.rejects(
      () =>
        timed("bad-selector-syntax", () =>
          checkTaste({ taste: baseTaste, source: { kind: "html", html, rootSelector: "][" } }),
        ),
      (err: unknown) =>
        err instanceof TasteCheckRefusal && err.message.includes("not a valid selector"),
    );
    await assert.rejects(
      () =>
        timed("bad-selector-missing", () =>
          checkTaste({ taste: baseTaste, source: { kind: "html", html, rootSelector: "#nope" } }),
        ),
      (err: unknown) =>
        err instanceof TasteCheckRefusal && err.message.includes("no element matches"),
    );
    log("B12. bad selectors -> '][' and '#nope' refused with exact messages");
  }

  // B13. Fix loop: off-palette.html, wrong-font.html, tight.html
  {
    const pairs: Array<[string, TasteCheckResult]> = [
      ["off-palette.html", offPaletteFirst],
      ["wrong-font.html", wrongFontFirst],
      ["tight.html", tightFirst],
    ];
    for (const [name, first] of pairs) {
      const original = readFixture(name);
      const patched = applyCssFixesToHtml(original, first);
      const firstIds = first.issues.map((i) => i.id);
      const second = await timed(`fix-loop:${name}`, () =>
        checkTaste({
          taste: baseTaste,
          source: { kind: "html", html: patched },
          previousIssueIds: firstIds,
        }),
      );
      assert.equal(second.verdict, "on-taste", `${name} after fix loop: verdict=${second.verdict}, issues=${JSON.stringify(second.issues)}`);
      assert.ok(second.compared);
      for (const id of firstIds) {
        assert.ok(second.compared.resolved.includes(id), `${name}: expected ${id} in resolved`);
      }
      assert.equal(second.compared.remaining.length, 0, `${name}: expected 0 remaining issues`);
    }
    log("B13. fix loop: off-palette, wrong-font, tight all resolve to on-taste from returned CSS fixes");
  }

  // B14. Artboard: off-palette button resolved via patch_node fix
  {
    const tree: DesignNode = {
      id: "ab-root",
      type: "frame",
      name: "Landing",
      style: { width: 1440, display: "flex", flexDirection: "column", background: "#FAFAF8" },
      children: [
        {
          id: "ab-hero",
          type: "frame",
          name: "Hero",
          style: {
            width: "fill",
            display: "flex",
            flexDirection: "column",
            gap: 16,
            padding: { top: 80, right: 48, bottom: 80, left: 48 },
            background: "#FAFAF8",
          },
          children: [
            {
              id: "ab-h1",
              type: "text",
              name: "Headline",
              style: { fontFamily: "Georgia", fontSize: 40, foreground: "#1A1A1A" },
              content: { text: "Calm systems for clear interfaces" },
            },
            {
              id: "ab-p1",
              type: "text",
              name: "Lead",
              style: { fontFamily: "Arial", fontSize: 16, foreground: "#1A1A1A" },
              content: { text: "Every surface stays anchored to one deliberate specification." },
            },
            {
              id: "ab-cta",
              type: "button",
              name: "Primary CTA",
              style: {
                width: 180,
                height: 44,
                background: "#3355FF",
                foreground: "#FFFFFF",
                fontFamily: "Arial",
                fontSize: 14,
                borderRadius: 6,
                padding: { top: 10, right: 20, bottom: 10, left: 20 },
              },
              content: { label: "Start project" },
            },
          ],
        },
        {
          id: "ab-details",
          type: "frame",
          name: "Details",
          style: {
            width: "fill",
            display: "flex",
            flexDirection: "column",
            gap: 16,
            padding: { top: 80, right: 48, bottom: 80, left: 48 },
            background: "#FAFAF8",
          },
          children: [
            {
              id: "ab-h2",
              type: "text",
              name: "Subhead",
              style: { fontFamily: "Georgia", fontSize: 32, foreground: "#1A1A1A" },
              content: { text: "Measured foundations" },
            },
            {
              id: "ab-p2",
              type: "text",
              name: "Body",
              style: { fontFamily: "Arial", fontSize: 16, foreground: "#1A1A1A" },
              content: { text: "Checked deterministically against the stored taste profile." },
            },
          ],
        },
      ],
    };

    const first = await timed("artboard-first", () =>
      checkTaste({ taste: baseTaste, source: { kind: "artboard", tree, width: 1440 } }),
    );
    const btnIssue = first.issues.find((i) => i.id === "palette-fill:#3355ff");
    assert.ok(btnIssue, `expected palette-fill:#3355ff, got ${JSON.stringify(first.issues)}`);
    assert.ok(btnIssue.elements.some((e) => e.nodeId === "ab-cta"));
    const patchFix = btnIssue.fixes.find((f) => f.kind === "patch_node" && f.nodeId === "ab-cta");
    assert.ok(patchFix && patchFix.kind === "patch_node");
    assert.deepEqual(patchFix.style, { background: "#4b57db" });

    const patchedTree = patchNodeInTree(tree, patchFix.nodeId, patchFix.style);
    const second = await timed("artboard-patched", () =>
      checkTaste({
        taste: baseTaste,
        source: { kind: "artboard", tree: patchedTree, width: 1440 },
        previousIssueIds: first.issues.map((i) => i.id),
      }),
    );
    assert.deepEqual(second.structure, []);
    assert.equal(second.verdict, "on-taste");
    assert.ok(second.compared?.resolved.includes("palette-fill:#3355ff"));

    // Tight-padded 2-section artboard must report each section's own nodeId (ab-hero / ab-details), not ab-root.
    const tightArtboard = structuredClone(patchedTree);
    for (const sec of tightArtboard.children ?? []) {
      sec.style = { ...sec.style, padding: { top: 16, right: 48, bottom: 16, left: 48 } };
      if (sec.id === "ab-details") {
        sec.children = [
          ...(sec.children ?? []),
          {
            id: "ab-p3",
            type: "text",
            name: "Extra body",
            style: { fontFamily: "Arial", fontSize: 16, foreground: "#1A1A1A" },
            content: { text: "Additional line so the second section exceeds 120px height at 16px padding." },
          },
        ];
      }
    }
    const tightAbRes = await timed("artboard-tight-sections", () =>
      checkTaste({ taste: baseTaste, source: { kind: "artboard", tree: tightArtboard, width: 1440 } }),
    );
    const spacingIssues = tightAbRes.issues.filter((i) => i.dimension === "spacing");
    const sectionNodeIds = spacingIssues.map((i) => i.elements[0]?.nodeId).sort();
    assert.deepEqual(
      sectionNodeIds,
      ["ab-details", "ab-hero"],
      `expected section nodeIds [ab-details, ab-hero], got ${JSON.stringify(sectionNodeIds)}`,
    );
    log("B14. artboard: off-palette button resolves via patch_node; tight sections report own nodeIds (not ab-root)");
  }

  // B15. Artboard structure: editorial-brand with card grid
  {
    const editorialTaste: TasteProfile = {
      ...baseTaste,
      archetypeMatch: "editorial-brand",
      layoutBias: { ...baseTaste.layoutBias, sectionFlow: "editorial-grid" },
      imageTreatment: { ...baseTaste.imageTreatment, style: "editorial" },
    };
    const makeCard = (idx: number): DesignNode => ({
      id: `card-${idx}`,
      type: "frame",
      name: `Card ${idx}`,
      style: {
        width: "fill",
        background: "#FFFFFF",
        borderRadius: 8,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
        display: "flex",
        flexDirection: "column",
        gap: 8,
      },
      children: [
        { id: `card-${idx}-t`, type: "text", name: "Title", style: { fontFamily: "Georgia", fontSize: 28, foreground: "#1A1A1A" }, content: { text: `Feature ${idx}` } },
        { id: `card-${idx}-b`, type: "text", name: "Body", style: { fontFamily: "Arial", fontSize: 16, foreground: "#1A1A1A" }, content: { text: "Card body copy." } },
      ],
    });
    const gridTree: DesignNode = {
      id: "ed-root",
      type: "frame",
      name: "Editorial Page",
      style: { width: 1440, display: "flex", flexDirection: "column", background: "#FAFAF8" },
      children: [
        {
          id: "ed-grid",
          type: "frame",
          name: "Feature Grid",
          style: {
            width: "fill",
            display: "grid",
            gridTemplate: "repeat(3, 1fr)",
            gap: 24,
            padding: { top: 80, right: 48, bottom: 80, left: 48 },
            background: "#FAFAF8",
          },
          children: [makeCard(1), makeCard(2), makeCard(3)],
        },
      ],
    };

    const res = await timed("artboard-structure", () =>
      checkTaste({ taste: editorialTaste, source: { kind: "artboard", tree: gridTree, width: 1440 } }),
    );
    assert.ok(
      res.structure.some(
        (s) => s.severity === "hard" && s.message === "Editorial/portfolio intent but card grid detected",
      ),
      `expected hard card-grid structure finding, got ${JSON.stringify(res.structure)}`,
    );
    assert.equal(res.verdict, "off-taste");
    log("B15. artboard structure: editorial-brand card grid yields hard finding and verdict off-taste");
  }

  // B16. Same input twice -> deeply equal results
  {
    const html = readFixture("off-palette.html");
    const first = await timed("determinism-1", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    const second = await timed("determinism-2", () =>
      checkTaste({ taste: baseTaste, source: { kind: "html", html } }),
    );
    assert.deepEqual(first, second);
    log("B16. same input twice -> deeply equal results");
  }

  // B17. Prerender lockdown: listener sees 0 connections
  {
    let connections = 0;
    const server = createServer((_req, res) => {
      res.statusCode = 200;
      res.end("ok");
    });
    server.on("connection", () => {
      connections++;
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const baseHtml = readFixture("on-taste.html");
      const withPrerender = baseHtml.replace(
        "</head>",
        `<link rel="prerender" href="http://127.0.0.1:${port}/">\n</head>`,
      );
      const res = await timed("prerender", () =>
        checkTaste({ taste: baseTaste, source: { kind: "html", html: withPrerender } }),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(res.verdict, "on-taste");
      assert.equal(connections, 0, `prerender listener saw ${connections} connections`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    log("B17. prerender link to loopback listener -> check completes, 0 TCP connections");
  }
}

async function main() {
  await runPartA();
  await runPartB();
  console.log("proof:taste-check passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
