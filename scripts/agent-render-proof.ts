/**
 * Proof — agent render (get_render) and canvas deep links (Plan 018).
 *
 * Pure cases 1-5: canvasUrl building, target parsing, validation, round trip.
 * Image cases 6-10: prepareAgentImage scaling, height truncation, node cropping,
 *   out-of-bounds clamping, JPEG encoding.
 * Wiring cases 11-13: MCP tool registration, route wiring, editor focusTarget wiring.
 * Chromium case 14: real server render of PROBE_TREE + node box crop via prepareAgentImage.
 *   Skipped only when STUDIO_OS_DISABLE_SCREENSHOT=true (CI without Chromium).
 *
 * Run: npm run proof:agent-render
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { buildCanvasUrl, parseCanvasTarget } from "../lib/agent/canvas-url";
import { prepareAgentImage } from "../lib/agent/agent-image";
import type { DesignNode } from "../lib/canvas/design-node";
import { renderDesignTree } from "../lib/render/render";

const ROOT = path.resolve(__dirname, "..");

const PROBE_TREE: DesignNode = {
  id: "probe-root",
  type: "frame",
  name: "Render probe",
  style: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
    padding: { top: 48, right: 48, bottom: 48, left: 48 },
    background: "#FFFFFF",
    width: 1440,
  },
  children: [
    {
      id: "probe-heading",
      type: "text",
      name: "Heading",
      style: { fontFamily: "Instrument Serif", fontSize: 64, foreground: "#1A1A1A" },
      content: { text: "Renderer probe" },
    },
    {
      id: "probe-body",
      type: "text",
      name: "Body",
      style: { fontFamily: "Geist", fontSize: 16, foreground: "#6B6B6B" },
      content: { text: "Server-side Chromium is rendering this tree." },
    },
  ],
};

function log(message: string) {
  console.log(`[proof:agent-render] ${message}`);
}

async function makeFlatPngDataUrl(width: number, height: number): Promise<string> {
  const rectA = await sharp({
    create: { width: Math.min(400, width), height: Math.min(240, height), channels: 4, background: { r: 75, g: 87, b: 219, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const rectB = await sharp({
    create: { width: Math.min(600, width), height: Math.min(180, height), channels: 4, background: { r: 26, g: 26, b: 26, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const png = await sharp({
    create: { width, height, channels: 4, background: { r: 250, g: 250, b: 248, alpha: 1 } },
  })
    .composite([
      { input: rectA, left: 48, top: 48 },
      { input: rectB, left: 48, top: Math.min(400, Math.max(0, height - 180)) },
    ])
    .png()
    .toBuffer();

  return `data:image/png;base64,${png.toString("base64")}`;
}

function checkCanvasUrls() {
  // 1. Full deep link
  const fullUrl = buildCanvasUrl({
    origin: "https://studio-os.io",
    projectSlug: "acme",
    itemId: "artboard-1",
    nodeId: "hero",
  });
  assert.equal(fullUrl, "https://studio-os.io/canvas?project=acme&item=artboard-1&node=hero");
  log("1. buildCanvasUrl with itemId and nodeId");

  // 2. Without itemId, and nodeId without itemId
  assert.equal(
    buildCanvasUrl({ origin: "https://studio-os.io", projectSlug: "acme" }),
    "https://studio-os.io/canvas?project=acme",
  );
  assert.equal(
    buildCanvasUrl({ origin: "https://studio-os.io", projectSlug: "acme", nodeId: "hero" }),
    "https://studio-os.io/canvas?project=acme",
  );
  log("2. buildCanvasUrl without itemId keeps only project and drops orphan nodeId");

  // 3. Invalid itemId dropped
  assert.equal(
    buildCanvasUrl({ origin: "https://studio-os.io", projectSlug: "acme", itemId: "artboard 1", nodeId: "hero" }),
    "https://studio-os.io/canvas?project=acme",
  );
  assert.equal(
    buildCanvasUrl({ origin: "https://studio-os.io", projectSlug: "acme", itemId: "art<1", nodeId: "hero" }),
    "https://studio-os.io/canvas?project=acme",
  );
  log("3. buildCanvasUrl drops itemId containing spaces or '<'");

  // 4. parseCanvasTarget validation
  assert.deepEqual(parseCanvasTarget({ item: "artboard-1", node: "hero" }), {
    itemId: "artboard-1",
    nodeId: "hero",
  });
  assert.deepEqual(parseCanvasTarget({ node: "hero" }), {});
  assert.deepEqual(
    parseCanvasTarget({ item: ["artboard-1", "artboard-2"], node: ["hero", "footer"] }),
    { itemId: "artboard-1", nodeId: "hero" },
  );
  assert.deepEqual(parseCanvasTarget({ item: "a".repeat(121) }), {});
  assert.deepEqual(parseCanvasTarget({ item: "artboard-1", node: "b".repeat(121) }), {
    itemId: "artboard-1",
  });
  log("4. parseCanvasTarget validates ids, handles arrays, drops orphan nodes and >120-char values");

  // 5. Round trip
  const parsed = new URL(fullUrl);
  assert.deepEqual(
    parseCanvasTarget({
      item: parsed.searchParams.get("item") ?? undefined,
      node: parsed.searchParams.get("node") ?? undefined,
    }),
    { itemId: "artboard-1", nodeId: "hero" },
  );
  log("5. buildCanvasUrl -> parseCanvasTarget round trip");
}

async function checkImages() {
  const png1440x3000 = await makeFlatPngDataUrl(1440, 3000);

  // 6. 1440x3000 scaled to 1024x~2133, not truncated, < 900KB
  const full = await prepareAgentImage(png1440x3000);
  assert.equal(full.mimeType, "image/jpeg");
  assert.equal(full.width, 1024);
  assert.ok(Math.abs(full.height - 2133) <= 2, `expected height ~2133, got ${full.height}`);
  assert.equal(full.truncated, false);
  const fullBytes = Buffer.from(full.dataBase64, "base64");
  assert.ok(fullBytes.length < 900_000, `expected < 900,000 bytes, got ${fullBytes.length}`);
  log(`6. 1440x3000 -> ${full.width}x${full.height}, truncated=${full.truncated}, ${fullBytes.length} bytes`);

  // 7. 1440x9000 truncated at 6000 source px -> 1024x~4267
  const png1440x9000 = await makeFlatPngDataUrl(1440, 9000);
  const tall = await prepareAgentImage(png1440x9000);
  assert.equal(tall.truncated, true);
  assert.equal(tall.width, 1024);
  assert.ok(Math.abs(tall.height - 4267) <= 2, `expected height ~4267, got ${tall.height}`);
  log(`7. 1440x9000 -> ${tall.width}x${tall.height}, truncated=${tall.truncated}`);

  // 8. Node box crop without enlargement
  const cropped = await prepareAgentImage(png1440x3000, { x: 100, y: 200, width: 400, height: 300 });
  assert.equal(cropped.width, 400);
  assert.equal(cropped.height, 300);
  assert.equal(cropped.truncated, false);
  log(`8. crop 400x300 -> ${cropped.width}x${cropped.height} (no enlargement)`);

  // 9. Out-of-bounds box clamped to 40x50 without throwing
  const clamped = await prepareAgentImage(png1440x3000, { x: 1400, y: 2950, width: 400, height: 300 });
  assert.equal(clamped.width, 40);
  assert.equal(clamped.height, 50);
  assert.equal(clamped.truncated, false);
  log(`9. out-of-bounds crop clamped to ${clamped.width}x${clamped.height}`);

  // 10. Decodes as JPEG
  const meta = await sharp(fullBytes).metadata();
  assert.equal(meta.format, "jpeg");
  log("10. output decodes as JPEG");
}

function checkWiring() {
  // 11. MCP tool registration
  const registry = readFileSync(path.join(ROOT, "lib/agent/mcp-tool-registry.ts"), "utf8");
  assert.ok(registry.includes('"get_render"'), "mcp-tool-registry.ts registers get_render");
  assert.ok(registry.includes('type: "image" as const'), "mcp-tool-registry.ts returns image content");
  log("11. mcp-tool-registry.ts registers get_render with image content");

  // 12. Render route wiring
  const route = readFileSync(path.join(ROOT, "app/api/agent/render/route.ts"), "utf8");
  assert.ok(route.includes("tryRenderDesignTree"), "render route calls tryRenderDesignTree");
  assert.ok(route.includes("prepareAgentImage"), "render route calls prepareAgentImage");
  assert.ok(route.includes("buildCanvasUrl"), "render route calls buildCanvasUrl");
  log("12. app/api/agent/render/route.ts wires tryRenderDesignTree, prepareAgentImage, buildCanvasUrl");

  // 13. Editor deep-link wiring
  const canvasView = readFileSync(
    path.join(ROOT, "app/canvas-v1/components/UnifiedCanvasView.tsx"),
    "utf8",
  );
  assert.ok(canvasView.includes("focusTarget"), "UnifiedCanvasView accepts focusTarget");
  assert.ok(
    canvasView.includes("zoomToSelectionRef.current?.()"),
    "UnifiedCanvasView calls zoomToSelectionRef.current?.()",
  );
  log("13. UnifiedCanvasView.tsx handles focusTarget and zoomToSelectionRef.current?.()");
}

async function checkChromiumRender() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    console.log("[proof:agent-render] SKIP case 14 Chromium render (STUDIO_OS_DISABLE_SCREENSHOT=true)");
    return;
  }

  const rendered = await renderDesignTree(PROBE_TREE, { width: 1440 });
  const heading = rendered.nodes["probe-heading"];
  assert.ok(heading, "probe-heading was measured in rendered output");
  const { box } = heading;
  assert.ok(box.width > 0 && box.height > 0, `expected non-empty heading box, got ${JSON.stringify(box)}`);

  const image = await prepareAgentImage(rendered.png, box);
  assert.equal(image.mimeType, "image/jpeg");
  const meta = await sharp(Buffer.from(image.dataBase64, "base64")).metadata();
  assert.equal(meta.format, "jpeg");

  const expectedWidth = Math.min(1024, Math.round(box.width));
  const expectedHeight = (box.height * expectedWidth) / box.width;
  assert.ok(
    Math.abs(image.width - expectedWidth) <= 2,
    `expected width ~${expectedWidth}, got ${image.width} (box.width=${box.width})`,
  );
  assert.ok(
    Math.abs(image.height - expectedHeight) <= 2,
    `expected height ~${expectedHeight.toFixed(1)}, got ${image.height} (box.height=${box.height})`,
  );
  log(
    `14. Chromium renderDesignTree + prepareAgentImage(probe-heading): box=${Math.round(box.width)}x${Math.round(box.height)} -> JPEG ${image.width}x${image.height}`,
  );
}

async function main() {
  checkCanvasUrls();
  await checkImages();
  checkWiring();
  await checkChromiumRender();
  console.log("[proof:agent-render] ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
