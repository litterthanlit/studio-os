/**
 * Run against a local, unconfigured Studio server, with real app CSS and no
 * external requests. npx tsx scripts/canvas-responsive-smoke.ts [base URL] [--local-only]
 * Pass --local-only for a production build with no configured sign-in.
 */
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import sharp from "sharp";
import { CAPTURE_REFERENCE_ID_PREFIX } from "../lib/canvas/reference-selection";
import { analyzeRepoFiles } from "../lib/repo/analyze-repo";
import { resolveChromiumExecutable } from "./lib/component-proof-browser";

async function checkStarterExport(page: Page) {
  const root = page.locator('[data-node-id="starter-proof-page"]');
  const sections = () => root.evaluate((el) => Array.from(el.children, (wrapper) => ({
    id: wrapper.querySelector<HTMLElement>("[data-node-id]")?.dataset.nodeId,
    top: (wrapper as HTMLElement).offsetTop,
  })));
  const initial = await sections();
  assert.deepEqual(initial.map((section) => section.top), [0, 420, 780, 1070]);
  assert.equal(await root.evaluate((el) => el.clientHeight), 1380);

  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export", exact: true });
  const press = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  for (const [format, scale] of [["PNG", 1], ["WebP", 2]] as const) {
    await press(format);
    await press(scale + "x");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      press(`Download ${format} @${scale}x`),
    ]);
    const raster = sharp(await download.path());
    const metadata = await raster.metadata();
    assert.equal(metadata.format, format.toLowerCase());
    assert.equal(metadata.width, 1440 * scale);
    assert.equal(metadata.height, 1380 * scale, "insertion controls must not change exported dimensions");
    assert.ok((await raster.stats()).channels[0].stdev > 12, "export contains the design");
    await download.delete();
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // No artboard is selected. The clicked insertion control owns the target and index.
  await root.getByRole("button", { name: "Insert section at position 2" }).click();
  await page.getByRole("menuitem", { name: /^Hero\b/ }).click();
  await page.getByRole("menu").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector('[data-node-id="starter-proof-page"]')?.childElementCount === 5);
  const after = await sections();
  assert.match(after[1].id ?? "", /::/, "a linked component was inserted at the clicked position");
  assert.deepEqual(after.filter((_, i) => i !== 1).map((child) => child.id), initial.map((child) => child.id));
  const item = page.locator('[data-canvas-item-id="starter-desktop-proof"]').first();
  const height = await item.locator("[data-canvas-artboard-body]").evaluate((el) => el.clientHeight);
  assert.ok(height > 1380);
  const currentSize = "1440 × " + height;
  await item.getByText(currentSize, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await dialog.getByText(currentSize, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => document.querySelector('[data-node-id="starter-proof-page"]')?.childElementCount === 4);
  await item.getByText("1440 × 1380", { exact: true }).waitFor();
  assert.deepEqual(await sections(), initial, "Undo restores the original sections and geometry");
}

async function main() {
  const args = process.argv.slice(2);
  const baseURL = args.find((arg) => !arg.startsWith("--")) ?? "http://localhost:3000";
  const localOnly = args.includes("--local-only");
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
  try {
    const page = await browser.newPage({ baseURL, viewport: { width: 375, height: 720 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const requests: string[] = [];
    const jpeg = await sharp({ create: { width: 720, height: 420, channels: 3, background: "#346285" } })
      .jpeg().toBuffer();
    await page.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (url.pathname === "/api/projects/capture-pages") {
        const { paths, mode } = request.postDataJSON();
        requests.push(mode);
        return route.fulfill({ json: { pages: paths.map((path: string) => ({
          path, ok: true, width: 720, height: 420, jpegBase64: jpeg.toString("base64"),
        })) } });
      }
      if (url.pathname === "/api/ai/tag") return route.fulfill({ json: { skipped: true } });
      return route.continue();
    });
    await page.addInitScript(() => {
      sessionStorage.setItem("studio-os:preloader-shown", "1");
      localStorage.setItem("studio-os:onboarding-seen", "1");
    });
    await page.goto("/canvas?project=starter-canvas");
    const starter = page.locator('[data-canvas-item-id="starter-desktop-proof"]').first();
    await starter.waitFor();
    const box = await starter.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 375, "starter fits on first visit");
    await checkStarterExport(page);
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
    await page.setViewportSize({ width: 320, height: 720 });
    await button(/^Direction \(K\)/).click();
    const drawer = page.getByRole("dialog", { name: "Direction & Taste Prompt" });
    const tab = (name: string) => drawer.getByRole("button", { name, exact: true });
    await tab("Agent").click();
    await drawer.getByText(/Agent queue/).first().waitFor();
    await tab("Brainstorm").click();
    await tab("Direction").click();
    await tab("Engine").click();
    await tab("Options").click();
    assert.equal(await tab("Options").getAttribute("aria-expanded"), "true");
    await tab("Close Direction").click();

    const design = analyzeRepoFiles({
      source: "folder-upload",
      fullName: "responsive",
      files: [{ path: "app/globals.css", content: ":root { --primary: #123456; --background: #ffffff; }" }],
    });
    await page.evaluate((canvas) => {
      localStorage.setItem("studio-os:projects", JSON.stringify([{
        id: "responsive", name: "A long project name ".repeat(5), createdAt: new Date().toISOString(),
        color: "#235", brief: "", linkedRepo: {
          source: "github", fullName: "example/long-repository-name-for-responsive-layout", defaultBranch: "main",
        },
      }]));
      localStorage.setItem("studio-os:project-state:responsive", JSON.stringify({ canvas, repoIndex: {
        previewUrl: "https://example.invalid",
        routes: ["/", "/(site)/pricing", "/pricing", "/api/info", "/posts/[id]", "/@modal/dialog", "/404"].map((path) =>
          ({ path, filePath: "app" + path + "/page.tsx", kind: "app" })),
        components: [{ name: "Button", filePath: "src/button.tsx", importPath: "@/button" }],
      } }));
    }, { designTokens: design.designTokens, tasteProfile: { ...design.tasteProfile, summary: "Saved local palette" } });
    await page.goto("/canvas?project=responsive&welcome=1");
    const layers = button(/^Toggle Layers/);
    if (localOnly) {
      await page.getByRole("tab", { name: "Sources", selected: true }).waitFor();
      await page.getByText("3 routes", { exact: true }).waitFor();
      await button("Components").waitFor();
      assert.equal(await button("Claude").count(), 0);
      assert.equal(await button("Redesign /pricing").count(), 0);
      await layers.click();
    } else {
      await button("Redesign /pricing").waitFor();
      await button("Close Claude panel").click();
    }
    await page.waitForURL((url) => !url.searchParams.has("welcome"));
    await page.setViewportSize({ width: 1366, height: 720 });
    await page.reload();
    await page.locator(".editor-inspector").getByText("Saved local palette", { exact: true }).waitFor();
    assert.deepEqual(errors, [], "saved colors and the repo welcome hydrate cleanly on a direct visit and reload");
    const inspector = button(/^Toggle Inspector/);
    await button(/^Re-sync /).waitFor();
    for (const width of [1366, 1024, 921, 920, 768, 640, 639, 540, 539, 375, 320]) {
      await page.setViewportSize({ width, height: 720 });
      await page.waitForFunction(() => document.querySelector(".editor-shell")?.clientWidth === innerWidth);
      const hidden = await page.locator('header button, [aria-label="Canvas tools"] button').evaluateAll((buttons) =>
        buttons.filter((button) => {
          const r = button.getBoundingClientRect();
          if (!r.width) return false;
          return r.left < 0 || r.right > innerWidth ||
            !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }).map((button) => button.getAttribute("aria-label")));
      assert.deepEqual(hidden, [], "toolbar hit targets at width " + width);
    }

    await layers.click();
    await page.getByRole("tab", { name: "Sources" }).click();
    await button("Components").click();
    await page.locator("summary").filter({ hasText: "Button" }).click();
    await button("Edit live").click();
    await page.getByText("Cloud component sessions are unavailable.").waitFor();
    await button("Close").click();
    await button("Use in prompt").click();
    const prompt = drawer.locator("textarea");
    await prompt.waitFor();
    assert.match(await prompt.inputValue(), /Use Button \(@\/button\)/, "the component inserts its import path");
    await tab("Close Direction").click();
    await button("Pages").click();
    await page.getByText("3 routes", { exact: true }).waitFor();
    await page.locator("summary").filter({ hasText: "/posts/[id]" }).click();
    const dynamic = page.getByRole("textbox", { name: "Live path for /posts/[id]" });
    await dynamic.fill("/posts/[id]");
    await dynamic.press("Enter");
    await page.getByText(/Replace route parameters/).waitFor();
    await dynamic.fill("/posts/article?secret=1");
    await dynamic.press("Enter");
    await page.getByText(/Query parameters and hash fragments/).waitFor();
    assert.deepEqual(requests, [], "unresolved parameters and query strings never reach capture");
    await button("Capture /pricing").click();
    const capture = page.locator('[data-canvas-item-id^="' + CAPTURE_REFERENCE_ID_PREFIX + '"]');
    await capture.waitFor();
    await layers.click();
    await button("Recapture /pricing").click();
    await page.locator(".editor-left-panel").waitFor({ state: "hidden" });
    assert.deepEqual(requests, ["image", "image"]);
    assert.equal(await capture.count(), 1);
    if (localOnly) {
      await layers.click();
      await button("Recapture /pricing").waitFor();
      await layers.click();
    } else {
      await button("Claude").click();
      await page.getByText(/I found 3 routes and captured 1 screen/).waitFor();
      await button("Redesign /pricing").waitFor();
      await button("Close Claude panel").click();
    }
    await inspector.click();
    await page.locator(".editor-inspector").waitFor();
    await layers.click();
    assert.equal(await page.locator(".editor-inspector").count(), 0);
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.waitForFunction((id) => {
      const rect = document.querySelector('[data-canvas-item-id^="' + id + '"]')?.getBoundingClientRect();
      return rect && Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 5;
    }, CAPTURE_REFERENCE_ID_PREFIX);
    assert.deepEqual(errors, []);
    console.log("Responsive canvas, raster exports, section insertion, undo, sources and screenshot refresh passed.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
