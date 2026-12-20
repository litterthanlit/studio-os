/**
 * Screenshot-Enabled Import & Project Cover Proof — Reconciled Follow-up
 *
 * Runs REAL Playwright Chromium through `capturePages(...)` (screenshots ENABLED,
 * never `STUDIO_OS_DISABLE_SCREENSHOT=true`) against a local 3-route fixture app
 * (including a splash-fade reveal on `/`), verifies visible nonblank pixels via `sharp`,
 * builds screenshot-first canvas items via `buildCaptureReferences`, derives the Convex
 * lightweight project cover summary via `buildProjectPreviewSummary`, and captures
 * screenshots of both the imported homepage screen and the rendered project cover card.
 *
 * External boundaries simulated locally (explicitly labeled):
 *  - Site HTTP responses + DNS lookup passed via `capturePages({ transport, lookup })`
 *  - Public CDN URL mapping for uploaded JPEGs (`https://cdn.studio.test/captures/...`)
 *
 * Run:
 *   SCREENSHOTS_DIR=/path/to/dir \
 *   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=... \
 *   node_modules/.bin/tsx scripts/reconcile-screenshot-import-proof.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";
import { buildProjectPreviewSummary } from "../lib/canvas/canvas-preview-summary";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import { capturePages, type CapturedPage } from "../lib/repo/capture-pages";
import { buildCaptureReferences, type UploadedCapture } from "../lib/repo/setup-steps";

const ROOT = process.cwd();
const SCREENSHOTS_DIR = process.env.SCREENSHOTS_DIR ?? path.join(ROOT, ".tmp-import-screenshots");

function resolveChromiumExecutable(): string | undefined {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "/opt/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome",
  ];
  return candidates.find((p): p is string => Boolean(p && existsSync(p)));
}

const ROUTES: Record<string, string> = {
  "/": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Acme Systems — Home</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0b1020; color: #f8fafc; }
    #splash { position: fixed; inset: 0; z-index: 20; background: #0f172a; display: grid; place-items: center; }
    main { opacity: 0; transition: opacity 180ms ease; min-height: 900px; padding: 36px 56px; }
    header { display: flex; justify-content: space-between; align-items: center; padding-bottom: 32px; border-bottom: 1px solid #1e293b; }
    nav a { color: #cbd5e1; text-decoration: none; margin-left: 24px; font-weight: 500; }
    .hero { margin-top: 56px; display: grid; grid-template-columns: 1.2fr 1fr; gap: 40px; align-items: center; }
    .badge { display: inline-block; padding: 6px 12px; border-radius: 999px; background: #1d4ed8; color: #eff6ff; font-size: 13px; font-weight: 600; }
    h1 { font-size: 56px; line-height: 1.05; margin: 18px 0; letter-spacing: -0.03em; }
    p { font-size: 18px; color: #94a3b8; line-height: 1.5; max-width: 520px; }
    .cta { display: inline-block; margin-top: 20px; padding: 14px 24px; border-radius: 10px; background: #38bdf8; color: #082f49; font-weight: 700; }
    .panel { background: linear-gradient(135deg, #1e293b, #0f172a); border: 1px solid #334155; border-radius: 18px; padding: 28px; }
    .metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 24px; }
    .card { background: #172033; border: 1px solid #334155; border-radius: 12px; padding: 18px; }
    .card strong { display: block; font-size: 28px; color: #38bdf8; }
    .card span { font-size: 13px; color: #cbd5e1; }
  </style>
</head>
<body>
  <div id="splash"><span>Loading...</span></div>
  <main>
    <header>
      <strong style="font-size:20px;color:#38bdf8;">Acme Systems</strong>
      <nav>
        <a href="/">Overview</a>
        <a href="/pricing">Pricing</a>
        <a href="/components">Components</a>
      </nav>
    </header>
    <section class="hero">
      <div>
        <span class="badge">Live Workspace v2</span>
        <h1>Ship tactile UI directly from your repo.</h1>
        <p>Inspect real deployed screens, tune component interactions visually, and keep every decision synced to Git.</p>
        <span class="cta">Open Live Canvas</span>
      </div>
      <div class="panel">
        <div style="font-size:14px;color:#38bdf8;font-weight:600;">SYSTEM HEALTH</div>
        <div class="metrics">
          <div class="card"><strong>99.98%</strong><span>Uptime</span></div>
          <div class="card"><strong>42 ms</strong><span>Median build</span></div>
          <div class="card"><strong>18</strong><span>Tracked kits</span></div>
        </div>
      </div>
    </section>
  </main>
  <script>
    setTimeout(() => {
      document.querySelector("main").style.opacity = "1";
      const s = document.getElementById("splash");
      if (s) s.remove();
    }, 650);
  </script>
</body>
</html>`,
  "/pricing": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Acme Systems — Pricing</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; padding: 48px 56px; }
    h1 { font-size: 44px; margin: 0 0 12px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; margin-top: 32px; }
    .tier { background: #ffffff; border: 2px solid #e2e8f0; border-radius: 16px; padding: 28px; }
    .tier.featured { border-color: #2563eb; background: #eff6ff; }
    .price { font-size: 36px; font-weight: 800; color: #1d4ed8; margin: 12px 0; }
  </style>
</head>
<body>
  <main>
    <h1>Simple transparent pricing</h1>
    <p style="color:#475569;font-size:18px;">Start with screenshot-first imports and upgrade when your team ships components.</p>
    <div class="grid">
      <div class="tier"><h2>Starter</h2><div class="price">$0</div><p>3 connected repos</p></div>
      <div class="tier featured"><h2>Studio Pro</h2><div class="price">$29</div><p>Unlimited live components</p></div>
      <div class="tier"><h2>Enterprise</h2><div class="price">$99</div><p>Isolated cloud runners</p></div>
    </div>
  </main>
</body>
</html>`,
  "/components": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Acme Systems — Components</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #111827; color: #f9fafb; padding: 48px 56px; }
    h1 { font-size: 40px; margin: 0 0 24px; }
    .row { display: flex; gap: 16px; flex-wrap: wrap; }
    .pill { padding: 12px 20px; border-radius: 10px; font-weight: 600; }
    .p1 { background: #2563eb; color: #fff; }
    .p2 { background: #059669; color: #fff; }
    .p3 { background: #d97706; color: #fff; }
  </style>
</head>
<body>
  <main>
    <h1>Component Catalog</h1>
    <div class="row">
      <div class="pill p1">Primary Button</div>
      <div class="pill p2">Status Badge</div>
      <div class="pill p3">Segmented Control</div>
    </div>
  </main>
</body>
</html>`,
};

async function assertVisibleNonBlankImage(jpegBytes: Buffer, label: string) {
  const img = sharp(jpegBytes);
  const meta = await img.metadata();
  assert.ok((meta.width ?? 0) >= 1200, `${label}: expected width >= 1200, got ${meta.width}`);
  assert.ok((meta.height ?? 0) >= 700, `${label}: expected height >= 700, got ${meta.height}`);

  const stats = await img.stats();
  const maxStdev = Math.max(...stats.channels.slice(0, 3).map((c) => c.stdev));
  assert.ok(
    maxStdev > 15,
    `${label}: captured screenshot looks blank/flat (max channel stdev=${maxStdev.toFixed(2)})`,
  );

  // Also check raw RGB non-uniformity (distinct quantized color buckets)
  const { data } = await img.resize(160, 100).raw().toBuffer({ resolveWithObject: true });
  const buckets = new Set<string>();
  for (let i = 0; i < data.length; i += 3) {
    buckets.add(`${data[i]! >> 4}-${data[i + 1]! >> 4}-${data[i + 2]! >> 4}`);
  }
  assert.ok(
    buckets.size >= 8,
    `${label}: expected >=8 distinct quantized visual color buckets, got ${buckets.size}`,
  );
  return { width: meta.width!, height: meta.height!, maxStdev: Number(maxStdev.toFixed(2)), buckets: buckets.size };
}

async function main() {
  assert.notEqual(
    process.env.STUDIO_OS_DISABLE_SCREENSHOT,
    "true",
    "This proof requires screenshots ENABLED (STUDIO_OS_DISABLE_SCREENSHOT must not be true)",
  );
  mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  const baseUrl = "https://acme-systems.invalid";
  const pages: CapturedPage[] = await capturePages({
    baseUrl,
    paths: ["/", "/pricing", "/components"],
    lookup: async () => ["93.184.216.34"],
    transport: async (url) => {
      const pathname = new URL(url).pathname;
      const html = ROUTES[pathname];
      if (!html) return new Response("Not Found", { status: 404 });
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });

  assert.equal(pages.length, 3, `Expected 3 captured pages, got ${pages.length}`);
  const uploads: UploadedCapture[] = [];
  const bytesByUrl = new Map<string, Buffer>();
  const metricsByPath: Record<string, unknown> = {};

  for (const page of pages) {
    assert.equal(page.ok, true, `Capture failed for ${page.path}: ${!page.ok ? page.reason : ""}`);
    if (!page.ok) continue;
    const jpegBytes = Buffer.from(page.jpegBase64, "base64");
    assert.ok(jpegBytes.length > 10_000, `${page.path}: expected >10KB JPEG, got ${jpegBytes.length}`);
    const metrics = await assertVisibleNonBlankImage(jpegBytes, page.path);
    metricsByPath[page.path] = { ...metrics, bytes: jpegBytes.length };

    const slug = page.path === "/" ? "home" : page.path.replace(/^\/+/, "").replace(/[^a-z0-9]+/gi, "-");
    const publicUrl = `https://cdn.studio.test/captures/${slug}.jpg`;
    bytesByUrl.set(publicUrl, jpegBytes);
    uploads.push({
      path: page.path,
      imageUrl: publicUrl,
      contentHash: createHash("sha256").update(jpegBytes).digest("hex"),
      width: page.width,
      height: page.height,
    });
  }

  // Save the actual Chromium-captured nonblank homepage screenshot as PNG
  const homeBytes = bytesByUrl.get("https://cdn.studio.test/captures/home.jpg")!;
  await sharp(homeBytes).png().toFile(path.join(SCREENSHOTS_DIR, "07-import-captured-home-screen.png"));

  // Build screenshot-first canvas references & derive the Convex lightweight project preview cover
  const refs = buildCaptureReferences(uploads, baseUrl);
  assert.equal(refs.length, 3, "Screenshot-first import must produce 3 current-screen references");
  for (const ref of refs) {
    assert.equal(ref.referenceKind, "current-screen", `Expected current-screen referenceKind for ${ref.title}`);
  }

  const canvas = createEmptyCanvas();
  canvas.items = [...canvas.items, ...refs];
  const preview = buildProjectPreviewSummary(canvas, {
    palette: ["#0b1020", "#1d4ed8", "#38bdf8", "#f8fafc"],
    now: 1734700000000,
  });

  assert.equal(
    preview.coverImageUrl,
    "https://cdn.studio.test/captures/home.jpg",
    "Project coverImageUrl must prioritize the '/' homepage capture",
  );
  assert.equal(preview.screenCount, 3, "Project preview must report 3 imported screens");
  assert.equal(preview.refCount, 0, "Captured screens must stay separate from inspiration refCount");
  assert.equal(preview.rects?.length, 3, "Project preview must include 3 spatial layout rects");

  // Render a visual project cover card + imported screen strip in Chromium using the derived preview
  const browser = await chromium.launch({
    headless: true,
    executablePath: resolveChromiumExecutable(),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1120, height: 740 } });
    await page.route("https://cdn.studio.test/captures/*", async (route) => {
      const buf = bytesByUrl.get(route.request().url());
      if (!buf) return route.abort();
      return route.fulfill({ contentType: "image/jpeg", body: buf });
    });

    const cardHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 36px; background: #0f1117; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; }
    .heading { font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; color: #94a3b8; margin-bottom: 16px; }
    .layout { display: grid; grid-template-columns: 380px 1fr; gap: 28px; align-items: start; }
    .project-card { background: #181b23; border: 1px solid #2b3140; border-radius: 16px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    .cover { position: relative; aspect-ratio: 16 / 10; background: #0b1020; overflow: hidden; }
    .cover img { width: 100%; height: 100%; object-fit: cover; object-position: top; display: block; }
    .pill { position: absolute; top: 12px; right: 12px; background: rgba(15, 23, 42, 0.85); border: 1px solid #334155; color: #e2e8f0; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
    .meta { padding: 16px 18px; }
    .title { font-size: 18px; font-weight: 700; margin: 0 0 6px; }
    .sub { font-size: 13px; color: #94a3b8; }
    .swatches { display: flex; gap: 6px; margin-top: 12px; }
    .swatch { width: 18px; height: 18px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.2); }
    .strip { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
    .screen { background: #181b23; border: 1px solid #2b3140; border-radius: 12px; overflow: hidden; }
    .screen img { width: 100%; height: 150px; object-fit: cover; object-position: top; display: block; }
    .screen .cap { padding: 8px 10px; font-size: 12px; color: #cbd5e1; font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <div class="heading">Screenshot-First Import · Project Cover &amp; Captured Screens</div>
  <div class="layout">
    <div class="project-card" data-testid="project-cover-card">
      <div class="cover">
        <img id="cover-img" src="${preview.coverImageUrl}" alt="Project cover" />
        <span class="pill">${preview.screenCount} screens</span>
      </div>
      <div class="meta">
        <div class="title">Acme Systems</div>
        <div class="sub">acme/systems · cover derived from <code>/</code> capture</div>
        <div class="swatches">
          ${(preview.palette ?? []).map((c) => `<span class="swatch" style="background:${c}"></span>`).join("")}
        </div>
      </div>
    </div>
    <div>
      <div style="font-size:14px;font-weight:600;margin-bottom:12px;color:#e2e8f0;">Imported Current-Screen Captures (${refs.length})</div>
      <div class="strip">
        ${refs
          .map(
            (r) => `<div class="screen"><img src="${r.imageUrl}" alt="${r.title}" /><div class="cap">${r.title} (${r.referenceKind})</div></div>`,
          )
          .join("")}
      </div>
    </div>
  </div>
</body>
</html>`;

    await page.setContent(cardHtml, { waitUntil: "networkidle" });
    const coverLoaded = await page.locator("#cover-img").evaluate((img: HTMLImageElement) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    }));
    assert.equal(coverLoaded.complete, true, "Project cover <img> must finish loading");
    assert.ok(coverLoaded.naturalWidth >= 1200, `Expected cover naturalWidth >= 1200, got ${coverLoaded.naturalWidth}`);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "08-import-project-cover-card.png"),
      fullPage: false,
    });
  } finally {
    await browser.close();
  }

  console.log(
    `PASS Screenshot-Enabled Import: screens=${preview.screenCount} refCount=${preview.refCount} ` +
      `cover=${preview.coverImageUrl} rects=${preview.rects?.length} metrics=${JSON.stringify(metricsByPath)}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
