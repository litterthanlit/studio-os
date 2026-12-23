/**
 * The Mac app's interface, built as the app builds it and played by its stand-in in Chromium.
 *
 *   npx tsx scripts/mac-interface-proof.tsx
 *   SHOTS=/some/folder npx tsx scripts/mac-interface-proof.tsx   # also writes a picture of every state
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright";
import type { Shown } from "../packages/mac/src/shared";
import type { standIn, STATES } from "../packages/mac/src/ui/stand-in";
import { tryoutChecks } from "./mac-tryout";

type StandIn = ReturnType<typeof standIn>;
type Name = keyof typeof STATES;
declare global {
  interface Window { standIn: StandIn; walks?: boolean; scene: (name: string, more?: Partial<Shown>) => void }
}

const root = path.resolve(__dirname, "..");
const ORIGIN = "https://studio.test/";
const SHOTS = process.env.SHOTS;

const AGENT_OUTPUT = [
  "\x1b[1m\x1b[34m✻\x1b[0m\x1b[1m Claude Code\x1b[0m\r\n",
  "\x1b[90m  ~/Projects/shop\x1b[0m\r\n\r\n",
  "> Wait for ideas from Studio and make them.\r\n\r\n",
  "\x1b[32m●\x1b[0m I’ll wait for what you point at.\r\n",
  "  \x1b[90m└ studio-os ideas --project mac4f1c9a02b7de\x1b[0m\r\n\r\n",
  "\x1b[33m Do you want to run this command?\x1b[0m\r\n",
  "\x1b[36m ❯ 1. Yes\x1b[0m\r\n   2. No, and tell Claude what to do differently\r\n",
].join("");
const APP_OUTPUT = "\r\n> shop@0.1.0 dev\r\n> next dev\r\n\r\n\x1b[32m ✓\x1b[0m Starting...\r\n\x1b[36m   ▲ Next.js 16.4.6\x1b[0m\r\n   - Local:        http://localhost:3000\r\n \x1b[32m✓\x1b[0m Compiling /\r\n";

async function main() {
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") return console.log("[proof] mac interface skipped (STUDIO_OS_DISABLE_SCREENSHOT=true)");
  if (!existsSync(path.join(root, "packages/mac/node_modules/@xterm/xterm"))) return console.log("[proof] mac interface skipped (packages/mac is not installed)");
  const { chromium } = await import("playwright");
  const { build } = await import("esbuild");
  const { buildUi } = await import("../packages/mac/src/ui/build.mjs");
  const { terminalTheme, colors } = await import("../packages/mac/src/ui/tokens");

  const out = await mkdtemp(path.join(tmpdir(), "studio-mac-ui-"));
  await buildUi({ out });
  const { outputFiles } = await build({
    stdin: {
      contents: `import { standIn, START, STATES } from "./stand-in";
        const stand = standIn(START, { walks: Boolean(window.walks) });
        window.studio = stand.bridge;
        window.standIn = stand;
        window.scene = (name, more) => stand.show({ ...START, ...STATES[name], ...more });`,
      resolveDir: path.join(root, "packages/mac/src/ui"),
    },
    bundle: true, format: "iife", write: false,
  });

  const browser = await chromium.launch(existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium" } : {});
  const complaints: string[] = [];
  const open = async (width = 1200, height = 800, colorScheme: "light" | "dark" = "light", walks = false) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on("console", (message) => { if (["error", "warning"].includes(message.type())) complaints.push(message.text()); });
    page.on("pageerror", (error) => complaints.push(error.message));
    // tsx names every function, including the ones sent into the page.
    await page.addInitScript(`globalThis.__name = (value) => value; window.walks = ${walks};`);
    await page.addInitScript(outputFiles[0].text);
    await page.route(`${ORIGIN}**`, async (route) => {
      const file = new URL(route.request().url()).pathname.slice(1);
      const type = { html: "text/html", js: "text/javascript", css: "text/css", woff2: "font/woff2" }[file.split(".").at(-1)!];
      if (!type || !existsSync(path.join(out, file))) return route.fulfill({ status: 404 });
      await route.fulfill({ contentType: type, body: await readFile(path.join(out, file)) });
    });
    await page.goto(`${ORIGIN}index.html`);
    await page.locator("header").waitFor();
    return page;
  };
  const scene = async (page: Page, name: Name, more?: Partial<Shown>) => {
    await page.evaluate(([name, more]) => window.scene(name, more), [name, more] as const);
    // Drawn, and whatever that set off has happened.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
    await page.evaluate(() => document.fonts.ready);
  };
  const asked = (page: Page) => page.evaluate(() => window.standIn.asked.filter(([name]) => name !== "size"));
  const forget = (page: Page) => page.evaluate(() => { window.standIn.asked.length = 0; });
  const does = async (page: Page, act: () => Promise<unknown>, expected: unknown[][]) => {
    await forget(page);
    await act();
    assert.deepEqual(await asked(page), expected);
  };
  const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
  const shown = (page: Page, text: string | RegExp) => page.getByText(text).first().waitFor({ state: "visible", timeout: 3000 });

  try {
    // The first run and its light have pages of their own, so they needn't wait for the rest.
    const apart = Promise.all([firstRun({ open, scene, asked, forget, does, button, colors }), firstLight({ open, scene, asked, forget, does, button, colors })]);
    apart.catch(() => undefined);
    const page = await open();

    // Every state renders.
    const says: Record<Exclude<Name, "setup-done">, string | RegExp> = {
      "none": "Open your app", "none-first-time": "Open your app", "ask": "Run shop?", "ask-unsure": /another package that Studio can’t find, so Studio asks every time/, "ask-changed": /has changed since you last said yes/, "ask-install": "Install & run shop?", "starting": "Starting shop",
      "address": "Where does shop run?", "address-wrong": /Nothing answers there/,
      "address-nothing": /found nothing to start here/, "installing": "Installing what shop needs", "choose-one": "Who makes your ideas?", "problem": "shop stopped before it was ready",
      "open": "localhost:3000", "choose": "Who makes your ideas?", "choose-looking": "Looking for your agents…",
      "choose-none": /Install one, then look again/, "ready": "Claude Code", "working": "Working",
      "starting-agent": "Starting Claude Code", "needs-you": "Answer below.", "stopped": "Claude Code stopped.", "stopped-done": "Codex stopped.",
      "app-output": "Starting shop", "notice": /needs to run from a folder with Git/, "canvas": "localhost:3000",
      "setup-app": "Which app are you working on?",
      "setup-app-nothing-to-start": /found nothing to start here\. You can start it yourself and paste its address next\./,
      "setup-app-many": "booking", "setup-app-looking": "Looking for your apps…", "setup-app-none": "Studio starts it for you, right here.",
      "setup-app-wrong": /has no app Studio can open/, "setup-agent": /You can watch everything it does\./, "setup-agent-one": "Claude Code",
      "setup-agent-looking": "Looking for your agents…", "setup-agent-none": /Install one, then look again/,
      "setup-ready": "Getting shop ready", "setup-ready-installing": "Installing what it needs. This can take a few minutes.",
      "setup-ready-loading": "Claude Code", "setup-ready-needs-you": "Needs your answer below",
      "setup-ready-needs-you-closed": "Needs your answer", "setup-ready-stopped": "Start again",
      "setup-ready-address": "Where does shop run?", "setup-ready-problem": "shop stopped before it was ready",
    };
    for (const [name, text] of Object.entries(says)) {
      await scene(page, name as Name);
      await shown(page, text);
    }
    console.log(`[proof] ${Object.keys(says).length} states render`);

    // Each control asks for the right thing.
    await scene(page, "none");
    await does(page, () => button(page, "Choose folder").click(), [["chooseFolder"]]);
    await does(page, () => button(page, /^shop ~/).click(), [["openRecent", "/Users/sam/Projects/shop"]]);
    await does(page, () => button(page, "Remove shop from recent apps").click(), [["forgetRecent", "/Users/sam/Projects/shop"]]);
    assert.equal(await page.getByRole("button", { name: /agent|Claude/ }).count(), 0, "no agent control at none");
    assert.equal(await button(page, "Reload").count(), 0);
    await does(page, () => button(page, "Canvas").click(), [["goTo", "canvas"]]);
    assert.equal(await button(page, "Canvas").getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("main").innerText(), "");
    await does(page, () => button(page, "App").click(), [["goTo", "app"]]);

    await scene(page, "ask");
    await does(page, () => button(page, "Run shop").click(), [["run"]]);
    await shown(page, "Studio remembers this, and asks again if it changes.");
    assert.equal(await page.getByLabel("Command").innerText(), "npm run dev");
    assert.equal(await page.getByLabel("Scripts it runs").innerText(), "dev next dev");
    await does(page, () => button(page, "Choose another folder").click(), [["chooseFolder"]]);

    await scene(page, "starting");
    await page.evaluate((text) => window.standIn.write("app", text), APP_OUTPUT);
    await shown(page, "✓ Compiling /");
    await does(page, () => button(page, "See what it printed").click(), [["panel", { open: true, tab: "app" }]]);
    await page.locator("#view-app .xterm").waitFor();

    await scene(page, "address-wrong");
    const field = page.getByLabel("Address in your browser");
    assert.equal(await field.getAttribute("aria-describedby"), "wrong");
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    assert.equal(await field.getAttribute("placeholder"), "http://localhost:3000");
    await field.fill(" http://localhost:5173 ");
    await does(page, () => field.press("Enter"), [["useAddress", "http://localhost:5173"]]);
    await does(page, () => button(page, "Open").click(), [["useAddress", "http://localhost:5173"]]);

    await scene(page, "problem");
    await does(page, () => button(page, "Try again").click(), [["tryAgain"]]);
    await does(page, () => button(page, "Choose another folder").click(), [["chooseFolder"]]);
    await does(page, () => button(page, "See what it printed").click(), [["panel", { open: true, tab: "app" }]]);

    await scene(page, "choose");
    for (const [name, agent] of [["Claude Code", "claude"], ["Codex", "codex"], ["Cursor", "cursor"]]) {
      await does(page, () => page.locator("#panel li").getByRole("button", { name }).click(), [["useAgent", agent]]);
    }
    const agentControl = page.locator("header [aria-controls=panel]");
    assert.equal(await agentControl.innerText(), "Agent");
    assert.equal(await agentControl.getAttribute("aria-expanded"), "true");
    await does(page, () => agentControl.click(), [["panel", { open: false }]]);
    assert.equal(await agentControl.getAttribute("aria-expanded"), "false");
    assert.equal(await agentControl.innerText(), "Choose agent");
    await does(page, () => agentControl.click(), [["panel", { open: true, tab: "agent" }]]);
    await does(page, () => button(page, "Close panel").click(), [["panel", { open: false }]]);
    assert.ok(await agentControl.evaluate((element) => element === document.activeElement), "closing returns focus to the agent");
    await does(page, () => button(page, "Reload").click(), [["reload"]]);
    await scene(page, "needs-you", { panel: { open: true, tab: "app", height: 240 } });
    assert.equal(await agentControl.getAttribute("aria-expanded"), "false");
    await does(page, () => agentControl.click(), [["panel", { open: true, tab: "agent" }]]);

    await scene(page, "choose-one");
    assert.equal(await page.locator("#panel li").count(), 0);
    await does(page, () => button(page, "Use Claude Code").click(), [["useAgent", "claude"]]);

    // Nothing ran, so there is nothing printed to see.
    await scene(page, "address-nothing");
    await shown(page, "Start it yourself, then paste its address.");
    assert.equal(await button(page, "See what it printed").count(), 0);
    await scene(page, "address");
    assert.equal(await button(page, "See what it printed").count(), 1);
    assert.equal(await page.getByText("found nothing to start").count(), 0);

    await scene(page, "installing");
    await shown(page, "This can take a few minutes.");
    assert.equal(await page.getByRole("heading", { name: "Starting shop" }).count(), 0);
    await scene(page, "starting");
    await page.getByRole("heading", { name: "Starting shop" }).waitFor();

    // The error is at the end of what an app printed, so that is where its box starts.
    await scene(page, "problem", { app: { step: "problem", name: "shop", folder: "/x", ran: "npm run dev", title: "Your app stopped", detail: `${"line\n".repeat(30)}Error: the last word` } });
    assert.ok(await page.getByLabel("What happened").evaluate((box) => box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1));

    await scene(page, "choose-none");
    for (const [name, agent] of [["Get Claude Code", "claude"], ["Get Codex", "codex"], ["Get Cursor", "cursor"]]) {
      await does(page, () => button(page, name).click(), [["getAgent", agent]]);
    }
    await does(page, () => button(page, "Look again").click(), [["lookForAgents"]]);

    await scene(page, "stopped");
    await does(page, () => button(page, "Start again").click(), [["startAgent"]]);
    await scene(page, "notice");
    // The button goes with the notice, so the keyboard goes back to the app.
    await does(page, () => button(page, "Close notice").click(), [["closeNotice"], ["toPage"]]);
    console.log("[proof] every control asks for the right thing");

    // Terminals: keys go to type, size is told once, output survives hiding, null clears.
    // The keyboard is never left on something that has gone.
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).getAttribute("aria-label") || (document.activeElement as HTMLElement).innerText);
    await scene(page, "none");
    await button(page, "Remove shop from recent apps").focus();
    await scene(page, "none", { app: { step: "none", recent: [] } });
    assert.equal(await focused(), "Choose folder");
    await scene(page, "ask");
    await button(page, "Run shop").focus();
    await forget(page);
    await scene(page, "starting");
    assert.equal(await focused(), "See what it printed");
    assert.deepEqual(await asked(page), [], "there is no page to go to yet");
    await scene(page, "open");
    assert.deepEqual(await asked(page), [["toPage"]]);
    console.log("[proof] focus moves on when what had it goes away");

    await scene(page, "ready");
    await page.evaluate((text) => window.standIn.write("agent", text), AGENT_OUTPUT);
    const agentView = page.locator("#view-agent");
    await agentView.getByText("2. No, and tell Claude").first().waitFor({ state: "attached" });
    const input = agentView.locator("textarea");
    assert.match((await input.getAttribute("aria-label"))!, /^Claude Code terminal\. Press Control Shift Tab to leave it\.$/);
    await input.focus();
    await shown(page, "Control Shift Tab leaves the terminal");
    await does(page, async () => { await page.keyboard.type("y"); await page.keyboard.press("Tab"); await page.keyboard.press("Escape"); }, [["type", "agent", "y"], ["type", "agent", "\t"], ["type", "agent", "\x1b"]]);
    await does(page, () => page.keyboard.press("Control+Shift+Tab"), []);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "tab-agent");
    await does(page, () => page.keyboard.press("ArrowRight"), [["panel", { tab: "app" }]]);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "tab-app");
    await page.keyboard.press("ArrowLeft");
    const sizes = () => page.evaluate(() => window.standIn.asked.filter(([name, tab]) => name === "size" && tab === "agent"));
    await forget(page);
    await page.evaluate(() => window.standIn.show({ panel: { open: false, tab: "agent", height: 300 } }));
    await page.locator("#panel").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.waitForTimeout(150);
    assert.deepEqual(await sizes(), [], "a hidden terminal tells no size");
    await page.evaluate(() => window.standIn.show({ panel: { open: true, tab: "agent", height: 300 } }));
    await page.waitForFunction(() => window.standIn.asked.some(([name]) => name === "size"));
    await page.waitForTimeout(150);
    assert.equal((await sizes()).length, 1, "the new size is told once");
    await agentView.getByText("2. No, and tell Claude").first().waitFor({ state: "attached" });
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.evaluate(() => window.standIn.write("agent", null));
    await page.waitForFunction(() => !document.querySelector("#view-agent")!.textContent!.includes("tell Claude"));
    console.log("[proof] terminals type, size, keep and clear");

    // The terminal shortcut, as the main process passes it on.
    // What it asks is drawn a moment later, and what that draws may ask again.
    const shortcut = (where: "drawer" | "toggle") => page.evaluate((where) => {
      window.standIn.focus(where);
      return new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    }, where);
    const typing = () => page.evaluate(() => document.activeElement?.closest("#view-agent") !== null && document.activeElement?.tagName === "TEXTAREA");
    await button(page, "Canvas").focus();
    await does(page, () => shortcut("toggle"), []);
    assert.ok(await typing(), "from elsewhere in the interface it goes into the terminal");
    await does(page, () => shortcut("toggle"), [["panel", { open: false }], ["toPage"]]);
    await scene(page, "choose-one");
    await does(page, () => shortcut("drawer"), []);
    assert.equal(await focused(), "Use Claude Code");
    // A terminal nothing has shown yet gets the keyboard once it is there.
    const unseen = await open();
    await scene(unseen, "app-output");
    await unseen.evaluate(() => window.standIn.focus("drawer"));
    await unseen.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA" && document.activeElement.closest("#view-app") !== null);
    await unseen.context().close();
    console.log("[proof] the terminal shortcut moves into the drawer and out again");

    // The handle, by keys and by pointer.
    await scene(page, "ready");
    const handle = page.getByRole("separator", { name: "Panel height" });
    const height = () => page.locator("#panel").evaluate((element) => element.getBoundingClientRect().height);
    assert.equal(await height(), 240);
    await handle.focus();
    for (const [key, expected] of [["ArrowUp", 256], ["ArrowDown", 240], ["Home", 160], ["End", 800 - 40 - 320], ["ArrowUp", 440]] as const) {
      await does(page, () => page.keyboard.press(key), [["panel", { height: expected }]]);
      assert.equal(await height(), expected);
      assert.equal(await handle.getAttribute("aria-valuenow"), String(expected));
    }
    assert.equal(await handle.getAttribute("aria-valuemin"), "160");
    assert.equal(await handle.getAttribute("aria-valuemax"), "440");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(600, box.y + 4);
    await page.mouse.down();
    await page.mouse.move(600, box.y + 144, { steps: 8 });
    await page.waitForTimeout(80);
    await page.mouse.up();
    assert.equal(await height(), 300);
    // Its lower half lies in the empty part of the row of tabs, and the buttons there still work.
    const low = (await handle.boundingBox())!;
    assert.ok(low.height >= 24, `the edge can be grabbed over ${low.height}px`);
    await page.mouse.move(600, low.y + 21);
    await page.mouse.down();
    await page.mouse.move(600, low.y + 61, { steps: 4 });
    await page.waitForTimeout(80);
    await page.mouse.up();
    assert.equal(await height(), 260);
    await does(page, () => page.getByRole("tab", { name: "App" }).click(), [["panel", { tab: "app" }]]);
    // At 200% the interface has half the pixels, and the app's share of the window does not double.
    await scene(page, "ready", { zoom: 2 });
    await handle.focus();
    await does(page, () => page.keyboard.press("End"), [["panel", { height: 800 - 40 - 160 }]]);
    console.log("[proof] the handle resizes by keys and pointer");

    // Keyboard order, each stop with a visible ring.
    const walk = async (name: Name, count: number) => {
      const fresh = await open();
      await scene(fresh, name);
      const stops: string[] = [];
      for (let index = 0; index < count; index++) {
        await fresh.keyboard.press("Tab");
        const stop = await fresh.evaluate(() => {
          const element = document.activeElement as HTMLElement;
          const ringed = (each: Element) => getComputedStyle(each).outlineStyle !== "none" && parseFloat(getComputedStyle(each).outlineWidth) >= 1;
          const terminal = element.tagName === "TEXTAREA" ? element.closest(".term-view") : null;
          // A terminal is marked with a line along its top, drawn as a shadow, so no box surrounds what it prints.
          const marked = terminal ? getComputedStyle(terminal).boxShadow.includes("inset") : ringed(element);
          return { name: element.getAttribute("aria-label") || element.innerText.trim().split("\n")[0] || element.tagName, ringed: marked };
        });
        assert.ok(stop.ringed, `${name}: ${stop.name} shows no focus ring`);
        stops.push(stop.name);
      }
      await fresh.context().close();
      return stops;
    };
    assert.deepEqual(await walk("none", 7), [
      "App", "Canvas", "Choose folder", "shop", "Remove shop from recent apps", "dashboard", "Remove dashboard from recent apps",
    ]);
    assert.deepEqual(await walk("problem", 6), ["App", "Canvas", "What happened", "Try again", "Choose another folder", "See what it printed"]);
    assert.deepEqual(await walk("needs-you", 8), [
      "App", "Canvas", "Reload", "Claude Code:", "Panel height", "Claude Code", "Close panel",
      "Claude Code terminal. Press Control Shift Tab to leave it.",
    ]);
    console.log("[proof] keyboard order and focus rings");

    // Text contrast, measured from what is drawn.
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: number[], b: number[]) => {
      const [light, dim] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (light + 0.05) / (dim + 0.05);
    };
    const hex = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
    for (const theme of ["light", "dark"] as const) {
      const themed = await open(1200, 800, theme);
      let lowest = 21;
      for (const name of Object.keys(says) as Name[]) {
        await scene(themed, name);
        await themed.waitForTimeout(220);
        const pairs = await themed.evaluate(() => {
          const parse = (color: string) => {
            if (!color.startsWith("rgb")) throw new Error(`unreadable color ${color}`);
            const [r, g, b, a = 1] = color.match(/[\d.]+/g)!.map(Number);
            return [r, g, b, a];
          };
          const behind = (element: Element | null): number[] => {
            if (!element) return [255, 255, 255];
            const [r, g, b, a] = parse(getComputedStyle(element).backgroundColor);
            if (a === 1) return [r, g, b];
            const under = behind(element.parentElement);
            return [r, g, b].map((value, index) => value * a + under[index] * (1 - a));
          };
          return Array.from(document.querySelectorAll<HTMLElement>("body *"))
            .filter((element) => !element.closest(".xterm, .sr-only") && element.checkVisibility())
            .filter((element) => element.tagName === "INPUT" || Array.from(element.childNodes).some((node) => node.nodeType === 3 && node.textContent!.trim()))
            .map((element) => {
              const style = getComputedStyle(element, element.tagName === "INPUT" ? "::placeholder" : null);
              return { text: element.innerText || element.tagName, color: parse(style.color).slice(0, 3), background: behind(element) };
            });
        });
        for (const { text, color, background } of pairs) {
          const value = ratio(color, background);
          lowest = Math.min(lowest, value);
          assert.ok(value >= 4.5, `${theme} ${name}: “${text}” is ${value.toFixed(2)}:1`);
        }
      }
      const terminal = terminalTheme(theme);
      for (const [key, color] of Object.entries(terminal)) {
        if (["background", "cursor", "cursorAccent", "selectionBackground"].includes(key) || key.startsWith("scrollbar")) continue;
        const value = ratio(hex(color), hex(terminal.background));
        assert.ok(value >= 4.5, `${theme} terminal ${key} is ${value.toFixed(2)}:1`);
      }
      const { accent, surface, page: behind } = colors(theme);
      for (const under of [surface, behind]) {
        const ring = accent.startsWith("#") ? hex(accent) : accent.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((value, index) => value * 0.65 + hex(under)[index] * 0.35);
        assert.ok(ratio(ring, hex(under)) >= 3, `${theme} focus ring is ${ratio(ring, hex(under)).toFixed(2)}:1`);
      }
      const edge = async (name: Name, selector: string, property: "backgroundColor" | "borderTopColor", under: string) => {
        await scene(themed, name);
        await themed.waitForTimeout(220);
        const [drawn, behind] = await themed.evaluate(([selector, property, under]) => [
          getComputedStyle(document.querySelector(selector)!)[property as "backgroundColor"],
          getComputedStyle(document.querySelector(under)!).backgroundColor,
        ], [selector, property, under]);
        const value = ratio(drawn!.match(/[\d.]+/g)!.slice(0, 3).map(Number), behind!.match(/[\d.]+/g)!.slice(0, 3).map(Number));
        assert.ok(value >= 3, `${theme} ${selector} is ${value.toFixed(2)}:1`);
      };
      await edge("ready", "[role=separator] span", "backgroundColor", "#panel");
      await edge("address", "#address", "borderTopColor", "body");
      await edge("address", "#address", "borderTopColor", "#address");
      await scene(themed, "address");
      await themed.waitForTimeout(220);
      assert.equal(await button(themed, "See what it printed").evaluate((element) => getComputedStyle(element).color),
        await themed.locator("h1").evaluate((element) => getComputedStyle(element).color), "it reads like any other text");
      console.log(`[proof] ${theme}: lowest text contrast ${lowest.toFixed(2)}:1, terminal colors and focus ring pass`);
      await themed.context().close();
    }

    // Narrow window, very long words.
    const narrow = await open(720, 560);
    const long = "an-extraordinarily-long-application-name-that-nobody-should-ever-pick-for-their-project";
    const deep = `/Users/sam/${"a-very-long-folder-name/".repeat(8)}${long}`;
    const command = `pnpm --filter ${long} run dev -- --hostname 127.0.0.1 ${"--flag=value ".repeat(20)}`;
    const app = { name: long, folder: deep };
    const longStates: [Name, Partial<Shown>?][] = [
      ["none", { app: { step: "none", recent: [{ folder: deep, name: long }] } }],
      ["ask", { app: { step: "ask", ...app, command, scripts: [["dev", command], [long, long]] } }],
      ["starting", { app: { step: "starting", ...app, command }, panel: { open: true, tab: "app", height: 160 } }],
      ["address", { app: { step: "address", ...app, ran: command, wrong: long.repeat(3) } }],
      ["problem", { app: { step: "problem", ...app, ran: command, title: `${long} stopped`, detail: long.repeat(20) } }],
      ["needs-you", { app: { step: "open", ...app, url: `http://localhost:3000/${long}` }, notice: long.repeat(3) }],
      ["choose", undefined], ["choose-one", undefined], ["choose-none", undefined], ["installing", undefined], ["address-nothing", undefined],
    ];
    // The smallest window, and the same one with the interface at 200%.
    for (const [width, height] of [[720, 560], [400, 260]] as const) for (const [name, more] of longStates) {
      await narrow.setViewportSize({ width, height });
      await scene(narrow, name, more);
      // A terminal takes a moment to fit a new size.
      await narrow.waitForTimeout(150);
      const wide = await narrow.evaluate(() => [
        ...(document.documentElement.scrollWidth > innerWidth ? ["document"] : []),
        ...Array.from(document.querySelectorAll<HTMLElement>("header, header button, main, main button, main input, #panel, #panel button, [role=status]"))
          .filter((element) => element.checkVisibility())
          .filter((element) => element.getBoundingClientRect().right > innerWidth + 0.5 || element.getBoundingClientRect().left < -0.5 || (element.tagName === "MAIN" && element.scrollWidth > element.clientWidth))
          .map((element) => `${element.tagName} ${element.innerText.slice(0, 40)}`),
      ]);
      assert.deepEqual(wide, [], `${name} overflows at ${width}px`);
    }
    console.log("[proof] nothing overflows at 720px, or at 200%, with long names, paths and commands");

    // Nothing in the bar lies over anything else, with the widest thing its right side can hold.
    for (const [width, height] of [[800, 520], [400, 260]] as const) {
      await narrow.setViewportSize({ width, height });
      for (const agent of ["ready", "starting-agent", "working", "needs-you"] as const) {
        await scene(narrow, agent, { inset: width === 400 ? 39 : 78, panel: { open: false, tab: "agent", height: 160 } });
        const gap = (await narrow.locator("header button[aria-label=Reload]").boundingBox())!.x - (await narrow.getByRole("group", { name: "View" }).boundingBox())!.width
          - (await narrow.getByRole("group", { name: "View" }).boundingBox())!.x;
        assert.ok(gap >= 0, `${agent} at ${width}px: the right of the bar covers the switch by ${-gap}px`);
      }
    }

    // What tells things apart survives the cutting.
    const whole = (locator: ReturnType<Page["getByText"]>) => locator.evaluate((element) => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().width > 0);
    for (const [width, height] of [[720, 560], [400, 260]] as const) {
      await narrow.setViewportSize({ width, height });
      await scene(narrow, "open", { app: { step: "open", ...app, url: "http://localhost:38117/" } });
      assert.ok(await whole(narrow.locator("header").getByText(":38117", { exact: true })), `the port is cut at ${width}px`);
      assert.equal(await whole(narrow.locator("header").getByText(long, { exact: true })), false);
      assert.equal(await narrow.locator("header").getByText(long, { exact: true }).getAttribute("title"), long);
    }
    await narrow.setViewportSize({ width: 720, height: 560 });
    const far = `/Users/sam/${"a-very-long-folder-name/".repeat(8)}dashboard`;
    await scene(narrow, "none", { app: { step: "none", recent: [{ folder: far, name: "dashboard" }] } });
    assert.ok(await whole(narrow.getByText("/dashboard", { exact: false }).last()), "the folder's own name stays");
    assert.equal(await narrow.locator(`[title="${far}"]`).count(), 1);
    await scene(narrow, "notice");
    assert.equal(await narrow.locator("[role=status] p").getAttribute("title"), "Studio can’t try ideas in this app. It needs to run from a folder with Git.");

    // Reduced motion.
    await narrow.emulateMedia({ reducedMotion: "reduce" });
    for (const name of ["starting", "working", "choose-looking"] as const) {
      await scene(narrow, name);
      assert.deepEqual(await narrow.evaluate(() => Array.from(document.querySelectorAll("*")).filter((element) => getComputedStyle(element).animationName !== "none" || parseFloat(getComputedStyle(element).transitionDuration) > 0).map((element) => element.outerHTML.slice(0, 80))), []);
    }
    console.log("[proof] reduced motion stops every animation and transition");

    // “Needs you” is said once.
    const said = await open();
    await said.evaluate(() => {
      const region = document.querySelector("[aria-live=polite]")!;
      const heard: string[] = [];
      Object.assign(window, { heard });
      new MutationObserver(() => heard.push(region.textContent!)).observe(region, { childList: true, characterData: true, subtree: true });
    });
    await scene(said, "working");
    for (let index = 0; index < 3; index++) await scene(said, "needs-you", { notice: index ? `${index}` : null });
    const heard = () => said.evaluate(() => (window as unknown as { heard: string[] }).heard.splice(0).filter(Boolean));
    assert.deepEqual(await heard(), ["Claude Code needs you."]);
    for (const name of ["starting", "starting", "installing", "address", "address-wrong", "problem", "choose", "choose", "stopped", "ready"] as const) await scene(said, name);
    assert.deepEqual(await heard(), [
      "Starting shop", "Installing what shop needs. This can take a few minutes.", "Where does shop run?", "shop stopped before it was ready",
      "Who makes your ideas?", "Claude Code stopped.",
    ]);
    const fresh = await open();
    assert.equal(await fresh.locator("[aria-live=polite]").first().textContent(), "", "nothing is said on the first render");
    await fresh.context().close();
    console.log("[proof] a live region says each step and agent state once");

    // Hostile names and output stay text.
    const hostile = `<img src=x onerror="window.broken=1">\x1b]0;title\x07\x1b[31m`;
    await scene(said, "starting", { app: { step: "starting", name: hostile, folder: `/tmp/${hostile}`, command: hostile }, notice: hostile, panel: { open: true, tab: "app", height: 300 } });
    await said.evaluate((text) => window.standIn.write("app", `\r\n${text}\x1b]8;;https://example.com\x07link\x1b]8;;\x07\r\n`), hostile);
    await said.waitForTimeout(150);
    assert.equal(await said.locator("img").count(), 0);
    assert.equal(await said.evaluate(() => "broken" in window), false);
    assert.ok((await said.locator("main p.font-mono").innerText()).startsWith("<img src=x"));
    assert.ok(!(await said.locator("main p.font-mono").innerText()).includes("\x1b"));
    assert.equal(said.url(), `${ORIGIN}index.html`);
    console.log("[proof] hostile names and output stay text");

    await apart;
    await tryoutChecks(browser, SHOTS);

    assert.deepEqual(complaints, [], "no console errors or content security complaints");

    if (SHOTS) {
      await mkdir(SHOTS, { recursive: true });
      const picture = async (width: number, height: number, theme: "light" | "dark", names: Name[]) => {
        for (const name of names) {
          const fresh = await open(width, height, theme);
          await fresh.evaluate(([agent, app]) => { window.standIn.write("agent", agent); window.standIn.write("app", app); }, [AGENT_OUTPUT, APP_OUTPUT]);
          await scene(fresh, name);
          await fresh.waitForTimeout(400);
          await fresh.screenshot({ path: path.join(SHOTS, `${name}-${theme}-${width}.png`) });
          await fresh.context().close();
        }
      };
      for (const theme of ["light", "dark"] as const) await picture(1200, 800, theme, Object.keys(says) as Name[]);
      for (const theme of ["light", "dark"] as const) await picture(720, 560, theme, ["none", "needs-you"]);
      const typing = await open();
      await typing.evaluate((text) => window.standIn.write("agent", text), AGENT_OUTPUT);
      await scene(typing, "ready");
      await typing.locator("#view-agent textarea").focus();
      await typing.waitForTimeout(300);
      await typing.screenshot({ path: path.join(SHOTS, "typing-light-1200.png") });
      console.log(`[proof] pictures in ${SHOTS}`);
    }
    console.log("[proof] mac interface passed");
  } finally {
    await browser.close();
    await rm(out, { recursive: true, force: true });
  }
}

type Theme = "light" | "dark";
type Tools = {
  open: (width?: number, height?: number, colorScheme?: Theme, walks?: boolean) => Promise<Page>;
  scene: (page: Page, name: Name, more?: Partial<Shown>) => Promise<void>;
  asked: (page: Page) => Promise<unknown[][]>;
  forget: (page: Page) => Promise<void>;
  does: (page: Page, act: () => Promise<unknown>, expected: unknown[][]) => Promise<void>;
  button: (page: Page, name: string | RegExp) => ReturnType<Page["getByRole"]>;
  colors: (theme: Theme) => Record<string, string>;
};

const SHOP = "/Users/sam/Projects/shop";
const DASHBOARD = "/Users/sam/Work/clients/acme/apps/dashboard";

/** The first time: from the greeting to the person's own window. */
async function firstRun({ open, scene, asked, forget, does, button }: Tools) {
  const page = await open();
  const live = (on: Page) => on.locator("[data-scene]:not([inert])");
  /** Until everything has arrived. The light and the dots never stop. */
  const arrived = (on: Page) => on.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((each) => each.effect!.getTiming().iterations !== Infinity).map((each) => each.finished.catch(() => {})));
  });
  /** Shows a step, and waits for the one before it to have left and this one to have arrived. */
  const step = async (on: Page, name: Name, more?: Partial<Shown>) => {
    await scene(on, name, more);
    await on.locator("[data-scene][inert]").waitFor({ state: "detached" });
    await arrived(on);
  };
  const focused = (on: Page) => on.evaluate(() => {
    const element = document.activeElement as HTMLInputElement;
    return element.type === "radio" ? element.value : element.getAttribute("aria-label") || element.innerText;
  });
  const bars = (on: Page) => on.locator("header").count();
  const row = (on: Page, name: string) => live(on).locator("label", { hasText: name });

  // Nothing of the window is there during the setup, and what is there is where the Mac's window can be dragged.
  for (const name of ["setup-app", "setup-agent", "setup-ready"] as const) {
    await step(page, name, { notice: "Something to say." });
    assert.equal(await bars(page), 0, `${name}: there is no bar`);
    assert.equal(await page.getByRole("group", { name: "View" }).count(), 0);
    assert.equal(await page.getByText("Something to say.").count(), 0, `${name}: there is no notice`);
    assert.equal(await page.locator(".drag").evaluate((element) => element.getBoundingClientRect().height), 40);
    assert.equal(await live(page).getByRole("button", { name: "Back" }).count(), name === "setup-app" ? 0 : 1);
  }

  // Each control asks for the right thing, once.
  await step(page, "setup-app");
  await page.getByRole("heading", { name: "Hello. Which app are you working on?" }).waitFor();
  await does(page, () => row(page, "dashboard").click(), [["chooseApp", DASHBOARD]]);
  await does(page, () => button(page, "Run shop").click(), [["startApp"]]);
  await does(page, () => button(page, "Choose another folder").click(), [["chooseFolder"]]);
  await step(page, "setup-app-looking");
  assert.equal(await button(page, /^(Install & run|Run|Open) /).count(), 0, "nothing to run yet");
  await does(page, () => button(page, "Choose a folder").click(), [["chooseFolder"]]);
  await step(page, "setup-app-none");
  assert.equal(await live(page).getByRole("radio").count(), 0);
  assert.equal(await live(page).locator("h1").innerText().then((text) => text.replace(/\s+/g, " ")), "Hello. Choose your app’s folder");
  await does(page, () => button(page, "Choose folder").click(), [["chooseFolder"]]);
  await step(page, "setup-app-wrong");
  assert.match(await live(page).getByRole("alert").innerText(), /has no app/);
  await step(page, "setup-agent");
  assert.deepEqual(await live(page).getByRole("radio").evaluateAll((each) => (each as HTMLInputElement[]).map((one) => [one.value, one.checked])), [["claude", true], ["codex", false], ["cursor", false]]);
  await does(page, () => row(page, "Cursor").click(), []);
  await does(page, () => button(page, "Use Cursor").click(), [["useAgent", "cursor"]]);
  await does(page, () => button(page, "Back").click(), [["back"]]);
  await does(page, () => button(page, "Set up later").click(), [["skipAgent"]]);
  // The pick outlives a look at the step after it.
  await step(page, "setup-ready");
  await step(page, "setup-agent");
  assert.ok(await live(page).getByRole("radio", { name: "Cursor" }).isChecked());
  await step(page, "setup-agent-looking");
  await does(page, () => button(page, "Set up later").click(), [["skipAgent"]]);
  await step(page, "setup-agent-none");
  for (const [name, agent] of [["Get Claude Code", "claude"], ["Get Codex", "codex"], ["Get Cursor", "cursor"]]) {
    await does(page, () => button(page, name!).click(), [["getAgent", agent]]);
  }
  await does(page, () => button(page, "Look again").click(), [["lookForAgents"]]);
  await does(page, () => button(page, "Set up later").click(), [["skipAgent"]]);
  await step(page, "setup-ready");
  assert.equal(await live(page).locator("li").count(), 1, "The agent has nothing to do before there is an app.");
  const title = await live(page).locator("h1").boundingBox();
  const first = await live(page).locator("li").first().boundingBox();
  // Its terminal can be looked at from the moment it starts, and nothing moves when it comes.
  await step(page, "setup-ready-loading");
  assert.deepEqual([await live(page).locator("h1").boundingBox(), await live(page).locator("li").first().boundingBox()], [title, first]);
  await does(page, () => button(page, "Show Claude Code").click(), [["panel", { open: true, tab: "agent" }]]);
  await page.locator("#view-agent .xterm").waitFor();
  assert.equal(await button(page, "Show Claude Code").count(), 0, "the drawer is open now");
  await step(page, "setup-ready-needs-you-closed");
  await does(page, () => button(page, "Show Claude Code").click(), [["panel", { open: true, tab: "agent" }]]);
  // In their own window, the same thing is in the bar.
  await scene(page, "starting-agent");
  await does(page, () => button(page, "Starting Claude Code").click(), [["panel", { open: true, tab: "agent" }]]);
  await step(page, "setup-ready-stopped");
  await does(page, () => button(page, "Start again").click(), [["startAgent"]]);
  await step(page, "setup-ready-problem");
  await does(page, () => button(page, "Try again").click(), [["tryAgain"]]);
  await does(page, () => button(page, "Choose another folder").click(), [["chooseFolder"]]);
  await does(page, () => button(page, "See what it printed").click(), [["panel", { open: true, tab: "app" }]]);
  await step(page, "setup-ready-address");
  await live(page).getByLabel("Address in your browser").fill("localhost:5173");
  await does(page, () => page.keyboard.press("Enter"), [["useAddress", "localhost:5173"]]);
  // With the drawer closed, an agent that asks still shows next to the app's own question.
  await step(page, "setup-ready-address", { agent: { step: "needs-you", agent: "claude" } });
  await shownIn(page, "Needs your answer");
  console.log("[proof] first run: every control asks for the right thing, once, with no bar around it");

  // What it runs and that it is remembered are next to the button, which says what it does.
  for (const name of ["setup-app", "setup-app-many", "setup-app-wrong", "setup-app-nothing-to-start"] as const) {
    await step(page, name);
    const said = await live(page).locator("form").innerText();
    if (name === "setup-app-nothing-to-start") assert.equal(await live(page).locator("code").count(), 0);
    else assert.match(said, /Runs npm run dev in this folder\. Studio remembers this, and asks again if it changes\. Only run folders you trust\./);
    assert.ok(await button(page, name === "setup-app-nothing-to-start" ? "Open portfolio" : "Run shop").isVisible());
  }
  await step(page, "setup-app", { setup: { step: "app", looking: false, chosen: SHOP, apps: [{ folder: SHOP, name: "shop", command: "pnpm install, then pnpm run dev" }] } });
  assert.equal(await live(page).locator("code").innerText(), "pnpm install, then pnpm run dev");
  await step(page, "setup-app", { setup: { step: "app", looking: false, chosen: SHOP, apps: [{ folder: SHOP, name: "shop", command: "pnpm install, then pnpm run dev" }], scripts: [["postinstall", "node setup.js"], ["dev", "vite"]] } });
  const behind = live(page).getByLabel("Scripts it runs");
  assert.equal(await behind.isVisible(), false);
  await live(page).getByText("What that does").click();
  assert.equal(await behind.innerText(), "postinstall node setup.js\ndev vite");
  await does(page, () => button(page, "Install & run shop").click(), [["startApp"]]);

  // The keyboard alone, from the greeting to the person's window.
  const keys = await open(1200, 800, "light", true);
  await step(keys, "setup-app");
  assert.equal(await focused(keys), SHOP, "the likely answer has the keyboard at once");
  const ringed = () => keys.evaluate(() => (document.activeElement as HTMLElement).matches(":focus-visible"));
  assert.equal(await ringed(), false, "the greeting is calm");
  await forget(keys);
  await keys.keyboard.press("ArrowDown");
  assert.equal(await focused(keys), DASHBOARD);
  assert.equal(await ringed(), true, "someone using keys sees where they are");
  assert.ok(await live(keys).getByRole("radio", { name: /dashboard/ }).isChecked());
  assert.equal(await live(keys).locator("code").innerText(), "pnpm run dev");
  await button(keys, "Run dashboard").waitFor();
  await keys.keyboard.press("Enter");
  await keys.locator("[data-scene=app]").waitFor({ state: "detached" });
  assert.equal(await focused(keys), "claude");
  await keys.keyboard.press("ArrowDown");
  assert.equal(await focused(keys), "codex");
  // Back is above the list and the list is one stop, so Tab follows the eye.
  await keys.keyboard.press("Shift+Tab");
  assert.equal(await focused(keys), "Back");
  await keys.keyboard.press("Enter");
  await keys.locator("[data-scene=agent]").waitFor({ state: "detached" });
  assert.equal(await focused(keys), DASHBOARD, "back on the chosen app");
  const order: string[] = [];
  for (let index = 0; index < 2; index++) {
    await keys.keyboard.press("Tab");
    order.push(await focused(keys));
  }
  assert.deepEqual(order, ["Run dashboard", "Choose another folder"]);
  await keys.keyboard.press("Shift+Tab");
  await keys.keyboard.press("Enter");
  await keys.locator("[data-scene=app]").waitFor({ state: "detached" });
  await keys.keyboard.press("Enter");
  await keys.locator("[data-scene=agent]").waitFor({ state: "detached" });
  assert.equal(await focused(keys), "Getting dashboard ready", "no button to press by accident");
  await keys.locator("header").waitFor({ timeout: 10_000 });
  await button(keys, "Starting Codex").waitFor();
  assert.deepEqual((await asked(keys)).filter(([name]) => name !== "toPage"), [
    ["chooseApp", DASHBOARD], ["startApp"], ["back"], ["startApp"], ["useAgent", "codex"],
  ]);
  assert.equal(await keys.locator("header").evaluate((element) => getComputedStyle(element.parentElement!).animationName), "fade", "the window arrives softly");
  assert.ok((await asked(keys)).some(([name]) => name === "toPage"), "the keyboard goes to the app");
  const ordinary = await open();
  assert.equal(await ordinary.locator("header").evaluate((element) => getComputedStyle(element.parentElement!).animationName), "none", "an ordinary start doesn't fade");
  await ordinary.context().close();

  // A held key answers one step, never the next.
  await step(keys, "setup-app");
  await forget(keys);
  await keys.keyboard.down("Enter");
  await keys.locator("[data-scene=app]").waitFor({ state: "detached" });
  await keys.keyboard.down("Enter");
  await keys.keyboard.down("Enter");
  await keys.keyboard.up("Enter");
  assert.deepEqual(await asked(keys), [["startApp"]]);
  await keys.context().close();

  // A click through shows no rings that nobody asked for.
  const mouse = await open(1200, 800, "light", true);
  await step(mouse, "setup-app");
  await button(mouse, "Run shop").click();
  await mouse.locator("[data-scene=app]").waitFor({ state: "detached" });
  assert.equal(await focused(mouse), "claude");
  assert.equal(await mouse.evaluate(() => document.activeElement!.matches(":focus-visible")), false);
  await mouse.context().close();

  // The app that was chosen is the one that opens, by every way there.
  for (const [say, agent] of [["Set up later", false], ["Use Claude Code", true]] as const) {
    const other = await open(1200, 800, "light", true);
    await step(other, "setup-app");
    await button(other, "Run shop").click();
    await button(other, "Back").click();
    await button(other, "Choose another folder").click();
    await button(other, "Run journal").click();
    await button(other, say).click();
    await other.getByRole("heading", { name: "Getting journal ready" }).waitFor();
    await other.locator("header").getByText("journal", { exact: true }).waitFor({ timeout: 10_000 });
    assert.equal(await button(other, "Starting Claude Code").count(), agent ? 1 : 0);
    assert.equal(await other.locator("header").getByText("shop", { exact: true }).count(), 0);
    await other.context().close();
  }
  console.log("[proof] first run: Enter and the arrows walk it, a held key stops at one step, and the chosen app is the one that opens");

  // Rows that arrive late move nothing above them and take no choice away.
  const late = await open();
  await step(late, "setup-app-looking");
  assert.equal(await focused(late), "Choose a folder");
  await late.context().close();
  const apps: Extract<Shown["setup"], { step: "app" }> = {
    step: "app", looking: true, chosen: SHOP, apps: [{ folder: SHOP, name: "shop", command: "npm run dev" }],
  };
  await step(page, "setup-ready");
  await step(page, "setup-app-looking");
  await step(page, "setup-app-looking", { setup: apps });
  assert.equal(await focused(page), SHOP, "the likely answer, once there is one");
  const before = [await live(page).locator("h1").boundingBox(), await row(page, "shop").boundingBox()];
  const more = { ...apps, looking: false, apps: [...apps.apps, { folder: DASHBOARD, name: "dashboard", command: "pnpm run dev" }] };
  await step(page, "setup-app", { setup: more });
  assert.deepEqual([await live(page).locator("h1").boundingBox(), await row(page, "shop").boundingBox()], before);
  assert.equal(await focused(page), SHOP);
  assert.ok(await live(page).getByRole("radio", { name: /shop/ }).isChecked());
  assert.equal(await row(page, "dashboard").evaluate((element) => getComputedStyle(element).animationName), "fade");
  await button(page, "Choose another folder").focus();
  await step(page, "setup-app", { setup: { ...more, chosen: DASHBOARD } });
  assert.equal(await focused(page), "Choose another folder", "rows don't pull the keyboard from where the person put it");

  // The one who is waiting gets the keyboard with the question.
  await step(page, "setup-ready-loading");
  await button(page, "Show Claude Code").focus();
  await step(page, "setup-ready-needs-you");
  assert.match(await focused(page), /terminal/);
  // And the one who is answering keeps it when their app takes the place of the setup.
  await forget(page);
  await step(page, "needs-you");
  assert.match(await focused(page), /terminal/);
  assert.deepEqual(await asked(page), []);
  await step(page, "setup-ready-address");
  await live(page).getByLabel("Address in your browser").fill("localhost:51");
  await step(page, "setup-ready-address", { agent: { step: "needs-you", agent: "claude" }, panel: { open: true, tab: "agent", height: 240 } });
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "INPUT", "typing an address goes on");
  await step(page, "setup-ready-needs-you");
  await does(page, () => button(page, "Close panel").click(), [["panel", { open: false }]]);
  assert.equal(await page.evaluate(() => document.activeElement?.closest("[data-scene]") !== null), true, "closing the drawer leaves the keyboard in the setup");

  // More than five apps scroll in the list, which fades only where there is more.
  await step(page, "setup-app-many");
  const list = live(page).locator("fieldset > div");
  const edges = () => list.evaluate((element) => [element.style.getPropertyValue("--above"), element.style.getPropertyValue("--below")]);
  assert.deepEqual(await edges(), ["0px", "28px"]);
  assert.ok(await list.evaluate((element) => element.scrollHeight > element.clientHeight));
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.waitForTimeout(50);
  assert.deepEqual(await edges(), ["28px", "0px"]);

  // The step that is leaving is out of reach at once, and the new one is live.
  await step(page, "setup-app");
  const leaving = await page.evaluate(async () => {
    window.scene("setup-agent");
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    const old = document.querySelector<HTMLElement>("[data-scene=app]")!;
    const fresh = document.activeElement;
    old.querySelector<HTMLElement>("button")!.focus();
    return { inert: old.inert, hidden: old.getAttribute("aria-hidden"), tookFocus: document.activeElement !== fresh, now: fresh?.closest("[data-scene]")?.getAttribute("data-scene") };
  });
  assert.deepEqual(leaving, { inert: true, hidden: "true", tookFocus: false, now: "agent" });

  // Done: it all leaves, then the window is there.
  await step(page, "setup-ready-loading");
  await scene(page, "setup-done");
  assert.equal(await page.locator("main").evaluate((element) => [(element as HTMLElement).inert, getComputedStyle(element).animationName, getComputedStyle(element).animationDuration].join()), "true,fade-out,0.4s");
  assert.equal(await page.locator(".glow").evaluate((element) => (element as HTMLElement).style.opacity), "0");
  assert.equal(await bars(page), 0);
  await scene(page, "open");
  assert.equal(await bars(page), 1);
  assert.equal(await page.locator("[data-scene]").count(), 0);

  // What is said aloud: each title once, and what stops the wait at the end.
  const said = await open();
  await scene(said, "setup-app");
  await said.evaluate(() => {
    const region = document.querySelector("[aria-live=polite]")!;
    const heard: string[] = [];
    Object.assign(window, { heard });
    new MutationObserver(() => heard.push(region.textContent!)).observe(region, { childList: true, characterData: true, subtree: true });
  });
  for (const name of ["setup-app-many", "setup-agent", "setup-ready", "setup-ready", "setup-ready-installing", "setup-ready-needs-you", "setup-ready-address"] as const) await scene(said, name);
  assert.deepEqual(await said.evaluate(() => (window as unknown as { heard: string[] }).heard.filter(Boolean)), [
    "Who makes your ideas?", "Getting shop ready",
    "Installing what it needs. This can take a few minutes.", "Claude Code needs you.", "Where does shop run?",
  ]);
  await said.context().close();
  console.log("[proof] first run: late rows, the leaving step, the end and what is said aloud");

  // Hostile names stay text, and long ones are never cut where they are agreed to.
  const long = "an-extraordinarily-long-application-name-that-nobody-should-ever-pick-for-their-project";
  const deep = `/Users/sam/${"a-very-long-folder-name/".repeat(8)}${long}`;
  const command = `pnpm --filter ${long} run dev -- --hostname 127.0.0.1 ${"--flag=value ".repeat(20)}`.trim();
  const hostile = `<img src=x onerror="window.broken=1">`;
  await step(page, "setup-app", { setup: { step: "app", looking: false, chosen: deep, apps: [{ folder: deep, name: hostile, command: hostile }], wrong: hostile } });
  assert.equal(await live(page).locator("code").innerText(), hostile);
  assert.equal(await page.locator("img").count(), 0);
  assert.equal(await page.evaluate(() => "broken" in window), false);

  const app = { name: long, folder: deep };
  const longOnes: [Name, Partial<Shown>?][] = [
    ["setup-app", { setup: { step: "app", looking: false, chosen: deep, apps: [{ folder: deep, name: long, command }], wrong: long.repeat(3) } }],
    ["setup-app-many"], ["setup-app-nothing-to-start"], ["setup-app-none"], ["setup-agent"], ["setup-agent-none"],
    ["setup-ready-installing", { app: { step: "starting", ...app, command, installing: true } }],
    ["setup-ready-needs-you"],
    ["setup-ready-needs-you-closed", { app: { step: "starting", ...app, command } }],
    ["setup-ready-address", { app: { step: "address", ...app, ran: command, wrong: long.repeat(3) } }],
    ["setup-ready-problem", { app: { step: "problem", ...app, ran: command, title: `${long} stopped`, detail: long.repeat(20) } }],
  ];
  const small = await open();
  // The smallest window, and the same one at 200%, with the drawer open where the agent asks.
  for (const [width, height] of [[800, 520], [400, 260]] as const) for (const [name, more] of longOnes) {
    await small.setViewportSize({ width, height });
    await step(small, name, { panel: { open: name === "setup-ready-needs-you", tab: "agent", height: 160 }, ...more });
    const wrong = await small.evaluate(async () => {
      const found: string[] = [];
      const scene = document.querySelector<HTMLElement>("[data-scene]")!;
      if (document.documentElement.scrollWidth > innerWidth || scene.scrollWidth > scene.clientWidth) found.push("wider than the window");
      const panel = document.querySelector<HTMLElement>("#panel")!;
      const main = document.querySelector("main")!.getBoundingClientRect();
      if (!panel.hidden && main.bottom > panel.getBoundingClientRect().top + 0.5) found.push("the drawer lies over the setup");
      for (const element of scene.querySelectorAll<HTMLElement>("h1, p, code, button, label, li, input:not([type=radio])")) {
        element.scrollIntoView({ block: "center" });
        const box = element.getBoundingClientRect();
        const name = `${element.tagName} ${element.innerText.slice(0, 30)}`;
        if (box.left < -0.5 || box.right > innerWidth + 0.5) found.push(`${name} sticks out`);
        const at = document.elementFromPoint(box.left + box.width / 2, Math.min(box.bottom, main.bottom) - Math.min(box.height, main.height) / 2);
        if (element.matches("button, label, input") && !element.contains(at)) found.push(`${name} can't be reached`);
        if (element.tagName === "CODE" && getComputedStyle(element).textOverflow === "ellipsis") found.push("the command is cut");
      }
      return found;
    });
    assert.deepEqual(wrong, [], `${name} at ${width}×${height}`);
    if (name === "setup-app" && more) {
      assert.equal(await live(small).locator("code").innerText(), command);
      // Cut to look at, whole to hear and to point at.
      const run = button(small, `Run ${long}`);
      assert.deepEqual(await run.evaluate((element) => [element.scrollWidth > element.clientWidth, element.getAttribute("title")]), [true, `Run ${long}`]);
    }
    if (name === "setup-app-many" && height === 520) {
      await live(small).evaluate((element) => { element.scrollTop = 0; });
      assert.ok((await button(small, "Run shop").boundingBox())!.y + 40 <= height, "what goes on is in sight in the smallest window");
    }
  }
  await small.context().close();
  console.log("[proof] first run: everything fits and can be reached at 800×520 and at 200%, and hostile names stay text");

  // Reduced motion: everything is simply there, and the old step simply gone.
  const still = await open();
  await still.emulateMedia({ reducedMotion: "reduce" });
  for (const name of ["setup-app", "setup-agent-looking", "setup-ready"] as const) {
    await scene(still, name);
    assert.deepEqual(await still.evaluate(() => [
      ...Array.from(document.querySelectorAll<HTMLElement>("[data-scene][inert]")).filter((element) => element.checkVisibility()).map(() => "the old step still shows"),
      ...Array.from(document.querySelectorAll("*")).flatMap((element) => ["", "::before", "::after"].map((part) => getComputedStyle(element, part || null))
        .filter((style) => style.animationName !== "none" || parseFloat(style.transitionDuration) > 0).map(() => element.outerHTML.slice(0, 80))),
    ]), [], name);
  }
  await still.emulateMedia({ forcedColors: "active" });
  await step(still, "setup-app");
  const outlines = await live(still).locator("label").evaluateAll((each) => each.map((one) => getComputedStyle(one).outlineStyle));
  assert.deepEqual(outlines, ["solid", "none", "none"], "the chosen row shows in forced colors");
  await still.context().close();
  console.log("[proof] first run: reduced motion and forced colors");
  await page.context().close();
}

async function shownIn(page: Page, text: string) {
  await page.getByText(text).first().waitFor({ state: "visible", timeout: 3000 });
}

/** The light behind the setup as it is drawn, under everything that is written over it. */
async function firstLight({ open, scene, colors }: Tools) {
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratio = (a: number[], b: number[]) => {
    const [bright, dim] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (bright! + 0.05) / (dim! + 0.05);
  };
  const hex = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  for (const theme of ["light", "dark"] as const) {
    let lowest = Infinity;
    for (const [width, height] of [[1280, 820], [800, 520]] as const) {
      const lit = await open(width, height, theme);
      const reader = await lit.context().newPage();
      for (const state of ["setup-app", "setup-app-many", "setup-agent-none", "setup-ready-problem", "setup-ready-stopped"] as const) {
        await scene(lit, state);
        // It comes up with the greeting, and takes this long to change after that.
        await lit.waitForTimeout(state === "setup-app" ? 2300 : 950);
        const places = await lit.evaluate(() => {
          const live = document.querySelector("[data-scene]:not([inert])")!;
          const found = Array.from(live.querySelectorAll("h1, h2, p, li, button, label")).flatMap((element) => {
            let { left, top, right, bottom } = element.getBoundingClientRect();
            // As much of it as the lists it is in let show.
            for (let around = element.parentElement; around && around !== live.parentElement; around = around.parentElement) {
              if (getComputedStyle(around).overflowY === "visible") continue;
              const edge = around.getBoundingClientRect();
              [left, top, right, bottom] = [Math.max(left, edge.left), Math.max(top, edge.top), Math.min(right, edge.right), Math.min(bottom, edge.bottom)];
            }
            return right > left && bottom > top ? [[left, top, right - left, bottom - top]] : [];
          });
          document.querySelector("main")!.style.visibility = "hidden";
          return found;
        });
        const shot = (await lit.screenshot()).toString("base64");
        await lit.evaluate(() => { document.querySelector("main")!.style.visibility = ""; });
        const drawn = await reader.evaluate(async ({ shot, places }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${shot}`;
          await image.decode();
          const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          const scale = image.width / innerWidth;
          const seen = new Map<string, number[]>();
          let behind: number[][] = [];
          for (const place of [...places, null]) {
            if (!place) behind = [...seen.values()];
            const [x, y, width, height] = place ?? [0, 0, innerWidth, innerHeight];
            const pixels = context.getImageData(x! * scale, y! * scale, Math.max(1, width! * scale), Math.max(1, height! * scale)).data;
            for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 3]) seen.set(`${pixels[at]},${pixels[at + 1]},${pixels[at + 2]}`, [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!]);
          }
          return { behind, everywhere: seen.size };
        }, { shot, places });
        const palette = colors(theme);
        for (const name of ["second", "ink", "warning", "error"] as const) {
          const least = Math.min(...drawn.behind.map((pixel) => ratio(hex(palette[name]!), pixel)));
          assert.ok(least >= 4.5, `${theme}, ${width}×${height}, ${state}: ${name} on the light is ${least.toFixed(2)}:1`);
          lowest = Math.min(lowest, least);
        }
        // With fewer shades each one shows as a ring.
        if (state === "setup-app") assert.ok(drawn.everywhere >= 24, `${theme}: the light has ${drawn.everywhere} shades`);
      }
      await lit.context().close();
    }
    console.log(`[proof] first run, ${theme}: nothing written over the light is under ${lowest.toFixed(2)}:1`);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
