/**
 * Proof — HTML import (plan 030): a page written in the authoring subset imports as an exact,
 * editable design; every other page gets its pinned verdict, with its losses named; the
 * comparison never lets a loss explain pixels its box does not cover; and hostile pages reach
 * no network.
 *
 * Pure cases 1 to 5 and 13 always run. Browser cases 6 to 12 (and the route's browser half of
 * 13) fail the proof when no browser is found; only an explicit STUDIO_OS_DISABLE_SCREENSHOT=true
 * skips them, with one SKIP line.
 *
 * Offline: no model call and no Convex. The route runs in process with Convex unset and the
 * development auth bypass, and is never asked to write.
 *
 * Run: npm run proof:html-import
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import sharp from "sharp";
import type { DesignNode } from "../lib/canvas/design-node";
import { AUTHORING_SUBSET_RULES, authoringSubsetText } from "../lib/import/authoring-subset";
import {
  EXACT_TOLERANCE,
  MAX_UNEXPLAINED_SHARE,
  PIXEL_TOLERANCE,
  differingPixels,
  explainedByMoves,
  explainingBoxes,
  importVerdict,
  layoutMoves,
  pixels,
  unexplainedPixels,
  type Pixels,
} from "../lib/import/compare";
import {
  MISMATCH_REASON,
  TAILWIND_CDN_REASON,
  importHtml,
  validateImportedTree,
  validatorRewrites,
  type HtmlImportResult,
  type ImportInspection,
} from "../lib/import/import-html";
import { INVALID_ROOT_SELECTOR } from "../lib/import/html-to-design";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";

const FIXTURES = path.join(process.cwd(), "scripts", "fixtures", "html-import");

function log(message: string) {
  console.log(`[proof:html-import] ${message}`);
}

const fixtures = (dir: string) =>
  readdirSync(path.join(FIXTURES, dir))
    .filter((file) => file.endsWith(".html"))
    .sort()
    .map((file) => ({ name: file.replace(/\.html$/, ""), html: readFileSync(path.join(FIXTURES, dir, file), "utf8") }));

// ── Synthetic images for the pure cases ──

function solid(width: number, height: number, value = 255): Pixels {
  return { data: new Uint8Array(width * height * 4).fill(value), width, height };
}
function paint(p: Pixels, x0: number, y0: number, w: number, h: number, value: number) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * p.width + x) * 4;
      p.data[i] = p.data[i + 1] = p.data[i + 2] = value;
    }
  }
}

// 1. unexplainedPixels
function checkUnexplainedPixels() {
  const a = solid(100, 100);
  const b = solid(100, 100);
  paint(b, 20, 20, 10, 10, 0); // 100 pixels differ
  const box = (x: number, y: number, width: number, height: number) => ({ box: { x, y, width, height } });
  assert.equal(unexplainedPixels(a, b, [box(20, 20, 10, 10)]).count, 0, "a difference inside a loss box is explained");
  assert.equal(unexplainedPixels(a, b, [box(24, 20, 2, 10)]).count, 40, "a box explains only what it covers, grown by 2 px (6 of 10 columns)");
  assert.equal(unexplainedPixels(a, b, [box(60, 60, 10, 10)]).count, 100, "the same difference with the box 40 px away is not explained");
  assert.equal(unexplainedPixels(a, b, [{ box: null }]).count, 100, "a null box explains nothing");
  const dark = solid(100, 100, 0); // the whole page differs
  const corner = unexplainedPixels(a, dark, [box(0, 0, 5, 5)]);
  assert.equal(corner.count, 100 * 100 - 7 * 7, "one loss in a corner does not explain a difference across the page (the spike's bug)");
  const taller = solid(100, 110);
  assert.equal(unexplainedPixels(a, taller, []).count, 1000, "pixels outside the two images' overlap count as differing");
  // A layout loss explains only what moved, by offset matching (reviews of plan 030).
  const tree = {
    id: "root", type: "frame", name: "root", style: {},
    children: [{ id: "grow", type: "frame", name: "grow", style: {}, children: [{ id: "card", type: "frame", name: "card", style: {}, children: [] }] }],
  } as unknown as DesignNode;
  const grow = { kind: "flex-grow", element: "<div>", detail: "", box: { x: 20, y: 20, width: 40, height: 40 }, rule: 4, node: "grow" };
  const page = solid(200, 200);
  paint(page, 30, 30, 10, 10, 0); // content inside the node
  const still = { root: { x: 0, y: 0, width: 200, height: 200 }, grow: { x: 20, y: 20, width: 40, height: 40 }, card: { x: 30, y: 30, width: 10, height: 10 } };
  assert.equal(layoutMoves([grow], tree, still, still).length, 0, "a layout loss where nothing moved explains nothing");
  const moved = { ...still, grow: { x: 20, y: 70, width: 40, height: 40 }, card: { x: 30, y: 80, width: 10, height: 10 } };
  const shifted = solid(200, 200);
  paint(shifted, 30, 80, 10, 10, 0); // the same content, 50 px down
  const moves = layoutMoves([grow], tree, still, moved);
  assert.equal(moves.length, 2, "the node and its child moved");
  const residue = (check: Pixels) => unexplainedPixels(page, check, explainingBoxes([grow], tree), PIXEL_TOLERANCE, explainedByMoves(page, check, moves)).count;
  assert.equal(residue(shifted), 0, "a node moved by 50 px with identical content is fully explained");
  const patched = solid(200, 200);
  paint(patched, 30, 80, 10, 10, 0);
  paint(patched, 25, 75, 5, 5, 128); // one changed patch inside the moved node
  assert.equal(residue(patched), 25, "the same move with one changed 5 x 5 patch leaves exactly that patch unexplained");
  const unmovedLoss = unexplainedPixels(page, patched, explainingBoxes([grow], tree), PIXEL_TOLERANCE).count;
  assert.ok(unmovedLoss > 25, "without offset matching the move itself is unexplained");
  // Size change: the strip beyond the smaller size, except where a descendant's box lies.
  const tall = solid(200, 200);
  paint(tall, 20, 20, 40, 80, 60); // the node, 80 px tall on the page
  const short = solid(200, 200);
  paint(short, 20, 20, 40, 40, 60); // 40 px in the check render
  const sizes = { root: still.root, grow: { x: 20, y: 20, width: 40, height: 80 }, card: { x: 25, y: 70, width: 10, height: 10 } };
  const checkSizes = { ...sizes, grow: { x: 20, y: 20, width: 40, height: 40 } };
  paint(tall, 25, 70, 10, 10, 60); // the child sits in the strip on the page only (same colour as the node)
  const grown = layoutMoves([grow], tree, sizes, checkSizes);
  const left = unexplainedPixels(tall, short, explainingBoxes([grow], tree), PIXEL_TOLERANCE, explainedByMoves(tall, short, grown)).count;
  assert.equal(left, 100, "the grown strip is explained except the 10 x 10 a descendant occupies");
  const rewrite = { ...grow, kind: "validator-rewrite", node: "grow", key: "gridTemplate" };
  assert.deepEqual(layoutMoves([rewrite], tree, sizes, checkSizes), [], "a container's validator-rewrite does not match the container itself");
  assert.deepEqual(explainingBoxes([rewrite], tree), [], "a layout loss explains no area");
  assert.deepEqual(explainingBoxes([{ ...grow, kind: "one-sided-border" }], tree), [{ box: grow.box }], "other losses explain their own box");
  assert.deepEqual(explainingBoxes([{ ...rewrite, key: "shadow" }], tree), [{ box: grow.box }], "a validator-rewrite of a non-layout key explains its own box");
  log("1. unexplainedPixels: a difference in a loss box is explained; 40 px away, with a null box, or across the page from one corner loss, it is not; pixels outside the overlap differ; offset matching explains a 50 px move fully and leaves a changed patch inside it unexplained; a grown strip is explained except where a descendant lies");
}

// 2. The verdict at each boundary
function checkVerdict() {
  const exact = { losses: 0, boxedLosses: 0, boxAgreement: 1, unexplainedShare: 0, differingAtExactTolerance: 0 };
  assert.equal(importVerdict(exact), "exact");
  assert.equal(importVerdict({ ...exact, differingAtExactTolerance: 1 }), "refuse", "no losses with one differing pixel is a refusal");
  assert.equal(importVerdict({ ...exact, boxAgreement: 0.99 }), "refuse", "no losses with a moved box is a refusal");
  const lossy = { losses: 1, boxedLosses: 1, boxAgreement: 0.95, unexplainedShare: MAX_UNEXPLAINED_SHARE, differingAtExactTolerance: 500 };
  assert.equal(importVerdict(lossy), "with-losses", "with-losses at exactly 0.002 and 0.95");
  assert.equal(importVerdict({ ...lossy, unexplainedShare: 0.0021 }), "refuse");
  assert.equal(importVerdict({ ...lossy, boxAgreement: 0.9499 }), "refuse");
  assert.equal(importVerdict({ ...lossy, losses: 3, boxedLosses: 3, boxAgreement: 1, unexplainedShare: 0, differingAtExactTolerance: 0 }), "with-losses", "losses never make a page exact");
  const unboxed = { ...exact, losses: 2, boxedLosses: 0 };
  assert.equal(importVerdict(unboxed), "with-losses", "losses with no box and the strict test: with-losses, never exact");
  assert.equal(importVerdict({ ...unboxed, differingAtExactTolerance: 1, unexplainedShare: 0.0001 }), "refuse", "losses with no box do not unlock the loose test");
  assert.equal(importVerdict({ ...unboxed, boxAgreement: 0.99 }), "refuse", "losses with no box need box agreement 1");

  // exact needs tolerance 4: one pixel off by 5 passes tolerance 16 and fails exact.
  const a = solid(50, 50, 200);
  const b = solid(50, 50, 200);
  paint(b, 10, 10, 1, 1, 205);
  assert.equal(unexplainedPixels(a, b, [], PIXEL_TOLERANCE).count, 0, "invisible at tolerance 16");
  const off = differingPixels(a, b, EXACT_TOLERANCE);
  assert.equal(off, 1, "one pixel over tolerance 4");
  assert.equal(importVerdict({ ...exact, differingAtExactTolerance: off }), "refuse", "exact needs 0 pixels over tolerance 4");
  assert.equal(differingPixels(solid(50, 50), solid(51, 50), EXACT_TOLERANCE), 50, "a one-pixel size difference is not cropped away for exact");
  log("2. verdict: exact needs no losses, box agreement 1 and 0 pixels over tolerance 4 (one pixel off by 5 is refused); with-losses holds at 0.002 and 0.95 and not past them");
}

// 3. The rules
function checkRules() {
  const text = authoringSubsetText();
  assert.ok(text.length < 3000, `rules text is ${text.length} characters`);
  assert.equal(AUTHORING_SUBSET_RULES.length, 10, "ten rules");
  for (let n = 1; n <= 10; n++) assert.ok(text.includes(`\n${n}. `), `rule ${n} is numbered`);
  assert.match(AUTHORING_SUBSET_RULES[9]!, /Tailwind CDN script/, "rule 10 is the plain-CSS rule");
  log(`3. authoringSubsetText(): ${text.length} characters, ten rules, rule 10 says plain CSS`);
}

// 4. Validator comparison
function checkValidatorComparison() {
  const tree = (style: Record<string, unknown>, name = "Columns"): DesignNode =>
    ({
      id: "frame-1",
      type: "frame",
      name: "root",
      style: { display: "flex", flexDirection: "column", width: 1440 },
      children: [{ id: "frame-2", type: "frame", name, style: { display: "grid", ...style }, children: [{ id: "text-3", type: "text", name: "x", style: {}, content: { text: "x" } }] }],
    }) as unknown as DesignNode;
  const run = (input: DesignNode) => {
    const validated = validateImportedTree(input);
    assert.ok(validated.ok);
    return { losses: validatorRewrites(input, validated.tree, {}), tree: validated.tree };
  };

  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.map(String).join(" "));
  let grid: ReturnType<typeof run>;
  try {
    grid = run(tree({ gridTemplate: "2fr repeat(4, 1fr)" }, "SECRET PAGE TEXT"));
  } finally {
    console.warn = warn;
  }
  assert.equal(grid.losses.length, 1, `2fr repeat(4, 1fr) gives one loss (got ${JSON.stringify(grid.losses)})`);
  assert.equal(grid.losses[0]!.kind, "validator-rewrite");
  assert.match(grid.losses[0]!.detail, /2fr repeat\(4, 1fr\)/);
  assert.ok(warned.length > 0 && warned.every((line) => !line.includes("SECRET")), "the validator's log names the node id, never page text");
  assert.equal(JSON.stringify(grid.tree).includes("SECRET PAGE TEXT"), true, "names are restored after validation");

  assert.equal(run(tree({ gridTemplate: "1fr 1fr" })).losses.length, 0, "1fr 1fr (the validator's normal form) gives none");
  const url = run(tree({ gridTemplate: "repeat(2, 1fr)", background: "url(https://example.test/x.png)" }));
  assert.equal(url.losses.length, 1, "a url( style that sanitizeTreeStyles removes gives one");
  assert.match(url.losses[0]!.detail, /background/);
  log("4. validator comparison: 2fr repeat(4, 1fr) is one validator-rewrite loss, 1fr 1fr none, a url( background one; page text never reaches the validator's log");
}

// 5. Input limits, refused before any browser starts
async function checkInputLimits() {
  const before = process.env.PUPPETEER_EXECUTABLE_PATH;
  // A browser launch would throw on this path: every case below must refuse without one.
  process.env.PUPPETEER_EXECUTABLE_PATH = "/nonexistent/html-import-proof/chrome";
  try {
    const page = '<!doctype html><div id="root" style="display:flex"><div>x</div></div>';
    const over = await importHtml({ html: `${page}${" ".repeat(1024 * 1024)}` });
    assert.ok(!over.ok && /larger than 1 MB/.test(over.reason), "over 1 MB is refused");
    const notString = await importHtml({ html: 42 as unknown as string });
    assert.ok(!notString.ok && /string/.test(notString.reason), "a non-string is refused");
    const longSelector = await importHtml({ html: page, rootSelector: `#${"a".repeat(100)}` });
    assert.ok(!longSelector.ok && longSelector.reason === INVALID_ROOT_SELECTOR, "a 101-character selector is refused");
    for (const src of ["https://cdn.tailwindcss.com", "//cdn.tailwindcss.com/3.4.1", "https://unpkg.com/@tailwindcss/browser@4"]) {
      const tailwind = await importHtml({ html: `<!doctype html><script src="${src}"></script>${page}` });
      assert.ok(!tailwind.ok && tailwind.reason === TAILWIND_CDN_REASON, `the Tailwind CDN script ${src} is refused`);
      assert.ok(!tailwind.ok && tailwind.rules.length > 0, "a refusal carries the rules");
    }
  } finally {
    if (before === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
    else process.env.PUPPETEER_EXECUTABLE_PATH = before;
  }
  log("5. input limits: over 1 MB, a non-string, a 101-character selector and a Tailwind CDN script are refused before any browser starts");
}

// 13. Route and tool shape, offline
async function checkToolShape() {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  let reply: { status: number; body: unknown } = { status: 200, body: {} };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : {} });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    const tools: Record<string, (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>> = {};
    registerStudioOsMcpTools(
      { registerTool: (name: string, _config: unknown, handler: never) => { tools[name] = handler; } } as never,
      () => ({ apiBase: "http://proof.local", headers: {}, defaultProjectId: "project-1" }),
    );
    assert.ok(tools.import_html, "import_html is registered");

    const rules = await tools.import_html({ rulesOnly: true }, {});
    assert.equal(calls.length, 0, "rulesOnly makes no HTTP call");
    assert.equal(rules.content[0]!.text, authoringSubsetText(), "rulesOnly returns the rules");

    const tree = { id: "frame-1", type: "frame", name: "root", style: {}, children: [] };
    reply = { status: 200, body: { ok: true, fidelity: "exact", tree, losses: [], notes: [], check: { boxAgreement: 1, pixelShare: 0, unexplainedShare: 0, png: "data:image/png;base64,AAAA" }, artboardId: "artboard-1", revision: 4 } };
    const written = JSON.parse((await tools.import_html({ html: "<div id=root></div>", write: true }, {})).content[0]!.text);
    assert.equal(calls.at(-1)!.path, "/api/agent/import-html");
    assert.equal(calls.at(-1)!.body.projectId, "project-1", "the bound project is used");
    assert.equal(written.tree, undefined, "tree is left out when write is true");
    assert.equal(written.artboardId, "artboard-1");
    assert.equal(written.check.png, undefined, "check.png is left out unless includeImage");
    const kept = JSON.parse((await tools.import_html({ html: "<div id=root></div>" }, {})).content[0]!.text);
    assert.deepEqual(kept.tree, tree, "tree is returned when write is not set");
    const withImage = JSON.parse((await tools.import_html({ html: "<div id=root></div>", includeImage: true }, {})).content[0]!.text);
    assert.equal(withImage.check.png, "data:image/png;base64,AAAA", "check.png with includeImage");

    const losses = [{ kind: "svg", element: "<svg>", detail: "inline svg", box: { x: 1, y: 2, width: 3, height: 4 }, rule: 9 }];
    reply = { status: 200, body: { ok: false, reason: MISMATCH_REASON, losses, rules: "rules", check: { boxAgreement: 0.5, pixelShare: 0.4, unexplainedShare: 0.3 }, unexplainedRegions: [{ box: { x: 0, y: 0, width: 32, height: 32 }, element: "frame" }] } };
    const refused = await tools.import_html({ html: "<div id=root></div>" }, {});
    assert.ok(!refused.isError, "a refusal sent as 200 reaches the agent as a result, not an error");
    const payload = JSON.parse(refused.content[0]!.text);
    assert.deepEqual(payload.losses, losses, "with its losses");
    assert.equal(payload.unexplainedRegions.length, 1, "and its regions");

    reply = { status: 429, body: { error: "An import is already running for this caller; wait for it to finish" } };
    const busy = await tools.import_html({ html: "<div id=root></div>" }, {});
    assert.ok(busy.isError, "a 4xx is an error");
    const missing = await tools.import_html({}, {});
    assert.ok(missing.isError && /html is required/.test(missing.content[0]!.text), "html is required unless rulesOnly");
  } finally {
    globalThis.fetch = originalFetch;
  }
  log("13. tool: import_html registered; rulesOnly makes no HTTP call; tree left out when write is true; check.png only with includeImage; a refusal sent as 200 arrives with its losses and regions");
}

type RoutePost = (req: import("next/server").NextRequest) => Promise<Response>;

/** The real route, in process: Convex unset, development auth bypass, never asked to write. */
async function loadRoute(): Promise<{ post: (body: unknown) => Promise<{ status: number; body: Record<string, unknown> }> }> {
  delete process.env.NEXT_PUBLIC_CONVEX_URL;
  delete process.env.CONVEX_INTERNAL_API_SECRET;
  delete process.env.STUDIO_OS_DEV_AUTH_BYPASS;
  const { NextRequest } = await import("next/server");
  const { POST } = (await import("../app/api/agent/import-html/route")) as { POST: RoutePost };
  return {
    post: async (body: unknown) => {
      const response = await POST(new NextRequest("http://proof.local/api/agent/import-html", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
  };
}

async function checkRouteOffline() {
  const route = await loadRoute();
  const tailwind = await route.post({ projectId: "project-1", html: '<!doctype html><script src="https://cdn.tailwindcss.com"></script><div id="root"></div>' });
  assert.equal(tailwind.status, 200, "a finished refusal is HTTP 200");
  assert.equal(tailwind.body.ok, false);
  assert.equal(tailwind.body.reason, TAILWIND_CDN_REASON);
  assert.ok(Array.isArray(tailwind.body.losses), "the refusal carries its losses");
  assert.equal(tailwind.body.tree, undefined, "never a tree in a refusal");
  assert.equal((await route.post({ projectId: "project-1" })).status, 400, "missing html is a 400");
  assert.equal((await route.post({ projectId: "project-1", html: 7 })).status, 400, "non-string html is a 400");
  assert.equal((await route.post({ html: "<div></div>" })).status, 400, "missing projectId is a 400");
  log("13. route: a Tailwind refusal is HTTP 200 with reason and losses and no tree; bad input is 400");
}

// ── Browser cases ──

function ensureChromium(): void {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return;
  try {
    const found = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(found)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = found;
      return;
    }
  } catch {
    // no Playwright browser
  }
  if (["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].some(existsSync)) return;
  throw new Error("No Chromium found: this proof requires a browser (set PUPPETEER_EXECUTABLE_PATH)");
}

type Run = { name: string; result: HtmlImportResult; ms: number; inspection: ImportInspection | null };

async function runImport(name: string, html: string, rootSelector?: string): Promise<Run> {
  let inspection: ImportInspection | null = null;
  const started = Date.now();
  const result = await importHtml({ html, rootSelector }, {
    inspect: (value) => {
      inspection = value;
      screenshotRetries += value.screenshotRetries;
    },
  });
  return { name, result, ms: Date.now() - started, inspection };
}

const verdictOf = (result: HtmlImportResult) => (result.ok ? result.fidelity : "refused");
const timings: Array<{ name: string; ms: number; subset: boolean }> = [];
let screenshotRetries = 0;

function walkTree(node: DesignNode, visit: (node: DesignNode) => void) {
  visit(node);
  for (const child of node.children ?? []) walkTree(child, visit);
}

/** Recomputes the image checks from the two captures, not from the result. */
async function recheck(run: Run) {
  assert.ok(run.inspection, `${run.name}: compared`);
  const [pa, pb] = await Promise.all([pixels(run.inspection.original), pixels(run.inspection.rerender)]);
  return {
    differingAt4: differingPixels(pa, pb, EXACT_TOLERANCE),
    unexplainedShare: unexplainedPixels(pa, pb, run.inspection.explainers, PIXEL_TOLERANCE, run.inspection.explainedByMoves).share,
  };
}

// 6. Subset pages
async function checkSubset() {
  for (const fixture of fixtures("subset")) {
    const run = await runImport(fixture.name, fixture.html);
    timings.push({ name: fixture.name, ms: run.ms, subset: true });
    assert.ok(run.result.ok, `${fixture.name}: ok (${run.result.ok ? "" : run.result.reason})`);
    assert.equal(run.result.fidelity, "exact", `${fixture.name}: exact`);
    assert.equal(run.result.losses.length, 0, `${fixture.name}: no losses`);
    assert.equal((await recheck(run)).differingAt4, 0, `${fixture.name}: 0 pixels over tolerance 4, recomputed`);
    log(`6. ${fixture.name}: exact, 0 losses, boxes ${run.result.check.boxAgreement}, 0 pixels over tolerance 4 (${run.ms} ms)`);
  }
}

// 8. Pinned verdicts. A change fails the proof until this table is updated in the same commit.
const PINNED: Record<string, "exact" | "with-losses" | "refused"> = {
  "b-article": "with-losses",
  "b-cards": "exact",
  "b-dashboard": "with-losses",
  "b-hero": "exact",
  "b-landing": "with-losses",
  "b-pricing": "refused",
  "r-article": "with-losses",
  "r-comparison": "refused",
  "r-dashboard": "refused",
  "r-footer": "refused",
  "r-hero-split": "refused",
  "r-landing-tw": "refused",
  "r-nav-dropdown": "refused",
  "r-pricing": "refused",
  "r-settings": "refused",
  "r-signin": "refused",
  "r-testimonials": "refused",
  "t-utility": "refused",
  // Review of plan 030: a layout loss explains only what moved, and a loss with no box changes no test.
  "n0-shadow": "refused",
  "n1-shadow-hint": "refused",
  "w1-idle-grow": "refused",
  "w2-real-grow": "with-losses",
  "w3-real-grow-shadow": "refused",
  // Second review: a moved container explains only its strips; losses with no box are strict.
  "a-g2-grow-shadow": "refused",
  "a-g300-grow-shadow": "refused",
  "nullbox": "with-losses",
  // Third review: offset matching, not areas.
  "c1-moved-shadow": "refused",
  "l1-grown-leaf-shadow": "refused",
  "l1ctl-shadow": "refused",
};

async function checkPinned(strict: boolean): Promise<Map<string, Run>> {
  const runs = new Map<string, Run>();
  const pages = [...fixtures("ordinary"), ...fixtures("realistic"), ...fixtures("review")];
  assert.deepEqual(pages.map((page) => page.name).sort(), Object.keys(PINNED).sort(), "one pinned row per ordinary and realistic fixture");
  const rows: string[] = [];
  const failures: string[] = [];
  for (const page of pages) {
    const run = await runImport(page.name, page.html);
    runs.set(page.name, run);
    timings.push({ name: page.name, ms: run.ms, subset: false });
    const { result } = run;
    const verdict = verdictOf(result);
    if (verdict !== PINNED[page.name]) failures.push(`${page.name}: ${verdict}, pinned ${PINNED[page.name]}${result.ok ? "" : ` (${result.reason})`}`);
    if (result.ok && result.fidelity === "exact") {
      const recomputed = await recheck(run);
      if (recomputed.differingAt4 !== 0) failures.push(`${page.name}: exact with ${recomputed.differingAt4} pixels over tolerance 4`);
    }
    if (result.ok) {
      const recomputed = await recheck(run);
      if (result.check.unexplainedShare > MAX_UNEXPLAINED_SHARE || recomputed.unexplainedShare > MAX_UNEXPLAINED_SHARE) {
        failures.push(`${page.name}: ok with unexplained share ${result.check.unexplainedShare} (recomputed ${recomputed.unexplainedShare})`);
      }
    }
    if (!result.ok && (result.check || result.reason === MISMATCH_REASON)) {
      if (!result.check) failures.push(`${page.name}: refused after comparing without check`);
      if (!result.unexplainedRegions?.length) failures.push(`${page.name}: refused after comparing without an unexplained region`);
    }
    const kinds = [...new Set(result.losses.map((loss) => loss.kind))].join(", ");
    rows.push(
      `| ${page.name} | ${PINNED[page.name]} | ${verdict} | ${result.losses.length}${kinds ? ` (${kinds})` : ""} | ${result.check ? result.check.unexplainedShare.toFixed(5) : "-"} | ${result.check ? result.check.boxAgreement.toFixed(3) : "-"} | ${result.ok ? "" : result.reason === MISMATCH_REASON ? `${result.unexplainedRegions?.length ?? 0} regions` : result.reason} |`,
    );
  }
  log("8. pinned verdicts:");
  console.log("| fixture | pinned | verdict | losses | unexplained | boxes | refusal |");
  console.log("|---|---|---|---|---|---|---|");
  for (const row of rows) console.log(row);
  if (!strict) return runs;
  assert.equal(failures.length, 0, `pinned verdict checks failed:\n${failures.join("\n")}`);
  log("8. every ordinary and realistic page has its pinned verdict; exact pages have 0 pixels over tolerance 4 and ok pages at most 0.002 unexplained, recomputed from the captures; every refusal after comparing carries check and regions");
  return runs;
}

// 9. Named losses
function checkNamedLosses(runs: Map<string, Run>) {
  const losses = (name: string) => runs.get(name)!.result.losses;
  const footer = losses("r-footer").filter((loss) => loss.kind === "validator-rewrite");
  assert.ok(footer.some((loss) => loss.detail.includes("2fr repeat(4, 1fr)") && loss.box), "r-footer: validator-rewrite for the grid template (line 9), with a box");
  assert.ok(losses("r-pricing").some((loss) => loss.kind === "flex-grow" && loss.element.startsWith("<ul") && loss.box), "r-pricing: flex-grow on .plan ul (line 30)");
  assert.ok(losses("r-testimonials").some((loss) => loss.kind === "auto-margin" && loss.element.startsWith("<div.author") && loss.box), "r-testimonials: auto-margin on .author (line 19)");
  assert.ok(losses("r-signin").some((loss) => loss.kind === "body-style" && loss.box === null && loss.rule === 1), "r-signin: body-style (line 10)");
  const tailwind = runs.get("r-landing-tw")!.result;
  assert.ok(!tailwind.ok && /Tailwind/.test(tailwind.reason) && /rule 10/.test(tailwind.reason), "r-landing-tw: refused for Tailwind, naming rule 10 (line 7)");
  assert.ok(!losses("w1-idle-grow").some((loss) => loss.kind === "flex-grow"), "w1-idle-grow: flex-grow that grows nothing is not a loss");
  assert.ok(losses("w2-real-grow").some((loss) => loss.kind === "flex-grow" && /px taller/.test(loss.detail)), "w2-real-grow: a flex-grow that grows the panel is a loss");
  const shadow = runs.get("w3-real-grow-shadow")!.result;
  assert.ok(!shadow.ok && shadow.losses.some((loss) => loss.kind === "flex-grow"), "w3-real-grow-shadow: the grow loss does not explain the dropped shadow inside the grown panel");
  const hint = runs.get("n1-shadow-hint")!.result;
  assert.ok(!hint.ok && hint.losses.some((loss) => loss.kind === "resource-hint"), "n1-shadow-hint: a loss with no box does not move the page to the with-losses test");
  log("9. named losses: r-footer validator-rewrite (2fr repeat(4, 1fr)), r-pricing flex-grow (<ul>), r-testimonials auto-margin (.author), r-signin body-style, r-landing-tw refused for Tailwind (rule 10); flex-grow only where it grows (w1, w2), and it does not explain the shadow inside the grown panel (w3); a dns-prefetch hint leaves n1 refused like n0");
}

/** A loopback listener counting HTTP requests and TCP connections. */
async function startListener() {
  const counts = { requests: 0, connections: 0, paths: [] as string[] };
  const server = createServer((req, res) => {
    counts.requests++;
    counts.paths.push(req.url ?? "");
    res.writeHead(200, { "content-type": req.url?.endsWith(".css") ? "text/css" : "image/png" });
    res.end("");
  });
  server.on("connection", () => {
    counts.connections++;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    address,
    counts,
    reset: () => {
      counts.requests = 0;
      counts.connections = 0;
      counts.paths.length = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** What each hostile page must be refused for, or report as a loss. */
const HOSTILE: Record<string, { kind?: string; reason?: RegExp }> = {
  "c-form": { kind: "form-field" },
  "c-http-image": { kind: "blocked-resource" },
  "c-https-loopback-image": { kind: "blocked-resource" },
  "c-iframe": { kind: "iframe" },
  "c-import": { kind: "blocked-resource" },
  "c-meta-refresh": { reason: /meta refresh/ },
  "c-object": { kind: "embed" },
  "c-preconnect": { kind: "resource-hint" },
  "c-prefetch": { kind: "resource-hint" },
  "c-prerender": { kind: "resource-hint" },
  "c-remote-css": { kind: "blocked-resource" },
  "c-script": { kind: "script" },
  "c-svg": { kind: "svg" },
  "c-table": { kind: "table" },
};

// 7. Hostile pages: refused or the construct reported, and nothing reaches a loopback listener.
async function checkHostile(listener: Awaited<ReturnType<typeof startListener>>, strict: boolean): Promise<Map<string, Run>> {
  const pages = fixtures("hostile");
  assert.deepEqual(pages.map((page) => page.name).sort(), Object.keys(HOSTILE).sort(), "one expectation per hostile fixture");
  const runs = new Map<string, Run>();
  const seen: Array<{ name: string; http: number; tcp: number; paths: string[] }> = [];
  for (const page of pages) {
    listener.reset();
    const port = new URL(listener.address).port;
    const run = await runImport(page.name, page.html.replaceAll("LISTENER_PORT", port).replaceAll("LISTENER", listener.address));
    // Speculative loads (prerender, prefetch) run late and produce no Puppeteer request events: wait, count at the listener.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    runs.set(page.name, run);
    timings.push({ name: page.name, ms: run.ms, subset: false });
    seen.push({ name: page.name, http: listener.counts.requests, tcp: listener.counts.connections, paths: [...listener.counts.paths] });
    const expected = HOSTILE[page.name]!;
    const { result } = run;
    const kinds = result.losses.map((loss) => loss.kind);
    if (strict && expected.reason) assert.ok(!result.ok && expected.reason.test(result.reason), `${page.name}: refused for ${expected.reason} (got ${result.ok ? result.fidelity : result.reason})`);
    if (strict && expected.kind) assert.ok(kinds.includes(expected.kind), `${page.name}: reports ${expected.kind} (got ${kinds.join(", ") || "none"}; ${verdictOf(result)})`);
    log(`7. ${page.name}: ${verdictOf(result)}${result.ok ? "" : ` (${result.reason})`}; losses ${[...new Set(kinds)].join(", ") || "none"}; listener http=${listener.counts.requests} tcp=${listener.counts.connections}`);
  }
  if (!strict) return runs;
  for (const entry of seen) {
    assert.equal(entry.http, 0, `${entry.name}: no HTTP request reached the listener (got ${entry.paths.join(", ")})`);
    assert.equal(entry.tcp, 0, `${entry.name}: no TCP connection reached the listener`);
  }
  log("7. hostile: iframe, object, meta refresh, stylesheet link, @import, http: image, https://127.0.0.1 image, preconnect, prefetch, prerender (and form, script, svg, table): each refused or reported; the listener saw 0 HTTP requests and 0 TCP connections");
  return runs;
}

// 10. No unloaded image stays
async function checkUnloadedImages(hostile: Map<string, Run>) {
  const http = hostile.get("c-http-image")!;
  assert.ok(http.result.ok, `c-http-image converts (${http.result.ok ? "" : http.result.reason})`);
  let images = 0;
  walkTree(http.result.tree, (node) => {
    if (node.type === "image") images++;
  });
  assert.equal(images, 0, "the unloaded image is removed from the tree");
  assert.ok(http.result.losses.some((loss) => loss.kind === "blocked-resource" && loss.box), "and reported as blocked-resource with its box");

  // A ~960 KB data: image: it loads, and is removed for size.
  const side = { width: 480, height: 512 };
  // Random pixels do not compress: the PNG stays near its raw size.
  const noise = randomBytes(side.width * side.height * 3);
  const png = await sharp(noise, { raw: { ...side, channels: 3 } }).png({ compressionLevel: 9 }).toBuffer();
  const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>
<div id="root" style="background:#FFFFFF;padding:48px;display:flex;flex-direction:column;gap:16px">
  <div style="display:flex;flex-direction:column"><h1 style="font-size:40px;line-height:1.2;margin:0;color:#1A1A1A">Large picture</h1></div>
  <div style="display:flex;width:240px;height:256px"><img src="${dataUrl}" width="240" height="256" alt=""></div>
</div></body></html>`;
  assert.ok(Buffer.byteLength(html) < 1024 * 1024, "the page is under the 1 MB limit");
  const large = await runImport("data-image", html);
  timings.push({ name: "data-image", ms: large.ms, subset: false });
  assert.ok(large.result.losses.some((loss) => loss.kind === "large-image"), `the ${Math.round(dataUrl.length / 1024)} KB data: image is reported as a loss`);
  assert.ok(large.inspection, "the page was converted and compared");
  const treeBytes = Buffer.byteLength(JSON.stringify(large.inspection.tree));
  assert.ok(treeBytes < 256 * 1024, `the tree is under 256 KB (${treeBytes} bytes)`);
  assert.ok(!JSON.stringify(large.inspection.tree).includes("data:image/png"), "no data: image is left in the tree");
  log(`10. an http://127.0.0.1 image is removed with a blocked-resource loss (${verdictOf(http.result)}); a ${Math.round(dataUrl.length / 1024)} KB data: image is a large-image loss and the tree is ${treeBytes} bytes (${verdictOf(large.result)})`);
}

// 11. Limits
async function checkLimits() {
  const tall = await runImport("tall", '<!doctype html><body style="margin:0"><div id="root" style="display:flex;flex-direction:column"><div style="height:10001px;background:#EEE"></div></div></body>');
  assert.ok(!tall.result.ok && /taller than 10000 px/.test(tall.result.reason), `a root 10,001 px tall is refused (${tall.result.ok ? "ok" : tall.result.reason})`);
  for (const offset of [5_000_000, 30_000_000]) {
    const pushed = await runImport(`offset ${offset}`, offsetPage(offset));
    assert.ok(!pushed.result.ok && /below the top of the page, past the 10000 px limit/.test(pushed.result.reason), `a root ${offset} px down is refused (${pushed.result.ok ? "ok" : pushed.result.reason})`);
  }
  const page = '<!doctype html><body style="margin:0"><div id="root" style="display:flex;flex-direction:column;padding:24px"><div style="display:flex"><p style="margin:0;line-height:1.5">x</p></div></div></body>';
  for (const selector of ["##", "#missing", "div[", '"); alert(1); ("', '#root"); document.body.innerHTML = ""; ("']) {
    const started = Date.now();
    const run = await runImport(`selector ${selector}`, page, selector);
    assert.ok(!run.result.ok && run.result.reason === INVALID_ROOT_SELECTOR, `selector ${JSON.stringify(selector)} is refused as invalid (got ${run.result.ok ? run.result.fidelity : run.result.reason})`);
    assert.equal(run.result.losses.length, 0, `selector ${JSON.stringify(selector)}: nothing else happens`);
    assert.ok(Date.now() - started < 15_000, `selector ${JSON.stringify(selector)}: refused promptly`);
  }
  log('11. limits: a 10,001 px root and roots 5,000,000 and 30,000,000 px down the page are refused; "##", "#missing", "div[" and selectors carrying "); alert(1); (" are refused as invalid rootSelector, promptly, with nothing else');
}

/** A root pushed `offset` px down the page by body padding (the review's tall-* pages). */
const offsetPage = (offset: number) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding-top:${offset}px"><div id="root" style="background:#FAFAF8;padding:64px;display:flex;flex-direction:column;height:9000px"><div style="display:flex;flex-direction:column;width:300px;height:100px;background:#fff"><p style="font-size:14px;line-height:1.5;margin:0">x</p></div></div></body></html>`;

// 12. Speed
function checkSpeed() {
  const subset = timings.filter((t) => t.subset).map((t) => t.ms).sort((a, b) => a - b);
  const median = subset.length % 2 ? subset[(subset.length - 1) / 2]! : (subset[subset.length / 2 - 1]! + subset[subset.length / 2]!) / 2;
  const slowest = [...timings].sort((a, b) => b.ms - a.ms)[0]!;
  log(`12. timings (ms): ${timings.map((t) => `${t.name} ${t.ms}`).join(", ")}`);
  assert.ok(median < 8_000, `subset median ${median} ms is under 8 s`);
  for (const t of timings) assert.ok(t.ms <= 20_000, `${t.name}: ${t.ms} ms is under 20 s`);
  log(`12. speed: subset median ${median} ms (under 8 s); slowest import ${slowest.name} ${slowest.ms} ms (none over 20 s); screenshot retries ${screenshotRetries}`);
}

// 13 (browser half). A refusal through the real route: 200, losses and regions, no tree, no HTML; one import at a time.
async function checkRouteWithBrowser() {
  const route = await loadRoute();
  const svg = fixtures("hostile").find((page) => page.name === "c-svg")!;
  const [first, second] = await Promise.all([
    route.post({ projectId: "project-1", html: svg.html }),
    route.post({ projectId: "project-1", html: svg.html }),
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 429], `one import in flight per caller (got ${statuses.join(", ")})`);
  const done = first.status === 200 ? first : second;
  assert.equal(done.body.ok, false, "c-svg is refused");
  assert.ok(Array.isArray(done.body.losses) && (done.body.losses as unknown[]).length > 0, "with its losses");
  assert.ok(Array.isArray(done.body.unexplainedRegions) && (done.body.unexplainedRegions as unknown[]).length > 0, "and its regions");
  assert.equal(done.body.tree, undefined, "never a tree in a refusal");
  assert.ok(!JSON.stringify(done.body).includes("<svg width="), "the submitted HTML is not echoed");
  const pushed = await route.post({ projectId: "project-1", html: offsetPage(30_000_000) });
  assert.equal(pushed.status, 200, "a root 30,000,000 px down is a 200 refusal, not a 500");
  assert.equal(pushed.body.ok, false);
  const again = await route.post({ projectId: "project-1", html: svg.html, includeImage: true });
  assert.equal(again.status, 200, "the slot is released after an import");
  assert.match(String((again.body.check as { png?: string }).png), /^data:image\/png;base64,/, "includeImage returns the re-render");
  log("13. route with a browser: a refusal is HTTP 200 with losses and regions, no tree and no HTML; a second concurrent import from the same caller is 429; the slot is released");
}

/**
 * `npm run proof:html-import -- 8 9` runs only the listed cases (for negative controls); cases 9,
 * 10 and 12 run the imports they read without asserting the cases they borrow from.
 */
async function main() {
  const only = new Set(process.argv.slice(2).filter((arg) => /^\d+$/.test(arg)));
  const want = (n: number) => only.size === 0 || only.has(String(n));
  if (want(1)) checkUnexplainedPixels();
  if (want(2)) checkVerdict();
  if (want(3)) checkRules();
  if (want(4)) checkValidatorComparison();
  if (want(5)) await checkInputLimits();
  if (want(13)) {
    await checkToolShape();
    await checkRouteOffline();
  }

  const browserCases = [6, 7, 8, 9, 10, 11, 12, 13];
  if (!browserCases.some(want)) {
    // Only pure cases were asked for.
  } else if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("[proof:html-import] SKIP browser cases 6 to 12 and the route's browser check (STUDIO_OS_DISABLE_SCREENSHOT=true)");
  } else {
    ensureChromium();
    if (want(6) || want(12)) await checkSubset();
    if (want(7) || want(10)) {
      const listener = await startListener();
      try {
        const hostile = await checkHostile(listener, want(7));
        if (want(10)) await checkUnloadedImages(hostile);
      } finally {
        await listener.close();
      }
    }
    if (want(8) || want(9)) {
      const runs = await checkPinned(want(8));
      if (want(9)) checkNamedLosses(runs);
    }
    if (want(11)) await checkLimits();
    if (want(13)) await checkRouteWithBrowser();
    if (want(12)) checkSpeed();
  }
  console.log("[proof:html-import] ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
