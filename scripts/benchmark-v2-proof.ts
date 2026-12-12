/**
 * Proof gate 2.5 (offline) — benchmark v2 statistics and raw-HTML handling.
 * The live report comes from `npm run benchmark:v2 -- <test-copy-url>`.
 *
 * Run: npm run proof:benchmark-v2
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractHtmlDocument, stripScripts } from "../lib/benchmark/raw-html";
import { pairIdForPairing, parseJudgeInput, type JudgeInput, prepareCallerTree, CALLER_TREE_MAX_BYTES } from "../lib/benchmark/judge-input";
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
import { HARNESS_ONLY_SECTIONS, parseRawDesignNodeAnswer, parseRawMode, rawDesignNodePrompt } from "../lib/benchmark/raw-designnode";
import { walkDesignTree, type DesignNode } from "../lib/canvas/design-node";
import { validateAndNormalizeDesignTree } from "../lib/canvas/design-tree-validator";
import { buildRenderDocument } from "../lib/render/render";
import { parseDesignNodeResponse, tryRecoverTruncatedJSON } from "../lib/canvas/generate-design-core";
import { createSectionStreamParser } from "../lib/engine/stream-parse";
import { buildDesignTreePromptParts } from "../lib/canvas/design-tree-prompt";
import { exceedsMaxTreeDepth } from "../lib/canvas/tree-depth";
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
assert.match(first, /^benchmark-v2:ED-1:2026-11-18T120000\.[a-z0-9]+-[0-9a-f]{16}$/);
assert.match(benchmarkPairId("s", "c", undefined, "n1"), /^s:c:n1$/);
const nonces = new Set(Array.from({ length: 1000 }, () => pairNonce()));
assert.equal(nonces.size, 1000, "1000 nonces, no repeat");
for (const n of nonces) {
  assert.match(n, /^[a-z0-9]+-[0-9a-f]{16}$/, "nonce is a time prefix, '-', and exactly 16 hex characters; no ':' or '.'");
}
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
/** A valid harnessed tree: every judge input carries one since the harnessed tree is prepared there too. */
const harnessedFixture = { id: "frame-h", type: "frame", name: "Harnessed", children: [{ id: "frame-h0", type: "frame", name: "Hero", children: [{ id: "text-h0", type: "text", name: "Title", content: { text: "Hello" } }] }] };

function judgeInputCases() {
  // The raw arm is part of the input since harness fix 5; the default pairing takes rawHtml.
  const base = { set: "benchmark-v2", caseId: "ED-1", category: "editorial", prompt: "  A page  ", rawHtml: "<html><body>raw</body></html>", harnessedTree: harnessedFixture };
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
  assert.ok(raw.suffix.includes(prompt) && raw.suffix.includes(breakpoint === "mobile" ? "390px" : "1440px"), `${breakpoint}: brief and viewport only`);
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

// 9. Raw route mode and the judge's raw arm: pairing, exactly one of rawHtml / rawTree, the tree a
// plain object of at most 512 KB that passes the harness's validation.
function rawArmCases() {
  assert.equal(parseRawMode(undefined), "html", "no mode: html");
  assert.equal(parseRawMode("html"), "html");
  assert.equal(parseRawMode("designnode"), "designnode");
  for (const bad of ["", "HTML", "DesignNode", "raw-designnode", "svg", null, 1, true, ["html"], { mode: "html" }]) {
    assert.equal(parseRawMode(bad), null, `mode ${JSON.stringify(bad)}: 400`);
  }
  const routeSource = readFileSync("app/api/benchmark/raw/route.ts", "utf8");
  assert.match(routeSource, /const mode = parseRawMode\(guarded\.body\.mode\);\s*if \(!mode\) return NextResponse\.json\([^;]*status: 400 \}\);/, "the raw route answers a bad mode with 400");

  const scalars = { set: "benchmark-v2", caseId: "ED-1", category: "editorial", prompt: "A page", harnessedTree: harnessedFixture };
  const section = (i: number) => ({ id: `frame-s${i}`, type: "frame", name: `Section ${i}`, children: [{ id: `text-t${i}`, type: "text", name: "Heading", content: { text: `Heading ${i}` } }] });
  const tree = { id: "frame-root", type: "frame", name: "Page", children: [section(0), section(1)] };
  const html = parseJudgeInput({ ...scalars, rawHtml: "<html></html>" });
  assert.ok(html.ok && html.input.raw.pairing === "raw-html", "no pairing: raw-html");
  const explicitHtml = parseJudgeInput({ ...scalars, pairing: "raw-html", rawHtml: "<html></html>" });
  assert.ok(explicitHtml.ok && explicitHtml.input.raw.pairing === "raw-html");
  const dn = parseJudgeInput({ ...scalars, pairing: "raw-designnode", rawTree: tree });
  assert.ok(dn.ok && dn.input.raw.pairing === "raw-designnode" && dn.input.raw.tree.children?.length === 2, "a valid tree passes");
  const rejected = (body: Record<string, unknown>, pattern: RegExp, label: string) => {
    const parsed = parseJudgeInput({ ...scalars, ...body });
    assert.ok(!parsed.ok && pattern.test(parsed.error), `${label}: 400 (${parsed.ok ? "accepted" : parsed.error})`);
  };
  for (const pairing of ["raw", "designnode", "RAW-HTML", "", null, 1, ["raw-html"]]) rejected({ pairing, rawHtml: "<html></html>" }, /pairing must be/, `pairing ${JSON.stringify(pairing)}`);
  rejected({ rawHtml: "<html></html>", rawTree: tree }, /raw-html/, "raw-html with both");
  rejected({ pairing: "raw-designnode", rawHtml: "<html></html>", rawTree: tree }, /raw-designnode/, "raw-designnode with both");
  rejected({}, /raw-html/, "raw-html with neither");
  rejected({ pairing: "raw-designnode" }, /raw-designnode/, "raw-designnode with neither");
  rejected({ rawTree: tree }, /raw-html/, "a tree under the html pairing");
  rejected({ pairing: "raw-designnode", rawHtml: "<html></html>" }, /raw-designnode/, "html under the designnode pairing");
  for (const rawHtml of ["", 7, { html: "x" }, null]) rejected({ rawHtml }, /raw-html/, `rawHtml ${JSON.stringify(rawHtml)}`);
  for (const rawTree of [null, "{}", 42, true, [tree], JSON.stringify(tree)]) rejected({ pairing: "raw-designnode", rawTree }, /rawTree must be a JSON object/, `rawTree ${JSON.stringify(rawTree).slice(0, 30)}`);
  rejected({ pairing: "raw-designnode", rawTree: new Date() }, /rawTree must be a JSON object/, "a non-plain object");
  rejected({ pairing: "raw-designnode", rawTree: { type: "text", id: "t", name: "T" } }, /not a valid DesignNode tree/, "a tree the harness would reject");
  // Size: just under the cap passes, just over is a 400.
  const padded = (bytes: number) => {
    const shell = { ...tree, name: "" };
    return { ...shell, name: "x".repeat(bytes - JSON.stringify(shell).length) };
  };
  assert.equal(JSON.stringify(padded(CALLER_TREE_MAX_BYTES)).length, CALLER_TREE_MAX_BYTES);
  assert.ok(parseJudgeInput({ ...scalars, pairing: "raw-designnode", rawTree: padded(CALLER_TREE_MAX_BYTES) }).ok, "exactly 512 KB passes");
  rejected({ pairing: "raw-designnode", rawTree: padded(CALLER_TREE_MAX_BYTES + 1) }, /larger than 512 KB/, "512 KB + 1 byte");
  // Multi-byte characters count as bytes, not characters.
  rejected({ pairing: "raw-designnode", rawTree: { ...tree, name: "é".repeat(CALLER_TREE_MAX_BYTES / 2) } }, /larger than 512 KB/, "512 KB of two-byte characters");

  // The harnessed tree takes the same checks: present, a plain object, ≤ 512 KB, a valid tree.
  const htmlArm = { rawHtml: "<html></html>" };
  const prepared = parseJudgeInput({ ...scalars, ...htmlArm });
  assert.ok(prepared.ok && prepared.input.harnessedTree.children?.length === 1, "a valid harnessed tree passes");
  rejected({ ...htmlArm, harnessedTree: undefined }, /harnessedTree must be a JSON object/, "no harnessedTree");
  for (const harnessedTree of [null, "{}", 42, true, [harnessedFixture], JSON.stringify(harnessedFixture)]) {
    rejected({ ...htmlArm, harnessedTree }, /harnessedTree must be a JSON object/, `harnessedTree ${JSON.stringify(harnessedTree)?.slice(0, 30)}`);
  }
  rejected({ ...htmlArm, harnessedTree: new Date() }, /harnessedTree must be a JSON object/, "a non-plain harnessed object");
  rejected({ ...htmlArm, harnessedTree: { type: "text", id: "t", name: "T" } }, /harnessedTree is not a valid DesignNode tree/, "a harnessed tree the harness would reject");
  assert.ok(parseJudgeInput({ ...scalars, ...htmlArm, harnessedTree: padded(CALLER_TREE_MAX_BYTES) }).ok, "an exactly 512 KB harnessed tree passes");
  rejected({ ...htmlArm, harnessedTree: padded(CALLER_TREE_MAX_BYTES + 1) }, /harnessedTree is larger than 512 KB/, "harnessed 512 KB + 1 byte");
  rejected({ ...htmlArm, harnessedTree: { ...tree, name: "é".repeat(CALLER_TREE_MAX_BYTES / 2) } }, /harnessedTree is larger than 512 KB/, "harnessed 512 KB of two-byte characters");
  // Both trees are checked: a good raw arm does not carry a bad harnessed tree, nor the reverse.
  rejected({ pairing: "raw-designnode", rawTree: tree, harnessedTree: [tree] }, /harnessedTree must be a JSON object/, "good rawTree, bad harnessedTree");
  rejected({ pairing: "raw-designnode", rawTree: [tree] }, /rawTree must be a JSON object/, "bad rawTree, good harnessedTree");

  // Depth guard (B-24): iterative <= 64 levels passes; 65 levels and 1,500-level nested trees return 400 without V8 stack overflow.
  const buildIterativeTree = (levels: number) => {
    let cur: Record<string, unknown> = {
      id: `leaf-${levels}`,
      type: "text",
      name: "Leaf",
      style: { padding: { top: 8, right: 8, bottom: 8, left: 8 } },
      content: { text: "Hello" },
    };
    for (let d = levels - 1; d >= 1; d--) {
      cur = { id: `frame-${d}`, type: "frame", name: `Frame ${d}`, children: [cur] };
    }
    return cur;
  };
  const tree64 = buildIterativeTree(64);
  const tree65 = buildIterativeTree(65);
  const tree1500 = buildIterativeTree(1500);
  // Also build a 15,000-level in-memory nested tree (exceeds V8 call stack if JSON.stringify or structuredClone ran first!).
  const tree15000 = buildIterativeTree(15000);
  assert.ok(parseJudgeInput({ ...scalars, pairing: "raw-designnode", rawTree: tree64 }).ok, "64-level rawTree passes");
  rejected({ pairing: "raw-designnode", rawTree: tree65 }, /exceeds maximum nesting depth/, "65-level rawTree rejected");
  rejected({ pairing: "raw-designnode", rawTree: tree1500 }, /exceeds maximum nesting depth/, "1,500-level rawTree rejected");
  rejected({ pairing: "raw-designnode", rawTree: tree15000 }, /exceeds maximum nesting depth/, "15,000-level rawTree rejected before JSON.stringify/structuredClone");
  rejected({ ...htmlArm, harnessedTree: tree1500 }, /harnessedTree exceeds maximum nesting depth/, "1,500-level harnessedTree rejected");
  rejected({ ...htmlArm, harnessedTree: tree15000 }, /harnessedTree exceeds maximum nesting depth/, "15,000-level harnessedTree rejected before JSON.stringify/structuredClone");

  // Wide shallow tree (500 siblings) passes cleanly.
  const wide500 = {
    id: "frame-wide",
    type: "frame",
    name: "Wide",
    children: [
      {
        id: "frame-wide-sec",
        type: "frame",
        name: "Section",
        children: Array.from({ length: 500 }, (_, i) => ({
          id: `item-${i}`,
          type: "text",
          name: `Item ${i}`,
          content: { text: `Row ${i}` },
        })),
      },
    ],
  };
  assert.equal(exceedsMaxTreeDepth(wide500), false, "wide shallow tree (500 siblings) passes exceedsMaxTreeDepth");
  assert.ok(parseJudgeInput({ ...scalars, pairing: "raw-designnode", rawTree: wide500 }).ok, "wide shallow tree (500 siblings) passes parseJudgeInput");

  // Cyclic object (cyc.self = cyc) rejected cleanly without TypeError from JSON.stringify.
  const cyc: Record<string, unknown> = { id: "frame-cyc", type: "frame", name: "Cyclic", children: [section(0)] };
  cyc.self = cyc;
  assert.equal(exceedsMaxTreeDepth(cyc), true, "cyc.self = cyc rejected by exceedsMaxTreeDepth");
  rejected({ pairing: "raw-designnode", rawTree: cyc }, /exceeds maximum nesting depth/, "cyc.self = cyc rejected without TypeError");

  // zMeta-masked cyclic children rejected cleanly without RangeError.
  const zMasked: Record<string, unknown> = { id: "frame-zmask", type: "frame", name: "ZMask" };
  zMasked.children = [zMasked];
  zMasked.zMeta = { a: { b: { c: { ref: zMasked } } } };
  assert.equal(exceedsMaxTreeDepth(zMasked), true, "zMeta-masked cyclic children rejected by exceedsMaxTreeDepth");
  rejected({ pairing: "raw-designnode", rawTree: zMasked }, /exceeds maximum nesting depth/, "zMeta-masked cyclic children rejected without RangeError");

  // 109-level shared DAG (where a 55-level subgraph is visited both shallowly via zMeta/first child and deeply at level 55) rejected cleanly.
  const sharedTail = buildIterativeTree(55);
  const deepPrefixLeaf: Record<string, unknown> = {
    id: "frame-bridge",
    type: "frame",
    name: "Bridge",
    children: [sharedTail],
  };
  let deepPrefix: Record<string, unknown> = deepPrefixLeaf;
  for (let d = 53; d >= 1; d--) {
    deepPrefix = { id: `prefix-${d}`, type: "frame", name: `Prefix ${d}`, children: [deepPrefix] };
  }
  const sharedDag109: Record<string, unknown> = {
    id: "frame-dag-root",
    type: "frame",
    name: "Shared DAG 109",
    children: [deepPrefix, sharedTail],
    zMeta: { nested: { nested2: { preview: sharedTail } } },
  };
  assert.equal(exceedsMaxTreeDepth(sharedDag109), true, "109-level shared DAG rejected by exceedsMaxTreeDepth");
  rejected({ pairing: "raw-designnode", rawTree: sharedDag109 }, /exceeds maximum nesting depth/, "109-level shared DAG rejected");

  // 63×63 alternating `{ wrap: ... }` + `children: [...]` payload (~4,160 nested objects — deep enough that
  // V8's own `JSON.stringify` throws `RangeError: Maximum call stack size exceeded`!) rejected cleanly by
  // `exceedsMaxTreeDepth` / `parseJudgeInput` BEFORE `JSON.stringify` or `structuredClone` runs.
  const buildAltWrapChildren = (outerLevels: number, innerLevels: number) => {
    let cur: Record<string, unknown> = {
      id: "alt-leaf",
      type: "text",
      name: "Leaf",
      content: { text: "deep" },
    };
    for (let outer = outerLevels; outer >= 1; outer--) {
      let wrapped: Record<string, unknown> = { children: [cur] };
      for (let inner = innerLevels - 1; inner >= 1; inner--) {
        wrapped = { wrap: wrapped };
      }
      cur = {
        id: `alt-${outer}`,
        type: "frame",
        name: `Alt ${outer}`,
        wrap: wrapped,
      };
    }
    return cur;
  };
  const altPayload63x63 = buildAltWrapChildren(63, 63);
  assert.equal(
    exceedsMaxTreeDepth(altPayload63x63),
    true,
    "63x63 alternating { wrap } + children payload rejected by exceedsMaxTreeDepth",
  );
  rejected(
    { pairing: "raw-designnode", rawTree: altPayload63x63 },
    /exceeds maximum nesting depth/,
    "63x63 alternating { wrap } + children payload rejected before JSON.stringify RangeError",
  );
  // Also verify a JSON-roundtripped alternating payload (e.g. 10x20 = 210 hops > 144 rawDepth cap) is rejected.
  const altJsonPayload = JSON.parse(JSON.stringify(buildAltWrapChildren(10, 20))) as Record<string, unknown>;
  assert.equal(exceedsMaxTreeDepth(altJsonPayload), true, "10x20 alternating JSON payload (> 144 raw hops) rejected by exceedsMaxTreeDepth");
  rejected(
    { pairing: "raw-designnode", rawTree: altJsonPayload },
    /exceeds maximum nesting depth/,
    "10x20 alternating JSON payload rejected",
  );

  // Self-referential array expandos (`a.self = a`) on both non-children arrays and `children` arrays rejected without RangeError.
  const expandoMetaArr: unknown[] & { self?: unknown } = [];
  expandoMetaArr.self = expandoMetaArr;
  const withMetaExpando: Record<string, unknown> = {
    id: "frame-expando-meta",
    type: "frame",
    name: "ExpandoMeta",
    children: [section(0)],
    meta: expandoMetaArr,
  };
  assert.equal(exceedsMaxTreeDepth(withMetaExpando), true, "array expando cycle on non-children key rejected by exceedsMaxTreeDepth");
  rejected(
    { pairing: "raw-designnode", rawTree: withMetaExpando },
    /exceeds maximum nesting depth/,
    "array expando cycle on non-children key rejected without RangeError",
  );

  const expandoChildrenArr: unknown[] & { self?: unknown } = [section(0)];
  expandoChildrenArr.self = expandoChildrenArr;
  const withChildrenExpando: Record<string, unknown> = {
    id: "frame-expando-children",
    type: "frame",
    name: "ExpandoChildren",
    children: expandoChildrenArr,
  };
  assert.equal(exceedsMaxTreeDepth(withChildrenExpando), true, "array expando cycle on children array rejected by exceedsMaxTreeDepth");
  rejected(
    { pairing: "raw-designnode", rawTree: withChildrenExpando },
    /exceeds maximum nesting depth/,
    "array expando cycle on children array rejected without RangeError",
  );

  // The pairing is visible in the pair id; the two pairings of one case never share an id.
  const nonce = pairNonce();
  const htmlId = pairIdForPairing(benchmarkPairId("benchmark-v2", "ED-1", "run1", nonce), "raw-html");
  const dnId = pairIdForPairing(benchmarkPairId("benchmark-v2", "ED-1", "run1", nonce), "raw-designnode");
  assert.equal(htmlId, `benchmark-v2:ED-1:run1.${nonce}`, "the html pairing keeps main's id");
  assert.equal(dnId, `benchmark-v2:ED-1:run1.${nonce}:designnode`);
  assert.notEqual(htmlId, dnId, "same nonce, different pairing: different ids");
  console.log("[proof] 9. raw arm: mode only html/designnode; pairing only raw-html/raw-designnode with exactly its own field; rawTree and harnessedTree each a plain object ≤ 64 levels & ≤ 512 KB that validates; pairing in the pair id");
}

// 10. A hostile caller tree comes out of the judge's preparation step harmless.
function hostileTreeCases() {
  const hostile = {
    id: "frame-root",
    type: "frame",
    name: "Page",
    style: { background: "url(http://127.0.0.1/x)", backgroundImage: "URL( 'http://127.0.0.1/y' )" },
    responsiveOverrides: { mobile: { background: "url(http://127.0.0.1/m)", color: "expression(alert(1))" } },
    children: [
      {
        id: "frame-s0",
        type: "frame",
        name: "Section",
        style: { background: "#fff", color: "javascript:alert(1)" },
        children: [
          { id: "script-1", type: "script", name: "<script>alert(1)</script>", content: { text: "<script>alert(1)</script>" } },
          { id: "button-1", type: "button", name: "Go", content: { text: "Go", href: "javascript:alert(1)" } },
          { id: "text-1", type: "text", name: "Link", content: { text: "Read", href: " JavaScript:alert(1)" }, style: { backgroundImage: "url(http://127.0.0.1/t)" } },
        ],
      },
    ],
  };
  const scalars = { set: "benchmark-v2", caseId: "ED-1", category: "editorial", prompt: "A page" };
  const cases: Array<[string, Record<string, unknown>, (input: JudgeInput) => DesignNode]> = [
    ["rawTree", { pairing: "raw-designnode", rawTree: hostile, harnessedTree: harnessedFixture }, (input) => (input.raw.pairing === "raw-designnode" ? input.raw.tree : assert.fail("raw arm is not a tree"))],
    ["harnessedTree", { rawHtml: "<html></html>", harnessedTree: hostile }, (input) => input.harnessedTree],
  ];
  for (const [field, arm, pick] of cases) {
    const parsed = parseJudgeInput({ ...scalars, ...arm });
    assert.ok(parsed.ok, `${field}: ${parsed.ok ? "" : parsed.error}`);
    const prepared = pick(parsed.input);
    assert.equal(hostile.style.background, "url(http://127.0.0.1/x)", `${field}: the caller's object is not mutated`);
    const types = new Set<string>();
    walkDesignTree(prepared, (node) => void types.add(node.type));
    assert.ok(!types.has("script" as never), `${field}: no script node survives validation`);
    assert.ok(types.has("button") && types.has("text"), `${field}: the link-carrying button and text survive, so the href checks below see them`);
    // Styles: hrefs aside (filtered at render, below), nothing that loads or runs anything is left.
    const serialized = JSON.stringify(prepared).replace(/"href":"[^"]*"/g, "");
    assert.ok(!/url\(|expression\(|javascript:|127\.0\.0\.1/i.test(serialized), `${field}: no url(), expression() or javascript: in any style: ${serialized}`);
    // href is data in the tree; the HTML the render browser gets carries no javascript: link.
    const html = buildRenderDocument(prepared);
    assert.ok(!/javascript:/i.test(html), `${field}: no javascript: URL in the rendered document`);
    assert.ok(!/<script>alert|url\(http:\/\/127/i.test(html), `${field}: no script element or local-network url() in the rendered document`);
    // The same preparation is the route's: prepareCallerTree is what parseJudgeInput applies.
    const direct = prepareCallerTree(hostile);
    assert.ok(direct.ok);
    assert.deepEqual(direct.tree, prepared, `${field}: parseJudgeInput applies prepareCallerTree`);
  }
  // Negative control: validation alone (no sanitizeTreeStyles) leaves the local-network url() in.
  const validatedOnly = validateAndNormalizeDesignTree(structuredClone(hostile));
  assert.ok(validatedOnly.ok && /127\.0\.0\.1/.test(JSON.stringify(validatedOnly.tree)), "negative control: validation alone keeps url(http://127.0.0.1/…)");
  console.log("[proof] 10. hostile rawTree and harnessedTree: script node dropped, url()/expression()/javascript: styles removed, javascript: hrefs not rendered (validation alone keeps the url(): negative control)");
}

function reportCalibrationCases() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "studio-os-bmv2-cal-"));
  try {
    const tsxBin = path.resolve("node_modules/.bin/tsx");
    const runDry = (outSubdir: string, agreeFile: string) => {
      const outPath = path.join(tmpDir, outSubdir);
      execFileSync(
        tsxBin,
        ["scripts/benchmark-v2.ts", "--dry-run", "--out", outPath, "--agreement", agreeFile],
        { cwd: process.cwd(), stdio: "pipe", timeout: 60_000 },
      );
      return {
        md: readFileSync(path.join(outPath, "report.md"), "utf8"),
        json: JSON.parse(readFileSync(path.join(outPath, "report.json"), "utf8")) as {
          judgeCalibration?: { status?: string; compared?: number; gate?: { passed?: boolean; failures?: string[] } };
        },
      };
    };

    const missing = runDry("out-missing", path.join(tmpDir, "missing-agreement.json"));
    assert.equal(missing.json.judgeCalibration?.status, "uncalibrated");
    assert.ok(missing.md.includes("Judge calibration: **UNESTABLISHED**"), "missing agreement marks report UNESTABLISHED");

    const passingFile = path.join(tmpDir, "passing.json");
    writeFileSync(
      passingFile,
      JSON.stringify({
        generatedAt: "2026-12-05T00:00:00.000Z",
        set: "benchmark-v2",
        compared: 32,
        agreement: 0.81,
        kappa: 0.62,
        decisiveAgreement: 0.84,
        byCategory: {
          editorial: { compared: 16, agreement: 0.85 },
          dashboard: { compared: 16, agreement: 0.77 },
        },
      }),
    );
    const passing = runDry("out-passing", passingFile);
    assert.equal(passing.json.judgeCalibration?.status, "passed");
    assert.ok(passing.md.includes("Judge calibration: **PASS**"), "passing agreement marks report PASS");
    assert.ok(
      passing.md.includes("32 pairs") &&
        passing.md.includes("81.0%") &&
        passing.md.includes("84.0%") &&
        passing.md.includes("kappa 0.62"),
      "passing report embeds measured agreement stats",
    );

    const failingFile = path.join(tmpDir, "failing.json");
    writeFileSync(
      failingFile,
      JSON.stringify({
        generatedAt: "2026-12-05T00:00:00.000Z",
        set: "benchmark-v2",
        compared: 12,
        agreement: 0.5,
        kappa: 0.2,
        decisiveAgreement: 0.55,
        byCategory: {
          editorial: { compared: 12, agreement: 0.5 },
        },
        gate: { passed: true, failures: [] },
      }),
    );
    const failing = runDry("out-failing", failingFile);
    assert.equal(failing.json.judgeCalibration?.status, "failed", "gate is recomputed from metrics even if JSON gate.passed was tampered");
    assert.equal(failing.json.judgeCalibration?.gate?.passed, false);
    assert.ok((failing.json.judgeCalibration?.gate?.failures?.length ?? 0) >= 4);
    assert.ok(failing.md.includes("Judge calibration: **FAIL**"), "failing agreement marks report FAIL");
    assert.ok(failing.md.includes("compared pairs 12 < 30"), "failing report lists gate failure details");

    console.log("[proof] 11. benchmark-v2 report writer reads judge agreement metrics and recomputes gate (unestablished / pass / fail)");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

rawArmCases();
hostileTreeCases();
judgeInputCases();
reportCalibrationCases();
adminCases().then(
  () => console.log("benchmark-v2 proof passed"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
