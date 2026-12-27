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
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import sharp from "sharp";
import type { DesignNode } from "../lib/canvas/design-node";
import { AUTHORING_SUBSET_RULES, authoringSubsetText } from "../lib/import/authoring-subset";
import {
  EXACT_TOLERANCE,
  MAX_UNEXPLAINED_SHARE,
  PIXEL_TOLERANCE,
  differingPixels,
  explainingBoxes,
  importVerdict,
  pixels,
  unexplainedPixels,
  type Pixels,
} from "../lib/import/compare";
import {
  MISMATCH_REASON,
  TAILWIND_CDN_REASON,
  buildImportCheckDocument,
  mismatchReason,
  importHtml,
  validateImportedTree,
  validatorRewrites,
  type HtmlImportResult,
  type ImportInspection,
} from "../lib/import/import-html";
import {
  INVALID_ROOT_SELECTOR,
  evaluateAtRootWithLimits,
  extractDesignTree,
} from "../lib/import/html-to-design";
import { launchRenderBrowser } from "../lib/render/browser";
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
  // Layout losses explain no pixels at all (review 4 of plan 030): a node that moved, even with
  // identical content, is not excused by the flex-grow loss that moved it.
  const tree = {
    id: "root", type: "frame", name: "root", style: {},
    children: [{ id: "grow", type: "frame", name: "grow", style: {}, children: [] }],
  } as unknown as DesignNode;
  const grow = { kind: "flex-grow", element: "<div>", detail: "", box: { x: 20, y: 20, width: 40, height: 40 }, rule: 4, node: "grow" };
  const before = solid(200, 200);
  paint(before, 30, 30, 10, 10, 0);
  const after = solid(200, 200);
  paint(after, 30, 80, 10, 10, 0); // the same content, 50 px down
  assert.equal(unexplainedPixels(before, after, explainingBoxes([grow])).count, 200, "a moved node with identical content under a flex-grow loss explains nothing");
  const rewrite = { ...grow, kind: "validator-rewrite", key: "gridTemplate" };
  assert.deepEqual(explainingBoxes([rewrite]), [], "a layout rewrite explains no area");
  assert.deepEqual(explainingBoxes([{ ...grow, node: "gone" }]), [], "a layout loss whose node left the tree still explains nothing");
  assert.match(mismatchReason([{ ...grow, element: '<ul> "a b"', kind: "list-marker" }, rewrite]), /list-marker on <ul> \(remove the markers or draw them as text\), gridTemplate rewrite on node grow \(use px, fr or % tracks\)$/, "each layout feature gets its own advice, a rewrite named by node id");
  assert.deepEqual(explainingBoxes([{ ...grow, kind: "one-sided-border" }]), [{ box: grow.box }], "other losses explain their own box");
  assert.deepEqual(explainingBoxes([{ ...rewrite, key: "shadow" }]), [{ box: grow.box }], "a validator-rewrite of a non-layout key explains its own box");
  log("1. unexplainedPixels: a difference in a loss box is explained; 40 px away, with a null box, or across the page from one corner loss, it is not; pixels outside the overlap differ; a layout loss explains no pixels, not even a node it moved with identical content");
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
    grid = run(tree({ gridTemplate: "repeat(16, 1fr)" }, "SECRET PAGE TEXT"));
  } finally {
    console.warn = warn;
  }
  assert.equal(grid.losses.length, 1, `repeat(16, 1fr) gives one loss (got ${JSON.stringify(grid.losses)})`);
  assert.equal(grid.losses[0]!.kind, "validator-rewrite");
  assert.match(grid.losses[0]!.detail, /repeat\(16, 1fr\)/);
  assert.ok(warned.length > 0 && warned.every((line) => !line.includes("SECRET")), "the validator's log names the node id, never page text");
  assert.equal(JSON.stringify(grid.tree).includes("SECRET PAGE TEXT"), true, "names are restored after validation");

  assert.equal(run(tree({ gridTemplate: "2fr repeat(4, 1fr)" })).losses.length, 0, "2fr repeat(4, 1fr) is accepted by expanded isValidGrid");
  assert.equal(run(tree({ gridTemplate: "1fr 1fr" })).losses.length, 0, "1fr 1fr (the validator's normal form) gives none");
  const url = run(tree({ gridTemplate: "repeat(2, 1fr)", background: "url(https://example.test/x.png)" }));
  assert.equal(url.losses.length, 1, "a url( style that sanitizeTreeStyles removes gives one");
  assert.match(url.losses[0]!.detail, /background/);
  log("4. validator comparison: repeat(16, 1fr) is one validator-rewrite loss, 2fr repeat(4, 1fr) and 1fr 1fr none, a url( background one; page text never reaches the validator's log");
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
    assert.equal(written.check.png, undefined, "check.png stays out of text");
    const compact = await tools.import_html({ html: "<div id=root></div>" }, {});
    assert.equal(calls.at(-1)!.body.includeImage, true);
    assert.equal(calls.at(-1)!.body.includeTree, false);
    assert.equal(JSON.parse(compact.content[0]!.text).tree, undefined, "default import omits the tree even with older servers");
    assert.doesNotMatch(compact.content[0]!.text, /AAAA|base64/);
    assert.deepEqual(compact.content[1], { type: "image", data: "AAAA", mimeType: "image/png" });
    for (const write of [true, false]) {
      const kept = await tools.import_html({ html: "<div id=root></div>", write, includeTree: true, includeImage: false }, {});
      assert.equal(calls.at(-1)!.body.includeTree, true);
      assert.equal(calls.at(-1)!.body.includeImage, false);
      assert.equal(kept.content.length, 1);
      assert.deepEqual(JSON.parse(kept.content[0]!.text).tree, tree);
      assert.doesNotMatch(kept.content[0]!.text, /AAAA|base64/);
    }
    const withImage = await tools.import_html({ html: "<div id=root></div>", includeImage: true }, {});
    assert.deepEqual(withImage.content, compact.content, "explicit image requests also use image content");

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
  log("13. tool: import_html defaults to an image and compact metadata, includeTree opts in and refusals preserve losses and regions");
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
    unexplainedShare: unexplainedPixels(pa, pb, run.inspection.explainers, PIXEL_TOLERANCE).share,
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
    if (fixture.name === "a-article") {
      const families = new Set<string>();
      walkTree(run.result.tree, (node) => {
        if (node.style?.fontFamily) families.add(node.style.fontFamily);
      });
      assert.ok(families.has("Arial, sans-serif"), "preserve the generic fallback on hosts without Arial");
      assert.doesNotMatch(buildImportCheckDocument(run.result.tree), /<link\b/i, "a system-font page needs no preconnect or stylesheet links");
      const text: DesignNode = { id: "type", type: "text", name: "Type", style: {}, content: { text: "Sample" } };
      assert.match(buildImportCheckDocument(text), /family=Geist:/, "a missing family still needs the base font");
      for (const fontFamily of ["Geist", "Inter"]) {
        const doc = buildImportCheckDocument({ ...text, style: { fontFamily } });
        assert.ok(doc.includes("family=" + fontFamily + ":"), "honor a declared webfont");
      }
    }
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
  // Review of plan 030 (updated after IR v7 G-17 multi-layer & inset box-shadow support):
  "n0-shadow": "exact",
  "n1-shadow-hint": "with-losses",
  "w1-idle-grow": "with-losses",
  // Refused by design since review 4: a real stretch is a layout loss, and layout losses explain no pixels.
  "w2-real-grow": "refused",
  "w3-real-grow-shadow": "refused",
  // Second review: a moved container explains only its strips; losses with no box are strict.
  "a-g2-grow-shadow": "with-losses",
  "a-g300-grow-shadow": "refused",
  "nullbox": "with-losses",
  // Third review: offset matching, not areas.
  "c1-moved-shadow": "refused",
  "l1-grown-leaf-shadow": "with-losses",
  "l1ctl-shadow": "exact",
  // Fourth review: layout losses explain no pixels.
  "l2-grown-transparent-p": "with-losses",
  "l2ctl": "exact",
  "rp0-siblings": "exact",
  "rp69-siblings-swap": "refused",
  "rp70-siblings-swap": "refused",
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
    if (!result.ok && (result.check || result.reason.startsWith(MISMATCH_REASON))) {
      if (!result.check) failures.push(`${page.name}: refused after comparing without check`);
      if (!result.unexplainedRegions?.length) failures.push(`${page.name}: refused after comparing without an unexplained region`);
    }
    const kinds = [...new Set(result.losses.map((loss) => loss.kind))].join(", ");
    rows.push(
      `| ${page.name} | ${PINNED[page.name]} | ${verdict} | ${result.losses.length}${kinds ? ` (${kinds})` : ""} | ${result.check ? result.check.unexplainedShare.toFixed(5) : "-"} | ${result.check ? result.check.boxAgreement.toFixed(3) : "-"} | ${result.ok ? "" : result.reason.startsWith(MISMATCH_REASON) ? `${result.unexplainedRegions?.length ?? 0} regions${result.reason.length > MISMATCH_REASON.length ? `; ${result.reason.slice(MISMATCH_REASON.length + 2)}` : ""}` : result.reason} |`,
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
async function checkNamedLosses(runs: Map<string, Run>) {
  const losses = (name: string) => runs.get(name)!.result.losses;
  assert.equal(losses("r-footer").filter((loss) => loss.kind === "validator-rewrite").length, 0, "r-footer: 2fr repeat(4, 1fr) is accepted without validator-rewrite");
  const overCols = await importHtml({
    html: '<!doctype html><div id="root" style="width:1200px"><div style="display:grid;grid-template-columns:repeat(16, 1fr);gap:8px">' +
      Array.from({ length: 16 }, (_, i) => `<div style="background:#111;height:40px;color:#fff">${i}</div>`).join("") +
      "</div></div>",
  });
  assert.ok(!overCols.ok && overCols.losses.some((loss) => loss.kind === "validator-rewrite" && loss.detail.includes("repeat(16, 1fr)") && loss.box), "16-col grid: validator-rewrite with a box");
  assert.ok(!overCols.ok && /gridTemplate rewrite on node frame-\d+ \(use px, fr or % tracks\)/.test(overCols.reason) && !overCols.reason.includes('"div"'), "16-col grid: refusal names the grid template rewrite");
  assert.ok(losses("r-pricing").some((loss) => loss.kind === "flex-grow" && loss.element.startsWith("<ul") && loss.box), "r-pricing: flex-grow on .plan ul (line 30)");
  assert.ok(losses("r-testimonials").some((loss) => loss.kind === "auto-margin" && loss.element.startsWith("<div.author") && loss.box), "r-testimonials: auto-margin on .author (line 19)");
  assert.ok(losses("r-signin").some((loss) => loss.kind === "body-style" && loss.box === null && loss.rule === 1), "r-signin: body-style (line 10)");
  const tailwind = runs.get("r-landing-tw")!.result;
  assert.ok(!tailwind.ok && /Tailwind/.test(tailwind.reason) && /rule 10/.test(tailwind.reason), "r-landing-tw: refused for Tailwind, naming rule 10 (line 7)");
  assert.ok(!losses("w1-idle-grow").some((loss) => loss.kind === "flex-grow"), "w1-idle-grow: flex-grow that grows nothing is not a loss");
  assert.ok(losses("w2-real-grow").some((loss) => loss.kind === "flex-grow" && /px taller/.test(loss.detail)), "w2-real-grow: a flex-grow that grows the panel is a loss");
  const stretched = runs.get("w2-real-grow")!.result;
  assert.ok(!stretched.ok && /layout features the canvas cannot reproduce: flex-grow on <div> \(use fixed sizes or gap\)$/.test(stretched.reason), "w2-real-grow: the refusal names the layout feature to rewrite");
  const shadow = runs.get("w3-real-grow-shadow")!.result;
  assert.ok(!shadow.ok && shadow.losses.some((loss) => loss.kind === "flex-grow"), "w3-real-grow-shadow: the grow loss does not explain the dropped shadow inside the grown panel");
  const hint = runs.get("n1-shadow-hint")!.result;
  assert.ok(hint.ok && hint.fidelity === "with-losses" && hint.losses.some((loss) => loss.kind === "resource-hint"), "n1-shadow-hint: G-17 multi-layer inset shadow renders cleanly; resource-hint makes it with-losses");
  const unboxedDiff = await importHtml({
    html: '<!doctype html><html><head><meta charset="utf-8"><link rel="dns-prefetch" href="//example.com"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body><div id="root" style="background:#FAFAF8;padding:64px;display:flex;flex-direction:column;gap:16px"><div style="display:flex;flex-direction:column;width:600px;padding:20px;background:#fff"><p style="font-size:14px;line-height:1.5;margin:0">Card text here</p></div><div style="display:flex;width:16px;height:16px;background:#F00;border-radius:50% / 10%"></div></div></body></html>',
  });
  assert.ok(!unboxedDiff.ok && unboxedDiff.losses.some((loss) => loss.kind === "resource-hint"), "a loss with no box does not move a page with a small (<0.002) unexplained diff to the with-losses test");
  log("9. named losses: r-footer keeps 2fr repeat(4, 1fr), 16-col grid triggers validator-rewrite refusal, r-pricing flex-grow (<ul>), r-testimonials auto-margin (.author), r-signin body-style, r-landing-tw refused for Tailwind (rule 10); flex-grow only where it grows (w1, w2); unboxed dns-prefetch hint keeps strict pixel check");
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

  const server = new McpServer({ name: "studio", version: "test" });
  const client = new Client({ name: "html-proof", version: "test" });
  const [host, tool] = InMemoryTransport.createLinkedPair();
  registerStudioOsMcpTools(server, () => ({
    apiBase: "http://proof.local", headers: {}, defaultProjectId: "project-1",
    dispatch: async (path, init) => {
      assert.equal(path, "/api/agent/import-html");
      const input = JSON.parse(init.body!);
      const { body, status } = await route.post(input);
      assert.equal(status, 200);
      assert.equal(Boolean(body.tree), input.includeTree);
      return Response.json(body);
    },
  }));
  try {
    await server.connect(tool);
    await client.connect(host);
    const html = fixtures("subset")[0]!.html;
    const preview = await client.callTool({ name: "import_html", arguments: { html } });
    assert.ok(!preview.isError && Array.isArray(preview.content));
    const [meta, image] = preview.content;
    assert.equal(meta.type, "text");
    assert.equal(JSON.parse(meta.text).fidelity, "exact");
    assert.ok(meta.text.length < 2000, "short metadata for an exact render");
    assert.doesNotMatch(meta.text, /"tree"|base64/);
    assert.equal(image.type, "image");
    assert.equal(image.mimeType, "image/png");
    assert.equal((await sharp(Buffer.from(image.data, "base64")).metadata()).format, "png");
    const full = await client.callTool({ name: "import_html", arguments: { html, includeImage: false, includeTree: true } });
    assert.ok(!full.isError && Array.isArray(full.content));
    assert.equal(full.content.length, 1);
    assert.equal(JSON.parse(full.content[0].text).tree.type, "frame");
    log(`13. MCP SDK and Chromium: ${meta.text.length} text characters, real PNG, tree on request`);
  } finally {
    await client.close();
    await server.close();
  }
}

// 14. Bug #21 HTML import fidelity: form controls, null/unconvertible root guard, and justifyContent on root-wrap
async function checkBug21ImportFidelityOffline() {
  // Pure offline check via happy-dom so all Bug #21 HTML import regressions run even when screenshots are disabled.
  const { Window } = await import("happy-dom");
  const win = new Window();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  Object.assign(globalThis, {
    document: win.document,
    window: win,
    getComputedStyle: win.getComputedStyle.bind(win),
  });
  const stubRects = (root: { querySelectorAll(selector: string): Iterable<object> }) => {
    const elements = [root, ...Array.from(root.querySelectorAll("*"))];
    elements.forEach((el, idx) => {
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          x: idx * 10,
          y: idx * 40,
          left: idx * 10,
          top: idx * 40,
          right: idx * 10 + 160,
          bottom: idx * 40 + 32,
          width: 160,
          height: 32,
          toJSON: () => ({}),
        }),
      });
    });
  };
  try {
    // (a) Missing root / empty document / unconvertible root
    win.document.body.innerHTML = "";
    const missing = extractDesignTree("#root");
    assert.ok("error" in missing && missing.error === INVALID_ROOT_SELECTOR, "empty HTML returns invalid rootSelector error");

    const emptySel = extractDesignTree("");
    assert.ok("error" in emptySel && emptySel.error === INVALID_ROOT_SELECTOR, "empty rootSelector returns error without crashing");

    win.document.body.innerHTML = '<table id="root"><tr><td>Cell</td></tr></table>';
    const tableResult = extractDesignTree("#root");
    assert.ok("error" in tableResult && /could not be converted/.test(tableResult.error), `unconvertible <table> root returns error instead of crashing: ${JSON.stringify(tableResult)}`);

    // (b) Form controls under convertLivePrimitives survive validateImportedTree cleanly
    win.document.body.innerHTML = `
      <div id="root" style="display:flex;flex-direction:column;width:600px">
        <div style="display:flex;flex-direction:column">
          <input type="checkbox" checked aria-label="Accept terms" />
          <input type="radio" checked name="billing" value="annual" />
          <input type="number" value="42" placeholder="Quantity" />
          <input type="email" placeholder="you@acme.com" />
          <input type="password" placeholder="Secret" value="topsecret" />
          <input type="search" placeholder="Search docs" />
          <textarea placeholder="Notes">Hello textarea</textarea>
          <select><option value="pro" selected>Pro Plan</option></select>
          <input type="submit" value="Continue" />
          <input type="hidden" name="csrf" value="abc" />
        </div>
      </div>`;
    const formRoot = win.document.querySelector("#root");
    assert.ok(formRoot);
    stubRects(formRoot);
    const extractedForms = extractDesignTree("#root", { convertLivePrimitives: true });
    assert.ok(!("error" in extractedForms), `offline form extraction succeeded: ${"error" in extractedForms ? extractedForms.error : ""}`);
    const validatedForms = validateImportedTree(extractedForms.tree);
    assert.ok(validatedForms.ok, `offline form tree validated: ${validatedForms.ok ? "" : validatedForms.reason}`);
    const nodes: DesignNode[] = [];
    walkTree(validatedForms.tree, (node) => nodes.push(node));
    const inputs = nodes.filter((n) => n.type === "input");
    assert.equal(inputs.find((n) => n.name === "Accept terms")?.content?.inputType, "toggle", "offline checkbox maps to toggle");
    assert.equal(inputs.find((n) => n.name === "Accept terms")?.content?.checked, true, "offline checkbox keeps checked");
    assert.equal(inputs.find((n) => n.name === "billing")?.content?.inputType, "toggle", "offline radio maps to toggle");
    assert.equal(inputs.find((n) => n.content?.placeholder === "Quantity")?.content?.value, "42", "offline number preserves value");
    assert.equal(inputs.find((n) => n.content?.placeholder === "Notes")?.content?.value, "Hello textarea", "offline textarea preserves value");
    assert.equal(inputs.find((n) => n.content?.inputType === "select")?.content?.value, "Pro Plan", "offline select preserves selected option");
    assert.equal(inputs.find((n) => n.content?.placeholder === "Secret")?.content?.value, undefined, "offline password never leaks value");
    assert.ok(nodes.some((n) => n.type === "button" && n.content?.text === "Continue"), "offline submit input maps to button");

    // (c) Root-wrap preserves justifyContent
    win.document.body.innerHTML = `
      <div id="root" style="display:flex;flex-direction:row;justify-content:space-between;align-items:center;width:800px">
        <p>Left</p>
        <p>Right</p>
      </div>`;
    const wrapRoot = win.document.querySelector("#root");
    assert.ok(wrapRoot);
    stubRects(wrapRoot);
    const extractedWrap = extractDesignTree("#root");
    assert.ok(!("error" in extractedWrap), `offline root-wrap succeeded: ${"error" in extractedWrap ? extractedWrap.error : ""}`);
    assert.equal(extractedWrap.tree.style.justifyContent, undefined, "offline root-wrap moves justifyContent off outer root");
    assert.equal(extractedWrap.tree.children?.[0]?.style.justifyContent, "space-between", "offline root-wrap preserves justifyContent on wrapper");

    win.document.body.innerHTML = `
      <div id="root" style="display:flex;flex-direction:row;justify-content:space-between;align-items:center;width:800px;height:240px">
        <p>Left</p>
        <p>Right</p>
      </div>`;
    const fixedRowRoot = win.document.querySelector("#root");
    assert.ok(fixedRowRoot);
    stubRects(fixedRowRoot);
    Object.defineProperty(fixedRowRoot, "computedStyleMap", {
      configurable: true,
      value: () => ({
        get: (prop: string) =>
          prop === "height" ? "240px" : prop === "max-height" ? "none" : "auto",
      }),
    });
    const extractedFixedRow = extractDesignTree("#root");
    assert.ok(!("error" in extractedFixedRow), `offline fixed-height row root-wrap succeeded: ${"error" in extractedFixedRow ? extractedFixedRow.error : ""}`);
    assert.equal(extractedFixedRow.tree.children?.[0]?.style.flexGrow, 1, "fixed-height row root-wrap with alignItems stretches wrapper");
  } finally {
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      getComputedStyle: prevGetComputedStyle,
    });
    await win.close();
  }
  log("14a. Bug #21 offline checks (null/unconvertible root, form controls, root-wrap justifyContent) passed");
}

async function checkBug21ImportFidelityBrowser() {
  const browser = await launchRenderBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });

    // (a) Form controls under convertLivePrimitives: checkbox/radio -> toggle (not blank "text"),
    // textarea/number preserve values/placeholders with valid DesignInputType, submit -> button, hidden skipped.
    const formHtml = `<!doctype html><html><body style="margin:0;font-family:Arial,sans-serif">
      <div id="root" style="width:600px;padding:24px;display:flex;flex-direction:column;gap:12px;background:#fff">
        <div style="display:flex;flex-direction:column;gap:8px">
          <input type="checkbox" checked aria-label="Accept terms" style="width:20px;height:20px" />
          <input type="radio" checked name="billing" value="annual" style="width:20px;height:20px" />
          <input type="number" value="42" placeholder="Quantity" style="width:200px;height:36px" />
          <input type="email" placeholder="you@acme.com" style="width:240px;height:36px" />
          <input type="password" placeholder="Secret" value="topsecret" style="width:240px;height:36px" />
          <input type="search" placeholder="Search docs" style="width:240px;height:36px" />
          <textarea placeholder="Project notes" style="width:300px;height:80px">Hello textarea</textarea>
          <select style="width:200px;height:36px"><option value="free">Free</option><option value="pro" selected>Pro Plan</option></select>
          <input type="submit" value="Continue" style="width:120px;height:36px" />
          <input type="hidden" name="csrf" value="abc" />
          <input type="text" disabled placeholder="Locked" style="width:200px;height:36px" />
        </div>
      </div>
    </body></html>`;
    await page.setContent(formHtml, { waitUntil: "domcontentloaded" });
    const formExtracted = await evaluateAtRootWithLimits(page, extractDesignTree, "#root", {
      convertLivePrimitives: true,
    });
    assert.ok(!("error" in formExtracted), `form extraction succeeded: ${"error" in formExtracted ? formExtracted.error : ""}`);
    const validatedForm = validateImportedTree(formExtracted.tree);
    assert.ok(validatedForm.ok, `form tree validated: ${validatedForm.ok ? "" : validatedForm.reason}`);

    const allNodes: DesignNode[] = [];
    walkTree(validatedForm.tree, (node) => allNodes.push(node));
    const inputs = allNodes.filter((n) => n.type === "input");
    const buttons = allNodes.filter((n) => n.type === "button");

    const checkbox = inputs.find((n) => n.name === "Accept terms");
    assert.ok(checkbox, "checkbox imported");
    assert.equal(checkbox.content?.inputType, "toggle", "checkbox maps to toggle, never coerced to blank text");
    assert.equal(checkbox.content?.checked, true, "checkbox preserves checked state");

    const radio = inputs.find((n) => n.name === "billing");
    assert.ok(radio, "radio imported");
    assert.equal(radio.content?.inputType, "toggle", "radio maps to toggle, never coerced to blank text");
    assert.equal(radio.content?.checked, true, "radio preserves checked state");

    const numberInput = inputs.find((n) => n.content?.placeholder === "Quantity");
    assert.ok(numberInput, "number input imported");
    assert.equal(numberInput.content?.inputType, "text", "number input uses valid DesignInputType");
    assert.equal(numberInput.content?.value, "42", "number input preserves numeric value");

    const emailInput = inputs.find((n) => n.content?.placeholder === "you@acme.com");
    assert.equal(emailInput?.content?.inputType, "email", "email input preserves email type");

    const passwordInput = inputs.find((n) => n.content?.placeholder === "Secret");
    assert.equal(passwordInput?.content?.inputType, "password", "password input preserves password type");
    assert.equal(passwordInput?.content?.value, undefined, "password value is never leaked");

    const searchInput = inputs.find((n) => n.content?.placeholder === "Search docs");
    assert.equal(searchInput?.content?.inputType, "search", "search input preserves search type");

    const textareaInput = inputs.find((n) => n.content?.placeholder === "Project notes");
    assert.ok(textareaInput, "textarea imported");
    assert.equal(textareaInput.content?.inputType, "text", "textarea uses valid DesignInputType");
    assert.equal(textareaInput.content?.value, "Hello textarea", "textarea preserves text value");

    const selectInput = inputs.find((n) => n.content?.inputType === "select");
    assert.ok(selectInput, "select imported");
    assert.equal(selectInput.content?.value, "Pro Plan", "select preserves selected option text");

    const disabledInput = inputs.find((n) => n.content?.placeholder === "Locked");
    assert.equal(disabledInput?.content?.inputState, "disabled", "disabled input preserves disabled state");

    const submitButton = buttons.find((n) => n.content?.text === "Continue");
    assert.ok(submitButton, "input[type=submit] imported as button node");

    assert.ok(!inputs.some((n) => n.name === "csrf" || n.content?.value === "abc"), "hidden input is skipped");

    // (b) Unconvertible root elements in real Chromium (<table>, <svg>, hidden <input>) return clean error
    await page.setContent('<!doctype html><table id="root"><tr><td>Data</td></tr></table>', { waitUntil: "domcontentloaded" });
    const tableErr = await evaluateAtRootWithLimits(page, extractDesignTree, "#root");
    assert.ok("error" in tableErr, "<table> root returns typed error in Chromium");

    await page.setContent('<!doctype html><input id="root" type="hidden" value="x" />', { waitUntil: "domcontentloaded" });
    const hiddenRootErr = await evaluateAtRootWithLimits(page, extractDesignTree, "#root", { convertLivePrimitives: true });
    assert.ok("error" in hiddenRootErr, "hidden <input> root returns typed error in Chromium");

    await page.close();
  } finally {
    await browser.close();
  }

  // (c) Root-wrap preserves justifyContent for both row and column roots (end-to-end exact importHtml!)
  const rowWrapHtml = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>
    <div id="root" style="width:800px;padding:24px;background:#FFFFFF;display:flex;flex-direction:row;justify-content:space-between;align-items:center">
      <p style="margin:0;font-size:16px;line-height:1.4;color:#111111">Left label</p>
      <p style="margin:0;font-size:16px;line-height:1.4;color:#111111">Right label</p>
    </div>
  </body></html>`;
  const rowWrapRun = await runImport("bug21-root-wrap-row", rowWrapHtml);
  assert.ok(rowWrapRun.result.ok, `row root-wrap imports cleanly (${rowWrapRun.result.ok ? "" : rowWrapRun.result.reason})`);
  assert.equal(rowWrapRun.result.fidelity, "exact", "row root-wrap with justifyContent is pixel-exact");
  assert.equal(rowWrapRun.result.tree.style.justifyContent, undefined, "root-wrap moves justifyContent off outer root");
  const rowWrapChild = rowWrapRun.result.tree.children?.[0];
  assert.ok(rowWrapChild && rowWrapChild.type === "frame", "root-wrap created wrapper frame");
  assert.equal(rowWrapChild.style.justifyContent, "space-between", "row root-wrap preserves justifyContent");
  assert.equal(rowWrapChild.style.alignItems, "center", "row root-wrap preserves alignItems");

  const colWrapHtml = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>
    <div id="root" style="width:600px;height:240px;padding:24px;background:#FFFFFF;display:flex;flex-direction:column;justify-content:space-between">
      <p style="margin:0;font-size:16px;line-height:1.4;color:#111111">Top row</p>
      <p style="margin:0;font-size:16px;line-height:1.4;color:#111111">Bottom row</p>
    </div>
  </body></html>`;
  const colWrapRun = await runImport("bug21-root-wrap-col", colWrapHtml);
  assert.ok(colWrapRun.result.ok, `column root-wrap imports cleanly (${colWrapRun.result.ok ? "" : colWrapRun.result.reason})`);
  assert.equal(colWrapRun.result.fidelity, "exact", "column root-wrap with justifyContent is pixel-exact");
  const colWrapChild = colWrapRun.result.tree.children?.[0];
  assert.ok(colWrapChild && colWrapChild.type === "frame", "column root-wrap created wrapper frame");
  assert.equal(colWrapChild.style.justifyContent, "space-between", "column root-wrap preserves justifyContent");
  assert.equal(colWrapChild.style.flexGrow, 1, "column root-wrap stretches wrapper to honor justifyContent");

  log("14b. Bug #21 browser import fidelity: form controls (checkbox/radio/number/email/password/search/textarea/select/submit), null/unconvertible root guard, and justifyContent on row & column root-wrap passed");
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
  if (want(14)) await checkBug21ImportFidelityOffline();

  const browserCases = [6, 7, 8, 9, 10, 11, 12, 13, 14];
  if (!browserCases.some(want)) {
    // Only pure cases were asked for.
  } else if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("[proof:html-import] SKIP browser cases 6 to 14 (STUDIO_OS_DISABLE_SCREENSHOT=true)");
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
      if (want(9)) await checkNamedLosses(runs);
    }
    if (want(11)) await checkLimits();
    if (want(13)) await checkRouteWithBrowser();
    if (want(14)) await checkBug21ImportFidelityBrowser();
    if (want(12)) checkSpeed();
  }
  console.log("[proof:html-import] ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
