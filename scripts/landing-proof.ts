/** The landing page: its sample shows the idea someone picked at every width, and its words promise only what Studio does. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright";
import postcss from "postcss";
import sharp from "sharp";
import { ideas } from "./fixtures/landing-app";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const NAMES = { A: ideas.a.title, B: ideas.b.title, C: ideas.c.title };
type Letter = keyof typeof NAMES;
const LETTERS = Object.keys(NAMES) as Letter[];

/** What tests of the running app, the canvas or GitHub access did not support. */
const TOO_MUCH = [
  /never (be )?(overwrit|los|chang|touch)/i,
  /(sends?|goes|leaves) nothing|nothing (goes|is sent|leaves)/i,
  /any part of/i,
  /makes three ideas/i,
  /exact file/i,
  /many can be shaped/i,
  /whole choice/i,
  /creative studios|spot is ready/i,
  /works with (claude|codex|cursor|any|every)/i,
];

function overclaims() {
  for (const file of ["components/marketing-cursor/cursor-site.tsx", "components/marketing-cursor/waitlist-dialog.tsx", "app/api/waitlist/notifications.ts", "app/layout.tsx", "app/page.tsx", "app/manifest.ts", "AGENTS.md"]) {
    const promises = file === "AGENTS.md" ? [/never overwrit/i] : TOO_MUCH;
    const text = file === "AGENTS.md" ? read(file).split("\n").filter((line) => line.startsWith("| Ideas in the running app")).join() : read(file);
    assert.ok(text, `${file} has nothing to check`);
    for (const claim of promises) assert.doesNotMatch(text, claim, file);
  }
}

/** The real page and its real styles, without a Next server or a Convex deployment. */
async function site() {
  const script = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client"; import { CursorSite } from "@/components/marketing-cursor/cursor-site"; createRoot(document.querySelector("#root")).render(<CursorSite />);`,
      resolveDir: root, loader: "tsx",
    },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", tsconfig: "tsconfig.json",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, logLevel: "error",
  });
  const css = path.join(root, "app/globals.css");
  const styles = await postcss([tailwind({ base: root })]).process(readFileSync(css, "utf8"), { from: css });
  const files: Record<string, [string, string]> = {
    "/": ["text/html", '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/site.css"><body><div id="root"></div><script src="/site.js"></script>'],
    "/site.css": ["text/css", styles.css],
    "/site.js": ["text/javascript", script.outputFiles[0]!.text],
  };
  const server = createServer((req, res) => {
    const known = files[req.url!];
    if (known) return res.setHeader("Content-Type", known[0]).end(known[1]);
    const picture = /^\/landing\/[\w-]+\.webp$/.test(req.url!) && path.join(root, "public", req.url!);
    if (picture && existsSync(picture)) return res.setHeader("Content-Type", "image/webp").end(readFileSync(picture));
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => { server.close(); server.closeAllConnections(); } };
}

const sample = (page: Page) => page.getByRole("group", { name: /three ideas in a running app/ });
const button = (page: Page, name: string | RegExp) => sample(page).getByRole("button", { name });

/** Picture, words and buttons all have to be about the same idea. */
async function shows(page: Page, letter: Letter, kept: boolean) {
  const narrow = page.viewportSize()!.width < 640;
  const file = `/landing/${narrow ? "phone-" : ""}${kept ? "kept" : "idea"}-${letter.toLowerCase()}.webp`;
  const picture = sample(page).getByRole("img");
  const what = `${letter}${kept ? " kept" : ""} at ${page.viewportSize()!.width}`;
  await page.waitForFunction((want) => [...document.querySelectorAll("img")].some((img) => img.alt && img.complete && img.naturalWidth && img.currentSrc.endsWith(want) && getComputedStyle(img).opacity === "1"), file, { timeout: 5000 })
    .catch(async () => assert.fail(`${what} shows ${await picture.evaluateAll((all) => all.map((img) => (img as HTMLImageElement).currentSrc).join())}, not ${file}`));
  assert.equal(await picture.count(), 1, `${what} has one picture for a screen reader`);
  assert.match(await picture.getAttribute("alt") ?? "", new RegExp(NAMES[letter]), what);
  const names = await sample(page).getByRole("button").evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));
  assert.deepEqual(names, kept ? ["Undo"] : [...LETTERS.map((id) => `Show idea ${id}, ${NAMES[id]}`), `Keep idea ${letter}`], what);
  if (!kept) for (const id of LETTERS) assert.equal(await button(page, new RegExp(`^Show idea ${id}`)).getAttribute("aria-pressed"), String(id === letter), `${what}, ${id}`);
  const heard = await page.getByRole("region", { name: "What your agent hears" }).innerText();
  if (kept) assert.match(heard, new RegExp(`kept ${letter} · ${NAMES[letter]}`), what);
  else assert.doesNotMatch(heard, /The builder kept/, what);
}

/** A thumb lands on a button anywhere in a 44 px square around its middle. */
async function reachable(page: Page) {
  const small = await sample(page).getByRole("button").evaluateAll((all) => all.flatMap((each) => {
    each.scrollIntoView({ block: "center" });
    const { left, top, width, height } = each.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    const missed = [[-21, 0], [21, 0], [0, -21], [0, 21]].filter(([dx, dy]) => document.elementFromPoint(x + dx!, y + dy!)?.closest("button") !== each);
    return missed.length ? [each.getAttribute("aria-label")] : [];
  }));
  assert.deepEqual(small, [], `too small to tap at ${page.viewportSize()!.width}`);
}

const pixels = async (page: Page) => sharp(await sample(page).screenshot()).raw().toBuffer();

async function walk(browser: Browser, url: string) {
  const open = async (options: BrowserContextOptions) => {
    const context = await browser.newContext(options);
    // Nobody joins the real waitlist from here, and no picture waits for another site.
    await context.route(/.*/, (route) => (route.request().url().startsWith(url) && route.request().method() === "GET" ? route.continue() : route.abort()));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await sample(page).waitFor();
    return { context, page, done: async () => { assert.deepEqual(errors, []); await context.close(); } };
  };
  const wide = { width: 1440, height: 900 };
  const narrow = { width: 390, height: 844 };

  // The picked idea stays picked while the window changes size, both ways.
  const desk = await open({ viewport: wide });
  await shows(desk.page, "A", false);
  await button(desk.page, /^Show idea B/).click();
  await shows(desk.page, "B", false);
  await desk.page.setViewportSize(narrow);
  await shows(desk.page, "B", false);
  await button(desk.page, "Keep idea B").click();
  await shows(desk.page, "B", true);
  await desk.page.setViewportSize(wide);
  await shows(desk.page, "B", true);
  await desk.page.setViewportSize(narrow);
  await button(desk.page, "Undo").click();
  await shows(desk.page, "B", false);
  await button(desk.page, /^Show idea C/).click();
  await shows(desk.page, "C", false);
  await desk.page.setViewportSize(wide);
  await shows(desk.page, "C", false);
  const words = await desk.page.locator("body").innerText();
  for (const claim of TOO_MUCH) assert.doesNotMatch(words, claim);
  for (const needed of [/local Git folder/, /files Studio can change/, /reloads by itself/, /agent runs Studio’s helper/, /canvas is a separate place/, /Try a sample/]) assert.match(words, needed);
  await desk.done();

  // The answer is about what was built, so that is what shows with it, also for someone who switched the picture by key.
  const asked = await open({ viewport: wide, reducedMotion: "reduce" });
  await asked.page.getByRole("banner").getByRole("link", { name: "Sign in" }).waitFor();
  const compare = asked.page.getByRole("button", { name: /^Show what you approved/ });
  for (const answer of ["Fix it", "Looks right"]) {
    await compare.press("Enter");
    assert.equal(await compare.getAttribute("aria-pressed"), "true");
    await asked.page.getByRole("button", { name: answer }).click();
    assert.equal(await compare.getAttribute("aria-pressed"), "false", answer);
    await asked.page.getByRole("button", { name: "Ask me again" }).click();
  }
  // The dialog only fades when motion is turned down.
  await asked.page.getByRole("button", { name: "Join waitlist" }).first().click();
  const dialog = asked.page.getByRole("dialog");
  const moved = await dialog.evaluate(async (each) => {
    const seen = new Set<string>();
    for (let frame = 0; frame < 20; frame++) {
      seen.add(getComputedStyle(each).transform);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return [...seen];
  });
  assert.ok(moved.every((each) => each === "none" || each === "matrix(1, 0, 0, 1, 0, 0)"), moved.join());
  await asked.done();

  // A first visit on a phone reaches all three.
  const phone = await open({ viewport: narrow, hasTouch: true, isMobile: true });
  const size = await sample(phone.page).boundingBox();
  for (const letter of ["B", "C", "A"] as const) {
    await button(phone.page, new RegExp(`^Show idea ${letter}`)).tap();
    await shows(phone.page, letter, false);
    await reachable(phone.page);
    await button(phone.page, `Keep idea ${letter}`).tap();
    await shows(phone.page, letter, true);
    await reachable(phone.page);
    await button(phone.page, "Undo").tap();
    await shows(phone.page, letter, false);
  }
  const { width, height } = (await sample(phone.page).boundingBox())!;
  assert.deepEqual([width, height], [size!.width, size!.height], "nothing below the sample moves");
  assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth), 390, "nothing hangs over the side");
  await phone.done();

  // On a slow connection the last picture stays until the next one is there.
  const slow = await open({ viewport: narrow, reducedMotion: "reduce" });
  let arrive = () => {};
  const late = new Promise<void>((resolve) => { arrive = resolve; });
  await slow.context.route(/phone-idea-c/, async (route) => { await late; await route.continue(); });
  await button(slow.page, /^Show idea B/).click();
  await shows(slow.page, "B", false);
  const before = await pixels(slow.page);
  await button(slow.page, /^Show idea C/).click();
  await slow.page.waitForTimeout(100);
  assert.ok(before.equals(await pixels(slow.page)), "B stays while C loads");
  arrive();
  await shows(slow.page, "C", false);
  assert.ok(!before.equals(await pixels(slow.page)));
  assert.equal(await sample(slow.page).getByRole("img").evaluate((img) => parseFloat(getComputedStyle(img).transitionDuration)), 0, "nothing fades when motion is turned down");
  await slow.done();

  // The sample is a light picture in both themes, so the words beside it stay dark.
  const dark = await open({ viewport: narrow });
  const colors = () => dark.page.getByText(/^Try a sample\. Pick/).evaluate((line) => [getComputedStyle(line).color, getComputedStyle(line.parentElement!).backgroundColor]);
  const light = await colors();
  await dark.page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  assert.deepEqual(await colors(), light);
  await dark.done();

  // The keyboard does the same, and stays where it is when Keep turns into Undo.
  for (const viewport of [wide, narrow, { width: 768, height: 900 }]) {
    const keys = await open({ viewport });
    await reachable(keys.page);
    const focused = () => keys.page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    await button(keys.page, /^Show idea A/).focus();
    await keys.page.keyboard.press("Tab");
    await keys.page.keyboard.press("Enter");
    await shows(keys.page, "B", false);
    assert.notEqual(await button(keys.page, /^Show idea B/).evaluate((each) => getComputedStyle(each).outlineStyle), "none", "focus can be seen");
    await keys.page.keyboard.press("Tab");
    await keys.page.keyboard.press("Tab");
    assert.equal(await focused(), "Keep idea B");
    await keys.page.keyboard.press("Space");
    await shows(keys.page, "B", true);
    assert.equal(await focused(), "Undo");
    await keys.page.keyboard.press("Enter");
    await shows(keys.page, "B", false);
    assert.equal(await focused(), "Keep idea B");
    await keys.done();
  }
}

async function main() {
  overclaims();
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") return console.log("SKIP the landing page in a browser (screenshots are off)");
  const executablePath = [process.env.PUPPETEER_EXECUTABLE_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome", chromium.executablePath()].find((file) => file && existsSync(file));
  if (!executablePath) return console.log("SKIP the landing page in a browser (install Chromium or set PUPPETEER_EXECUTABLE_PATH)");
  const { url, close } = await site();
  const browser = await chromium.launch({ executablePath });
  try {
    await walk(browser, url);
  } finally {
    await browser.close();
    close();
  }
  console.log("landing proof passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
