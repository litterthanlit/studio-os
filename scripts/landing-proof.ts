/** The landing page: its sample works as Studio does, at every width and by keyboard, and its words promise only what Studio does. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright";
import { landingSite } from "./fixtures/landing-site";

const read = (file: string) => readFileSync(file, "utf8");

/** What tests of the running app, the canvas or GitHub access did not support. */
const TOO_MUCH = [
  /never (be )?(overwrit|los|chang|touch)/i,
  /(sends?|goes|leaves) nothing|nothing (goes|is sent|leaves)/i,
  /any part of/i,
  /makes three ideas/i,
  /exact file/i,
  /whole choice/i,
  /works with (claude|codex|cursor|any|every)/i,
  /your spot|invite/i,
  /creative (studios|professionals)/i,
];

function words() {
  for (const file of ["components/marketing-cursor/cursor-site.tsx", "components/marketing-cursor/waitlist-dialog.tsx", "app/layout.tsx", "app/page.tsx", "app/manifest.ts", "app/api/waitlist/notifications.ts"]) {
    for (const claim of TOO_MUCH) assert.doesNotMatch(read(file), claim, file);
  }
  // The sample's words are the product's own. When one changes there, it has to change here.
  const demo = read("components/marketing-cursor/idea-demo.tsx");
  const panel = read("packages/connect/src/page-layer.ts");
  const helper = read("packages/connect/src/ideas.ts");
  for (const said of ["Why this one? (optional)", "This is how it is today.", " · shaped", "It’s in "]) {
    assert.ok(demo.includes(said) && panel.includes(said), `The panel and the sample both say “${said}”`);
  }
  // The panel has the helper's own colors, light and dark.
  const colors = (css: string, start: string) => Object.fromEntries([...css.slice(css.indexOf(start)).split("}")[0]!.matchAll(/--([\w-]+):\s*([^;}]+)/g)].map(([, name, value]) => [name, value!.trim()]));
  const styles = read("components/marketing-cursor/idea-demo.module.css");
  for (const [mine, theirs] of [["\n.dock { --panel", ".all{--panel"], [':global([data-theme="dark"]) .dock {', ".all.dark{--panel"]] as const) {
    const [here, there] = [colors(styles, mine), colors(panel, theirs)];
    for (const name of ["panel", "group", "fill", "text", "second", "muted", "ink", "on", "tint"]) assert.equal(here[name], there[name], `The panel and the sample share ${name}`);
    assert.deepEqual([here.mark, here.lift], [there.accent, there.shadow]);
  }
  // Each row stands for something the helper really tells the agent.
  const facts = { Part: "It is ${component.name}", File: ", in ${component.file}", Ideas: "Make three ideas that take different approaches.", Kept: "The builder kept ", "In the app": "It is in the app now: ", "Not chosen": "Not chosen: ", Why: "Why: " };
  assert.deepEqual([...demo.matchAll(/<Fact icon=\{\w+\} name="([^"]+)"/g)].map(([, name]) => name), Object.keys(facts));
  for (const [name, said] of Object.entries(facts)) assert.ok(helper.includes(said), `The agent hears “${name}”`);
}

const wide = { width: 1440, height: 900 };
const narrow = { width: 390, height: 844 };

async function walk(browser: Browser, url: string) {
  const open = async (options: BrowserContextOptions, theme: "light" | "dark" = "light", noRecord = false) => {
    const context = await browser.newContext({ reducedMotion: "reduce", colorScheme: theme, ...options });
    // Nobody joins the real waitlist from here, and nothing waits for another site.
    await context.route(/.*/, (route) => (route.request().url().startsWith(url) && route.request().method() === "GET" ? route.continue() : route.abort()));
    if (noRecord) await context.route("**/*.bin", (route) => route.abort());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.getByRole("radio", { name: "A · Galaxy" }).waitFor();
    await page.locator(`html[data-theme="${theme}"]`).waitFor();
    return { page, done: async () => { assert.deepEqual(errors, []); await context.close(); } };
  };
  const sample = (page: Page) => page.getByRole("group", { name: /three ideas in a running app/ });
  const agent = (page: Page) => page.getByRole("region", { name: "What your agent hears" });
  /** What a row of the agent's list says, or "Not yet". */
  const fact = (page: Page, name: string) => agent(page).locator("dl > div", { has: page.locator("dt", { hasText: name }) }).locator("dd").innerText();
  const look = (page: Page, name: string) => page.locator("label", { hasText: name }).first();
  const height = async (page: Page) => (await sample(page).boundingBox())!.height;

  const journey = async (options: BrowserContextOptions) => {
    const { page, done } = await open(options);
    const at = `at ${options.viewport!.width}`;
    const tall = await height(page);

    const canvas = sample(page).locator("canvas[data-drawn]");
    await canvas.waitFor();
    /** Only the drawing, without the panel and controls over it, once it has settled. */
    const picture = async () => (await canvas.screenshot({ style: "[data-dock], [data-ui] { opacity: 0 !important }" })).toString("base64");
    const drawing = async () => {
      let [before, now] = ["", await picture()];
      while (before !== now) [before, now] = [now, await picture()];
      return now;
    };
    const others = async () => {
      const seen = [];
      for (const name of ["Now", "B · Climb"]) {
        await look(page, name).click();
        seen.push(await drawing());
      }
      await look(page, "A · Galaxy").click();
      return seen;
    };
    const untouched = await others();
    const first = await drawing();
    await page.getByRole("slider", { name: "Grain" }).fill("5");
    await page.getByRole("slider", { name: "Coil" }).fill("30");
    assert.ok((await others()).every((seen, i) => seen === untouched[i]), `shaping one idea leaves the others alone ${at}`);
    await page.getByRole("slider", { name: "Grain" }).fill("2");
    await page.getByRole("radio", { name: "A · Galaxy · shaped" }).waitFor();
    const coiled = await drawing();
    assert.notEqual(coiled, first, `the galaxy follows the slider ${at}`);
    await sample(page).getByRole("slider", { name: "Year" }).fill("3");
    assert.notEqual(await drawing(), coiled, `one year lights up ${at}`);

    await look(page, "B · Climb").click();
    assert.equal(await sample(page).getByRole("slider", { name: "Year" }).inputValue(), "3", "the app keeps its own state between ideas");
    assert.equal(await page.getByRole("slider", { name: "Coil" }).count(), 0);
    assert.equal(await height(page), tall, `nothing moves for B ${at}`);
    await look(page, "Now").click();
    assert.ok(await page.getByRole("button", { name: "Pick an idea" }).isDisabled(), "there is nothing to keep in what is there today");
    await look(page, "C · Calendar").click();
    assert.ok(await sample(page).getByRole("button", { name: "Turn" }).isDisabled(), "a calendar has nothing to turn");
    assert.equal(await height(page), tall, `nothing moves for C ${at}`);

    await look(page, "A · Galaxy").click();
    await page.getByRole("button", { name: "Keep A" }).click();
    assert.match(await sample(page).innerText(), /Kept A · Galaxy\. Coil 30%\. It’s in app\.css and weather-field\.jsx\./);
    for (const name of ["Kept", "In the app", "Not chosen", "Why"]) assert.equal(await fact(page, name), "Not yet", "the agent hears nothing while it can still be undone");
    await page.getByRole("status").filter({ hasText: "You can still undo it." }).waitFor();
    assert.equal(await height(page), tall, `nothing moves once it is kept ${at}`);
    await page.getByRole("button", { name: "Undo" }).click();
    assert.ok(await page.getByRole("radio", { name: "A · Galaxy · shaped" }).evaluate((radio) => radio === document.activeElement), "focus follows the undo");

    await page.getByRole("button", { name: "Keep A" }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Why this one? (optional)");
    await page.keyboard.type("I can see the years turn");
    await page.keyboard.press("Enter");
    await page.getByRole("status").filter({ hasText: "Passed to your agent" }).waitFor();
    assert.equal(await fact(page, "Kept"), "A · Galaxy, Coil 30%");
    assert.equal(await fact(page, "In the app"), "app.css, weather-field.jsx");
    assert.equal(await fact(page, "Not chosen"), "Climb, Calendar");
    assert.equal(await fact(page, "Why"), "I can see the years turn");
    assert.equal(await height(page), tall, `nothing moves once the agent knows ${at}`);
    await page.getByRole("button", { name: "Try the sample again" }).click();
    assert.equal(await page.getByRole("slider", { name: "Coil" }).inputValue(), "17");

    const text = await page.locator("body").innerText();
    for (const claim of TOO_MUCH) assert.doesNotMatch(text, claim);
    for (const needed of [/local Git folder/, /reloads by itself/, /tested ideas in the running app in Chrome on Linux/, /doesn’t save the ideas you keep/]) assert.match(text, needed);
    await done();
  };

  const keyboard = async () => {
    const { page, done } = await open({ viewport: wide });
    await sample(page).locator("canvas[data-drawn]").waitFor();
    await sample(page).getByRole("slider", { name: "Year" }).focus();
    await page.keyboard.press("ArrowRight");
    await sample(page).getByText("2015", { exact: true }).waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await sample(page).getByRole("button", { name: "Stop turning" }).waitFor();
    await page.keyboard.press("Space");
    await sample(page).getByRole("button", { name: "Turn", exact: true }).waitFor();
    await page.keyboard.press("Tab");
    assert.ok(await page.getByRole("radio", { name: "A · Galaxy" }).evaluate((radio) => radio === document.activeElement), "the ideas come next");
    await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "Keep B" }).waitFor();
    await done();
  };

  const lookRight = async () => {
    const { page, done } = await open({ viewport: wide });
    const demo = page.getByRole("group", { name: /compare a result/ });
    const picture = demo.getByRole("button", { name: /^Show what you approved/ });
    const size = () => demo.locator("[data-ui] strong").evaluate((tempo) => getComputedStyle(tempo).fontSize);
    const [built, approved] = ["15px", "20px"];
    assert.equal(await size(), built);
    await picture.hover();
    await page.mouse.down();
    assert.equal(await size(), approved);
    await page.mouse.up();
    assert.equal(await size(), built);
    await picture.focus();
    await page.keyboard.press("Enter");
    assert.equal(await size(), approved);
    await demo.getByRole("button", { name: "Fix it" }).click();
    assert.equal(await size(), built, "an answer is about what was built, so that is what shows");
    assert.match(await demo.getByRole("status").innerText(), /go to your agent/);
    await done();
  };

  /** Each choice opens three versions that share one state, on the real record. */
  const choices = async () => {
    const { page, done } = await open({ viewport: wide });
    const card = page.getByRole("figure", { name: "Four choices from an example project" });
    assert.match(await card.innerText(), /The choices are made up\. The weather is real/);
    const version = (name: string) => card.getByRole("group", { name: new RegExp(`^${name}, `) });
    await version("Rings").getByRole("slider", { name: "Year" }).fill("2");
    assert.equal(await version("Grid").getByRole("button", { name: "2017" }).getAttribute("aria-pressed"), "true", "the versions show the same year");
    await card.getByRole("radio", { name: "The years" }).focus();
    await page.keyboard.press("ArrowRight");
    const date = await version("Clock").locator("div > span").last().innerText();
    await version("Table").getByRole("button", { name: "The day after" }).click();
    assert.notEqual(await version("Clock").locator("div > span").last().innerText(), date, "the versions show the same day");
    await card.getByRole("radio", { name: "The colors" }).check({ force: true });
    await version("Swatches").getByRole("button", { name: "Hot" }).click();
    assert.match(await version("Hours").innerText(), /32°/, "the versions show the same temperature");
    await card.getByRole("radio", { name: "The shape" }).check({ force: true });
    assert.equal(await version("Galaxy").locator("img").count(), 1);
    await done();
  };

  /** Without WebGL or the record, a picture of each idea stands in and choosing still works. */
  const withoutDrawing = async () => {
    const { page, done } = await open({ viewport: wide }, "light", true);
    await look(page, "B · Climb").click();
    await sample(page).locator('[data-sample-card] img[src$="card-b.webp"]').waitFor();
    await page.getByRole("button", { name: "Keep B" }).click();
    await done();
  };

  /** The page follows the system as it changes, until someone has chosen a theme in the app. */
  const theme = async () => {
    const { page, done } = await open({ viewport: wide }, "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator('html[data-theme="light"]').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("theme")), null, "following the system is not a choice, so the app keeps its own default");
    await page.evaluate(() => localStorage.setItem("theme", "dark"));
    await page.reload();
    await page.locator('html[data-theme="dark"]').waitFor();
    await page.getByRole("radio", { name: "A · Galaxy" }).waitFor();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark", "a chosen theme wins");
    await done();
  };

  /** Nothing hangs over the side, everything a thumb needs is big enough, and Studio's text can be read. */
  const fits = async (width: number, theme: "light" | "dark") => {
    const { page, done } = await open({ viewport: { width, height: 900 }, hasTouch: width < 640, isMobile: width < 640 }, theme);
    const at = `at ${width}, ${theme}`;
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `nothing hangs over the side ${at}`);
    assert.equal(await page.getByRole("banner").count(), 1);
    assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
    if (width < 640) {
      const small = await page.locator("[data-surface=shell] button:not([aria-pressed]), [data-surface=shell] a").evaluateAll((all) => all.filter((each) => {
        const box = each.getBoundingClientRect();
        return !each.closest("[inert]") && box.height < 40;
      }).map((each) => each.textContent || each.getAttribute("aria-label")));
      assert.deepEqual(small, [], `too small to tap ${at}`);
    }
    await page.getByRole("button", { name: "Join waitlist" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.evaluate((each) => getComputedStyle(each).transform), "none", "the window doesn’t slide when motion is turned down");
    await done();
  };

  await Promise.all([
    journey({ viewport: wide }),
    journey({ viewport: narrow, hasTouch: true, isMobile: true }),
    keyboard(),
    lookRight(),
    choices(),
    withoutDrawing(),
    theme(),
    ...[320, 390, 768, 1024, 1440, 1920].map((width) => fits(width, "light")),
    ...[390, 1440].map((width) => fits(width, "dark")),
  ]);
}

async function main() {
  words();
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") return console.log("SKIP the landing page in a browser (STUDIO_OS_DISABLE_SCREENSHOT)");
  const executablePath = [process.env.PUPPETEER_EXECUTABLE_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome", chromium.executablePath()].find((file) => file && existsSync(file));
  if (!executablePath) return console.log("SKIP the landing page in a browser (install Chromium or set PUPPETEER_EXECUTABLE_PATH)");
  const { url, close } = await landingSite();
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
