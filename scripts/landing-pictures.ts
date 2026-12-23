/**
 * Takes the landing page's few pictures from the page itself: the small ones of each idea and the link preview.
 * Run `npm run landing:pictures` when the sample app's look changes, then look at the pictures before committing them.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import sharp from "sharp";
import { landingSite } from "./fixtures/landing-site";

async function main() {
  mkdirSync("public/landing", { recursive: true });
  const { url, close } = await landingSite();
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    for (const id of ["now", "a", "b", "c"]) {
      await page.locator(`label:has(img[src$="card-${id}.webp"])`).click();
      await sharp(await page.locator("[data-sample-card]").first().screenshot()).resize(640).webp({ quality: 86 }).toFile(`public/landing/card-${id}.webp`);
    }

    // The link preview is the headline over the sample. Other sites show it small, so everything in it is bigger, and it has nothing to press.
    await page.setViewportSize({ width: 960, height: 504 });
    await page.reload();
    await page.addStyleTag({ content: "header a + a, h1 + div { display: none !important }" });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    await sharp(await page.screenshot()).resize(1200, 630).png({ palette: true, quality: 92 }).toFile("public/og-image.png");
  } finally {
    await browser.close();
    close();
  }
  console.log("Pictures saved to public/landing and public/og-image.png. Look at them before you commit.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
