export type EvalChoice = "a" | "b" | "tie";

export type AgreementInput = {
  pairId: string;
  category: string;
  judge: { winner: EvalChoice } | null;
  labels: Array<{ choice: EvalChoice }>;
};

export type AgreementReport = {
  /** Pairs with a judge verdict and at least one human label. */
  compared: number;
  /** Share of compared pairs where the judge matches the human majority (tie counts as a choice). */
  agreement: number;
  /** Cohen's kappa over {a, b, tie}: agreement corrected for chance. */
  kappa: number;
  /** Agreement on pairs where both judge and humans picked a side. */
  decisiveAgreement: number;
  byCategory: Record<string, { compared: number; agreement: number }>;
  disagreements: Array<{ pairId: string; judge: EvalChoice; human: EvalChoice }>;
};

/** Majority of the human labels; a split vote is a tie. */
export function humanVerdict(labels: Array<{ choice: EvalChoice }>): EvalChoice | null {
  if (labels.length === 0) return null;
  const counts = { a: 0, b: 0, tie: 0 };
  for (const label of labels) counts[label.choice]++;
  const sorted = (Object.entries(counts) as Array<[EvalChoice, number]>).sort((x, y) => y[1] - x[1]);
  return sorted[0]![1] === sorted[1]![1] ? "tie" : sorted[0]![0];
}

export function judgeAgreement(pairs: AgreementInput[]): AgreementReport {
  const rows = pairs.flatMap((pair) => {
    const human = humanVerdict(pair.labels);
    return pair.judge && human ? [{ pairId: pair.pairId, category: pair.category, judge: pair.judge.winner, human }] : [];
  });
  const n = rows.length;
  const share = (count: number, total: number) => (total === 0 ? 0 : Number((count / total).toFixed(3)));
  const matches = rows.filter((row) => row.judge === row.human).length;

  const choices: EvalChoice[] = ["a", "b", "tie"];
  const expected = choices.reduce((sum, choice) => {
    const judgeShare = rows.filter((row) => row.judge === choice).length / (n || 1);
    const humanShare = rows.filter((row) => row.human === choice).length / (n || 1);
    return sum + judgeShare * humanShare;
  }, 0);
  const observed = n === 0 ? 0 : matches / n;
  const kappa = n === 0 || expected === 1 ? 0 : Number(((observed - expected) / (1 - expected)).toFixed(3));

  const decisive = rows.filter((row) => row.judge !== "tie" && row.human !== "tie");
  const byCategory: AgreementReport["byCategory"] = {};
  for (const row of rows) {
    const entry = (byCategory[row.category] ??= { compared: 0, agreement: 0 });
    entry.compared++;
    entry.agreement += row.judge === row.human ? 1 : 0;
  }
  for (const entry of Object.values(byCategory)) entry.agreement = share(entry.agreement, entry.compared);

  return {
    compared: n,
    agreement: share(matches, n),
    kappa,
    decisiveAgreement: share(decisive.filter((row) => row.judge === row.human).length, decisive.length),
    byCategory,
    disagreements: rows.filter((row) => row.judge !== row.human).map(({ pairId, judge, human }) => ({ pairId, judge, human })),
  };
}

export const JUDGE_AGREEMENT_THRESHOLD = {
  minDecisiveAgreement: 0.75,
  minKappa: 0.55,
  minPairs: 30,
  minCategoryAgreement: 0.6,
} as const;

export type JudgeAgreementThreshold = typeof JUDGE_AGREEMENT_THRESHOLD;
export type JudgeAgreementGate = { passed: boolean; failures: string[] };

export function meetsJudgeAgreementThreshold(
  report: AgreementReport,
  threshold: JudgeAgreementThreshold = JUDGE_AGREEMENT_THRESHOLD,
): JudgeAgreementGate {
  const failures: string[] = [];
  if (report.compared < threshold.minPairs) {
    failures.push(`compared pairs ${report.compared} < ${threshold.minPairs}`);
  }
  if (report.decisiveAgreement < threshold.minDecisiveAgreement) {
    failures.push(`decisive agreement ${report.decisiveAgreement} < ${threshold.minDecisiveAgreement}`);
  }
  if (report.kappa < threshold.minKappa) {
    failures.push(`cohen's kappa ${report.kappa} < ${threshold.minKappa}`);
  }
  for (const [category, entry] of Object.entries(report.byCategory)) {
    if (entry.compared > 0 && entry.agreement < threshold.minCategoryAgreement) {
      failures.push(`category ${category} agreement ${entry.agreement} < ${threshold.minCategoryAgreement}`);
    }
  }
  return { passed: failures.length === 0, failures };
}

export type StoredJudgeAgreement = AgreementReport & {
  generatedAt?: string;
  set?: string;
  threshold?: JudgeAgreementThreshold;
  gate?: JudgeAgreementGate;
};

export type JudgeCalibrationSummary =
  | {
      status: "uncalibrated";
      sourcePath: string;
      threshold: JudgeAgreementThreshold;
      markdown: string;
    }
  | {
      status: "passed" | "failed";
      sourcePath: string;
      generatedAt?: string;
      set?: string;
      compared: number;
      agreement: number;
      kappa: number;
      decisiveAgreement: number;
      byCategory: AgreementReport["byCategory"];
      threshold: JudgeAgreementThreshold;
      gate: JudgeAgreementGate;
      markdown: string;
    };

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function summarizeJudgeCalibration(
  raw: unknown,
  sourcePath = "docs/proofs/judge-agreement.json",
  threshold: JudgeAgreementThreshold = JUDGE_AGREEMENT_THRESHOLD,
): JudgeCalibrationSummary {
  const unestablished = (): JudgeCalibrationSummary => ({
    status: "uncalibrated",
    sourcePath,
    threshold,
    markdown: `Judge calibration: **UNESTABLISHED** — no valid agreement report at \`${sourcePath}\`. Run \`npm run judge:agreement\` (requires >=${threshold.minPairs} pairs, >=${(threshold.minDecisiveAgreement * 100).toFixed(0)}% decisive agreement, kappa >=${threshold.minKappa}, >=${(threshold.minCategoryAgreement * 100).toFixed(0)}% per category) before treating win rates as calibrated.`,
  });

  if (!isPlainRecord(raw)) return unestablished();
  const { compared, agreement, kappa, decisiveAgreement, byCategory } = raw;
  if (
    !isFiniteNumber(compared) ||
    !isFiniteNumber(agreement) ||
    !isFiniteNumber(kappa) ||
    !isFiniteNumber(decisiveAgreement) ||
    !isPlainRecord(byCategory)
  ) {
    return unestablished();
  }

  const parsedCategories: AgreementReport["byCategory"] = {};
  for (const [category, entry] of Object.entries(byCategory)) {
    if (!isPlainRecord(entry) || !isFiniteNumber(entry.compared) || !isFiniteNumber(entry.agreement)) {
      return unestablished();
    }
    parsedCategories[category] = { compared: entry.compared, agreement: entry.agreement };
  }

  const report: AgreementReport = {
    compared,
    agreement,
    kappa,
    decisiveAgreement,
    byCategory: parsedCategories,
    disagreements: Array.isArray(raw.disagreements) ? (raw.disagreements as AgreementReport["disagreements"]) : [],
  };
  const gate = meetsJudgeAgreementThreshold(report, threshold);
  const generatedAt = typeof raw.generatedAt === "string" ? raw.generatedAt : undefined;
  const set = typeof raw.set === "string" ? raw.set : undefined;
  const markdown = gate.passed
    ? `Judge calibration: **PASS** (${compared} pairs, ${(agreement * 100).toFixed(1)}% agreement, ${(decisiveAgreement * 100).toFixed(1)}% decisive, kappa ${kappa}; source: \`${sourcePath}\`).`
    : `Judge calibration: **FAIL** — treat win rates as uncalibrated (${compared} pairs, ${(agreement * 100).toFixed(1)}% agreement, ${(decisiveAgreement * 100).toFixed(1)}% decisive, kappa ${kappa}; failures: ${gate.failures.join("; ")}; source: \`${sourcePath}\`).`;

  return {
    status: gate.passed ? "passed" : "failed",
    sourcePath,
    ...(generatedAt ? { generatedAt } : {}),
    ...(set ? { set } : {}),
    compared,
    agreement,
    kappa,
    decisiveAgreement,
    byCategory: parsedCategories,
    threshold,
    gate,
    markdown,
  };
}

