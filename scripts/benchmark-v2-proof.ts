/**
 * Proof gate 2.5 (offline) — benchmark v2 statistics and raw-HTML handling.
 * The live report comes from `npm run benchmark:v2 -- <test-copy-url>`.
 *
 * Run: npm run proof:benchmark-v2
 */
import assert from "node:assert/strict";
import { extractHtmlDocument, stripScripts } from "../lib/benchmark/raw-html";
import { benchmarkGateDecision, benchmarkPairId, benchmarkRoutesEnabled, isBenchmarkSlug, pairNonce } from "../lib/benchmark/route-gate";
import { v2Report, winRate, type V2CaseResult } from "../lib/benchmark/v2-stats";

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

console.log("benchmark-v2 proof passed");
