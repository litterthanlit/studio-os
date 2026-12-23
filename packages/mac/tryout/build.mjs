// Writes dist/tryout.html: Studio's Mac window as one page that needs no network. From the repo root:
//   npm --prefix packages/mac run tryout
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { buildUi } from "../src/ui/build.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)("playwright");
const read = (file) => readFileSync(path.join(here, file), "utf8");

async function script(entry, define) {
  const { outputFiles } = await build({
    entryPoints: [path.join(here, entry)], write: false,
    bundle: true, minify: true, format: "iife", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', ...define },
    logLevel: "warning",
  });
  return outputFiles[0].text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
}

/** Puts each part where the page names it. A function, because a replacement can hold a `$`. */
const fill = (page, parts) => Object.entries(parts).reduce((text, [name, part]) => text.replace(`/*${name}*/`, () => part), page);

/** The shop, with the page layer in it. It is in a frame here, which the layer otherwise stays out of. */
const shopPage = async (font, pictures) => fill(read("shop.html"), {
  FONT: `@font-face{font-family:Geist;src:url(${font}) format("woff2");font-weight:100 900}`,
  CSS: read("shop.css"),
  SCRIPT: await script("shop.ts", { PICTURES: JSON.stringify(pictures), "window.top": "window" }),
});

/** A picture of every idea for its card, taken from the shop itself. */
async function photograph(shop) {
  const browser = await chromium.launch(existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium" } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 740 }, reducedMotion: "reduce" });
    await page.setContent(shop);
    await page.evaluate(() => document.fonts.ready);
    const pictures = {};
    for (const [thing, of] of [["button", ".order"], ["title", "h1"], ["bag", ".stage"]]) for (const idea of ["now", "a", "b", "c"]) {
      const clip = await page.evaluate(([thing, idea, of]) => {
        const { dataset } = document.documentElement;
        for (const each of ["button", "title", "bag"]) delete dataset[each];
        if (idea !== "now") dataset[thing] = idea;
        const element = document.querySelector(of);
        // Nothing around it. A title is as wide as its line, so its words are measured, with room for what is drawn after them.
        document.body.style.visibility = "hidden";
        element.style.visibility = "visible";
        const words = document.createRange();
        words.selectNodeContents(element);
        const { x, y, width, height } = (thing === "title" && idea !== "c" ? words : element).getBoundingClientRect();
        const room = thing === "bag" ? 0 : 14;
        return { x: Math.max(0, x - room), y: y - room, width: width + room * 2 + (thing === "title" && idea === "b" ? 54 : 0), height: height + room * 2 };
      }, [thing, idea, of]);
      const png = (await page.screenshot({ clip })).toString("base64");
      pictures[`${thing}-${idea}`] = await page.evaluate(async ([png, of]) => {
        document.querySelector(of).style.visibility = "";
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const scale = Math.min(1, 320 / image.width);
        const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/png").split(",")[1];
      }, [png, of]);
    }
    return pictures;
  } finally {
    await browser.close();
  }
}

export async function buildTryout({ out }) {
  const ui = await mkdtemp(path.join(tmpdir(), "studio-tryout-"));
  try {
    await buildUi({ out: ui });
    const font = (name) => `data:font/woff2;base64,${readFileSync(path.join(ui, "fonts", name)).toString("base64")}`;
    const css = readFileSync(path.join(ui, "ui.css"), "utf8").replace(/url\(["']?[^)"']*?([\w-]+\.woff2)["']?\)/g, (_, name) => `url(${font(name)})`);
    const geist = font("Geist-Variable.woff2");
    const shop = await shopPage(geist, await photograph(await shopPage(geist, {})));
    await mkdir(out, { recursive: true });
    const file = path.join(out, "tryout.html");
    await writeFile(file, fill(read("page.html"), { UI: css, CSS: read("page.css"), MAIN: await script("main.tsx", { SHOP: JSON.stringify(shop) }) }));
    return file;
  } finally {
    await rm(ui, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(await buildTryout({ out: path.join(here, "dist") }));
