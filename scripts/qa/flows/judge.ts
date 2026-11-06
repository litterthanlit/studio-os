import type { QaFlow } from "../types";

type JudgeProbe = {
  ok: boolean;
  error?: string;
  judge?: { winner: string; confidence: number; swapConsistent: boolean; judgeModel: string; rationale: string; ms: number; scores: Record<string, Record<string, number>> };
};

/** The pairwise judge runs live on the test copy (another model family) and prefers the clean render. */
export const judge: QaFlow = {
  name: "judge",
  async run(session, check) {
    const { status, body } = await session.apiFetch<JudgeProbe>("/api/render/probe?judge=1");
    const verdict = body.judge;
    console.log(`  judge ${status}: ${verdict ? `${verdict.judgeModel} → ${verdict.winner} (confidence ${verdict.confidence}, swap-consistent ${verdict.swapConsistent}, ${verdict.ms} ms)` : body.error}`);
    if (verdict) console.log(`  rationale: ${verdict.rationale.slice(0, 300)}`);
    check(status === 200 && Boolean(verdict), `the judge returns a verdict (${body.error ?? "ok"})`);
    if (!verdict) return;
    check(!verdict.judgeModel.startsWith("anthropic/"), `the judge is not the generator's family (${verdict.judgeModel})`);
    check(verdict.winner === "probe", "the judge prefers the clean design over the low-contrast, cramped one");
    check(verdict.swapConsistent, "both image orders agree");
  },
};
