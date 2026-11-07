/**
 * Proof gate 2.5 (offline) — benchmark v2 statistics and raw-HTML handling.
 * The live report comes from `npm run benchmark:v2 -- <test-copy-url>`.
 *
 * Run: npm run proof:benchmark-v2
 */
import assert from "node:assert/strict";
import { extractHtmlDocument, stripScripts } from "../lib/benchmark/raw-html";
import { v2Report, winRate, type V2CaseResult } from "../lib/benchmark/v2-stats";
import { readFileSync } from "node:fs";
import { HARNESS_ONLY_SECTIONS, parseRawDesignNodeAnswer, rawDesignNodePrompt } from "../lib/benchmark/raw-designnode";
import { tryRecoverTruncatedJSON } from "../lib/canvas/generate-design-core";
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
console.log("[proof] 2. raw HTML: fenced or bare documents extracted; scripts, handlers and javascript: URLs removed before rendering");

// 3. Harness fix 5: the raw-DesignNode arm gets the harness's schema prefix and nothing else.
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
console.log("[proof] 3. raw DesignNode: same schema prefix, suffix is only the brief and viewport; no brief/taste/verify in the route");

// 4. A raw answer cut at the token cap keeps its complete sections, as the harness's does.
{
  const section = (i: number) => ({ id: `frame-s${i}xx`, type: "frame", name: `Section ${i}`, style: { padding: { top: 48, right: 24, bottom: 48, left: 24 } }, children: [{ id: `text-t${i}xx`, type: "text", name: "Heading", content: { text: `Heading ${i}` } }] });
  const pretty = JSON.stringify({ id: "frame-root", type: "frame", name: "Page", children: [0, 1, 2, 3, 4].map(section) }, null, 2);
  const cut = pretty.slice(0, Math.floor(pretty.length * 0.85));
  assert.equal(tryRecoverTruncatedJSON(cut), null, "the generic repair alone fails on a pretty tree cut mid-property");
  const recovered = parseRawDesignNodeAnswer(cut, "length") as { children: unknown[] };
  assert.ok(recovered.children.length >= 3 && recovered.children.length < 5, `kept the complete sections (${recovered.children.length})`);
  assert.throws(() => parseRawDesignNodeAnswer(cut, "stop"), "a cut answer that claims to be complete is not repaired");
}
console.log("[proof] 4. raw DesignNode: a truncated pretty-printed tree keeps its complete sections (generic repair alone: none)");

console.log("benchmark-v2 proof passed");
