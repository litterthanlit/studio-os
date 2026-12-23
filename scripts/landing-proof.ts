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
  // Each row stands for something the helper really tells the agent.
  const facts = { Part: "It is ${component.name}", File: ", in ${component.file}", Ideas: "Make three ideas that take different approaches.", Kept: "The builder kept ", "In the app": "It is in the app now: ", "Not chosen": "Not chosen: ", Why: "Why: " };
  assert.deepEqual([...demo.matchAll(/<Fact icon=\{\w+\} name="([^"]+)"/g)].map(([, name]) => name), Object.keys(facts));
  for (const [name, said] of Object.entries(facts)) assert.ok(helper.includes(said), `The agent hears “${name}”`);
}

const wide = { width: 1440, height: 900 };
const narrow = { width: 390, height: 844 };

async function walk(browser: Browser, url: string) {
  const open = async (options: BrowserContextOptions, theme = "light") => {
    const context = await browser.newContext({ reducedMotion: "reduce", ...options });
    // Nobody joins the real waitlist from here, and nothing waits for another site.
    await context.route(/.*/, (route) => (route.request().url().startsWith(url) && route.request().method() === "GET" ? route.continue() : route.abort()));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.evaluate((name) => document.documentElement.setAttribute("data-theme", name), theme);
    await page.getByRole("radio", { name: "A · Pads" }).waitFor();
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

    await page.getByRole("slider", { name: "Corners" }).fill("18");
    const kick = sample(page).getByRole("button", { name: "Kick 2" });
    assert.equal(await kick.evaluate((pad) => getComputedStyle(pad).borderRadius), "18px", `the pads follow the slider ${at}`);
    await page.getByRole("radio", { name: "A · Pads · shaped" }).waitFor();
    await kick.click();
    assert.equal(await kick.getAttribute("aria-pressed"), "true");
    await sample(page).getByRole("button", { name: "Faster" }).click();

    await look(page, "B · One wheel").click();
    assert.equal(await sample(page).getByRole("slider", { name: "Tempo" }).inputValue(), "94", "the app keeps its own state between ideas");
    assert.equal(await page.getByRole("slider", { name: "Corners" }).count(), 0);
    assert.equal(await height(page), tall, `nothing moves for B ${at}`);
    await look(page, "Now").click();
    assert.ok(await page.getByRole("button", { name: "Pick an idea" }).isDisabled(), "there is nothing to keep in what is there today");
    await look(page, "C · A rack").click();
    const cut = await sample(page).locator("[data-sample-card]").evaluate((card) => [...card.querySelectorAll("button, input, b, span")].filter((each) => each.getBoundingClientRect().right > card.getBoundingClientRect().right).length);
    assert.equal(cut, 0, `the whole rack fits in its card ${at}`);
    assert.equal(await height(page), tall, `nothing moves for C ${at}`);

    await look(page, "A · Pads").click();
    await page.getByRole("button", { name: "Keep A" }).click();
    assert.match(await sample(page).innerText(), /Kept A · Pads\. Corners 18px\. It’s in app\.css and beat-card\.jsx\./);
    for (const name of ["Kept", "In the app", "Not chosen", "Why"]) assert.equal(await fact(page, name), "Not yet", "the agent hears nothing while it can still be undone");
    await page.getByRole("status").filter({ hasText: "You can still undo it." }).waitFor();
    assert.equal(await height(page), tall, `nothing moves once it is kept ${at}`);
    await page.getByRole("button", { name: "Undo" }).click();
    assert.ok(await page.getByRole("radio", { name: "A · Pads · shaped" }).evaluate((radio) => radio === document.activeElement), "focus follows the undo");

    await page.getByRole("button", { name: "Keep A" }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Why this one? (optional)");
    await page.keyboard.type("I can play it without reading");
    await page.keyboard.press("Enter");
    await page.getByRole("status").filter({ hasText: "Passed to your agent" }).waitFor();
    assert.equal(await fact(page, "Kept"), "A · Pads, Corners 18px");
    assert.equal(await fact(page, "In the app"), "app.css, beat-card.jsx");
    assert.equal(await fact(page, "Not chosen"), "One wheel, A rack");
    assert.equal(await fact(page, "Why"), "I can play it without reading");
    assert.equal(await height(page), tall, `nothing moves once the agent knows ${at}`);
    await page.getByRole("button", { name: "Try the sample again" }).click();
    assert.equal(await page.getByRole("slider", { name: "Corners" }).inputValue(), "9");

    const text = await page.locator("body").innerText();
    for (const claim of TOO_MUCH) assert.doesNotMatch(text, claim);
    for (const needed of [/local Git folder/, /reloads by itself/, /tested ideas in the running app in Chrome on Linux/, /doesn’t save the ideas you keep/]) assert.match(text, needed);
    await done();
  };

  const keyboard = async () => {
    const { page, done } = await open({ viewport: wide });
    const pad = (name: string) => sample(page).getByRole("button", { name, exact: true });
    await pad("Play").focus();
    await page.keyboard.press("Tab");
    assert.ok(await pad("Kick 1").evaluate((each) => each === document.activeElement));
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    assert.equal(await pad("Snare 2").getAttribute("aria-pressed"), "true");
    await page.keyboard.press("Tab");
    assert.ok(await page.getByRole("radio", { name: "A · Pads" }).evaluate((radio) => radio === document.activeElement), "32 pads take one Tab");
    await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "Keep B" }).waitFor();
    await done();
  };

  const lookRight = async () => {
    const { page, done } = await open({ viewport: wide });
    const demo = page.getByRole("group", { name: /compare a result/ });
    const picture = demo.getByRole("button", { name: /^Show what you approved/ });
    const size = () => demo.locator("[data-sample-card] strong").evaluate((tempo) => getComputedStyle(tempo).fontSize);
    const [built, approved] = ["30px", "42px"];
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

  /** Each choice opens three versions that share one state, and the lines add up to what the words say. */
  const choices = async () => {
    const { page, done } = await open({ viewport: wide });
    const art = page.getByRole("figure", { name: "An example project’s choices" });
    const drawing = art.locator("svg:visible").first();
    const passed = (await art.getByText(/^\d+ passed over$/).innerText()).split(" ")[0];
    assert.equal(await drawing.locator("g g path").count(), Number(passed), "one gray line for every idea passed over");
    assert.match(await art.innerText(), /A made-up example\./);

    const version = (name: string) => art.getByRole("group", { name: new RegExp(`^${name}, `) });
    await version("Faders").getByRole("slider", { name: "Voice" }).fill("90");
    assert.equal(await version("Bars").getByRole("slider", { name: "Voice" }).inputValue(), "90", "the versions show the same levels");
    await art.getByRole("radio", { name: "Levels" }).focus();
    await page.keyboard.press("ArrowRight");
    await version("One octave").getByRole("button", { name: "D♯" }).click();
    assert.equal(await version("A circle").getByRole("button", { name: "D♯" }).getAttribute("aria-pressed"), "true", "the versions show the same key");
    await page.keyboard.press("Tab");
    await art.getByRole("radio", { name: "Export" }).check({ force: true });
    await version("A list").getByRole("button", { name: /^Stems/ }).click();
    assert.match(await version("A record").innerText(), /16 MB/, "the versions show the same format");
    for (const name of ["Tempo", "Levels", "Key", "Export"]) {
      await art.getByRole("radio", { name, exact: true }).check({ force: true });
      const [open, words] = [await drawing.locator("g[class*=open] path").count(), await art.locator("dl").innerText()];
      assert.match(words, new RegExp(`\\b${open - 2} ideas from earlier rounds`), `${name} has a line for each idea it names`);
    }
    await done();
  };

  /** Nothing hangs over the side, everything a thumb needs is big enough, and Studio's text can be read. */
  const fits = async (width: number, theme: string) => {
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
    ...[320, 390, 768, 1024, 1440, 1920].map((width) => fits(width, "light")),
    fits(1440, "dark"),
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
