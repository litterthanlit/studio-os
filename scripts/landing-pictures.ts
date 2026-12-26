/**
 * Takes the landing page's product pictures by running the real helper in a small sample app.
 * Run `npm run landing:pictures` when Studio's panels change, then look at the pictures before committing them.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { chromium } from "playwright";
import sharp from "sharp";
import { describeDifference } from "../lib/verify/picture-difference";
import { APP, css, ideas } from "./fixtures/landing-app";
import { openApp } from "./ideas-proof";

const root = process.cwd();
const out = path.join(root, "public/landing");
const scale = 2;
type Box = { x: number; y: number; width: number; height: number };
const save = (png: Buffer, name: string, crop?: Box) => {
  const picture = sharp(png);
  if (crop) picture.extract({ left: crop.x * scale, top: crop.y * scale, width: crop.width * scale, height: crop.height * scale });
  return picture.webp({ quality: 88 }).toFile(path.join(out, `${name}.webp`));
};

const IDS = ["a", "b", "c"] as const;
const asked = "I want to play it, not fill in a form";

/** Points at the beat card, asks, tries each idea and keeps it. Returns where Studio's buttons are in each picture. */
async function tryIdeas(size: { width: number; height: number }, phone: boolean) {
  const { app, page, agent, me, close } = await openApp(APP, `landing${process.pid}${phone ? "p" : ""}`, {
    window: { viewport: size, deviceScaleFactor: scale },
    csp: "default-src 'self' 'unsafe-inline' data:; frame-src *",
  });
  const name = (picture: string) => (phone ? `phone-${picture}` : picture);
  const settled = async () => { await page.waitForTimeout(900); return page.screenshot(); };
  const button = async (role: string, label: RegExp, height: number): Promise<Box> => {
    const { left, right, y } = (await me.find(role, label))!;
    return { x: Math.round(left), y: Math.round(y - height / 2), width: Math.round(right - left), height };
  };
  /** On a phone the cards don’t all fit. This swipes them so that part of every idea stays in reach: A first, B in the middle, C last. */
  const swipeTo = async (id: (typeof IDS)[number]) => {
    if (!phone || await me.has("button", /^Show the pictures$/)) return;
    const { left, right, y } = (await me.find("radio", new RegExp(ideas[id].title)))!;
    await page.mouse.move(size.width / 2, y);
    await page.mouse.wheel({ a: left - 24, b: (left + right - size.width) / 2, c: size.width }[id], 0);
    await page.waitForTimeout(400);
  };
  /** Where the three cards are, without the parts that are swiped away. */
  const cards = async (): Promise<Record<string, Box>> => {
    const at: Record<string, Box> = {};
    // Studio folds the pictures away when they would cover the idea.
    const folded = await me.has("button", /^Show the pictures$/);
    for (const id of IDS) at[id] = await button("radio", new RegExp(ideas[id].title), folded ? (phone ? 44 : 36) : phone ? 90 : 112);
    if (!phone || folded) return at;
    const [from, to] = [20, size.width - 20];
    for (const box of Object.values(at)) {
      const end = Math.min(box.x + box.width, to);
      box.x = Math.max(box.x, from);
      box.width = end - box.x;
      if (box.width < 48) throw new Error("A card is out of reach on a phone. Change how far the strip is swiped.");
    }
    return at;
  };
  try {
    await agent(1);
    const card = (await page.locator(".beat").boundingBox())!;
    await me.click("button", /^Change something$/);
    await me.hears(/Click anything/);
    await page.mouse.click(card.x + card.width - 60, card.y + 12);
    await me.find("dialog", /^Change/);
    await page.keyboard.type(asked);
    if (!phone) await save(await settled(), "ask", { x: 0, y: 98, width: 800, height: 600 });
    const brief = agent();
    await page.keyboard.press("Enter");
    const folder = /Look at it first: (\S+)\/now\.png/.exec(await brief)![1]!;
    for (const id of IDS) {
      const { title, summary, controls, jsx, css: styles } = ideas[id];
      app.write(`${folder}/${id}/src/beat-card.jsx`, jsx);
      app.write(`${folder}/${id}/src/app.css`, css + styles);
      app.write(`${folder}/${id}/idea.json`, JSON.stringify({ title, summary, controls }));
    }
    // The agent takes the small pictures of its ideas while it waits.
    await agent(4);
    for (const id of IDS) await me.find("radio", new RegExp(ideas[id].title));

    const spots: Record<string, Record<string, Box>> = {};
    for (const id of ["c", "b", "a"] as const) {
      await swipeTo(id);
      await me.click("radio", new RegExp(ideas[id].title));
      await page.waitForTimeout(1300);
      if (id === "a") {
        const part = (await page.locator(".beat").boundingBox())!;
        const x = part.x + part.width * 0.55;
        await page.mouse.move(x, part.y + 110);
        await page.mouse.down();
        await page.mouse.move(x + 4, part.y + 155, { steps: 10 });
        if (!phone) await save(await settled(), "shape", { x: 0, y: 98, width: 800, height: 600 });
        await page.mouse.up();
        await page.waitForTimeout(300);
      }
      await swipeTo(id);
      await page.mouse.move(5, 5);
      const shown = await settled();
      await save(shown, name(`idea-${id}`));
      const place = (await page.locator(".beat").boundingBox())!;
      if (!phone) await save(shown, `card-${id}`, { x: Math.round(place.x), y: Math.round(place.y), width: Math.round(place.width) - 1, height: Math.round(place.height) });
      const at: Record<string, Box> = { keep: await button("button", /^Keep [ABC]$/, 36), ...(await cards()) };
      await me.click("button", /^Keep [ABC]$/);
      await me.hears(/^Kept /);
      await page.mouse.move(5, 5);
      const kept = await settled();
      await save(kept, name(`kept-${id}`));
      if (id === "a" && !phone) await save(kept, "keep", { x: 120, y: 200, width: 800, height: 600 });
      at.undo = await button("button", /^Undo$/, 36);
      spots[id] = at;
      if (id !== "a") {
        await me.click("button", /^Undo$/);
        await me.find("radio", new RegExp(ideas.a.title));
      }
    }
    return { ...size, spots };
  } finally {
    await close();
  }
}

/** What was approved, beside a build that got two things slightly wrong. Studio's own comparison finds where. */
async function compare() {
  const code = buildSync({
    stdin: { contents: APP["src/app.jsx"].replace('import { BeatCard } from "./beat-card";', "") + ideas.a.jsx.replaceAll("export ", ""), resolveDir: root, loader: "jsx" },
    bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0]!.text;
  const wrong = ".bpm strong{font-size:32px;font-weight:700;letter-spacing:0}.go{border-radius:4px;background:#1a56dc}";
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH });
  const take = async (width: number, height: number, name: string, extra: string) => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
    await page.setContent(`<style>${css}${ideas.a.css}:root{--tune-round:14px}${extra}</style><div id="root"></div>`);
    await page.addScriptTag({ content: code });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    await save(await page.screenshot(), name);
    const { data, info } = await sharp(await page.screenshot({ scale: "css" })).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
  };
  const pair = async (width: number, height: number, prefix: string) => {
    const approved = await take(width, height, `${prefix}approved`, "");
    const built = await take(width, height, `${prefix}built`, wrong);
    return { width, height, ...describeDifference(approved, built) };
  };
  try {
    return { wide: await pair(1160, 620, ""), phone: await pair(390, 660, "phone-") };
  } finally {
    await browser.close();
  }
}

/** The picture other sites show beside a link to Studio. */
async function linkPicture() {
  const file = async (name: string, type: string) => `data:${type};base64,${(await sharp(path.join(root, name), { density: 300 }).png().toBuffer()).toString("base64")}`;
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await page.setContent(`<style>${css.slice(0, css.indexOf("}") + 1)}
      *{box-sizing:border-box;margin:0}body{width:1200px;height:630px;overflow:hidden;background:#fff;color:#18181b;font-family:Geist;display:grid;grid-template-columns:520px 1fr}
      .words{padding:56px;display:flex;flex-direction:column}.words img{height:36px;width:55px}h1{font-size:64px;line-height:1.02;font-weight:500;letter-spacing:-.045em;margin-top:auto}p{font-size:25px;line-height:1.3;font-weight:500;letter-spacing:-.015em;margin-top:20px;color:#3f3f46;text-wrap:balance}
      .app{background:#f1f1f2;overflow:hidden;position:relative}.app img{position:absolute;left:0;top:0;height:630px}</style>
      <div class="words"><img src="${await file("public/studio-os-mark.svg", "image/png")}"><h1>Build software, visually.</h1><p>With the coding agent you already love.</p></div>
      <div class="app"><img src="${await file("public/landing/idea-a.webp", "image/png")}"></div>`);
    await page.evaluate(() => document.fonts.ready);
    writeFileSync(path.join(root, "public/og-image.png"), await sharp(await page.screenshot()).png({ palette: true, quality: 92 }).toBuffer());
  } finally {
    await browser.close();
  }
}

async function main() {
  mkdirSync(out, { recursive: true });
  const wide = await tryIdeas({ width: 1040, height: 800 }, false);
  const phone = await tryIdeas({ width: 390, height: 700 }, true);
  const difference = await compare();
  await linkPicture();
  writeFileSync(path.join(root, "components/marketing-cursor/pictures.json"), `${JSON.stringify({ ideas: { wide, phone }, difference }, null, 2)}\n`);
  console.log("Landing page pictures saved to public/landing. Look at them before you commit.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
