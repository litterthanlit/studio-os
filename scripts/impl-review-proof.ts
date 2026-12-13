/**
 * Proof gate 2.8 — implementation review against the approved artboard's pixels.
 *
 * Renders the approved artboard with lib/render and reviews three "implementations":
 * 1. The same design → pass, no drift, every approved control present.
 * 2. Same colors and layout but the approved "Book a visit" button missing → fail, missing control.
 * 3. A review whose expected hash predates an artboard edit → inconclusive.
 * 4. A confident judge preference for the approval → intent failure.
 * 9. Offline coverage, state, and digest checks for legacy and frozen reviews.
 * 5. An oversized screenshot (header only, or a tall image the review width would blow up) is
 *    rejected before it is decoded. Runs without Chromium.
 * The judge is mocked (its live behavior is covered by qa:preview judge).
 * Cases 1-4 skip cleanly without Chromium.
 *
 * Run: npm run proof:impl-review
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { MAX_MCP_REFERENCES } from "../lib/agent/agent-references";
import { extractReferenceUrls } from "../lib/agent/canvas-agent-ops";
import { sanitizeVisionReferenceUrl, sanitizeVisionReferenceUrls } from "../lib/agent/vision-reference-urls";
import { hasModelKeyFor } from "../lib/ai/model-router";
import { resolveTree } from "../lib/canvas/component-resolver";
import { walkDesignTree, type ComponentMaster, type DesignNode } from "../lib/canvas/design-node";
import type { DesignVariableStore } from "../lib/canvas/design-variables";
import { createEmptyCanvas, type ReferenceItem } from "../lib/canvas/unified-canvas-state";
import { designTreeHash, renderDesignTree } from "../lib/render/render";
import { API_LIMITS } from "../lib/security/api-guard";
import type { CaptureMetadata } from "../lib/verify/approval";
import { compareCapturedScreens, MAX_SCREENSHOT_PIXELS, reviewImplementation, screenshotSizeError } from "../lib/verify/impl-review";
import type { JudgeVerdict } from "../lib/verify/judge";

const pad = (all: number) => ({ top: all, right: all, bottom: all, left: all });
const approved: DesignNode = {
  id: "page",
  type: "frame",
  name: "Page",
  style: { display: "flex", flexDirection: "column", gap: 24, padding: pad(64), background: "#F4F1EA", width: 1200 },
  children: [
    { id: "title", type: "text", name: "Title", style: { fontSize: 56, foreground: "#1A1A1A", fontFamily: "Geist" }, content: { text: "Quiet buildings" } },
    { id: "lede", type: "text", name: "Lede", style: { fontSize: 18, foreground: "#4A4A4A", fontFamily: "Geist", maxWidth: 560 }, content: { text: "We design homes and studios for people who value quiet and craft." } },
    { id: "cta", type: "button", name: "CTA", style: { background: "#1A1A1A", foreground: "#FFFFFF", padding: { top: 14, right: 24, bottom: 14, left: 24 }, borderRadius: 4, fontFamily: "Geist", fontSize: 16 }, content: { text: "Book a visit" } },
    { id: "spacer", type: "frame", name: "Spacer", style: { height: 200 } },
  ],
};
/** The CTA's place stays, so only the control itself differs. */
const missingCta: DesignNode = {
  ...approved,
  children: approved.children!.map((child) => (child.id === "cta" ? { ...child, style: { ...child.style, background: "#F4F1EA", foreground: "#F4F1EA" } } : child)),
};

const tie = async (): Promise<JudgeVerdict> => ({ winner: "tie", confidence: 0.5, swapConsistent: true, scores: {} as JudgeVerdict["scores"], rationale: "Equivalent.", regionIssues: [], samples: 2, judgeModel: "openai/gpt-5" });

function chromiumAvailable(): boolean {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return true;
  try {
    const path = execFileSync(process.execPath, ["-p", "require('playwright').chromium.executablePath()"], { encoding: "utf8" }).trim();
    if (existsSync(path)) {
      process.env.PUPPETEER_EXECUTABLE_PATH = path;
      return true;
    }
  } catch {
    // no Playwright browser
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium"].some(existsSync);
}

/** A PNG whose IHDR claims `width`x`height` but whose IDAT holds a single row: tiny on the wire. */
function pngHeaderOnly(width: number, height: number): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(6, 9); // RGBA
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc(1 + width * 4))), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

async function oversizedScreenshots() {
  const neverRender = async () => {
    throw new Error("an oversized screenshot must be rejected before rendering");
  };
  const huge = pngHeaderOnly(20_000, 20_000);
  assert.match((await screenshotSizeError(huge, 1200))!, /too large: 20000x20000/);
  await assert.rejects(
    reviewImplementation({ approvedTree: approved, screenshot: huge, viewportWidth: 1200, generatorModel: "anthropic/claude-sonnet-4-6", render: neverRender, judge: null }),
    /Screenshot is too large/,
  );
  // 40x40000 is only 1.6M pixels decoded, but 1200x1.2M once scaled to the review width.
  const tall = await sharp({ create: { width: 40, height: 40_000, channels: 3, background: "#FFFFFF" } }).png().toBuffer();
  const tallUrl = `data:image/png;base64,${tall.toString("base64")}`;
  assert.match((await screenshotSizeError(tallUrl, 1200))!, /too large: 40x40000 \(1200x1200000/);
  assert.equal(await screenshotSizeError(tallUrl, 1), null, "the same image at a small width is within the cap");
  assert.match((await screenshotSizeError("data:image/png;base64,bm90IGFuIGltYWdl", 1200))!, /not a decodable/);
  console.log(`[proof] 5. screenshots over ${MAX_SCREENSHOT_PIXELS.toLocaleString("en-US")} pixels (20000x20000 header, 40x40000 scaled to 1200 wide) are rejected before decoding; garbage is rejected`);
}

async function componentRefAndVariableStoreRegression() {
  const master: ComponentMaster = {
    id: "master-cta-card",
    name: "CTA Card",
    category: "cards",
    source: "user",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    tree: {
      id: "card-root",
      type: "frame",
      name: "Card",
      style: { display: "flex", flexDirection: "column", padding: pad(16), background: "#FFFFFF" },
      children: [
        {
          id: "cta-btn",
          type: "button",
          name: "Action",
          style: {
            background: "#1A1A1A",
            foreground: "#FFFFFF",
            tokenBindings: { background: "var-brand" },
          },
          content: { text: "Default CTA" },
        },
      ],
    },
  };

  const treeWithInstance: DesignNode = {
    id: "page-with-comp",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 200, background: "#F4F1EA" },
    children: [
      {
        id: "inst-hero-cta",
        type: "frame",
        name: "Hero CTA Instance",
        style: {},
        componentRef: {
          masterId: "master-cta-card",
          masterVersion: 1,
          overrides: {
            "cta-btn": { content: { text: "Book a demo" } },
          },
        },
      },
    ],
  };

  const makeStore = (accentHex: string): DesignVariableStore => ({
    activeModeId: "mode-light",
    modes: [{ id: "mode-light", name: "Light" }],
    variables: [
      {
        id: "var-brand",
        name: "Brand Accent",
        cssVar: "--brand-accent",
        type: "color",
        scope: "color",
        values: { "mode-light": accentHex },
      },
    ],
  });

  const tinyPng = await sharp({
    create: { width: 200, height: 100, channels: 3, background: "#F4F1EA" },
  })
    .png()
    .toBuffer();
  const tinyPngUrl = `data:image/png;base64,${tinyPng.toString("base64")}`;

  let capturedTree: DesignNode | null = null;
  let capturedVars: DesignVariableStore | null | undefined;
  const mockRender = async (
    tree: DesignNode,
    _width: number,
    options?: { variableStore?: DesignVariableStore | null },
  ) => {
    capturedTree = tree;
    capturedVars = options?.variableStore;
    return {
      png: tinyPngUrl,
      nodes: {
        "inst-hero-cta::cta-btn": {
          id: "inst-hero-cta::cta-btn",
          type: "button" as const,
          box: { x: 10, y: 10, width: 120, height: 40 },
          overflowX: 0,
          overflowY: 0,
          color: "rgb(255, 255, 255)",
          backgroundColor: "rgb(17, 68, 170)",
          overImage: false,
          fontSize: 16,
          fontWeight: 600,
          textLength: 11,
        },
      },
    };
  };

  const first = await reviewImplementation({
    approvedTree: treeWithInstance,
    components: [master],
    variableStore: makeStore("#1144AA"),
    screenshot: tinyPngUrl,
    viewportWidth: 200,
    generatorModel: "anthropic/claude-sonnet-4-6",
    render: mockRender,
    judge: null,
  });

  assert.ok(capturedTree, "render received resolved tree");
  let sawUnresolvedRef = false;
  let resolvedButtonText: string | undefined;
  walkDesignTree(capturedTree!, (node) => {
    if (node.componentRef) sawUnresolvedRef = true;
    if (node.id === "inst-hero-cta::cta-btn") resolvedButtonText = node.content?.text;
  });
  assert.equal(sawUnresolvedRef, false, "all componentRef instances must be resolved before rendering");
  assert.equal(resolvedButtonText, "Book a demo", "instance overrides must apply when resolving componentRef");
  assert.equal(
    capturedVars?.variables[0]?.values["mode-light"],
    "#1144AA",
    "variableStore must be forwarded to renderDesignTree",
  );
  assert.deepEqual(
    first.controls.map((c) => [c.nodeId, c.label, c.present]),
    [["inst-hero-cta::cta-btn", "Book a demo", true]],
    "approvedControls must track controls inside resolved component instances",
  );

  for (const [top, expectedVisible] of [[90, 1], [110, 0]] as const) {
    const clipped = await reviewImplementation({
      approvedTree: treeWithInstance, components: [master], viewportWidth: 200, screenshotScope: "viewport",
      screenshot: tinyPngUrl, generatorModel: "offline", judge: null,
      render: async (tree, width) => {
        const rendered = await mockRender(tree, width);
        rendered.nodes["inst-hero-cta::cta-btn"].box.y = top;
        return rendered;
      },
    });
    assert.equal(clipped.verdict, "pass", "only visible control pixels count");
    assert.equal(clipped.controls.length, expectedVisible);
  }

  const second = await reviewImplementation({
    approvedTree: treeWithInstance,
    components: [master],
    variableStore: makeStore("#CC2233"),
    expectedArtboardHash: first.approvedHash,
    screenshot: tinyPngUrl,
    viewportWidth: 200,
    generatorModel: "anthropic/claude-sonnet-4-6",
    render: mockRender,
    judge: null,
  });
  assert.notEqual(second.approvedHash, first.approvedHash, "approvedHash changes when variableStore values change");
  assert.equal(second.stale, true, "variable store changes mark prior expectedArtboardHash as stale");

  // Pre-resolved trees with a missing component master must not be double-resolved.
  const missingMasterTree: DesignNode = {
    id: "missing-root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 200 },
    children: [
      {
        id: "inst-missing",
        type: "frame",
        name: "Card",
        style: {},
        componentRef: { masterId: "comp-deleted", masterVersion: 1, overrides: {} },
      },
    ],
  };
  const preResolvedMissing = resolveTree(missingMasterTree, []);
  const doubleResolvedMissing = resolveTree(preResolvedMissing, []);
  assert.equal(
    doubleResolvedMissing.children?.[0]?.name,
    "Card (missing component)",
    "resolveTree itself is idempotent on missing component masters",
  );
  capturedTree = null;
  const third = await reviewImplementation({
    approvedTree: preResolvedMissing,
    screenshot: tinyPngUrl,
    viewportWidth: 200,
    generatorModel: "anthropic/claude-sonnet-4-6",
    render: mockRender,
    judge: null,
  });
  const missingNodeName = (capturedTree as DesignNode | null)?.children?.[0]?.name;
  assert.equal(
    missingNodeName,
    "Card (missing component)",
    "pre-resolved missing component master must not be double-suffixed",
  );
  assert.equal(
    third.approvedHash,
    designTreeHash(preResolvedMissing),
    "pre-resolved missing component tree keeps identical approvedHash",
  );

  // Direct callers omitting `components` still resolve builtin componentRef masters.
  const builtinTree: DesignNode = {
    id: "builtin-root",
    type: "frame",
    name: "Page",
    style: { display: "flex", flexDirection: "column", width: 200 },
    children: [
      {
        id: "inst-builtin-cta",
        type: "frame",
        name: "CTA Banner",
        style: {},
        componentRef: { masterId: "builtin-cta", masterVersion: 1, overrides: {} },
      },
    ],
  };
  capturedTree = null;
  await reviewImplementation({
    approvedTree: builtinTree,
    screenshot: tinyPngUrl,
    viewportWidth: 200,
    generatorModel: "anthropic/claude-sonnet-4-6",
    render: mockRender,
    judge: null,
  });
  let sawUnresolvedBuiltin = false;
  walkDesignTree(capturedTree!, (node) => {
    if (node.componentRef) sawUnresolvedBuiltin = true;
  });
  assert.equal(
    sawUnresolvedBuiltin,
    false,
    "reviewImplementation resolves builtin componentRef masters even when components is omitted",
  );

  const reviewRouteSrc = readFileSync(
    path.join(process.cwd(), "app/api/agent/review-implementation/route.ts"),
    "utf8",
  );
  assert.match(reviewRouteSrc, /resolveTree\(/, "review-implementation route resolves componentRef instances");
  assert.doesNotMatch(
    reviewRouteSrc,
    /reviewImplementation\(\{[\s\S]*?\bcomponents:/,
    "review-implementation route must not pass components again after pre-resolving approvedTree",
  );
  assert.match(reviewRouteSrc, /variableStore:\s*canvasState\.variables/, "review-implementation route passes canvasState.variables");
  assert.match(
    reviewRouteSrc,
    /sanitizeVisionReferenceUrl\(screenshotDataUrl,\s*\{\s*allowHttps:\s*false/,
    "review-implementation validates screenshotDataUrl as a bounded raster data URL",
  );
  assert.match(
    reviewRouteSrc,
    /loadEffectiveAgentDesignState\(/,
    "review-implementation uses loadEffectiveAgentDesignState for legacy taste score parity",
  );
  console.log("[proof] 6. review-implementation resolves componentRef instances, tracks component controls, and forwards variableStore");
}

function modelKeyGateRegression() {
  const evaluatorSrc = readFileSync(
    path.join(process.cwd(), "lib/canvas/design-taste-evaluator.ts"),
    "utf8",
  );
  const benchmarkBlock = evaluatorSrc.slice(evaluatorSrc.indexOf("export async function scoreDesignBenchmarkFidelity"));
  assert.match(benchmarkBlock, /modelFor\("judge"\)/, "scoreDesignBenchmarkFidelity invokes modelFor('judge')");

  const reviewRouteSrc = readFileSync(
    path.join(process.cwd(), "app/api/agent/review-implementation/route.ts"),
    "utf8",
  );
  assert.match(reviewRouteSrc, /hasModelKeyFor\("judge"\)/, "review-implementation gates benchmark scoring on judge");
  assert.doesNotMatch(reviewRouteSrc, /hasModelKeyFor\("judgeRealtime"\)/, "review-implementation must not gate on judgeRealtime");

  const visualRouteSrc = readFileSync(
    path.join(process.cwd(), "app/api/agent/visual-review/route.ts"),
    "utf8",
  );
  assert.match(visualRouteSrc, /hasModelKeyFor\("judge"\)/, "visual-review gates benchmark scoring on judge");
  assert.doesNotMatch(visualRouteSrc, /hasModelKeyFor\("judgeRealtime"\)/, "visual-review must not gate on judgeRealtime");

  // Verify judge vs judgeRealtime key resolution diverges properly when routes point to different providers.
  const keys = [
    "MODEL_ROUTE_JUDGE",
    "MODEL_ROUTE_JUDGE_REALTIME",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENROUTER_API_KEY",
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.MODEL_ROUTE_JUDGE = "openai/gpt-5";
    process.env.MODEL_ROUTE_JUDGE_REALTIME = "anthropic/claude-haiku-5-5";
    process.env.OPENAI_API_KEY = "test-openai-key";
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    assert.equal(hasModelKeyFor("judge"), true);
    assert.equal(hasModelKeyFor("judgeRealtime"), false);

    delete process.env.OPENAI_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
    assert.equal(hasModelKeyFor("judge"), false);
    assert.equal(hasModelKeyFor("judgeRealtime"), true);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  console.log("[proof] 7. review-implementation and visual-review gate on judge (not judgeRealtime) matching scoreDesignBenchmarkFidelity");
}

async function referenceUrlSanitizationRegression() {
  const mockLookup = async (host: string): Promise<string[]> => {
    if (host === "cdn.example.com") return ["93.184.216.34"];
    if (host === "rebind.example.com") return ["10.0.0.42"];
    if (host === "loop.example.com") return ["127.0.0.1"];
    throw new Error(`ENOTFOUND ${host}`);
  };

  const smallPng = await sharp({
    create: { width: 4, height: 4, channels: 3, background: "#224466" },
  })
    .png()
    .toBuffer();
  const smallJpgDataUrl = `data:image/jpg;base64,${smallPng.toString("base64")}`;
  const oversizedDataUrl = `data:image/png;base64,${"A".repeat(2_200_000)}`;

  const mixedInputs = [
    "http://cdn.example.com/insecure.png",
    "https://127.0.0.1/loopback.png",
    "https://169.254.169.254/latest/meta-data/",
    "https://localhost/secret.png",
    "https://api.internal/private.png",
    "https://[::1]/ipv6-loopback.png",
    "https://rebind.example.com/private-dns.png",
    "https://loop.example.com/loop-dns.png",
    "https://user:pass@cdn.example.com/creds.png",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    "data:text/html;base64,PGgxPmhpPC9oMT4=",
    "data:image/png;base64,====",
    "data:image/png;base64,AB=C",
    "data:image/png;base64,AA=",
    oversizedDataUrl,
    smallJpgDataUrl,
    ...Array.from({ length: 12 }, (_, i) => `https://cdn.example.com/ref-${i + 1}.png`),
    "https://cdn.example.com/ref-1.png", // duplicate
  ];

  const visualResult = await sanitizeVisionReferenceUrls(mixedInputs, {
    maxCount: API_LIMITS.maxReferenceUrls,
    lookup: mockLookup,
  });
  assert.equal(visualResult.urls.length, API_LIMITS.maxReferenceUrls, "caps visual-review references at API_LIMITS.maxReferenceUrls (8)");
  assert.equal(visualResult.urls[0], `data:image/jpeg;base64,${smallPng.toString("base64")}`, "normalizes image/jpg data URL");
  assert.ok(
    visualResult.urls.slice(1).every((u) => u.startsWith("https://cdn.example.com/ref-")),
    "only verified public HTTPS URLs survive",
  );
  assert.ok(visualResult.rejectedCount >= 14, `expected at least 14 unsafe/invalid URLs rejected, got ${visualResult.rejectedCount}`);
  assert.ok(visualResult.cappedCount > 0, "reports capped excess URLs");

  const implResult = await sanitizeVisionReferenceUrls(mixedInputs, {
    maxCount: MAX_MCP_REFERENCES,
    lookup: mockLookup,
  });
  assert.equal(implResult.urls.length, MAX_MCP_REFERENCES, "caps review-implementation references at MAX_MCP_REFERENCES (4)");

  // Total byte cap prevents sending multiple large data URLs past budget.
  const mediumBase64 = Buffer.alloc(600_000, 1).toString("base64");
  const byteCapped = await sanitizeVisionReferenceUrls(
    [
      `data:image/png;base64,${mediumBase64}`,
      `data:image/jpeg;base64,${mediumBase64}`,
      `data:image/webp;base64,${mediumBase64}`,
    ],
    { maxTotalBytes: 1_000_000, lookup: mockLookup },
  );
  assert.equal(byteCapped.urls.length, 1, "enforces maxTotalBytes across multiple data URLs");

  assert.equal(
    (await sanitizeVisionReferenceUrl("data:image/png;base64,====", { lookup: mockLookup })).ok,
    false,
    "rejects padding-only base64 data URL (====)",
  );
  assert.equal(
    (await sanitizeVisionReferenceUrl("data:image/png;base64,AB=C", { lookup: mockLookup })).ok,
    false,
    "rejects mid-string = padding in base64 data URL",
  );
  assert.equal(
    (await sanitizeVisionReferenceUrl("data:image/png;base64,AA=", { lookup: mockLookup })).ok,
    false,
    "rejects unaligned base64 padding",
  );
  const unpadded2 = await sanitizeVisionReferenceUrl("data:image/png;base64,AA", {
    lookup: mockLookup,
  });
  assert.deepEqual(
    unpadded2,
    { ok: true, url: "data:image/png;base64,AA==", bytes: 1 },
    "canonicalizes 2-mod-4 unpadded base64 to 4-char padded RFC 4648 form",
  );
  const unpadded3 = await sanitizeVisionReferenceUrl("data:image/png;base64,AAA", {
    lookup: mockLookup,
  });
  assert.deepEqual(
    unpadded3,
    { ok: true, url: "data:image/png;base64,AAA=", bytes: 2 },
    "canonicalizes 3-mod-4 unpadded base64 to 4-char padded RFC 4648 form",
  );
  assert.equal(
    (
      await sanitizeVisionReferenceUrl("https://cdn.example.com/ref.png", {
        allowHttps: false,
        lookup: mockLookup,
      })
    ).ok,
    false,
    "allowHttps: false rejects https URLs (enforcing raster data URLs for review-implementation)",
  );
  assert.equal(
    (
      await sanitizeVisionReferenceUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", {
        allowHttps: false,
        lookup: mockLookup,
      })
    ).ok,
    false,
    "allowHttps: false still rejects SVG data URLs",
  );
  const spoofedSvgAsPng = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>').toString("base64")}`;
  assert.ok(
    (await screenshotSizeError(spoofedSvgAsPng, 1200)) !== null,
    "screenshotSizeError rejects SVG bytes even when disguised with a data:image/png MIME prefix",
  );

  // extractReferenceUrls skips muted + ignore-role references and orders primary first.
  const mkRef = (id: string, overrides: Partial<ReferenceItem>): ReferenceItem => ({
    id,
    kind: "reference",
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    zIndex: 0,
    locked: false,
    imageUrl: `https://cdn.example.com/${id}.png`,
    weight: "default",
    ...overrides,
  });
  const canvas = createEmptyCanvas();
  canvas.items = [
    mkRef("def", { weight: "default" }),
    mkRef("muted", { weight: "muted" }),
    mkRef("ignored", { weight: "primary", roles: ["ignore"] }),
    mkRef("pri", { weight: "primary" }),
  ];
  assert.deepEqual(extractReferenceUrls(canvas), [
    "https://cdn.example.com/pri.png",
    "https://cdn.example.com/def.png",
  ]);

  const visualRouteSrc = readFileSync(
    path.join(process.cwd(), "app/api/agent/visual-review/route.ts"),
    "utf8",
  );
  const reviewRouteSrc = readFileSync(
    path.join(process.cwd(), "app/api/agent/review-implementation/route.ts"),
    "utf8",
  );
  assert.match(visualRouteSrc, /sanitizeVisionReferenceUrls\(/, "visual-review sanitizes and caps referenceUrls");
  assert.match(reviewRouteSrc, /sanitizeVisionReferenceUrls\(/, "review-implementation sanitizes and caps referenceUrls");
  console.log("[proof] 8. visual-review and review-implementation reject SSRF/unsafe referenceUrls and enforce count + byte caps");
}

async function reviewCoverage() {
  const width = 960;
  const height = 900;
  const page = await sharp({ create: { width, height: 2 * height, channels: 3, background: "#ddeeff" } })
    .png().toBuffer();
  const top = await sharp(page).extract({ top: 0, left: 0, width, height }).png().toBuffer();
  const uri = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;
  function review(target: Buffer, implementation: Buffer, screenshotScope?: "viewport" | "full-page", expectedArtboardHash?: string) {
    return reviewImplementation({
      approvedTree: approved, screenshot: uri(implementation), viewportWidth: width,
      screenshotScope, expectedArtboardHash, generatorModel: "offline", judge: null,
      render: async () => ({ png: uri(target), nodes: {} }),
    });
  }

  const matched = await review(top, top, "viewport");
  assert.equal(matched.verdict, "pass");
  assert.equal(matched.diffShare, 0);
  const stale = await review(top, top, "viewport", "previous");
  assert.equal(stale.verdict, "inconclusive");
  assert.equal(stale.stale, true);
  assert.equal(stale.diffShare, null);
  for (const [a, b] of [[page, top], [top, page]]) {
    for (const scope of [undefined, "viewport"] as const) {
      const partial = await review(a, b, scope);
      assert.equal(partial.verdict, "inconclusive");
      assert.equal(partial.diffShare, null, "unknown coverage must not be reported as visual drift");
      assert.match(partial.reason, /recapture/i);
    }
    const full = await review(a, b, "full-page");
    assert.equal(full.verdict, "fail");
    assert.equal(full.diffShare, 0.5, "extra and missing full-page pixels count equally");
  }
  // One changed pixel beyond 30% must fail even though a rounded display reads 30%.
  const raw = await sharp(top).raw().toBuffer();
  raw.fill(0, 0, (width * height * 0.3 + 1) * 3);
  const overLimit = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
  const boundary = await review(top, overLimit, "viewport");
  assert.equal(boundary.verdict, "fail");
  assert.ok(boundary.diffShare > 0.3);

  const smaller = await sharp(top).resize(width / 2).png().toBuffer();
  assert.equal((await review(top, smaller, "full-page")).verdict, "inconclusive");

  const digest = (png: Buffer) => createHash("sha256").update(png).digest("hex");
  const targetMetadata: CaptureMetadata = {
    version: 1, scope: "viewport", stateKey: randomUUID(), width, height, dpr: 1, scrollX: 0, scrollY: 0,
    pixelWidth: width, pixelHeight: height, sha256: digest(top),
  };
  function frozen(implementation: Buffer, fields: Partial<CaptureMetadata> = {}) {
    return compareCapturedScreens({
      target: top, targetMetadata, implementation,
      implementationMetadata: { ...targetMetadata, sha256: digest(implementation), ...fields },
    });
  }
  const identical = await frozen(await sharp(top).png({ compressionLevel: 9 }).toBuffer());
  assert.equal(identical.verdict, "pass");
  assert.equal(identical.diffShare, 0, "compare decoded pixels across PNG encodings");

  // A browser displays the EXIF transform even though the stored pixel rows are unchanged.
  const halves = await sharp({
    create: { width, height: height / 2, channels: 3, background: "white" },
  }).extend({ bottom: height / 2, background: "black" }).png().toBuffer();
  const upsideDown = await sharp(halves).withMetadata({ orientation: 3 }).png().toBuffer();
  const quarterTurn = await sharp(halves).withMetadata({ orientation: 6 }).png().toBuffer();
  const rotatedPixels = await sharp(halves).rotate(180).png().toBuffer();
  function comparePair(target: Buffer, implementation: Buffer) {
    return compareCapturedScreens({
      target, implementation,
      targetMetadata: { ...targetMetadata, sha256: digest(target) },
      implementationMetadata: { ...targetMetadata, sha256: digest(implementation) },
    });
  }
  const flipped = await comparePair(halves, upsideDown);
  assert.equal(flipped.verdict, "fail", "orientation reverses the visible halves");
  assert.equal(flipped.diffShare, 1);
  assert.equal((await comparePair(upsideDown, rotatedPixels)).verdict, "pass", "same displayed pixels");
  const swapped = await comparePair(quarterTurn, quarterTurn);
  assert.equal(swapped.verdict, "inconclusive", "both displayed dimensions disagree with the manifest");
  assert.equal(swapped.diffShare, null);
  assert.equal((await review(halves, upsideDown, "viewport")).verdict, "fail");
  assert.equal((await review(halves, quarterTurn, "viewport")).verdict, "inconclusive");
  console.log("[proof] EXIF rotation, equivalent display pixels and rotated viewport bounds");

  for (const mismatch of [
    { stateKey: randomUUID() }, { scope: "full-page" as CaptureMetadata["scope"] },
    { width: width - 1 }, { height: height + 1 }, { dpr: 2 }, { scrollX: 10 }, { scrollY: height },
    { pixelWidth: 480 }, { pixelHeight: 450 }, { sha256: "0".repeat(64) },
  ]) {
    const result = await frozen(top, mismatch);
    assert.equal(result.verdict, "inconclusive");
    assert.equal(result.diffShare, null);
    assert.match(result.reason, /recapture/i);
  }
  assert.equal((await frozen(page)).verdict, "inconclusive", "declared dimensions must match the PNG");
  assert.equal((await frozen(Buffer.from("invalid"))).verdict, "inconclusive");
  const small = await sharp(top).composite([{
    input: { create: { width: 120, height: 40, channels: 3, background: "#111111" } },
    top: 32, left: 32,
  }]).png().toBuffer();
  const changedControl = await frozen(small);
  assert.equal(changedControl.verdict, "inconclusive", "a missing button could affect only a small fraction of a viewport");
  assert.equal(changedControl.diffShare, 120 * 40 / (width * height));
  const large = await frozen(await sharp(top).negate().png().toBuffer());
  assert.equal(large.verdict, "fail");
  assert.equal(large.diffShare, 1);
  console.log("[proof] 9. stale approvals, symmetric full-page drift, capture integrity and ambiguous coverage");
}

async function main() {
  await oversizedScreenshots();
  await reviewCoverage();
  await componentRefAndVariableStoreRegression();
  modelKeyGateRegression();
  await referenceUrlSanitizationRegression();
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[proof] SKIP impl review (no Chromium)");
    return;
  }
  const base = { approvedTree: approved, viewportWidth: 1200, generatorModel: "anthropic/claude-sonnet-4-6", judge: tie };

  const screenshot = (await renderDesignTree(approved, { width: 1200, height: 900 })).png;
  const faithful = await reviewImplementation({ ...base, screenshot });
  assert.equal(faithful.verdict, "pass");
  assert.equal(faithful.diffShare, 0);
  assert.deepEqual(faithful.controls.map((c) => [c.label, c.present]), [["Book a visit", true]]);
  assert.equal(faithful.stale, false);
  console.log(`[proof] 1. faithful implementation: pass, ${faithful.diffShare * 100}% drift, controls present`);

  const missing = await reviewImplementation({ ...base, screenshot: (await renderDesignTree(missingCta, { width: 1200, height: 900 })).png });
  assert.equal(missing.verdict, "fail");
  assert.ok(missing.diffShare < 0.05, `right colors and layout overall (${missing.diffShare} drift)`);
  assert.deepEqual(missing.issues.map((issue) => [issue.kind, issue.nodeId]), [["missing-control", "cta"]]);
  console.log(`[proof] 2. missing approved control: fail (“${missing.issues[0]!.message}”), only ${(missing.diffShare * 100).toFixed(1)}% overall drift`);

  const prior: DesignNode = { ...approved, children: approved.children!.map((child) => (child.id === "title" ? { ...child, content: { text: "Quiet houses" } } : child)) };
  const stale = await reviewImplementation({ ...base, expectedArtboardHash: designTreeHash(prior), screenshot });
  assert.equal(stale.stale, true);
  assert.equal(stale.verdict, "inconclusive", "matching current pixels cannot verify a stale approval");
  assert.equal(stale.issues[0]!.kind, "stale");
  assert.equal(stale.approvedHash, designTreeHash(approved));
  console.log("[proof] 3. stale review: inconclusive with the current artboard hash");

  const intent = await reviewImplementation({
    ...base,
    screenshot,
    judge: async () => ({ ...(await tie()), winner: "approved", confidence: 0.9, rationale: "The implementation flattens the hierarchy." }),
  });
  assert.equal(intent.verdict, "fail");
  assert.equal(intent.issues.at(-1)!.kind, "intent");
  console.log("[proof] 4. a confident judge preference for the approved design fails on intent");

  console.log("impl-review proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
