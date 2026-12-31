import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import { unpackEditor } from "../../lib/cloud/github";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { launchBrowser } from "./browser";
import { journey } from "./next-journey";
import { refusals } from "./next-errors";
import { packageBoundaries } from "./next-packages";

const root = "apps/shop";
const folders = [root, "packages/content", "packages/labels"];
const forbidden = /unrelated-sibling|apps\/other|private-value/;
async function fixture(dir = "scripts/editor/next-workspace", app = root) {
  const tar = pack();
  const stream = tar.pipe(createGzip());
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(file.parentPath, file.name);
    const name = relative(dir, path).replaceAll("\\", "/");
    if (file.isFile() && !/(^|\/)(node_modules|\.)/.test(name))
      tar.entry({ name: "test-shop/" + name.replace(/\.fixture$/, "") }, readFileSync(path));
  }
  if (app) for (const path of ["apps/other/secret.jsx", "packages/content/id_ed25519", "apps/shop/.env", "packages/labels/upload.jks"])
    tar.entry({ name: "test-shop/" + path }, "private-value");
  tar.finalize();
  return unpackEditor(stream, app);
}

async function main() {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  await buildEditorRunner(process.cwd());
  await packageBoundaries();
  const files = await fixture();
  const checkout = { files, root, repo: "test/shop", commit: "a".repeat(40), folders, forbidden };
  const browser = await launchBrowser();
  try {
    // create-next-app 16.5.3 --yes --use-npm. Preserve its optional npm
    // aliases, Turbopack rule, fonts and the exact generated page source.
    const fresh = await fixture("scripts/editor/fresh-next", "");
    const before = '<h1 className="max-w-xs text-3xl font-semibold leading-10 tracking-tight text-black dark:text-zinc-50">';
    await journey(browser, { files: fresh, root: "", repo: "test/fresh-next", commit: "b".repeat(40), folders: [], forbidden }, {
      file: "app/page.tsx", name: "default", selector: "h1", text: "To get started, edit the page.tsx file.",
      font: "Geist", size: 30, edit: 36, change: { before, after: before.slice(0, -1) + " style={{ fontSize: 36 }}>" },
      async inspect(frame) {
        assert.equal(await frame.locator("main").evaluate(el => getComputedStyle(el).paddingTop), "128px");
        assert.equal(await frame.locator("main").evaluate(el => getComputedStyle(el).display), "flex");
      },
    });
    await journey(browser, checkout, {
      file: "src/ui/HarvestCard.jsx", name: "HarvestCard", selector: "h2", text: "Spring harvest",
      font: "Inter", size: 24, edit: 32, change: { file: "src/ui/HarvestCard.module.css", before: "font-size: 24px", after: "font-size: 32px" },
      async inspect(frame) {
        // JSX in .js from the app and a linked package, both without a React import.
        assert.equal(await frame.locator("p > span").textContent(), "Fresh leaves, a delicate sweetness and a hint of citrus.");
        assert.equal(await frame.locator("h2 > span").textContent(), "Spring harvest");
        assert.equal(await frame.locator("output").textContent(), "/");
        // crypto-js uses a browser-disabled require("crypto") in its CommonJS core.
        assert.equal(await frame.locator("output").getAttribute("data-digest"), "900150983cd24fb0d6963f7d28e17f72");
        assert.equal(await frame.locator("button").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(36, 74, 64)");
        assert.equal(await frame.locator("small").evaluate(el => getComputedStyle(el).fontFamily), '"Geist Mono"');
        assert.equal(await frame.locator("body").evaluate(el => getComputedStyle(el).padding), "32px");
        assert(await frame.locator("a").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
        assert.equal(await frame.locator("img").evaluate(async el => {
          await (el as HTMLImageElement).decode();
          return (el as HTMLImageElement).naturalWidth;
        }), 52);
        await frame.locator("a").evaluate(el => (el as HTMLElement).click());
        assert.equal(await frame.locator("a").getAttribute("href"), "/tea");
        await frame.locator("button").evaluate(el => (el as HTMLElement).click());
        await frame.getByText("Add a bag (1)").waitFor();
      },
    });
    await refusals(browser, checkout);
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
