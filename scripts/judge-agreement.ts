/**
 * Judge–human agreement report (master plan 2.4).
 *
 *   npm run judge:agreement                     # from Convex (NEXT_PUBLIC_CONVEX_URL + CONVEX_INTERNAL_API_SECRET)
 *   npm run judge:agreement -- --set benchmark-v2
 *   npm run judge:agreement -- --file pairs.json # an exported array of { pairId, category, judge, labels }
 *
 * Prints agreement, Cohen's kappa, decisive agreement and per-category numbers, and writes
 * docs/proofs/judge-agreement.json. The pass threshold lives in lib/verify/agreement.ts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import {
  JUDGE_AGREEMENT_THRESHOLD,
  judgeAgreement,
  meetsJudgeAgreementThreshold,
  type AgreementInput,
} from "../lib/verify/agreement";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function load(): Promise<AgreementInput[]> {
  const file = arg("file");
  if (file) return JSON.parse(readFileSync(file, "utf8")) as AgreementInput[];
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!url || !serviceSecret) throw new Error("Set NEXT_PUBLIC_CONVEX_URL and CONVEX_INTERNAL_API_SECRET, or pass --file");
  const client = new ConvexHttpClient(url);
  return (await client.query(anyApi.evals.agreementData, { serviceSecret, ...(arg("set") ? { set: arg("set") } : {}) })) as AgreementInput[];
}

async function main() {
  const pairs = await load();
  const report = judgeAgreement(pairs);
  const gate = meetsJudgeAgreementThreshold(report, JUDGE_AGREEMENT_THRESHOLD);
  writeFileSync(
    "docs/proofs/judge-agreement.json",
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        set: arg("set") ?? "all",
        threshold: JUDGE_AGREEMENT_THRESHOLD,
        gate,
        ...report,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`pairs compared: ${report.compared} of ${pairs.length}`);
  console.log(
    `agreement: ${(report.agreement * 100).toFixed(1)}% · kappa ${report.kappa} · decisive agreement ${(report.decisiveAgreement * 100).toFixed(1)}% · gate: ${gate.passed ? "PASS" : `FAIL (${gate.failures.join(", ")})`}`,
  );
  for (const [category, entry] of Object.entries(report.byCategory)) {
    console.log(`  ${category}: ${(entry.agreement * 100).toFixed(1)}% of ${entry.compared}`);
  }
  console.log("wrote docs/proofs/judge-agreement.json");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
