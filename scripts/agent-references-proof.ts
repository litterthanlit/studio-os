/**
 * Proof gate — MCP visual reference inspection (`get_references` + `POST /api/agent/references`).
 *
 * Covers:
 *  1. `selectReferencesForAgent`: primary-first ordering, muted & ignore-role exclusion, cap at 4, explicit ids
 *  2. `prepareAgentReferences`: real `sharp` resize to JPEG, X-ray region cropping (capped at 4), fail-open on bad image
 *  3. SSRF safety via real `fetchPublicImage` (refuses loopback URLs while decoding valid data URLs)
 *  4. `buildCanvasSummary` + `buildAgentDesignBrief` include `annotation`, `roles`, `regionCount`
 *  5. MCP `get_references` tool returns interleaved text labels + native MCP `image/jpeg` blocks
 *  6. Security/rate-limit wiring check on `app/api/agent/references/route.ts`
 *
 * Run: npm run proof:agent-references
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import {
  formatReferenceLabel,
  judgeReferencesFromPrepared,
  prepareAgentReferences,
  selectReferencesForAgent,
} from "../lib/agent/agent-references";
import { buildCanvasSummary } from "../lib/agent/canvas-agent-ops";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import { createEmptyCanvas, type ReferenceItem } from "../lib/canvas/unified-canvas-state";
import { applyCanvasDocumentWrite } from "../lib/canvas/canvas-document";
import { normalizeRemoteCanvasState } from "../lib/canvas/canvas-convex-sync";
import { buildCaptureReferences } from "../lib/repo/setup-steps";

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const ROOT = process.cwd();

async function makePngDataUrl(width: number, height: number, color: { r: number; g: number; b: number }): Promise<string> {
  const buf = await sharp({
    create: { width, height, channels: 3, background: color },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${buf.toString("base64")}`;
}

function makeRef(id: string, overrides: Partial<ReferenceItem> = {}): ReferenceItem {
  return {
    id,
    kind: "reference",
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    zIndex: 0,
    locked: false,
    imageUrl: "data:image/png;base64,placeholder",
    title: `Ref ${id}`,
    weight: "default",
    ...overrides,
  };
}

function testSelectionOrdering() {
  const refs: ReferenceItem[] = [
    makeRef("r-def-1", { weight: "default" }),
    makeRef("r-muted", { weight: "muted" }),
    makeRef("r-ignore", { weight: "default", roles: ["ignore"] }),
    makeRef("r-pri-1", { weight: "primary" }),
    makeRef("r-def-2", { weight: "default" }),
    makeRef("r-pri-2", { weight: "primary" }),
    makeRef("r-def-3", { weight: "default" }),
    makeRef("r-def-4", { weight: "default" }),
  ];

  // Default selection: excludes muted and ignore-role, primaries first, capped at 4
  const def = selectReferencesForAgent(refs);
  assert.equal(def.totalReferences, 8);
  assert.deepEqual(
    def.selected.map((r) => r.id),
    ["r-pri-1", "r-pri-2", "r-def-1", "r-def-2"],
  );
  assert.deepEqual(def.missingIds, []);

  // Explicit referenceIds preserve order, allow requesting muted ref, and report missing ids
  const explicit = selectReferencesForAgent(refs, {
    referenceIds: ["r-def-3", "r-muted", "does-not-exist", "r-def-3"],
  });
  assert.deepEqual(
    explicit.selected.map((r) => r.id),
    ["r-def-3", "r-muted"],
  );
  assert.deepEqual(explicit.missingIds, ["does-not-exist"]);

  // includeMuted includes muted/ignore references when under cap
  const withMuted = selectReferencesForAgent([refs[1]!, refs[2]!, refs[3]!], { includeMuted: true });
  assert.deepEqual(
    withMuted.selected.map((r) => r.id),
    ["r-pri-1", "r-ignore", "r-muted"],
  );

  // Label formatting includes weight, title, active roles, and annotation
  const label = formatReferenceLabel(
    1,
    makeRef("r-pri-1", {
      title: "Linear Hero",
      roles: ["layout", "typography"],
      annotation: "Tight editorial header",
    }),
    "primary",
  );
  assert.ok(label.includes("Reference 1 · r-pri-1 · primary"));
  assert.ok(label.includes("Linear Hero"));
  assert.ok(label.includes("roles: layout, typography"));
  assert.ok(label.includes('note: "Tight editorial header"'));

  console.log("  ✓ selectReferencesForAgent ordering, ignore/muted filtering, cap, and labels");
}

async function testPrepareAndRegionsAndSsrf() {
  const wideImg = await makePngDataUrl(1800, 900, { r: 22, g: 24, b: 36 });
  const tallImg = await makePngDataUrl(600, 800, { r: 240, g: 238, b: 232 });

  const items: ReferenceItem[] = [
    makeRef("ref-primary", {
      weight: "primary",
      title: "Dark Editorial",
      imageUrl: wideImg,
      roles: ["layout", "typography"],
      annotation: "Copy the dense 3-col grid",
      regions: [
        { bbox: [0.1, 0.1, 0.5, 0.4], role: "typography" },
        { bbox: [0.5, 0.5, 0.4, 0.4], role: "components" },
        { bbox: [0.0, 0.0, 0.2, 0.2], role: "ignore" },
      ],
    }),
    makeRef("ref-ssrf", {
      weight: "default",
      imageUrl: "http://127.0.0.1:9999/secret.png",
    }),
    makeRef("ref-secondary", {
      weight: "default",
      title: "Warm Surface",
      imageUrl: tallImg,
      regions: [
        { bbox: [0.0, 0.0, 0.5, 0.5], role: "color" },
        { bbox: [0.2, 0.2, 0.5, 0.5], role: "mood" },
        { bbox: [0.3, 0.3, 0.5, 0.5], role: "imagery" },
      ],
    }),
  ];

  // Uses real fetchPublicImage: data URLs succeed, 127.0.0.1 is refused and recorded in skipped
  const prepared = await prepareAgentReferences({
    items,
    maxWidth: 800,
    includeRegions: true,
  });

  assert.equal(prepared.totalReferences, 3);
  assert.equal(prepared.returnedCount, 2);
  assert.equal(prepared.skipped.length, 1);
  assert.equal(prepared.skipped[0]!.id, "ref-ssrf");

  const first = prepared.references[0]!;
  assert.equal(first.id, "ref-primary");
  assert.equal(first.width, 800);
  assert.equal(first.height, 400);
  assert.equal(first.mimeType, "image/jpeg");
  const firstBytes = Buffer.from(first.imageBase64, "base64");
  assert.equal(firstBytes.subarray(0, 3).equals(JPEG_MAGIC), true, "resized reference is valid JPEG");

  // Ignore-role region is skipped; total region crops across all refs capped at 4 (2 + 2)
  assert.equal(first.regionCrops.length, 2);
  assert.equal(first.regionCrops[0]!.role, "typography");
  const cropBytes = Buffer.from(first.regionCrops[0]!.imageBase64, "base64");
  assert.equal(cropBytes.subarray(0, 3).equals(JPEG_MAGIC), true, "region crop is valid JPEG");
  assert.equal(prepared.references[1]!.regionCrops.length, 2, "global region crop budget caps at 4");

  // judgeReferencesFromPrepared produces clean data URLs
  const judgeRefs = judgeReferencesFromPrepared(prepared);
  assert.equal(judgeRefs.length, 2);
  assert.ok(judgeRefs[0]!.url.startsWith("data:image/jpeg;base64,"));
  assert.ok(judgeRefs[0]!.label.includes("ref-primary"));

  console.log("  ✓ prepareAgentReferences resize, region crop budget, fail-open, and SSRF refusal");
}

async function testConcurrentPrepareAndOrderPreservation() {
  const imgBufA = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const imgBufC = await sharp({ create: { width: 500, height: 300, channels: 3, background: { r: 40, g: 50, b: 60 } } }).png().toBuffer();
  const imgBufD = await sharp({ create: { width: 600, height: 300, channels: 3, background: { r: 70, g: 80, b: 90 } } }).png().toBuffer();

  const items: ReferenceItem[] = [
    makeRef("ref-slow-primary", {
      weight: "primary",
      imageUrl: "https://refs.example/slow.png",
      regions: [
        { bbox: [0.0, 0.0, 0.5, 0.5], role: "layout" },
        { bbox: [0.5, 0.5, 0.5, 0.5], role: "typography" },
      ],
    }),
    makeRef("ref-fails-fast", {
      weight: "default",
      imageUrl: "https://refs.example/bad.png",
    }),
    makeRef("ref-med", {
      weight: "default",
      imageUrl: "https://refs.example/med.png",
      regions: [
        { bbox: [0.0, 0.0, 0.5, 0.5], role: "color" },
        { bbox: [0.2, 0.2, 0.5, 0.5], role: "mood" },
      ],
    }),
    makeRef("ref-fast", {
      weight: "default",
      imageUrl: "https://refs.example/fast.png",
      regions: [{ bbox: [0.1, 0.1, 0.4, 0.4], role: "components" }],
    }),
  ];

  const delays: Record<string, number> = {
    "https://refs.example/slow.png": 120,
    "https://refs.example/bad.png": 20,
    "https://refs.example/med.png": 50,
    "https://refs.example/fast.png": 10,
  };
  const payloads: Record<string, Buffer> = {
    "https://refs.example/slow.png": imgBufA,
    "https://refs.example/med.png": imgBufC,
    "https://refs.example/fast.png": imgBufD,
  };

  let inFlight = 0;
  let maxConcurrent = 0;

  const prepared = await prepareAgentReferences({
    items,
    includeRegions: true,
    fetchImage: async (url) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, delays[url] ?? 10));
        if (url.endsWith("/bad.png")) {
          throw new Error("Simulated upstream 502");
        }
        return { body: payloads[url]!, contentType: "image/png" };
      } finally {
        inFlight -= 1;
      }
    },
  });

  assert.equal(maxConcurrent, 4, `all 4 references fetch concurrently (observed maxConcurrent=${maxConcurrent})`);
  assert.equal(prepared.returnedCount, 3);
  assert.deepEqual(
    prepared.references.map((r) => [r.index, r.id]),
    [
      [1, "ref-slow-primary"],
      [2, "ref-med"],
      [3, "ref-fast"],
    ],
    "prepared references preserve priority order and contiguous 1-based indices despite out-of-order completion",
  );
  assert.ok(prepared.references[0]!.label.startsWith("Reference 1 · ref-slow-primary"));
  assert.ok(prepared.references[1]!.label.startsWith("Reference 2 · ref-med"));
  assert.ok(prepared.references[2]!.label.startsWith("Reference 3 · ref-fast"));
  assert.deepEqual(prepared.skipped, [{ id: "ref-fails-fast", reason: "Simulated upstream 502" }]);

  // Global 4-crop budget still prioritizes ref-slow-primary (2) + ref-med (2), leaving 0 for ref-fast.
  assert.equal(prepared.references[0]!.regionCrops.length, 2);
  assert.equal(prepared.references[1]!.regionCrops.length, 2);
  assert.equal(prepared.references[2]!.regionCrops.length, 0);

  console.log("  ✓ prepareAgentReferences fetches/encodes concurrently while preserving order, isolation, and region budget");
}

function testBriefAndSummaryMetadata() {
  const canvas = createEmptyCanvas();
  canvas.items.push(
    makeRef("r-meta", {
      weight: "primary",
      title: "Swiss Grid",
      annotation: "Strict 12-col rhythm",
      roles: ["layout", "color"],
      regions: [{ bbox: [0.1, 0.1, 0.3, 0.3], role: "layout" }],
    }),
  );

  const summary = buildCanvasSummary(canvas);
  assert.equal(summary.references.length, 1);
  assert.equal(summary.references[0]!.annotation, "Strict 12-col rhythm");
  assert.deepEqual(summary.references[0]!.roles, ["layout", "color"]);
  assert.equal(summary.references[0]!.regionCount, 1);

  const brief = buildAgentDesignBrief({
    designTokens: defaultDesignTokens(),
    references: summary.references,
  });
  assert.equal(brief.references[0]!.annotation, "Strict 12-col rhythm");
  assert.deepEqual(brief.references[0]!.roles, ["layout", "color"]);
  assert.equal(brief.references[0]!.regionCount, 1);

  console.log("  ✓ buildCanvasSummary & buildAgentDesignBrief expose annotation, roles, and regionCount");
}

async function testGetReferencesMcpToolShape() {
  type ToolHandler = (
    args: Record<string, unknown>,
    extra: Record<string, unknown>,
  ) => Promise<{ content: Array<Record<string, unknown>>; isError?: boolean }>;

  const handlers = new Map<string, ToolHandler>();
  const fakeServer = {
    registerTool(name: string, _config: unknown, handler: ToolHandler) {
      handlers.set(name, handler);
    },
  } as unknown as McpServer;

  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.test",
    headers: { Authorization: "Bearer test-token" },
    defaultProjectId: "proj-1",
  }));

  const handler = handlers.get("get_references");
  assert.ok(handler, "get_references MCP tool registered");

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          projectId: "proj-1",
          revision: 7,
          totalReferences: 1,
          returnedCount: 1,
          skipped: [],
          canvasUrl: "https://studio-os.test/canvas?project=proj-1",
          references: [
            {
              index: 1,
              id: "ref-1",
              title: "Hero Ref",
              weight: "primary",
              roles: ["layout"],
              annotation: "Tight nav",
              width: 800,
              height: 500,
              mimeType: "image/jpeg",
              imageBase64: "AAAA",
              label: 'Reference 1 · ref-1 · primary · Hero Ref · roles: layout · note: "Tight nav"',
              regionCount: 1,
              regionCrops: [
                {
                  regionIndex: 1,
                  role: "layout",
                  bbox: [0, 0, 0.5, 0.5],
                  width: 400,
                  height: 250,
                  mimeType: "image/jpeg",
                  imageBase64: "BBBB",
                  label: "Reference 1 · region 1 · role: layout",
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const result = await handler({ includeRegions: true }, {});
    assert.equal(result.isError, undefined);
    // Block 0: JSON metadata; Block 1+2: ref label + image; Block 3+4: region label + image
    assert.equal(result.content.length, 5);
    assert.equal(result.content[0]!.type, "text");
    const parsedMeta = JSON.parse(String(result.content[0]!.text));
    assert.equal(parsedMeta.references[0].imageBase64, undefined, "metadata text strips raw base64");
    assert.equal(parsedMeta.references[0].regions[0].imageBase64, undefined, "region metadata strips raw base64");

    assert.equal(result.content[1]!.type, "text");
    assert.ok(String(result.content[1]!.text).includes("Reference 1 · ref-1"));
    assert.equal(result.content[2]!.type, "image");
    assert.equal(result.content[2]!.mimeType, "image/jpeg");
    assert.equal(result.content[2]!.data, "AAAA");

    assert.equal(result.content[3]!.type, "text");
    assert.ok(String(result.content[3]!.text).includes("region 1"));
    assert.equal(result.content[4]!.type, "image");
    assert.equal(result.content[4]!.data, "BBBB");
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("  ✓ get_references MCP tool returns interleaved labels and native image blocks");
}

function testRouteSecurityWiring() {
  const src = readFileSync(path.join(ROOT, "app/api/agent/references/route.ts"), "utf8");
  const authAt = src.search(/authorizeAgentRequest\(req\)/);
  const guardAt = src.search(/readGuardedJson[<(]/);
  assert.ok(authAt >= 0 && guardAt > authAt, "authenticates before rate-limit guard");
  assert.match(src, /subjectKey:\s*agentRateLimitSubject\(/, "rate-limits by user subject");
  assert.match(src, /authorizeAgentProjectAccess\(/, "enforces project access");
  assert.match(src, /prepareAgentReferences\(/, "uses shared prepareAgentReferences helper");
  console.log("  ✓ /api/agent/references security & rate-limit wiring verified");
}

async function testAgentReferenceKinds() {
  const imageUrl = await makePngDataUrl(40, 30, { r: 10, g: 20, b: 30 });
  const add = { type: "add_reference", imageUrl } as const;
  const written = applyCanvasDocumentWrite(createEmptyCanvas(), [
    { ...add, title: "Current dashboard", referenceKind: "current-screen" },
    { ...add, title: "Explicit inspiration", referenceKind: "inspiration" },
    { ...add, title: "Default" },
  ]);
  assert.deepEqual(written.errors, []);
  const reloaded = normalizeRemoteCanvasState(JSON.parse(JSON.stringify(written.state)));
  const summary = buildCanvasSummary(reloaded);
  assert.deepEqual(summary.references.map(ref => ref.referenceKind), ["current-screen", "inspiration", "inspiration"]);
  const prepared = await prepareAgentReferences({ items: reloaded.items });
  assert.deepEqual(prepared.references.map(ref => ref.referenceKind), ["inspiration", "inspiration", "current-screen"]);
  assert.match(prepared.references[2]!.label, /current screen/);

  for (const referenceKind of ["unknown", null, 0]) {
    // write_canvas accepts raw records, so exercise the runtime guard too.
    const rejected = applyCanvasDocumentWrite(reloaded, [JSON.parse(JSON.stringify({ ...add, referenceKind }))]);
    assert.match(rejected.errors[0]!, /referenceKind/);
    assert.deepEqual(rejected.applied, []);
    assert.deepEqual(rejected.state.items, reloaded.items);
  }
  console.log("  ✓ add_reference validates provenance and preserves it through save, reload and MCP inspection");
}

async function testCaptureVsInspirationSelection() {
  const captureImg = await makePngDataUrl(400, 300, { r: 245, g: 245, b: 245 });
  const inspImg = await makePngDataUrl(400, 300, { r: 18, g: 24, b: 42 });

  const capturedPaths = ["/", "/pricing", "/about", "/docs", "/blog", "/settings"];
  const captures = buildCaptureReferences(
    capturedPaths.map((p, i) => ({
      path: p,
      imageUrl: captureImg,
      contentHash: `cap${i + 1}hash000000`,
      width: 1440,
      height: 900,
    })),
    "https://acme.vercel.app",
  );
  const inspirations: ReferenceItem[] = [
    makeRef("insp-1", { title: "Inspiration 1", imageUrl: inspImg, weight: "default" }),
    makeRef("insp-2", { title: "Inspiration 2", imageUrl: inspImg, weight: "default" }),
    makeRef("insp-3", { title: "Inspiration 3", imageUrl: inspImg, weight: "default" }),
  ];

  // 1. Default selection: 6 captured pages followed by 3 default-weight inspiration images.
  // All 3 inspiration images must be selected first, with 1 captured page kept as current-screen context.
  const combined: ReferenceItem[] = [...captures, ...inspirations];
  const selectedDefault = selectReferencesForAgent(combined);
  assert.equal(selectedDefault.totalReferences, 9);
  assert.deepEqual(
    selectedDefault.selected.map((r) => r.id),
    ["insp-1", "insp-2", "insp-3", captures[0]!.id],
    "default MCP selection puts all 3 inspiration images ahead of unpromoted captured pages and keeps 1 current screen as context",
  );

  // 2. Existing/legacy canvas captures (ref-capture-* id, default weight, no new provenance field).
  const legacyCaptures: ReferenceItem[] = captures.map((ref) => {
    const legacy = { ...ref } as Record<string, unknown>;
    delete legacy.referenceKind;
    return legacy as ReferenceItem;
  });
  const selectedLegacy = selectReferencesForAgent([...legacyCaptures, ...inspirations]);
  assert.deepEqual(
    selectedLegacy.selected.map((r) => r.id),
    ["insp-1", "insp-2", "insp-3", legacyCaptures[0]!.id],
    "existing canvases without explicit referenceKind still prioritize inspiration over ref-capture-* items",
  );

  // 3. Explicit choices are preserved:
  // 3a. Explicitly promoting a captured page to primary puts it first while still keeping all 3 inspirations.
  const promotedCapture = { ...captures[2]!, weight: "primary" as const };
  const withPromoted = [...captures.slice(0, 2), promotedCapture, ...captures.slice(3), ...inspirations];
  assert.deepEqual(
    selectReferencesForAgent(withPromoted).selected.map((r) => r.id),
    [promotedCapture.id, "insp-1", "insp-2", "insp-3"],
    "explicit primary weight on a captured page outranks default inspirations",
  );

  // 3b. Explicitly annotating or assigning roles to a captured page chooses it for the context slot ahead of untouched captures.
  const annotatedCapture = { ...captures[4]!, annotation: "Redesign this layout" };
  const withAnnotated = [...captures.slice(0, 4), annotatedCapture, captures[5]!, ...inspirations];
  assert.deepEqual(
    selectReferencesForAgent(withAnnotated).selected.map((r) => r.id),
    ["insp-1", "insp-2", "insp-3", annotatedCapture.id],
    "annotated captured page fills the current-screen context slot ahead of untouched captures without crowding out inspiration",
  );

  // 3c. Explicit referenceIds preserve caller order even when targeting captured pages.
  const explicitCaptures = selectReferencesForAgent(combined, {
    referenceIds: [captures[3]!.id, captures[1]!.id],
  });
  assert.deepEqual(
    explicitCaptures.selected.map((r) => r.id),
    [captures[3]!.id, captures[1]!.id],
    "explicit referenceIds for captured pages preserve caller order",
  );

  // 3d. Muting or ignoring an inspiration image still excludes it.
  const withMutedInsp = [
    ...captures,
    inspirations[0]!,
    { ...inspirations[1]!, weight: "muted" as const },
    inspirations[2]!,
  ];
  assert.deepEqual(
    selectReferencesForAgent(withMutedInsp).selected.map((r) => r.id),
    ["insp-1", "insp-3", captures[0]!.id, captures[1]!.id],
    "muted inspiration image is excluded and remaining slots fill with current screens",
  );

  // 4. Current screens remain available as context when there are no inspiration images.
  const capturesOnly = selectReferencesForAgent(captures);
  assert.deepEqual(
    capturesOnly.selected.map((r) => r.id),
    captures.slice(0, 4).map((r) => r.id),
    "captured pages remain available as context when no inspiration images are present",
  );

  // 5. prepareAgentReferences returns all 3 inspiration images first plus 1 captured page labeled as current screen.
  const prepared = await prepareAgentReferences({ items: combined, maxWidth: 400 });
  assert.equal(prepared.totalReferences, 9);
  assert.equal(prepared.returnedCount, 4);
  assert.deepEqual(
    prepared.references.map((r) => r.id),
    ["insp-1", "insp-2", "insp-3", captures[0]!.id],
  );
  assert.ok(
    prepared.references[3]!.label.includes("current screen"),
    `captured page label identifies current-screen context (got: ${prepared.references[3]!.label})`,
  );

  console.log("  ✓ 6 captured pages + 3 default-weight inspirations: MCP prioritizes inspiration while keeping current screens & explicit choices");
}

async function main() {
  console.log("Running agent-references proof...");
  testSelectionOrdering();
  await testAgentReferenceKinds();
  await testCaptureVsInspirationSelection();
  await testPrepareAndRegionsAndSsrf();
  await testConcurrentPrepareAndOrderPreservation();
  testBriefAndSummaryMetadata();
  await testGetReferencesMcpToolShape();
  testRouteSecurityWiring();
  console.log("agent-references proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
