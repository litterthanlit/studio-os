/**
 * Benchmark v2 (master plan 2.5): raw frontier model vs the Studio OS harness, judged pairwise by
 * an independent model family, across the categories in benchmark-sets.v2.json.
 *
 *   npm run benchmark:v2 -- <test-copy-url> [--cases ED-1,DD-1] [--workers 2]
 *   npm run benchmark:v2 -- <url> --cases CF-1 --merge benchmark-results/v2-<date>/report.json
 *   npm run benchmark:v2 -- --dry-run          # offline: synthetic verdicts through the report path
 *   npm run benchmark:v2 -- <url> --arms html  # skip the raw-DesignNode arm
 *   npm run benchmark:v2 -- <url> --redo-designnode  # rerun only failed raw-DesignNode arms of today's run
 *
 * Live runs drive a Vercel test copy like a designer (new project, drop references, generate),
 * then call /api/benchmark/raw and /api/benchmark/judge, which also files each pair for human
 * labeling at /admin/evals. Results: benchmark-results/v2-<date>/{report.json,report.md,*.jpg}.
 *
 * Two pairings per case (harness fix 5): harnessed vs raw HTML (the headline), and harnessed vs
 * the raw model writing DesignNode from the same schema prompt with no brief, taste or verify.
 * The second separates what the harness adds from what the DesignNode format costs.
 * Live runs need VERCEL_AUTOMATION_BYPASS_SECRET, STUDIO_OS_BENCHMARK_ROUTES=true on the test copy
 * (the routes answer 404 otherwise) and an admin account: BENCHMARK_ADMIN_EMAIL and
 * BENCHMARK_ADMIN_PASSWORD (password sign-in; the routes refuse non-admins with 403).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { v2Report, type V2CaseResult, type V2Outcome } from "../lib/benchmark/v2-stats";
import { summarizeJudgeCalibration, type JudgeCalibrationSummary } from "../lib/verify/agreement";
import { openPreview, signInWithPassword, type QaSession } from "./qa/session";
import { createProject, dropReferences, generateFromPrompt } from "./qa/editor";

type V2Case = { id: string; category: string; breakpoint: "desktop" | "mobile"; references: string[]; prompt: string };
/** Harnessed vs the raw model writing DesignNode (no brief, taste or verify). */
type DesignNodePairing = { outcome: V2Outcome; confidence: number; swapConsistent: boolean; rationale: string; scores?: unknown; rawFailed?: string; error?: string };
type CaseRecord = V2CaseResult & { prompt: string; rationale: string; scores?: unknown; error?: string; harnessFailed?: string; ms: number; references?: string[]; designnode?: DesignNodePairing };

const SET = "benchmark-v2";
const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const dryRun = args.includes("--dry-run");
const redoDesignNode = args.includes("--redo-designnode");
const arms = new Set((flag("arms") ?? "html,designnode").split(","));
const baseUrl = args.find((arg) => /^https?:\/\//.test(arg));

const allCases = (JSON.parse(readFileSync("benchmark-sets.v2.json", "utf8")) as { cases: V2Case[] }).cases;
const wanted = flag("cases")?.split(",");
const cases = wanted ? allCases.filter((entry) => wanted.includes(entry.id)) : allCases;
// Groups this run's pairs in the labeling queue; the judge route adds its own nonce per pair.
const runId = new Date().toISOString().slice(0, 19).replace(/:/g, "");
const outDir = path.resolve(flag("out") ?? path.join("benchmark-results", `v2-${new Date().toISOString().slice(0, 10)}${dryRun ? "-dry-run" : ""}`));
const agreementPath = flag("agreement") ?? "docs/proofs/judge-agreement.json";

async function runCase(session: QaSession, entry: V2Case): Promise<CaseRecord> {
  const started = Date.now();
  const fail = (error: string): CaseRecord => ({ caseId: entry.id, category: entry.category, outcome: "tie", confidence: 0, swapConsistent: false, prompt: entry.prompt, rationale: "", error, ms: Date.now() - started });

  await createProject(session, `Benchmark ${entry.id}`);
  if (entry.references.length) {
    await dropReferences(session, entry.references.map((file) => path.resolve(file)));
    await session.page.waitForFunction((count) => document.querySelectorAll('[data-canvas-surface="true"] img').length >= count, entry.references.length, { timeout: 90_000 });
    await session.page.waitForTimeout(1500);
  }
  const { run, payload } = await generateFromPrompt(session, entry.prompt);
  // A partial screen set is judged on the first screen it produced.
  const variants = (payload.variants ?? []) as Array<{ pageTree?: unknown }>;
  const harnessedTree = run.status === "complete" || run.status === "partial" ? variants[0]?.pageTree : undefined;
  if (!harnessedTree) {
    // The harness produced nothing a user could use: a loss to raw, reported as such.
    return { caseId: entry.id, category: entry.category, outcome: "raw", confidence: 1, swapConsistent: true, prompt: entry.prompt, rationale: "", harnessFailed: `${run.status}: ${run.error ?? "no tree"}`.slice(0, 200), ms: Date.now() - started };
  }
  writeFileSync(path.join(outDir, `${entry.id}-harnessed.json`), `${JSON.stringify(harnessedTree, null, 1)}\n`);
  const references = (((run.input as { references?: Array<{ url: string }> } | undefined)?.references) ?? []).map((ref) => ref.url);

  const raw = await session.apiFetch<{ ok: boolean; html?: string; error?: string }>("/api/benchmark/raw", { body: { prompt: entry.prompt, references, breakpoint: entry.breakpoint } });
  if (!raw.body.ok || !raw.body.html) return fail(`raw: ${raw.status} ${raw.body.error ?? ""}`);

  const judged = await session.apiFetch<{ ok: boolean; error?: string; verdict?: { winner: string; confidence: number; swapConsistent: boolean; rationale: string; scores: unknown }; images?: { harnessed: string; raw: string } }>(
    "/api/benchmark/judge",
    { body: { caseId: entry.id, set: SET, runId, category: entry.category, prompt: entry.prompt, references, breakpoint: entry.breakpoint, rawHtml: raw.body.html, harnessedTree } },
  );
  if (!judged.body.ok || !judged.body.verdict) return fail(`judge: ${judged.status} ${judged.body.error ?? ""}`);
  for (const side of ["harnessed", "raw"] as const) {
    const image = judged.body.images?.[side];
    if (image) writeFileSync(path.join(outDir, `${entry.id}-${side}.jpg`), Buffer.from(image.split(",")[1]!, "base64"));
  }
  const { winner, confidence, swapConsistent, rationale, scores } = judged.body.verdict;
  const designnode = arms.has("designnode") ? await runDesignNodeArm(session, entry, references, harnessedTree) : undefined;
  return { caseId: entry.id, category: entry.category, outcome: (winner === "harnessed" || winner === "raw" ? winner : "tie") as V2Outcome, confidence, swapConsistent, prompt: entry.prompt, rationale, scores, ms: Date.now() - started, references, ...(designnode ? { designnode } : {}) };
}

/** Uploads a case's references into a fresh project and returns their stored URLs (records written before URLs were journaled). */
async function uploadReferences(session: QaSession, entry: V2Case): Promise<string[]> {
  await createProject(session, `Benchmark ${entry.id} references`);
  await dropReferences(session, entry.references.map((file) => path.resolve(file)));
  const selector = '[data-canvas-surface="true"] img';
  await session.page.waitForFunction(
    ({ selector, count }) => [...document.querySelectorAll<HTMLImageElement>(selector)].filter((img) => /^https?:/.test(img.src)).length >= count,
    { selector, count: entry.references.length },
    { timeout: 120_000 },
  );
  return session.page.$$eval(selector, (imgs) => (imgs as HTMLImageElement[]).map((img) => img.src).filter((src) => /^https?:/.test(src)));
}

/** --redo-designnode: rerun the raw-DesignNode arm where it failed or errored, against the journaled harnessed tree. */
async function redoDesignNodeArms(baseUrl: string, journal: string, admin: AdminLogin): Promise<CaseRecord[]> {
  const records = readFileSync(journal, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as CaseRecord);
  const latest = new Map(records.map((record) => [record.caseId, record]));
  const redo = [...latest.values()].filter((record) => !record.error && !record.harnessFailed && (record.designnode?.rawFailed || record.designnode?.error) && (!wanted || wanted.includes(record.caseId)));
  console.log(`redoing the raw-DesignNode arm for ${redo.map((record) => record.caseId).join(", ") || "no cases"}`);
  const session = await openPreview(baseUrl, path.join(outDir, "worker-redo"));
  try {
    await signInAsAdmin(session, admin);
    for (const record of redo) {
      const entry = allCases.find((c) => c.id === record.caseId)!;
      const harnessedTree = JSON.parse(readFileSync(path.join(outDir, `${entry.id}-harnessed.json`), "utf8"));
      const references = record.references ?? (entry.references.length ? await uploadReferences(session, entry) : []);
      const designnode = await runDesignNodeArm(session, entry, references, harnessedTree).catch((error): DesignNodePairing => ({ outcome: "tie", confidence: 0, swapConsistent: false, rationale: "", error: String(error instanceof Error ? error.message : error).slice(0, 200) }));
      const updated = { ...record, references, designnode };
      latest.set(record.caseId, updated);
      appendFileSync(journal, `${JSON.stringify(updated)}\n`);
      console.log(`[${entry.id}] vs raw DesignNode: ${designnode.error ? `error: ${designnode.error}` : designnode.rawFailed ? `raw failed: ${designnode.rawFailed}` : designnode.outcome}`);
    }
  } finally {
    await session.close();
  }
  return [...latest.values()];
}

/** Harnessed vs the raw model writing DesignNode. A raw arm that produces no tree is a harness win. */
async function runDesignNodeArm(session: QaSession, entry: V2Case, references: string[], harnessedTree: unknown): Promise<DesignNodePairing> {
  const raw = await session.apiFetch<{ ok: boolean; tree?: unknown; error?: string; parseError?: unknown }>("/api/benchmark/raw", { body: { prompt: entry.prompt, references, breakpoint: entry.breakpoint, mode: "designnode" } });
  if (!raw.body.ok || !raw.body.tree) {
    if (raw.body.parseError) writeFileSync(path.join(outDir, `${entry.id}-raw-designnode-error.json`), `${JSON.stringify(raw.body.parseError, null, 1)}\n`);
    return { outcome: "harnessed", confidence: 1, swapConsistent: true, rationale: "", rawFailed: `${raw.status} ${raw.body.error ?? ""}`.slice(0, 200) };
  }
  writeFileSync(path.join(outDir, `${entry.id}-raw-designnode.json`), `${JSON.stringify(raw.body.tree, null, 1)}\n`);
  const judged = await session.apiFetch<{ ok: boolean; error?: string; verdict?: { winner: string; confidence: number; swapConsistent: boolean; rationale: string; scores: unknown }; images?: { raw: string } }>(
    "/api/benchmark/judge",
    { body: { caseId: entry.id, set: SET, runId, category: entry.category, prompt: entry.prompt, references, breakpoint: entry.breakpoint, rawTree: raw.body.tree, pairing: "raw-designnode", harnessedTree } },
  );
  if (!judged.body.ok || !judged.body.verdict) return { outcome: "tie", confidence: 0, swapConsistent: false, rationale: "", error: `judge: ${judged.status} ${judged.body.error ?? ""}`.slice(0, 200) };
  if (judged.body.images?.raw) writeFileSync(path.join(outDir, `${entry.id}-raw-designnode.jpg`), Buffer.from(judged.body.images.raw.split(",")[1]!, "base64"));
  const { winner, confidence, swapConsistent, rationale, scores } = judged.body.verdict;
  return { outcome: (winner === "harnessed" || winner === "raw" ? winner : "tie") as V2Outcome, confidence, swapConsistent, rationale, scores };
}

function syntheticResults(): CaseRecord[] {
  const outcomes: V2Outcome[] = ["harnessed", "harnessed", "raw", "tie", "harnessed"];
  const designnode: V2Outcome[] = ["harnessed", "raw", "harnessed", "harnessed", "tie"];
  return cases.map((entry, index) => ({
    caseId: entry.id,
    category: entry.category,
    outcome: outcomes[index % outcomes.length]!,
    confidence: 0.8,
    swapConsistent: index % 4 !== 3,
    prompt: entry.prompt,
    rationale: "synthetic",
    ms: 0,
    designnode: { outcome: designnode[index % designnode.length]!, confidence: 0.7, swapConsistent: index % 3 !== 2, rationale: "synthetic" },
  }));
}

/** Harnessed vs raw-DesignNode results, for cases where that pairing ran and was judged. */
function designNodeResults(records: CaseRecord[]): V2CaseResult[] {
  return records.flatMap((record) =>
    record.designnode && !record.designnode.error && !record.error
      ? [{ caseId: record.caseId, category: record.category, outcome: record.designnode.outcome, confidence: record.designnode.confidence, swapConsistent: record.designnode.swapConsistent }]
      : [],
  );
}

function loadJudgeCalibration(targetPath: string): JudgeCalibrationSummary {
  const resolved = path.resolve(targetPath);
  if (!existsSync(resolved)) {
    return summarizeJudgeCalibration(null, targetPath);
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(resolved, "utf8"));
    return summarizeJudgeCalibration(parsed, targetPath);
  } catch {
    return summarizeJudgeCalibration(null, targetPath);
  }
}

function writeReport(records: CaseRecord[]) {
  const scored = records.filter((record) => !record.error);
  const report = v2Report(scored);
  const dnResults = designNodeResults(records);
  const designNodeReport = dnResults.length > 0 ? v2Report(dnResults) : null;
  const judgeCalibration = loadJudgeCalibration(agreementPath);
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  writeFileSync(
    path.join(outDir, "report.json"),
    `${JSON.stringify({ set: SET, generatedAt: new Date().toISOString(), dryRun, report, designNodeReport, judgeCalibration, cases: records }, null, 2)}\n`,
  );
  const lines = [
    `# Benchmark v2${dryRun ? " (dry run, synthetic verdicts)" : ""}`,
    "",
    `Raw frontier model (no harness, one HTML page) vs Studio OS (engine pipeline), judged pairwise by an independent model family in both image orders. Ties count half.`,
    "",
    ...(records.some((record) => record.harnessFailed) ? [`Harness failures (counted as raw wins): ${records.filter((r) => r.harnessFailed).map((r) => r.caseId).join(", ")}.`, ""] : []),
    `**Harnessed win rate: ${pct(report.overall.winRate)}** (95% bootstrap CI ${pct(report.overall.ci95[0])}–${pct(report.overall.ci95[1])}), n = ${report.overall.n}: ${report.overall.harnessed} harnessed, ${report.overall.raw} raw, ${report.overall.ties} ties. Swap-consistent: ${pct(report.swapConsistency)}.`,
    "",
    "| Category | n | Harnessed | Raw | Ties | Win rate | 95% CI |",
    "|---|---|---|---|---|---|---|",
    ...Object.entries(report.byCategory).map(([category, entry]) => `| ${category} | ${entry.n} | ${entry.harnessed} | ${entry.raw} | ${entry.ties} | ${pct(entry.winRate)} | ${pct(entry.ci95[0])}–${pct(entry.ci95[1])} |`),
    "",
    "| Case | Outcome | Confidence | Note |",
    "|---|---|---|---|",
    ...records.map((record) => `| ${record.caseId} | ${record.error ? "error" : record.harnessFailed ? "raw (harness failed)" : record.outcome} | ${record.confidence} | ${(record.error ?? (record.harnessFailed ? `Harness produced no screen: ${record.harnessFailed}` : record.rationale)).replace(/\|/g, "/").slice(0, 160)} |`),
    "",
    ...(designNodeReport
      ? [
          "## Harness vs raw DesignNode",
          "",
          "The same model writing DesignNode from the same schema prompt, with no brief, taste compile, knobs, grammar or verify step. This pairing prices the harness; the gap between it and the headline prices the format.",
          "",
          `**Harnessed win rate vs raw DesignNode: ${pct(designNodeReport.overall.winRate)}** (95% CI ${pct(designNodeReport.overall.ci95[0])}–${pct(designNodeReport.overall.ci95[1])}), n = ${designNodeReport.overall.n}: ${designNodeReport.overall.harnessed} harnessed, ${designNodeReport.overall.raw} raw DesignNode, ${designNodeReport.overall.ties} ties. Swap-consistent: ${pct(designNodeReport.swapConsistency)}.`,
          ...(records.some((record) => record.designnode?.rawFailed) ? ["", `Raw DesignNode produced no valid tree (counted as harness wins): ${records.filter((r) => r.designnode?.rawFailed).map((r) => r.caseId).join(", ")}.`] : []),
          "",
          "| Case | vs raw HTML | vs raw DesignNode | Note |",
          "|---|---|---|---|",
          ...records.map((record) => `| ${record.caseId} | ${record.error ? "error" : record.outcome} | ${record.designnode ? (record.designnode.error ? "error" : record.designnode.rawFailed ? "harnessed (raw failed)" : record.designnode.outcome) : "—"} | ${(record.designnode?.error ?? record.designnode?.rawFailed ?? record.designnode?.rationale ?? "").replace(/\|/g, "/").slice(0, 140)} |`),
          "",
        ]
      : []),
    judgeCalibration.markdown,
  ];
  writeFileSync(path.join(outDir, "report.md"), `${lines.join("\n")}\n`);
  console.log(lines.slice(0, 4).join("\n"));
  return { ...report, designNodeReport, judgeCalibration };
}

type AdminLogin = { email: string; password: string };

/** Signs in as the admin and checks the benchmark routes answer: flag on, account an admin. */
async function signInAsAdmin(session: QaSession, admin: AdminLogin): Promise<void> {
  await signInWithPassword(session, admin.email, admin.password);
  // Preflight: an empty body passes the flag and admin checks and stops at validation (400).
  const preflight = await session.apiFetch("/api/benchmark/raw", { body: {} });
  if (preflight.status === 404) throw new Error("benchmark routes are off: set STUDIO_OS_BENCHMARK_ROUTES=true on the test copy");
  if (preflight.status === 401 || preflight.status === 403) throw new Error(`benchmark routes refused the account (${preflight.status}): sign in as an admin`);
}

/** The admin password is typed into this origin's login page: https:, or http: on this machine only. */
function isSafeTarget(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1"));
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  if (dryRun) {
    const report = writeReport(syntheticResults());
    if (report.overall.n !== cases.length) throw new Error("dry run lost cases");
    const written = readFileSync(path.join(outDir, "report.md"), "utf8");
    const writtenJson = JSON.parse(readFileSync(path.join(outDir, "report.json"), "utf8")) as { judgeCalibration?: { status?: string } };
    if (!written.includes("## Harness vs raw DesignNode") || !/vs raw DesignNode: \d+%/.test(written)) throw new Error("dry run lost the raw-DesignNode pairing");
    if (!written.includes("Judge calibration:") || !writtenJson.judgeCalibration?.status) throw new Error("dry run lost judge calibration status");
    console.log(`benchmark v2 dry run passed (${outDir})`);
    return;
  }
  if (!baseUrl) throw new Error("usage: npm run benchmark:v2 -- <test-copy-url> | --dry-run");
  if (!isSafeTarget(baseUrl)) throw new Error(`refusing ${new URL(baseUrl).origin}: the admin password goes only to https: targets (http: only for localhost or 127.0.0.1)`);
  const adminEmail = process.env.BENCHMARK_ADMIN_EMAIL?.trim();
  const adminPassword = process.env.BENCHMARK_ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) throw new Error("live runs need BENCHMARK_ADMIN_EMAIL and BENCHMARK_ADMIN_PASSWORD (an admin account)");
  const workers = Math.max(1, Math.min(3, Number(flag("workers") ?? 2)));
  // Every finished case is appended to records.jsonl, so a restarted run skips what is done.
  const journal = path.join(outDir, "records.jsonl");
  if (redoDesignNode) {
    const order = (id: string) => allCases.findIndex((c) => c.id === id);
    writeReport((await redoDesignNodeArms(baseUrl, journal, { email: adminEmail, password: adminPassword })).sort((a, b) => order(a.caseId) - order(b.caseId)));
    console.log(`results: ${outDir}`);
    return;
  }
  const done = existsSync(journal)
    ? [...new Map(readFileSync(journal, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as CaseRecord).map((record) => [record.caseId, record])).values()].filter((record) => !record.error)
    : [];
  const records: CaseRecord[] = [...done];
  const queue = cases.filter((entry) => !done.some((record) => record.caseId === entry.id));
  if (done.length) console.log(`resuming: ${done.length} cases already recorded`);
  await Promise.all(
    Array.from({ length: workers }, async (_, worker) => {
      const session = await openPreview(baseUrl, path.join(outDir, `worker-${worker}`));
      try {
        await signInAsAdmin(session, { email: adminEmail, password: adminPassword });
        for (let entry = queue.shift(); entry; entry = queue.shift()) {
          console.log(`[${entry.id}] ${entry.category} …`);
          const record = await runCase(session, entry).catch((error) => ({ caseId: entry!.id, category: entry!.category, outcome: "tie" as const, confidence: 0, swapConsistent: false, prompt: entry!.prompt, rationale: "", error: String(error instanceof Error ? error.message : error).slice(0, 300), ms: 0 }));
          records.push(record);
          appendFileSync(journal, `${JSON.stringify(record)}\n`);
          console.log(`[${entry.id}] ${record.error ? `error: ${record.error}` : `${record.outcome} (confidence ${record.confidence}, ${Math.round(record.ms / 1000)} s)`}`);
        }
      } finally {
        await session.close();
      }
    }),
  );
  // --merge <report.json>: rerun cases replace their rows in an earlier report.
  const mergeFrom = flag("merge");
  if (mergeFrom) {
    const earlier = (JSON.parse(readFileSync(mergeFrom, "utf8")) as { cases: CaseRecord[] }).cases;
    const rerun = new Set(records.map((record) => record.caseId));
    records.unshift(...earlier.filter((record) => !rerun.has(record.caseId)));
  }
  const order = (id: string) => allCases.findIndex((c) => c.id === id);
  records.sort((a, b) => order(a.caseId) - order(b.caseId));
  writeReport(records);
  console.log(`results: ${outDir}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
