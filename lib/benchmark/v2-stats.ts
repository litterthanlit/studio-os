export type V2Outcome = "harnessed" | "raw" | "tie";

export type V2CaseResult = {
  caseId: string;
  category: string;
  outcome: V2Outcome;
  confidence: number;
  swapConsistent: boolean;
};

export type WinRate = { n: number; harnessed: number; raw: number; ties: number; winRate: number; ci95: [number, number] };

export type V2Report = {
  overall: WinRate;
  byCategory: Record<string, WinRate>;
  /** Share of comparisons where both image orders agreed. */
  swapConsistency: number;
};

/** Deterministic PRNG so a report re-run on the same results gives the same intervals. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const score = (outcome: V2Outcome) => (outcome === "harnessed" ? 1 : outcome === "tie" ? 0.5 : 0);

/** Harnessed win rate (ties count half) with a percentile bootstrap 95% interval. */
export function winRate(results: V2CaseResult[], resamples = 4000, seed = 2026): WinRate {
  const n = results.length;
  const scores = results.map((result) => score(result.outcome));
  const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  const random = mulberry32(seed);
  const means: number[] = [];
  for (let i = 0; i < (n ? resamples : 0); i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += scores[Math.floor(random() * n)]!;
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const at = (q: number) => (means.length ? means[Math.min(means.length - 1, Math.floor(q * means.length))]! : 0);
  const round = (value: number) => Number(value.toFixed(3));
  return {
    n,
    harnessed: results.filter((r) => r.outcome === "harnessed").length,
    raw: results.filter((r) => r.outcome === "raw").length,
    ties: results.filter((r) => r.outcome === "tie").length,
    winRate: round(mean(scores)),
    ci95: [round(at(0.025)), round(at(0.975))],
  };
}

export function v2Report(results: V2CaseResult[]): V2Report {
  const categories = [...new Set(results.map((result) => result.category))];
  return {
    overall: winRate(results),
    byCategory: Object.fromEntries(categories.map((category) => [category, winRate(results.filter((result) => result.category === category))])),
    swapConsistency: results.length ? Number((results.filter((r) => r.swapConsistent).length / results.length).toFixed(3)) : 0,
  };
}
