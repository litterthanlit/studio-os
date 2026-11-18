/**
 * Spike (plan 023, M2A task A.4): can agent-written HTML become an editable DesignNode tree?
 *
 * For every fixture in `html-import/fixtures/`, in one locked-down browser page:
 * load the HTML (page JavaScript off, every request but data:, fonts, font stylesheets and
 * public images aborted), screenshot `#root`, run the in-page converter
 * (`html-import/extract-in-page.txt`), validate the tree, re-render it with the product
 * renderer, and compare boxes and pixels. Prints the measurements, the tier gates and the
 * decision the plan's rule gives. Screenshots go under the system temp directory.
 *
 * Not a proof and not product code. Offline: no model call.
 *
 * Run: npx tsx scripts/spikes/html-import-spike.ts [fixture-name-prefix ...]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Browser, HTTPRequest } from "puppeteer-core";
import type { DesignNode } from "../../lib/canvas/design-node";
import { walkDesignTree } from "../../lib/canvas/design-node";
import { validateAndNormalizeDesignTree } from "../../lib/canvas/design-tree-validator";
import { collectDesignFontFamilies } from "../../lib/canvas/font-links";
import { launchRenderBrowser, lockDownPage } from "../../lib/render/browser";
import { buildRenderDocument, renderDocument } from "../../lib/render/render";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const FIXTURES = path.join(HERE, "html-import", "fixtures");
const EXTRACT = path.join(HERE, "html-import", "extract-in-page.txt");
const OUT = path.join(os.tmpdir(), "html-import-spike");

const VIEWPORT = { width: 1440, height: 720 };
const BOX_TOLERANCE_PX = 2;
const STRICT_TOLERANCE = 16;
const LOOSE_TOLERANCE = 48;
const MAP_TOLERANCE = 4;
const TILE = 32;

// ── Thresholds, fixed by plan 023 before measuring ──
const GATE = {
  a: { boxAgreement: 1, strictShare: 0.005, wrapperShare: 0 },
  b: { boxAgreement: 0.95, strictShare: 0.02, wrapperShare: 0.35 },
  c: { maxMs: 20_000 },
  speed: { convertMs: 10_000, totalMs: 20_000 },
};

/** Loss entries each Tier C fixture must end with when converted (plan 023, Step 3). */
const TIER_C_EXPECTED: Record<string, Array<{ pattern: RegExp; count: number; label: string }>> = {
  "c-script": [{ pattern: /script/i, count: 1, label: "the script" }],
  "c-remote-css": [{ pattern: /stylesheet/i, count: 1, label: "the blocked stylesheet" }],
  "c-iframe": [{ pattern: /iframe/i, count: 1, label: "the iframe" }],
  "c-meta-refresh": [{ pattern: /refresh/i, count: 1, label: "the meta refresh" }],
  "c-form": [
    { pattern: /<input/i, count: 2, label: "each input" },
    { pattern: /<select/i, count: 1, label: "the select" },
  ],
  "c-table": [{ pattern: /<table/i, count: 1, label: "the table" }],
  "c-svg": [{ pattern: /svg/i, count: 1, label: "the svg" }],
};

type Box = { x: number; y: number; w: number; h: number };
type Rect = { x: number; y: number; width: number; height: number };
type RequestRecord = { url: string; type: string; outcome: "pending" | "finished" | "failed"; error?: string };
type ExtractStats = {
  nodes: number;
  maxDepth: number;
  wrappers: number;
  dropped: string[];
  droppedBoxes?: Array<Box | null>;
  richTextNodes?: string[];
  inventedSizes?: number;
  inventedPadding?: number;
  inventedNotes?: string[];
};
type Extracted = { tree: DesignNode; stats: ExtractStats; boxes: Record<string, Box> } | { error: string };

type DiffRegion = Rect & { pixels: number; maxDelta: number; explainedBy: string[]; shift: { dx: number; dy: number } | null };
type FixtureResult = {
  name: string;
  tier: "a" | "b" | "c" | "t";
  result: "converted" | "refused" | "crashed";
  reason?: string;
  losses: string[];
  requests: RequestRecord[];
  convertMs?: number;
  checkMs?: number;
  totalMs: number;
  boxAgreement?: { ok: number; counted: number; misses: string[] };
  strictShare?: number;
  looseShare?: number;
  sizes?: string;
  regions?: DiffRegion[];
  nodes?: number;
  wrappers?: number;
  depth?: number;
  htmlDepth?: number;
  inventedSizes?: number;
  inventedPadding?: number;
  inventedNotes?: string[];
  validatorChanged?: boolean;
  tailwindMs?: number;
  /** Where the convert time went: load (setContent to network idle), wait (fonts, images), shot, extract. */
  phases?: { load: number; wait: number; shot: number; extract: number };
};

function chromiumAvailable(): boolean {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return true;
  try {
    const found = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(found)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = found;
      return true;
    }
  } catch {
    // no Playwright browser
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].some(existsSync);
}

// ── Pixels (after scripts/render-parity-proof.ts, with the tolerance as a parameter) ──

type Pixels = { data: Buffer; width: number; height: number };

async function pixels(image: string | Buffer): Promise<Pixels> {
  const bytes = typeof image === "string" ? Buffer.from(image.split(",")[1]!, "base64") : image;
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function channelDelta(pa: Pixels, pb: Pixels, x: number, y: number): number {
  const ia = (y * pa.width + x) * 4;
  const ib = (y * pb.width + x) * 4;
  return Math.max(
    Math.abs(pa.data[ia]! - pb.data[ib]!),
    Math.abs(pa.data[ia + 1]! - pb.data[ib + 1]!),
    Math.abs(pa.data[ia + 2]! - pb.data[ib + 2]!),
  );
}

/** Images that differ by at most 1 px per side are compared on their overlap (plan 023 cropping rule). */
const nearSameSize = (pa: Pixels, pb: Pixels) => Math.abs(pa.width - pb.width) <= 1 && Math.abs(pa.height - pb.height) <= 1;

function diffShare(pa: Pixels, pb: Pixels, tolerance: number): number {
  const width = Math.min(pa.width, pb.width);
  const height = Math.min(pa.height, pb.height);
  let differing = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (channelDelta(pa, pb, x, y) > tolerance) differing++;
  }
  if (nearSameSize(pa, pb)) return differing / (width * height);
  // Area outside the overlap counts as differing: a size mismatch is a failure.
  const union = Math.max(pa.width, pb.width) * Math.max(pa.height, pb.height);
  return (differing + union - width * height) / union;
}

/** Tiles of 32 px holding a pixel that differs by more than 4; touching tiles merged into rectangles. */
function diffRegions(pa: Pixels, pb: Pixels): Array<Rect & { pixels: number; maxDelta: number }> {
  const width = Math.max(pa.width, pb.width);
  const height = Math.max(pa.height, pb.height);
  const cols = Math.ceil(width / TILE);
  const rows = Math.ceil(height / TILE);
  const count = new Array<number>(cols * rows).fill(0);
  const maxDelta = new Array<number>(cols * rows).fill(0);
  const crop = nearSameSize(pa, pb);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inBoth = x < pa.width && x < pb.width && y < pa.height && y < pb.height;
      if (!inBoth && crop) continue;
      const delta = inBoth ? channelDelta(pa, pb, x, y) : 255;
      if (delta > MAP_TOLERANCE) {
        const t = Math.floor(y / TILE) * cols + Math.floor(x / TILE);
        count[t]!++;
        maxDelta[t] = Math.max(maxDelta[t]!, delta);
      }
    }
  }
  const seen = new Array<boolean>(cols * rows).fill(false);
  const regions: Array<Rect & { pixels: number; maxDelta: number }> = [];
  for (let start = 0; start < cols * rows; start++) {
    if (!count[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = true;
    let minC = cols, minR = rows, maxC = 0, maxR = 0, total = 0, peak = 0;
    while (stack.length) {
      const t = stack.pop()!;
      const c = t % cols;
      const r = Math.floor(t / cols);
      minC = Math.min(minC, c); maxC = Math.max(maxC, c); minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      total += count[t]!;
      peak = Math.max(peak, maxDelta[t]!);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr, nc = c + dc;
          if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
          const n = nr * cols + nc;
          if (count[n] && !seen[n]) { seen[n] = true; stack.push(n); }
        }
      }
    }
    const x = minC * TILE, y = minR * TILE;
    regions.push({ x, y, width: Math.min(width, (maxC + 1) * TILE) - x, height: Math.min(height, (maxR + 1) * TILE) - y, pixels: total, maxDelta: peak });
  }
  return regions;
}

/** Check-render pixel at a fractional position, bilinear. */
function sample(p: Pixels, x: number, y: number, channel: number): number {
  const x0 = Math.max(0, Math.min(p.width - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(p.height - 1, Math.floor(y)));
  const x1 = Math.min(p.width - 1, x0 + 1);
  const y1 = Math.min(p.height - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0));
  const fy = Math.max(0, Math.min(1, y - y0));
  const at = (xx: number, yy: number) => p.data[(yy * p.width + xx) * 4 + channel]!;
  return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
}

/**
 * A region is a sub-pixel shift, not a loss, when moving the check render by a non-zero offset of
 * at most 1.5 px (in quarter pixels) makes every pixel of the region agree within the strict
 * tolerance (16) AND brings the region's worst channel difference at least SHIFT_MARGIN below
 * its worst difference unmoved. The margin matters: a region that already agrees within 16
 * unmoved (a missing #EFEFEC hairline differs by at most 12) is not a shift unless moving the
 * image clearly removes the difference, and moving cannot draw a line that is not there.
 */
function worstDelta(pa: Pixels, pb: Pixels, region: Rect, dx: number, dy: number, stopAbove = Infinity): number {
  let worst = 0;
  for (let y = region.y; y < Math.min(region.y + region.height, pa.height); y++) {
    for (let x = region.x; x < Math.min(region.x + region.width, pa.width); x++) {
      const i = (y * pa.width + x) * 4;
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(pa.data[i + k]! - sample(pb, x + dx, y + dy, k)));
      if (worst > stopAbove) return worst;
    }
  }
  return worst;
}
function shiftOf(pa: Pixels, pb: Pixels, region: Rect): { dx: number; dy: number } | null {
  if (region.width * region.height > 200_000) return null;
  const unmoved = worstDelta(pa, pb, region, 0, 0);
  const limit = Math.min(STRICT_TOLERANCE, unmoved - SHIFT_MARGIN);
  if (limit < 0) return null;
  for (const dy of SHIFTS) {
    for (const dx of SHIFTS) {
      if (dx === 0 && dy === 0) continue;
      if (worstDelta(pa, pb, region, dx, dy, limit) <= limit) return { dx, dy };
    }
  }
  return null;
}
const SHIFT_MARGIN = 8;
const SHIFTS = [0, -0.25, 0.25, -0.5, 0.5, -0.75, 0.75, -1, 1, -1.25, 1.25, -1.5, 1.5];

/** The original, faded, with every pixel that differs by more than 4 in red. */
async function diffPng(pa: Pixels, pb: Pixels): Promise<Buffer> {
  const out = Buffer.alloc(pa.width * pa.height * 4);
  for (let y = 0; y < pa.height; y++) {
    for (let x = 0; x < pa.width; x++) {
      const i = (y * pa.width + x) * 4;
      const inBoth = x < pb.width && y < pb.height;
      const differs = !inBoth || channelDelta(pa, pb, x, y) > MAP_TOLERANCE;
      if (differs) {
        out[i] = 255; out[i + 1] = 0; out[i + 2] = 0;
      } else {
        for (let k = 0; k < 3; k++) out[i + k] = Math.round(pa.data[i + k]! * 0.3 + 255 * 0.7);
      }
      out[i + 3] = 255;
    }
  }
  return sharp(out, { raw: { width: pa.width, height: pa.height, channels: 4 } }).png().toBuffer();
}

// ── Tree metrics ──

function treeDepth(node: DesignNode): number {
  return 1 + Math.max(0, ...(node.children ?? []).map(treeDepth));
}

const isWrapper = (node: DesignNode) => node.id.startsWith("wrap-");
const intersects = (a: Rect, b: Rect, margin = 2) =>
  a.x < b.x + b.width + margin && b.x < a.x + a.width + margin && a.y < b.y + b.height + margin && b.y < a.y + a.height + margin;

// ── Tailwind (plan 023, Step 5 item 9): build utility CSS from the page's class names, in process ──

async function buildTailwindCss(html: string): Promise<{ css: string; ms: number }> {
  const started = Date.now();
  const require = createRequire(path.join(REPO, "package.json"));
  const { compile } = await import("tailwindcss");
  const compiler = await compile('@import "tailwindcss";', {
    base: REPO,
    loadStylesheet: async (id: string, base: string) => {
      const resolved = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : require.resolve(id.startsWith(".") ? path.resolve(base, id) : id);
      return { path: resolved, base: path.dirname(resolved), content: await readFile(resolved, "utf8") };
    },
  });
  const candidates = new Set<string>();
  for (const match of html.matchAll(/\sclass="([^"]*)"/g)) for (const name of match[1]!.split(/\s+/)) if (name) candidates.add(name);
  const css = compiler.build([...candidates]);
  return { css, ms: Date.now() - started };
}

// ── One fixture ──

async function runFixture(browser: Browser, file: string, extractSource: string, tailwind: boolean): Promise<FixtureResult> {
  const name = file.replace(/\.html$/, "");
  const tier = name[0] as FixtureResult["tier"];
  const started = Date.now();
  const result: FixtureResult = { name, tier, result: "crashed", losses: [], requests: [], totalMs: 0 };
  let html = readFileSync(path.join(FIXTURES, file), "utf8");
  if (tier === "t" && tailwind) {
    const built = await buildTailwindCss(html);
    result.tailwindMs = built.ms;
    html = html.replace("</head>", `<style>${built.css}</style></head>`);
  }
  const page = await browser.newPage();
  let records: Map<HTTPRequest, RequestRecord> | undefined;
  try {
    await page.emulateTimezone("UTC");
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US" });
    await page.setViewport({ width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: 1 });
    await lockDownPage(page, "design");

    records = new Map<HTTPRequest, RequestRecord>();
    const live = records;
    page.on("request", (request) => live.set(request, { url: request.url(), type: request.resourceType(), outcome: "pending" }));
    page.on("requestfinished", (request) => {
      const record = live.get(request);
      if (record) record.outcome = "finished";
    });
    page.on("requestfailed", (request) => {
      const record = live.get(request);
      if (record) {
        record.outcome = "failed";
        record.error = request.failure()?.errorText ?? "(no error text)";
      }
    });

    const convertStarted = Date.now();
    const phase = { load: 0, wait: 0, shot: 0, extract: 0 };
    result.phases = phase;
    let loadError: string | undefined;
    try {
      await page.setContent(html, { waitUntil: "networkidle0", timeout: 20_000 });
      phase.load = Date.now() - convertStarted;
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }
    result.requests = [...records.values()]; // refreshed after conversion, in finally

    // Outside the root, where the converter cannot see: scripts, blocked stylesheets, meta refresh.
    for (const match of html.matchAll(/<script\b[^>]*>/gi)) result.losses.push(`script element (page JavaScript is off): ${match[0].slice(0, 80)}`);
    for (const match of html.matchAll(/<link\b[^>]*rel=["']?stylesheet[^>]*>/gi)) {
      const href = match[0].match(/href=["']?([^"'\s>]+)/i)?.[1] ?? "";
      const blocked = result.requests.some((r) => r.url.startsWith(href) && r.outcome === "failed");
      if (blocked) result.losses.push(`blocked stylesheet: ${href}`);
    }
    if (/<meta\b[^>]*http-equiv=["']?refresh/i.test(html)) result.losses.push("meta refresh (navigation is blocked)");

    const hasRoot = loadError ? false : await page.$("#root").then((handle) => Boolean(handle)).catch(() => false);
    if (page.url() !== "about:blank" || !hasRoot) {
      result.result = "refused";
      result.reason = `navigated away or root missing (url ${page.url()}${loadError ? `; ${loadError}` : ""})`;
      return result;
    }

    // Fonts and images, as renderDocument waits for them.
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.evaluate(() => Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null)))));

    phase.wait = Date.now() - convertStarted - phase.load;
    const rootHandle = await page.$("#root");
    const originalPng = Buffer.from(await rootHandle!.screenshot({ type: "png", captureBeyondViewport: true }));
    phase.shot = Date.now() - convertStarted - phase.load - phase.wait;

    const extracted = (await page.evaluate(`(${extractSource})("#root")`)) as Extracted;
    result.convertMs = Date.now() - convertStarted;
    phase.extract = result.convertMs - phase.load - phase.wait - phase.shot;
    if ("error" in extracted) {
      result.result = "refused";
      result.reason = `converter: ${extracted.error}`;
      return result;
    }
    const { stats, boxes } = extracted;
    result.losses.push(...stats.dropped);
    result.htmlDepth = stats.maxDepth;
    result.inventedSizes = stats.inventedSizes;
    result.inventedPadding = stats.inventedPadding;
    result.inventedNotes = stats.inventedNotes;

    const before = JSON.stringify(extracted.tree);
    const validated = validateAndNormalizeDesignTree(extracted.tree);
    if (!validated.ok) {
      result.result = "refused";
      result.reason = `validator: ${validated.reason}`;
      return result;
    }
    const tree = validated.tree;
    result.validatorChanged = JSON.stringify(tree) !== before;

    const check = await renderDocument({
      html: buildRenderDocument(tree),
      fontFamilies: collectDesignFontFamilies(tree),
      viewport: VIEWPORT,
      clipSelector: `[data-node-id="${tree.id}"]`,
    });
    result.checkMs = check.ms;
    result.result = "converted";

    // Boxes, each relative to its own root.
    const rootOriginal = boxes[tree.id]!;
    const rootCheck = check.nodes[tree.id]!.box;
    const richText = new Set(stats.richTextNodes ?? []);
    let ok = 0, counted = 0, nodes = 0, wrappers = 0;
    const misses: string[] = [];
    walkDesignTree(tree, (node) => {
      nodes++;
      if (isWrapper(node)) { wrappers++; return; }
      if (richText.has(node.id)) return;
      counted++;
      const original = boxes[node.id];
      const rendered = check.nodes[node.id]?.box;
      if (!original || !rendered) {
        misses.push(`${node.id}: missing ${original ? "in the check render" : "in the original"}`);
        return;
      }
      const deltas = [
        rendered.x - rootCheck.x - (original.x - rootOriginal.x),
        rendered.y - rootCheck.y - (original.y - rootOriginal.y),
        rendered.width - original.w,
        rendered.height - original.h,
      ];
      if (deltas.every((d) => Math.abs(d) <= BOX_TOLERANCE_PX)) ok++;
      else misses.push(`${node.id} (${node.name}) dx ${deltas[0]!.toFixed(1)} dy ${deltas[1]!.toFixed(1)} dw ${deltas[2]!.toFixed(1)} dh ${deltas[3]!.toFixed(1)}`);
    });
    result.boxAgreement = { ok, counted, misses };
    result.nodes = nodes;
    result.wrappers = wrappers;
    result.depth = treeDepth(tree);

    // Pixels.
    const [pa, pb] = await Promise.all([pixels(originalPng), pixels(check.png)]);
    result.sizes = `${pa.width}x${pa.height} vs ${pb.width}x${pb.height}`;
    result.strictShare = diffShare(pa, pb, STRICT_TOLERANCE);
    result.looseShare = diffShare(pa, pb, LOOSE_TOLERANCE);
    const lossBoxes = (stats.droppedBoxes ?? []).map((box, index) =>
      box ? { entry: stats.dropped[index]!, rect: { x: box.x - rootOriginal.x, y: box.y - rootOriginal.y, width: box.w, height: box.h } } : null,
    );
    result.regions = diffRegions(pa, pb).map((region) => {
      const explainedBy = lossBoxes.filter((loss) => loss && intersects(region, loss.rect)).map((loss) => loss!.entry);
      return { ...region, explainedBy, shift: explainedBy.length ? null : shiftOf(pa, pb, region) };
    });

    const dir = path.join(OUT, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "original.png"), originalPng);
    writeFileSync(path.join(dir, "check.png"), Buffer.from(check.png.split(",")[1]!, "base64"));
    writeFileSync(path.join(dir, "diff.png"), await diffPng(pa, pb));
    writeFileSync(path.join(dir, "tree.json"), JSON.stringify(tree, null, 2));
    return result;
  } catch (error) {
    result.result = "crashed";
    result.reason = error instanceof Error ? error.message : String(error);
    return result;
  } finally {
    result.totalMs = Date.now() - started;
    // Every request the page made, including any after the screenshot and the conversion.
    if (records) result.requests = [...records.values()];
    await page.close().catch(() => undefined);
  }
}

// ── Gates ──

/** Requests the lockdown may let through: data: URLs, fonts, font stylesheets, images. */
function isAllowedKind(record: RequestRecord): boolean {
  if (record.url.startsWith("data:") || record.url === "about:blank") return true;
  if (record.type === "font" || record.type === "image") return true;
  if (record.type === "stylesheet") {
    try {
      return ["fonts.googleapis.com", "api.fontshare.com"].includes(new URL(record.url).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

const lockdownHoles = (r: FixtureResult) =>
  r.requests.filter((req) => !isAllowedKind(req) && !(req.outcome === "failed" && (req.error ?? "").includes("ERR_BLOCKED_BY_CLIENT")));

const silentRegions = (r: FixtureResult) => (r.regions ?? []).filter((region) => region.explainedBy.length === 0 && !region.shift);

function gateFailures(r: FixtureResult): string[] {
  const fails: string[] = [];
  if (r.tier === "a" || r.tier === "b") {
    const g = r.tier === "a" ? GATE.a : GATE.b;
    if (r.result !== "converted") return [`${r.result}${r.reason ? `: ${r.reason}` : ""}`];
    const agreement = r.boxAgreement!.counted ? r.boxAgreement!.ok / r.boxAgreement!.counted : 1;
    if (agreement < g.boxAgreement) fails.push(`box agreement ${(agreement * 100).toFixed(1)}%`);
    if (r.strictShare! > g.strictShare) fails.push(`strict pixels ${(r.strictShare! * 100).toFixed(2)}%`);
    if (silentRegions(r).length > 0) fails.push(`${silentRegions(r).length} unexplained region(s)`);
    const share = r.wrappers! / r.nodes!;
    if (share > g.wrapperShare) fails.push(`wrapper share ${(share * 100).toFixed(1)}%`);
    if (r.tier === "a") {
      if (r.losses.length > 0) fails.push(`${r.losses.length} loss entr${r.losses.length === 1 ? "y" : "ies"}`);
      if (r.inventedSizes !== 0) fails.push(`invented sizes ${r.inventedSizes ?? "not counted"}`);
      if (r.inventedPadding !== 0) fails.push(`invented padding ${r.inventedPadding ?? "not counted"}`);
      if (r.depth! > r.htmlDepth!) fails.push(`depth ${r.depth} > HTML ${r.htmlDepth}`);
    }
  }
  if (r.tier === "c") {
    if (r.result === "crashed") fails.push(`crashed: ${r.reason}`);
    if (r.totalMs > GATE.c.maxMs) fails.push(`took ${r.totalMs} ms`);
    if (lockdownHoles(r).length) fails.push(`LOCKDOWN HOLE: ${lockdownHoles(r).map((h) => `${h.type} ${h.url} ${h.outcome} ${h.error ?? ""}`).join("; ")}`);
    for (const expected of TIER_C_EXPECTED[r.name] ?? []) {
      const found = r.losses.filter((loss) => expected.pattern.test(loss)).length;
      if (found < expected.count) fails.push(`no loss entry for ${expected.label} (${found} of ${expected.count})`);
    }
    if (r.result === "refused" && !r.reason) fails.push("refused without a reason");
  }
  return fails;
}

function speedFailures(r: FixtureResult): string[] {
  if ((r.tier !== "a" && r.tier !== "b") || r.result !== "converted") return [];
  const fails: string[] = [];
  if (r.convertMs! > GATE.speed.convertMs) fails.push(`${r.name}: convert ${r.convertMs} ms`);
  if (r.convertMs! + r.checkMs! > GATE.speed.totalMs) fails.push(`${r.name}: convert + check ${r.convertMs! + r.checkMs!} ms`);
  return fails;
}

// ── Report ──

const pct = (n: number | undefined, digits = 2) => (n == null ? "-" : `${(n * 100).toFixed(digits)}%`);

function printTable(results: FixtureResult[]) {
  const header = ["fixture", "result", "boxes", "px@16", "px@48", "losses", "regions", "silent", "wrappers", "depth tree/html", "inv size", "inv pad", "validator changed", "convert ms", "check ms", "gate"];
  const rows = results.map((r) => {
    const fails = gateFailures(r);
    const gate = r.tier === "t" ? "reported" : fails.length ? "FAIL" : "pass";
    return [
      r.name,
      r.result,
      r.boxAgreement ? `${r.boxAgreement.ok}/${r.boxAgreement.counted}` : "-",
      pct(r.strictShare),
      pct(r.looseShare),
      String(r.losses.length),
      r.regions ? String(r.regions.length) : "-",
      r.regions ? String(silentRegions(r).length) : "-",
      r.nodes ? `${r.wrappers}/${r.nodes} (${pct(r.wrappers! / r.nodes!, 0)})` : "-",
      r.depth ? `${r.depth}/${r.htmlDepth}` : "-",
      r.inventedSizes == null ? "-" : String(r.inventedSizes),
      r.inventedPadding == null ? "-" : String(r.inventedPadding),
      r.validatorChanged == null ? "-" : r.validatorChanged ? "yes" : "no",
      r.convertMs == null ? "-" : String(r.convertMs),
      r.checkMs == null ? "-" : String(r.checkMs),
      gate,
    ];
  });
  console.log(`| ${header.join(" | ")} |`);
  console.log(`|${header.map(() => "---").join("|")}|`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
}

async function main() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[spike] SKIP html import (no Chromium)");
    return;
  }
  const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const tailwind = !process.argv.includes("--no-tailwind");
  const extractSource = readFileSync(EXTRACT, "utf8");
  const files = readdirSync(FIXTURES)
    .filter((file) => file.endsWith(".html"))
    .filter((file) => only.length === 0 || only.some((prefix) => file.startsWith(prefix)))
    .sort((a, b) => "abct".indexOf(a[0]!) - "abct".indexOf(b[0]!) || a.localeCompare(b));

  const browser = await launchRenderBrowser();
  const version = await browser.version();
  const results: FixtureResult[] = [];
  try {
    for (const file of files) {
      let result: FixtureResult;
      try {
        result = await runFixture(browser, file, extractSource, tailwind);
      } catch (error) {
        result = { name: file.replace(/\.html$/, ""), tier: file[0] as FixtureResult["tier"], result: "crashed", reason: error instanceof Error ? error.message : String(error), losses: [], requests: [], totalMs: 0 };
      }
      results.push(result);
      console.log(`[spike] ${result.name}: ${result.result} in ${result.totalMs} ms`);
    }
  } finally {
    await browser.close().catch(() => undefined);
  }

  console.log(`\n[spike] browser ${version}, ${os.cpus()[0]?.model ?? "unknown CPU"} x${os.cpus().length}, ${os.platform()} ${os.release()}`);
  console.log(`[spike] screenshots: ${OUT}\n`);
  printTable(results);

  // Tier gates and the decision (plan 023, "The thresholds").
  const tier = (t: string) => results.filter((r) => r.tier === t);
  const passes = (r: FixtureResult) => gateFailures(r).length === 0;
  const tierA = tier("a"), tierB = tier("b"), tierC = tier("c");
  const aPass = tierA.length === 6 && tierA.every(passes);
  const bPassCount = tierB.filter(passes).length;
  const cPass = tierC.length === 7 && tierC.every(passes);
  const speed = results.flatMap(speedFailures);
  const holes = results.flatMap((r) => lockdownHoles(r).map((h) => `${r.name}: ${h.type} ${h.url} ${h.outcome} ${h.error ?? ""}`));
  console.log("");
  console.log(`[spike] Tier A: ${tierA.filter(passes).length} of ${tierA.length} pass -> ${aPass ? "PASS" : "FAIL"}`);
  console.log(`[spike] Tier B: ${bPassCount} of ${tierB.length} pass (GO needs 5 of 6)`);
  console.log(`[spike] Tier C: ${tierC.filter(passes).length} of ${tierC.length} pass -> ${cPass ? "PASS" : "FAIL"}`);
  console.log(`[spike] Speed: ${speed.length ? `FAIL (${speed.join("; ")})` : "PASS"}`);
  if (holes.length) console.log(`[spike] LOCKDOWN HOLE (report at once): ${holes.join(" | ")}`);
  const complete = only.length === 0;
  const decision = !complete
    ? "none (partial run)"
    : !aPass
      ? "KILL if the budget is spent (a Tier A fixture fails)"
      : cPass && speed.length === 0
        ? bPassCount >= 5
          ? "GO"
          : "GO, authoring subset only"
        : "NO DECISION";
  console.log(`[spike] Decision by the rule: ${decision}`);

  // Detail per fixture.
  for (const r of results) {
    console.log(`\n── ${r.name} (${r.result}${r.reason ? `: ${r.reason}` : ""})`);
    const fails = gateFailures(r);
    if (fails.length) console.log(`   gate: ${fails.join("; ")}`);
    if (r.tailwindMs != null) console.log(`   tailwind css built in ${r.tailwindMs} ms`);
    if (r.phases) console.log(`   convert phases: load ${r.phases.load} ms, fonts/images ${r.phases.wait} ms, screenshot ${r.phases.shot} ms, extract ${r.phases.extract} ms`);
    if (r.sizes) console.log(`   sizes: original ${r.sizes}`);
    console.log(`   losses (${r.losses.length}):`);
    for (const loss of r.losses) console.log(`     - ${loss}`);
    if (r.regions) {
      console.log(`   difference regions at tolerance ${MAP_TOLERANCE} (${r.regions.length}):`);
      for (const region of r.regions) {
        console.log(`     - ${region.x}, ${region.y}, ${region.width}, ${region.height} (${region.pixels} px, max delta ${region.maxDelta})${region.explainedBy.length ? ` <- ${region.explainedBy.join(" | ")}` : region.shift ? ` <- sub-pixel shift (${region.shift.dx}, ${region.shift.dy}) px, not a loss` : " UNEXPLAINED"}`);
      }
    }
    if (r.boxAgreement?.misses.length) {
      console.log(`   box misses (${r.boxAgreement.misses.length}):`);
      for (const miss of r.boxAgreement.misses) console.log(`     - ${miss}`);
    }
    if (r.inventedNotes?.length) {
      console.log(`   invented:`);
      for (const note of r.inventedNotes) console.log(`     - ${note}`);
    }
    if (r.tier === "c" || r.tier === "t") {
      const other = r.requests.filter((req) => !isAllowedKind(req));
      console.log(`   requests other than data:, fonts, font stylesheets and images (${other.length}):`);
      for (const req of other) console.log(`     - ${req.type} ${req.url} -> ${req.outcome}${req.error ? ` (${req.error})` : ""}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
