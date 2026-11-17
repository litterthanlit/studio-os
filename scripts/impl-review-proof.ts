/**
 * Proof gate 2.8 — implementation review against the approved artboard's pixels.
 *
 * Renders the approved artboard with lib/render and reviews three "implementations":
 * 1. The same design → pass, no drift, every approved control present.
 * 2. Same colors and layout but the approved "Book a visit" button missing → fail, missing control.
 * 3. A review whose expected hash predates an artboard edit → flagged stale.
 * 5. An oversized screenshot (header only, or a tall image the review width would blow up) is
 *    rejected before it is decoded. Runs without Chromium.
 * The judge is mocked (its live behavior is covered by qa:preview judge).
 * Cases 1-4 skip cleanly without Chromium.
 *
 * Run: npm run proof:impl-review
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import type { DesignNode } from "../lib/canvas/design-node";
import { designTreeHash, renderDesignTree } from "../lib/render/render";
import { MAX_SCREENSHOT_PIXELS, reviewImplementation, screenshotSizeError } from "../lib/verify/impl-review";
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

async function main() {
  await oversizedScreenshots();
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true" || !chromiumAvailable()) {
    console.log("[proof] SKIP impl review (no Chromium)");
    return;
  }
  const base = { approvedTree: approved, viewportWidth: 1200, generatorModel: "anthropic/claude-sonnet-4-6", judge: tie };

  const faithful = await reviewImplementation({ ...base, screenshot: (await renderDesignTree(approved, { width: 1200, height: 900 })).png });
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

  const edited: DesignNode = { ...approved, children: approved.children!.map((child) => (child.id === "title" ? { ...child, content: { text: "Quiet houses" } } : child)) };
  const stale = await reviewImplementation({ ...base, approvedTree: edited, expectedArtboardHash: designTreeHash(approved), screenshot: (await renderDesignTree(edited, { width: 1200, height: 900 })).png });
  assert.equal(stale.stale, true);
  assert.equal(stale.verdict, "pass", "staleness is flagged, not failed, when the pixels match the current design");
  assert.equal(stale.issues[0]!.kind, "stale");
  assert.equal(stale.approvedHash, designTreeHash(edited));
  console.log("[proof] 3. stale review: flagged with the current artboard hash");

  const intent = await reviewImplementation({
    ...base,
    screenshot: faithful.controls.length ? (await renderDesignTree(approved, { width: 1200, height: 900 })).png : "",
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
