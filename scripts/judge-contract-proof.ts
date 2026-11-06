/**
 * Proof gate 2.3 — the independent pairwise judge (mocked model).
 *
 * 1. Swap consistency: a judge that prefers one design in both orders names it the winner with
 *    swapConsistent: true; a judge that always picks the first image is caught (tie, low confidence).
 * 2. Family guard: a judge from the generator's family is refused; the default route is another family.
 * 3. Schema: scores per criterion per candidate, region issues mapped to candidate ids with
 *    boxes clamped to 0–1, off-schema output rejected.
 * 4. Both image orders are actually sent, at high detail, with labelled references.
 *
 * Run: npm run proof:judge-contract
 */
import assert from "node:assert/strict";
import type OpenAI from "openai";
import { modelFamily, modelFor, SONNET_4_6 } from "../lib/ai/model-router";
import { humanVerdict, judgeAgreement } from "../lib/verify/agreement";
import { assertIndependentJudge, compare, JUDGE_RUBRIC, JudgeFamilyError, JudgeOutputError, parseJudgeSample, type JudgeComplete } from "../lib/verify/judge";

const GOOD = { id: "variant-good", image: "data:image/png;base64,R09PRA==" };
const WEAK = { id: "variant-weak", image: "data:image/png;base64,V0VBSw==" };
const ctx = { prompt: "A calm landing page for an architecture studio", references: [{ url: "https://example.com/ref.png", label: "ref-1 · primary · role: layout" }], generatorModel: SONNET_4_6 };

/** Image URLs in the order the judge saw them. */
function shownImages(messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]) {
  const content = messages[1]!.content as OpenAI.Chat.Completions.ChatCompletionContentPart[];
  return content.flatMap((part) => (part.type === "image_url" ? [{ url: part.image_url.url, detail: part.image_url.detail }] : []));
}

function answer(winner: "1" | "2" | "tie", firstScore: number, secondScore: number, issueOn: "1" | "2") {
  const scores = Object.fromEntries(JUDGE_RUBRIC.map((criterion) => [criterion, { "1": firstScore, "2": secondScore }]));
  return JSON.stringify({ winner, scores, rationale: `Design ${winner} is stronger.`, regionIssues: [{ design: issueOn, bbox: [0.1, 0.2, 1.4, 0.3], issue: "Headline overlaps the photo." }] });
}

/** Prefers whichever position holds GOOD, like a sound judge. */
const fairJudge: JudgeCompleteWithLog = Object.assign(
  async (messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]) => {
    fairJudge.calls.push(messages);
    const images = shownImages(messages);
    const goodFirst = images.at(-2)!.url === GOOD.image;
    return goodFirst ? answer("1", 8, 5, "2") : answer("2", 5, 8, "1");
  },
  { calls: [] as OpenAI.Chat.Completions.ChatCompletionMessageParam[][] },
);
type JudgeCompleteWithLog = JudgeComplete & { calls: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] };

/** Always picks the first image shown: position bias. */
const biasedJudge: JudgeComplete = async () => answer("1", 7, 6, "1");

async function main() {
  // 1. Swap consistency.
  const fair = await compare(GOOD, WEAK, ctx, { model: "openai/gpt-5", complete: fairJudge });
  assert.equal(fair.winner, GOOD.id);
  assert.equal(fair.swapConsistent, true);
  assert.equal(fair.samples, 2);
  assert.ok(fair.confidence >= 0.8, `confidence ${fair.confidence}`);
  const reversed = await compare(WEAK, GOOD, ctx, { model: "openai/gpt-5", complete: fairJudge });
  assert.equal(reversed.winner, GOOD.id, "argument order does not change the winner");
  const biased = await compare(GOOD, WEAK, ctx, { model: "openai/gpt-5", complete: biasedJudge });
  assert.equal(biased.swapConsistent, false);
  assert.equal(biased.winner, "tie", "a position-biased judge cannot name a winner");
  assert.ok(biased.confidence < 0.5);
  console.log(`[proof] 1. swap consistency: fair judge → ${fair.winner} (confidence ${fair.confidence}); position-biased judge → tie (confidence ${biased.confidence})`);

  // 2. Family guard.
  assert.throws(() => assertIndependentJudge("anthropic/claude-haiku-5-5", SONNET_4_6), JudgeFamilyError);
  await assert.rejects(compare(GOOD, WEAK, ctx, { model: "anthropic/claude-haiku-5-5", complete: fairJudge }), JudgeFamilyError);
  assert.notEqual(modelFamily(modelFor("pairwiseJudge")), modelFamily(modelFor("generate")), "default judge route is another family than generate");
  console.log(`[proof] 2. family guard: a Claude judge is refused for Claude output; default judge ${modelFor("pairwiseJudge")} vs generator ${modelFor("generate")}`);

  // 3. Schema.
  for (const criterion of JUDGE_RUBRIC) {
    assert.equal(fair.scores[criterion][GOOD.id], 8);
    assert.equal(fair.scores[criterion][WEAK.id], 5);
  }
  assert.equal(fair.regionIssues.length, 2);
  assert.ok(fair.regionIssues.every((issue) => issue.candidateId === WEAK.id), "region issues map back to the candidate they were drawn on");
  assert.deepEqual(fair.regionIssues[0]!.bbox, [0.1, 0.2, 1, 0.3], "boxes are clamped to the image");
  assert.throws(() => parseJudgeSample("I prefer the first one."), JudgeOutputError);
  assert.throws(() => parseJudgeSample(JSON.stringify({ winner: "3", scores: {} })), JudgeOutputError);
  assert.throws(() => parseJudgeSample(JSON.stringify({ winner: "1", scores: { intent: { 1: 5, 2: 5 } } })), JudgeOutputError, "missing criteria are rejected");
  console.log("[proof] 3. schema: 4 criteria × 2 candidates, region issues mapped and clamped, off-schema output rejected");

  // 4. What the model saw.
  const [firstCall, secondCall] = fairJudge.calls;
  const firstShown = shownImages(firstCall!);
  const secondShown = shownImages(secondCall!);
  assert.deepEqual(firstShown.map((image) => image.url), ["https://example.com/ref.png", GOOD.image, WEAK.image]);
  assert.deepEqual(secondShown.map((image) => image.url), ["https://example.com/ref.png", WEAK.image, GOOD.image]);
  assert.ok(firstShown.slice(1).every((image) => image.detail === "high"), "designs at high detail");
  const labels = (firstCall![1]!.content as OpenAI.Chat.Completions.ChatCompletionContentPart[]).flatMap((part) => (part.type === "text" ? [part.text] : []));
  assert.ok(labels.includes("Reference 1 · ref-1 · primary · role: layout"), "references are labelled");
  console.log("[proof] 4. both orders sent (A,B then B,A), designs at high detail, references labelled");

  // 5. Agreement math (2.4): 4 pairs, judge matches the human majority on 3.
  const report = judgeAgreement([
    { pairId: "p1", category: "editorial", judge: { winner: "a" }, labels: [{ choice: "a" }, { choice: "a" }, { choice: "b" }] },
    { pairId: "p2", category: "editorial", judge: { winner: "b" }, labels: [{ choice: "b" }] },
    { pairId: "p3", category: "dashboard", judge: { winner: "tie" }, labels: [{ choice: "a" }, { choice: "b" }] },
    { pairId: "p4", category: "dashboard", judge: { winner: "a" }, labels: [{ choice: "b" }] },
    { pairId: "p5", category: "dashboard", judge: null, labels: [{ choice: "a" }] },
    { pairId: "p6", category: "dashboard", judge: { winner: "a" }, labels: [] },
  ]);
  assert.equal(humanVerdict([{ choice: "a" }, { choice: "b" }]), "tie", "a split vote is a tie");
  assert.equal(report.compared, 4, "pairs without a judge verdict or labels are not compared");
  assert.equal(report.agreement, 0.75);
  assert.equal(report.decisiveAgreement, 0.667);
  // Observed 0.75; expected = P(a)·P(a) + P(b)·P(b) + P(tie)·P(tie) = 0.5·0.25 + 0.25·0.5 + 0.25·0.25 = 0.3125.
  assert.equal(report.kappa, Number(((0.75 - 0.3125) / (1 - 0.3125)).toFixed(3)));
  assert.deepEqual(report.byCategory, { editorial: { compared: 2, agreement: 1 }, dashboard: { compared: 2, agreement: 0.5 } });
  assert.deepEqual(report.disagreements, [{ pairId: "p4", judge: "a", human: "b" }]);
  console.log(`[proof] 5. agreement math: 75% agreement, kappa ${report.kappa}, per-category and disagreements exact`);

  console.log("judge-contract proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
