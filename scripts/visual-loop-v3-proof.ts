/**
 * Proof gate 2.6 — visual loop v3 repairs regions, judged independently (mocked render/model/judge).
 *
 * 1. Round 1: the contrast issue is auto-fixed; the section with an unfixable error (image
 *    without alt text) is the only one regenerated; the judge prefers the repair, so it is kept.
 * 2. Round 2: the judge's region note on the footer flags only the footer; the judge prefers
 *    the earlier tree, so the loop stops on regression and keeps round 1's result.
 * 3. Sections nobody flagged are untouched.
 * 4. With no time left the loop does nothing.
 * 5. Clean deterministic checks on round 1 still get a visual critique.
 * 6. With time for a round but not for the critique on top, the critique is skipped.
 * 7. When the critique eats into the round budget, the loop stops before repairing.
 * 8. A critique that never answers is cut off at the time above a round's budget.
 *
 * Run: npm run proof:visual-loop-v3
 */
import assert from "node:assert/strict";
import type { DesignNode } from "../lib/canvas/design-node";
import { runVisualLoopV3, type LoopV3Args } from "../lib/canvas/visual-loop-v3";
import type { RenderedNode } from "../lib/render/types";
import type { JudgeVerdict } from "../lib/verify/judge";

const section = (id: string, children: DesignNode[]): DesignNode => ({ id, type: "frame", name: id, style: { display: "flex", flexDirection: "column", padding: { top: 48, right: 48, bottom: 48, left: 48 }, background: "#FFFFFF" }, children });
const page: DesignNode = {
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", width: 1440 },
  children: [
    section("hero", [{ id: "hero-caption", type: "text", name: "Caption", style: { fontSize: 14, foreground: "#C8C8C8" }, content: { text: "Open daily from 7am" } }]),
    section("features", [{ id: "features-img", type: "image", name: "image", style: { width: 400, height: 300 }, content: { src: "https://example.com/a.jpg" } }]),
    section("footer", [{ id: "footer-text", type: "text", name: "Footer", style: { fontSize: 14, foreground: "#1A1A1A" }, content: { text: "42 Elm Street" } }]),
  ],
};

/** Sections stacked 300px tall; the png encodes the tree so the judge mock can tell trees apart. */
const fakeRender: NonNullable<LoopV3Args["render"]> = async (tree) => {
  const nodes: Record<string, RenderedNode> = {};
  (tree.children ?? []).forEach((child, index) => {
    const visit = (node: DesignNode) => {
      nodes[node.id] = { id: node.id, type: node.type, box: { x: 0, y: index * 300, width: 1440, height: 300 }, overflowX: 0, overflowY: 0, color: node.style.foreground ?? "#000000", backgroundColor: "rgb(255, 255, 255)", overImage: false, fontSize: 16, fontWeight: 400, textLength: 0 };
      node.children?.forEach(visit);
    };
    visit(child);
  });
  return { png: `data:image/png;base64,${Buffer.from(JSON.stringify(tree)).toString("base64")}`, nodes, viewport: { width: 1440, height: 900, deviceScaleFactor: 1 }, document: { width: 1440, height: 900 } };
};

function verdict(winner: string, regionIssues: JudgeVerdict["regionIssues"] = []): JudgeVerdict {
  return { winner, confidence: 0.9, swapConsistent: true, scores: {} as JudgeVerdict["scores"], rationale: "", regionIssues, samples: 2, judgeModel: "openai/gpt-5" };
}

async function main() {
  const regenerated: string[] = [];
  let judgeCalls = 0;
  const result = await runVisualLoopV3({
    tree: page,
    prompt: "A bakery landing page",
    references: [],
    generatorModel: "anthropic/claude-sonnet-4-6",
    viewportWidth: 1440,
    render: fakeRender,
    regenerateSection: async (target, critique) => {
      regenerated.push(target.id);
      if (target.id === "features") {
        assert.match(critique, /Image has no alt text/, "the critique carries the section's errors");
        return { ...target, children: [{ id: "features-img", type: "image", name: "image", style: { width: 400, height: 300 }, content: { src: "https://example.com/a.jpg", alt: "Loaves cooling on a rack" } }] };
      }
      assert.match(critique, /Footer type is too small/, "the critique carries the judge's region note");
      return { ...target, children: [{ id: "footer-text", type: "text", name: "Footer", style: { fontSize: 18, foreground: "#1A1A1A" }, content: { text: "42 Elm Street" } }] };
    },
    judge: async (a) => {
      judgeCalls++;
      // Round 1: prefer the repair and note the footer (rows 600-900 of 900 → bbox y 0.7).
      if (judgeCalls === 1) return verdict(a.id, [{ candidateId: a.id, bbox: [0, 0.7, 1, 0.25], issue: "Footer type is too small." }]);
      return verdict("current");
    },
  });

  // 1 & 2.
  assert.deepEqual(regenerated, ["features", "footer"], "only flagged sections are regenerated, one per round here");
  assert.equal(result.rounds.length, 2);
  assert.deepEqual(result.rounds[0], { round: 1, autoFixes: 1, flaggedSections: ["features"], repairedSections: ["features"], judge: { winner: "repaired", confidence: 0.9, swapConsistent: true }, accepted: true });
  assert.deepEqual(result.rounds[1]!.flaggedSections, ["footer"]);
  assert.equal(result.rounds[1]!.accepted, false);
  assert.equal(result.stopped, "regression");
  console.log(`[proof] 1-2. round 1: ${result.rounds[0]!.autoFixes} auto-fix, repaired [features], judge kept it; round 2: repaired [footer], judge preferred round 1 → stopped on regression`);

  // 3.
  const [hero, features, footer] = result.tree.children!;
  assert.notEqual(hero!.children![0]!.style.foreground, "#C8C8C8", "hero changed only by the contrast auto-fix");
  assert.equal(hero!.children![0]!.content?.text, "Open daily from 7am");
  assert.equal(features!.children![0]!.content?.alt, "Loaves cooling on a rack", "the accepted repair is in the result");
  assert.deepEqual(footer, page.children![2], "the rejected footer repair is not in the result");
  assert.equal(result.tree.children!.length, 3);
  console.log(`[proof] 3. hero text → ${hero!.children![0]!.style.foreground} (auto-fix), features repaired, footer unchanged`);

  // 4.
  const late = await runVisualLoopV3({ tree: page, prompt: "x", references: [], generatorModel: "anthropic/claude-sonnet-4-6", viewportWidth: 1440, render: fakeRender, regenerateSection: async () => null, deadlineAtMs: Date.now() + 30_000, judge: async () => verdict("current") });
  assert.equal(late.stopped, "deadline");
  assert.equal(late.tree, page);
  console.log("[proof] 4. with 30 s left the loop stops before doing anything");

  // 5. Clean deterministic checks on round 1 still invoke visual critique and repair visually flagged sections.
  const cleanPage: DesignNode = {
    id: "clean-page",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [
      section("hero", [{ id: "hero-title", type: "text", name: "Title", style: { fontSize: 48, foreground: "#1A1A1A" }, content: { text: "Quiet studio" } }]),
      section("footer", [{ id: "footer-copy", type: "text", name: "Footer", style: { fontSize: 14, foreground: "#1A1A1A" }, content: { text: "42 Elm Street" } }]),
    ],
  };
  let critiqueCalls = 0;
  const cleanRepaired: string[] = [];
  const critiqued = await runVisualLoopV3({
    tree: cleanPage,
    prompt: "Editorial landing page",
    references: [],
    generatorModel: "anthropic/claude-sonnet-4-6",
    viewportWidth: 1440,
    render: fakeRender,
    critique: async (candidate) => {
      critiqueCalls++;
      // Flag hero (top 300px of 900px → y=0, h=0.3).
      return {
        scores: { intent: 7, craft: 6, hierarchy: 6, originality: 6 },
        rationale: "Hero headline collides with floating thumbnail.",
        regionIssues: [{ candidateId: candidate.id, bbox: [0, 0, 1, 0.3], issue: "Hero headline overlaps image." }],
        judgeModel: "openai/gpt-5",
      };
    },
    regenerateSection: async (target, note) => {
      cleanRepaired.push(target.id);
      assert.match(note, /Hero headline overlaps image/);
      return { ...target, children: [{ id: "hero-title", type: "text", name: "Title", style: { fontSize: 56, foreground: "#1A1A1A" }, content: { text: "Quiet studio, refined" } }] };
    },
    judge: async (a) => verdict(a.id),
  });
  assert.equal(critiqueCalls, 1, "clean round 1 invokes independent visual critique");
  assert.deepEqual(cleanRepaired, ["hero"], "only the visually flagged section is repaired");
  assert.equal(critiqued.rounds[0]!.accepted, true);
  assert.equal(critiqued.tree.children![0]!.children![0]!.content?.text, "Quiet studio, refined");
  console.log("[proof] 5. clean deterministic round 1 invokes visual critique, repairs [hero], and keeps judge-preferred repair");

  // 6. 110 s left: enough for a round (100 s) but not for the critique on top (130 s), so no critique runs.
  let shortCritiqueCalls = 0;
  const short = await runVisualLoopV3({
    tree: cleanPage,
    prompt: "Editorial landing page",
    references: [],
    generatorModel: "anthropic/claude-sonnet-4-6",
    viewportWidth: 1440,
    render: fakeRender,
    deadlineAtMs: Date.now() + 110_000,
    critique: async () => {
      shortCritiqueCalls++;
      throw new Error("critique should not run");
    },
    regenerateSection: async () => {
      throw new Error("nothing is flagged, so nothing is repaired");
    },
    judge: async (a) => verdict(a.id),
  });
  assert.equal(shortCritiqueCalls, 0, "critique is skipped when its time is not budgeted");
  assert.equal(short.stopped, "pass");
  assert.equal(short.tree, cleanPage);
  console.log("[proof] 6. with 110 s left the critique is skipped and the clean tree passes as is");

  // 7. 140 s left: the critique runs, but it takes 60 s (clock moved forward), leaving 80 s, so no repair starts.
  const realNow = Date.now;
  let slowRepairs = 0;
  try {
    const slow = await runVisualLoopV3({
      tree: cleanPage,
      prompt: "Editorial landing page",
      references: [],
      generatorModel: "anthropic/claude-sonnet-4-6",
      viewportWidth: 1440,
      render: fakeRender,
      deadlineAtMs: realNow() + 140_000,
      critique: async (candidate) => {
        Date.now = () => realNow() + 60_000;
        return {
          scores: { intent: 7, craft: 6, hierarchy: 6, originality: 6 },
          rationale: "Hero headline collides with floating thumbnail.",
          regionIssues: [{ candidateId: candidate.id, bbox: [0, 0, 1, 0.3], issue: "Hero headline overlaps image." }],
          judgeModel: "openai/gpt-5",
        };
      },
      regenerateSection: async () => {
        slowRepairs++;
        return null;
      },
      judge: async (a) => verdict(a.id),
    });
    assert.equal(slowRepairs, 0, "no repair starts after the critique used up the round budget");
    assert.equal(slow.stopped, "deadline");
    assert.equal(slow.tree, cleanPage);
    assert.deepEqual(slow.rounds, [{ round: 1, autoFixes: 0, flaggedSections: ["hero"], repairedSections: [], judge: null, accepted: false }]);
  } finally {
    Date.now = realNow;
  }
  console.log("[proof] 7. a critique that leaves under 100 s stops the loop on deadline before any repair; the round is still logged");

  // 8. 131 s left; starting the critique takes 30.95 s (clock moved forward) and it never answers.
  // The ~50 ms left above the 100 s round budget bound it, and the loop returns as a clean pass.
  const hungStart = realNow();
  const hungDeadline = hungStart + 131_000;
  try {
    const hung = await runVisualLoopV3({
      tree: cleanPage,
      prompt: "Editorial landing page",
      references: [],
      generatorModel: "anthropic/claude-sonnet-4-6",
      viewportWidth: 1440,
      render: fakeRender,
      deadlineAtMs: hungDeadline,
      critique: () => {
        Date.now = () => realNow() + 30_950;
        return new Promise(() => undefined);
      },
      regenerateSection: async () => {
        throw new Error("nothing is flagged, so nothing is repaired");
      },
      judge: async (a) => verdict(a.id),
    });
    assert.equal(hung.stopped, "pass");
    assert.equal(hung.tree, cleanPage);
    assert.ok(Date.now() <= hungDeadline - 99_000, "the loop returned with the round budget still unspent");
    assert.ok(realNow() - hungStart < 2_000, "the hung critique was cut off, not waited on");
  } finally {
    Date.now = realNow;
  }
  console.log(`[proof] 8. a critique that never answers is cut off after the time above the round budget; loop returned in ${realNow() - hungStart} ms`);

  console.log("visual-loop-v3 proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
