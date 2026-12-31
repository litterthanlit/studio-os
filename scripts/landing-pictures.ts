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
    await page.locator("canvas[data-drawn]").waitFor();
    // Only the drawing, filling its window.
    const bare = await page.addStyleTag({ content: "[data-dock], [data-ui] { opacity: 0 !important } [data-sample-card] { --covered: 0px !important; --header: 0px !important }" });
    for (const id of ["now", "a", "b", "c"]) {
      await page.locator(`label:has(img[src$="card-${id}.webp"]) input`).first().check({ force: true });
      await page.waitForTimeout(500);
      const picture = await page.locator("[data-sample-card]").first().screenshot();
      await sharp(picture).resize(640, 464, { fit: "cover" }).webp({ quality: 74 }).toFile(`public/landing/card-${id}.webp`);
      if (id === "a") await sharp(picture).resize(1300).webp({ quality: 62 }).toFile("public/landing/weather.webp");
    }
    await bare.evaluate((style) => (style as Element).remove());

    // The link preview is the headline over the sample. Other sites show it small, so everything in it is bigger, and it has nothing to press.
    await page.setViewportSize({ width: 960, height: 504 });
    await page.reload();
    await page.addStyleTag({ content: "header a + a, h1 + div { display: none !important } [data-sample-card] { --covered: 250px !important; --header: 80px !important }" });
    // The logo's font comes from Google, as it does in app/layout.tsx.
    await page.addStyleTag({ url: "https://fonts.googleapis.com/css2?family=Noto+Serif:wght@400..700&display=swap" });
    const logoFonts = await page.evaluate(async () => (await document.fonts.load('600 16px "Noto Serif"', "studio OS")).length);
    if (!logoFonts) throw new Error("Noto Serif didn’t load, so the logo would be drawn in another font");
    await page.evaluate(() => document.fonts.ready);
    await page.locator("canvas[data-drawn]").waitFor();
    await page.waitForTimeout(500);
    await sharp(await page.screenshot()).resize(1200, 630).png({ palette: true, quality: 92 }).toFile("public/og-image.png");
  } finally {
    await browser.close();
    close();
  }
  console.log("Pictures saved to public/landing and public/og-image.png. Look at them before you commit, and raise the number after og-image.png in app/layout.tsx.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
