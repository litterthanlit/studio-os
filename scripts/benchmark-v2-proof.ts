/**
 * Proof gate 2.5 (offline) — benchmark v2 statistics and raw-HTML handling.
 * The live report comes from `npm run benchmark:v2 -- <test-copy-url>`.
 *
 * Run: npm run proof:benchmark-v2
 */
import assert from "node:assert/strict";
import { extractHtmlDocument, stripScripts } from "../lib/benchmark/raw-html";
import { parseJudgeInput } from "../lib/benchmark/judge-input";
import {
  benchmarkGateDecision,
  benchmarkPairId,
  benchmarkRoutesEnabled,
  checkBenchmarkCaller,
  isBenchmarkSlug,
  pairNonce,
  type BenchmarkAdminClient,
} from "../lib/benchmark/route-gate";
import { v2Report, winRate, type V2CaseResult } from "../lib/benchmark/v2-stats";
import { readFileSync } from "node:fs";
import { HARNESS_ONLY_SECTIONS, parseRawDesignNodeAnswer, rawDesignNodePrompt } from "../lib/benchmark/raw-designnode";
import { parseDesignNodeResponse, tryRecoverTruncatedJSON } from "../lib/canvas/generate-design-core";
import { createSectionStreamParser } from "../lib/engine/stream-parse";
import { buildDesignTreePromptParts } from "../lib/canvas/design-tree-prompt";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";

const result = (category: string, outcome: V2CaseResult["outcome"], swapConsistent = true): V2CaseResult => ({ caseId: `${category}-${Math.random()}`, category, outcome, confidence: 0.8, swapConsistent });

const results = [
  ...Array.from({ length: 6 }, () => result("editorial", "harnessed")),
  ...Array.from({ length: 2 }, () => result("editorial", "raw")),
  ...Array.from({ length: 2 }, () => result("dashboard", "tie", false)),
];
const overall = winRate(results);
assert.equal(overall.winRate, 0.7, "(6 + 2×0.5) / 10");
assert.deepEqual([overall.harnessed, overall.raw, overall.ties], [6, 2, 2]);
assert.ok(overall.ci95[0] <= overall.winRate && overall.winRate <= overall.ci95[1], `CI ${overall.ci95} contains ${overall.winRate}`);
assert.ok(overall.ci95[0] > 0.3 && overall.ci95[1] < 1, "a 10-case CI is wide but bounded");
assert.deepEqual(winRate(results), overall, "seeded bootstrap: the same results give the same interval");
assert.deepEqual(winRate(results.map((r) => ({ ...r, outcome: "harnessed" as const }))).ci95, [1, 1]);
assert.equal(winRate([]).n, 0);
const report = v2Report(results);
assert.equal(report.byCategory.editorial!.winRate, 0.75);
assert.equal(report.byCategory.dashboard!.winRate, 0.5);
assert.equal(report.swapConsistency, 0.8);
console.log(`[proof] 1. win rate ${overall.winRate} (CI ${overall.ci95.join("–")}), per category, swap consistency ${report.swapConsistency}; deterministic`);

assert.equal(extractHtmlDocument("Here you go:\n```html\n<!DOCTYPE html><html><body>hi</body></html>\n```\nEnjoy"), "<!DOCTYPE html><html><body>hi</body></html>");
assert.equal(extractHtmlDocument("<html><body>bare</body></html> trailing"), "<html><body>bare</body></html>");
assert.equal(extractHtmlDocument("I cannot do that."), null);
const stripped = stripScripts('<html><body onload="steal()"><script>alert(1)</script><a href="javascript:x()">a</a><script src="x.js"/></body></html>');
assert.ok(!/script|onload|javascript:/i.test(stripped), stripped);
console.log("[proof] 2. raw HTML: fenced or bare documents extracted; scripts, handlers and javascript: URLs removed (a tidy-up, not a safety boundary)");

// 3. Benchmark routes: flag first (404), then admin (401 signed out, 403 not admin).
assert.equal(benchmarkRoutesEnabled({}), false, "unset flag: off");
for (const value of ["false", "1", "TRUE", "true ", "yes"]) assert.equal(benchmarkRoutesEnabled({ STUDIO_OS_BENCHMARK_ROUTES: value }), false, `"${value}" is not "true"`);
assert.equal(benchmarkRoutesEnabled({ STUDIO_OS_BENCHMARK_ROUTES: "true" }), true);
for (const caller of ["admin", "signed-out", "not-admin", null] as const) assert.equal(benchmarkGateDecision(false, caller), 404, `flag off wins over ${caller}`);
assert.equal(benchmarkGateDecision(true, "admin"), null);
assert.equal(benchmarkGateDecision(true, "signed-out"), 401);
assert.equal(benchmarkGateDecision(true, "not-admin"), 403);
assert.equal(benchmarkGateDecision(true, null), 403, "an unknown caller is refused");
console.log("[proof] 3. benchmark routes: flag off answers 404 for everyone; with the flag, only an admin passes (401 signed out, 403 not admin)");

// 4. Pair ids: slugs only, and unique per call so importPairs never replaces a labeled pair.
for (const ok of ["benchmark-v2", "ED-1", "a_b", "x".repeat(64)]) assert.ok(isBenchmarkSlug(ok), ok);
for (const bad of ["", "x".repeat(65), "a:b", "a/b", "a b", "../x", "ED-1\n", "é", 7, null, undefined]) assert.ok(!isBenchmarkSlug(bad), String(bad));
const first = benchmarkPairId("benchmark-v2", "ED-1", "2026-11-18T120000", pairNonce());
const second = benchmarkPairId("benchmark-v2", "ED-1", "2026-11-18T120000", pairNonce());
assert.notEqual(first, second, "same set, case and run id: two judgements, two pairs");
assert.match(first, /^benchmark-v2:ED-1:2026-11-18T120000\.[a-z0-9]+-[0-9a-f]{6}$/);
assert.match(benchmarkPairId("s", "c", undefined, "n1"), /^s:c:n1$/);
const nonces = new Set(Array.from({ length: 1000 }, () => pairNonce()));
assert.equal(nonces.size, 1000, "1000 nonces, no repeat");
// Negative control: the old id (set and case only) repeats for a rerun, so the same check fails on it.
const oldPairId = (set: string, caseId: string) => `${set}:${caseId}`;
const oldRepeats = (() => {
  try {
    assert.notEqual(oldPairId("benchmark-v2", "ED-1"), oldPairId("benchmark-v2", "ED-1"));
    return false;
  } catch {
    return true;
  }
})();
assert.ok(oldRepeats, "negative control: the old construction must fail the uniqueness check");
console.log(`[proof] 4. pair ids: slugs validated; ids unique per call (${first}); negative control: old id "${oldPairId("benchmark-v2", "ED-1")}" repeats on rerun and fails the check`);

// 6. The admin check fails closed: only { ok: true } from assertAdmin is an admin.
async function adminCases() {
  const calls: string[] = [];
  const fake = (answer: () => Promise<unknown>): BenchmarkAdminClient => ({
    setAuth: (token) => calls.push(`set:${token}`),
    clearAuth: () => calls.push("clear"),
    query: () => answer(),
  });
  const bearer = { headers: new Headers({ authorization: "Bearer tok-1" }) };
  const cases: Array<[string, { headers: Headers }, BenchmarkAdminClient | null, string]> = [
    ["ok: true", bearer, fake(async () => ({ ok: true })), "admin"],
    ["ok: \"true\" (a string)", bearer, fake(async () => ({ ok: "true" })), "not-admin"],
    ["ok: false", bearer, fake(async () => ({ ok: false })), "not-admin"],
    ["null result", bearer, fake(async () => null), "not-admin"],
    ["ADMIN_REQUIRED error", bearer, fake(async () => { throw new Error("Uncaught Error: ADMIN_REQUIRED"); }), "not-admin"],
    ["network error", bearer, fake(async () => { throw new Error("fetch failed"); }), "not-admin"],
    ["Convex hides the text (production)", bearer, fake(async () => { throw new Error("Server Error"); }), "not-admin"],
    ["UNAUTHENTICATED error", bearer, fake(async () => { throw new Error("Uncaught Error: UNAUTHENTICATED"); }), "signed-out"],
    ["no Convex client", bearer, null, "not-admin"],
    ["no Authorization header", { headers: new Headers() }, fake(async () => ({ ok: true })), "signed-out"],
    ["Basic, not Bearer", { headers: new Headers({ authorization: "Basic tok-1" }) }, fake(async () => ({ ok: true })), "signed-out"],
    ["token in a cookie only", { headers: new Headers({ cookie: "token=tok-1" }) }, fake(async () => ({ ok: true })), "signed-out"],
    ["Bearer with no token", { headers: new Headers({ authorization: "Bearer " }) }, fake(async () => ({ ok: true })), "signed-out"],
  ];
  for (const [name, req, client, expected] of cases) {
    assert.equal(await checkBenchmarkCaller(req, client), expected, name);
  }
  // The token reaches Convex only from the Bearer header, and auth is cleared after every query.
  calls.length = 0;
  await checkBenchmarkCaller(bearer, fake(async () => ({ ok: true })));
  await checkBenchmarkCaller(bearer, fake(async () => { throw new Error("boom"); }));
  assert.deepEqual(calls, ["set:tok-1", "clear", "set:tok-1", "clear"]);
  console.log(`[proof] 6. admin check: ${cases.length} cases; only { ok: true } is an admin, errors and odd results fail closed; token only from "Bearer"`);
}

// 5. Judge inputs are capped and typed like the raw route's.
function judgeInputCases() {
  // The raw arm is part of the input since harness fix 5; the default pairing takes rawHtml.
  const base = { set: "benchmark-v2", caseId: "ED-1", category: "editorial", prompt: "  A page  ", rawHtml: "<html><body>raw</body></html>" };
  const ok = parseJudgeInput(base);
  assert.ok(ok.ok && ok.input.prompt === "A page" && ok.input.references.length === 0 && ok.input.runId === undefined);
  const long = parseJudgeInput({ ...base, prompt: "x".repeat(5000) });
  assert.ok(long.ok && long.input.prompt.length === 2000, "prompt cut to 2000");
  const numeric = parseJudgeInput({ ...base, prompt: 42 });
  assert.ok(numeric.ok && numeric.input.prompt === "42", "prompt coerced to a string");
  assert.equal(parseJudgeInput({ ...base, prompt: "   " }).ok, false, "empty prompt");
  for (const category of ["", "a b", "x".repeat(65), 3, undefined, "<img>"]) {
    assert.equal(parseJudgeInput({ ...base, category }).ok, false, `category ${String(category)}`);
  }
  for (const references of ["https://a.test/x.png", { 0: "https://a.test" }, 5, null]) {
    const parsed = parseJudgeInput({ ...base, references });
    assert.ok(!parsed.ok && /references/.test(parsed.error), `references ${JSON.stringify(references)}: 400`);
  }
  const refs = parseJudgeInput({
    ...base,
    references: ["http://a.test/1.png", "javascript:alert(1)", "data:image/png;base64,AA", 7, null, "not a url", "file:///etc/passwd",
      ...Array.from({ length: 8 }, (_, i) => `https://cdn.test/${i}.png`)],
  });
  assert.ok(refs.ok);
  assert.deepEqual(refs.input.references, Array.from({ length: 6 }, (_, i) => `https://cdn.test/${i}.png`), "only https:, at most 6");
  assert.equal(parseJudgeInput(null).ok, false);
  assert.equal(parseJudgeInput("x").ok, false);
  assert.equal(parseJudgeInput({ ...base, set: "a:b" }).ok, false);
  assert.equal(parseJudgeInput({ ...base, runId: "../x" }).ok, false);
  console.log("[proof] 5. judge inputs: prompt string ≤ 2000, category a slug, references an array of ≤ 6 https: URLs (non-array is a 400)");
}

// 7. Harness fix 5: the raw-DesignNode arm gets the harness's schema prefix and nothing else.
for (const breakpoint of ["desktop", "mobile"] as const) {
  const prompt = "A checkout page for a specialty coffee shop";
  const raw = rawDesignNodePrompt({ prompt, breakpoint, hasReferences: true });
  const harness = buildDesignTreePromptParts(defaultDesignTokens(), prompt, "Site", { breakpoint });
  assert.equal(raw.prefix, harness.prefix, `${breakpoint}: the same schema prefix as the harness`);
  for (const section of HARNESS_ONLY_SECTIONS) assert.ok(!raw.suffix.includes(section) && !raw.prefix.includes(section), `${breakpoint}: no "${section}"`);
  assert.ok(raw.suffix.includes(prompt) && raw.suffix.includes(breakpoint === "mobile" ? "375px" : "1440px"), `${breakpoint}: brief and viewport only`);
}
const routeSource = readFileSync("app/api/benchmark/raw/route.ts", "utf8");
assert.ok(!/compileTaste|buildDesignBrief|executePipeline|runChecks/.test(routeSource), "the raw route runs no brief, taste or verify step");
console.log("[proof] 7. raw DesignNode: same schema prefix, suffix is only the brief and viewport; no brief/taste/verify in the route");

// 8. A raw answer cut at the token cap keeps its complete sections, as the harness's does: the
// harness's base call recovers a cut-off stream from its last complete section
// (createSectionStreamParser().recover()) before it falls back to the generic repair, and
// parseRawDesignNodeAnswer does the same. Since harness fix 1 (8e79d13) the generic repair
// (tryRecoverTruncatedJSON) no longer gives up on a pretty tree cut mid-property: it closes the
// tree at the last value boundary, which keeps a half-written last section. The section parser
// keeps only sections that were finished, so the two still differ, and the raw arm follows the harness.
{
  const sections = [0, 1, 2, 3, 4].map((i) => ({ id: `frame-s${i}xx`, type: "frame", name: `Section ${i}`, style: { padding: { top: 48, right: 24, bottom: 48, left: 24 } }, children: [{ id: `text-t${i}xx`, type: "text", name: "Heading", content: { text: `Heading ${i}` } }] }));
  const pretty = JSON.stringify({ id: "frame-root", type: "frame", name: "Page", children: sections }, null, 2);
  const cut = pretty.slice(0, Math.floor(pretty.length * 0.85));
  const generic = tryRecoverTruncatedJSON(cut);
  assert.ok(generic, "the generic repair (fix 1) now recovers a pretty tree cut mid-property");
  const genericTree = JSON.parse(generic) as { children: Array<Record<string, unknown>> };
  const recovered = parseRawDesignNodeAnswer(cut, "length") as { children: unknown[] };
  assert.ok(recovered.children.length >= 3 && recovered.children.length < 5, `kept the complete sections (${recovered.children.length})`);
  assert.deepEqual(recovered.children, sections.slice(0, recovered.children.length), "every kept section is complete, exactly as written");
  assert.equal(genericTree.children.length, recovered.children.length + 1, "the generic repair also keeps the section the cut went through");
  assert.notDeepEqual(genericTree.children.at(-1), sections[genericTree.children.length - 1], "that last section is half-written");
  // The raw arm takes the harness's section-level result, not the generic repair's.
  const harnessStream = createSectionStreamParser();
  harnessStream.push(cut);
  assert.deepEqual(recovered, JSON.parse(harnessStream.recover()!), "the raw arm recovers what the harness's streamed base call recovers");
  // An answer cut short that does not report "length" skips the section parser in both, and the
  // shared parse (parseDesignNodeResponse) falls back to the generic repair after a failed JSON.parse.
  // Before fix 1 that repair returned null here and this threw; now it returns the generic tree.
  assert.deepEqual(parseRawDesignNodeAnswer(cut, "stop"), parseDesignNodeResponse(cut, "stop"), "finish \"stop\": the harness's shared parse");
  assert.deepEqual(parseRawDesignNodeAnswer(cut, "stop"), genericTree, "finish \"stop\": the generic repair's tree");
  assert.throws(() => parseRawDesignNodeAnswer("I cannot do that.", "stop"), "no JSON at all still fails");
  console.log(`[proof] 8. raw DesignNode: a truncated pretty-printed tree keeps its ${recovered.children.length} complete sections, as the harness does (generic repair alone: ${genericTree.children.length}, the last half-written)`);
}

judgeInputCases();
adminCases().then(
  () => console.log("benchmark-v2 proof passed"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
