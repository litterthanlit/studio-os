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

type StandIn = ReturnType<typeof standIn>;
type Name = keyof typeof STATES;
declare global {
  interface Window { standIn: StandIn; scene: (name: string, more?: Partial<Shown>) => void }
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
        const stand = standIn();
        window.studio = stand.bridge;
        window.standIn = stand;
        window.scene = (name, more) => stand.show({ ...START, ...STATES[name], ...more });`,
      resolveDir: path.join(root, "packages/mac/src/ui"),
    },
    bundle: true, format: "iife", write: false,
  });

  const browser = await chromium.launch(existsSync("/opt/pw-browsers/chromium") ? { executablePath: "/opt/pw-browsers/chromium" } : {});
  const complaints: string[] = [];
  const open = async (width = 1200, height = 800, colorScheme: "light" | "dark" = "light") => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on("console", (message) => { if (["error", "warning"].includes(message.type())) complaints.push(message.text()); });
    page.on("pageerror", (error) => complaints.push(error.message));
    // tsx names every function, including the ones sent into the page.
    await page.addInitScript("globalThis.__name = (value) => value;");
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
    const page = await open();

    // Every state renders.
    const says: Record<Name, string | RegExp> = {
      "none": "Open your app", "none-first-time": "Open your app", "ask": "Run shop?", "starting": "Starting shop",
      "address": "Where does shop run?", "address-wrong": /Nothing answers there/, "problem": "shop stopped before it was ready",
      "open": "localhost:3000", "choose": "Who makes your ideas?", "choose-looking": "Looking for your agents…",
      "choose-none": /Install one, then look again/, "ready": "Claude Code", "working": "Working",
      "needs-you": "Claude Code is waiting for you.", "stopped": "Claude Code stopped.", "stopped-done": "Codex stopped.",
      "app-output": "Starting shop", "notice": /needs to run from a folder with Git/, "canvas": "localhost:3000",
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
    await does(page, () => button(page, "Run it").click(), [["run"]]);
    await does(page, () => button(page, "Choose another folder").click(), [["chooseFolder"]]);

    await scene(page, "starting");
    await page.evaluate((text) => window.standIn.write("app", text), APP_OUTPUT);
    await shown(page, "✓ Compiling /");
    await does(page, () => button(page, "Show output").click(), [["panel", { open: true, tab: "app" }]]);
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
    await does(page, () => button(page, "Show output").click(), [["panel", { open: true, tab: "app" }]]);

    await scene(page, "choose");
    for (const [name, agent] of [["Claude Code", "claude"], ["Codex", "codex"], ["Cursor", "cursor"]]) {
      await does(page, () => page.locator("#panel li").getByRole("button", { name }).click(), [["useAgent", agent]]);
    }
    const agentControl = page.locator("header [aria-controls=panel]");
    assert.equal(await agentControl.innerText(), "Choose agent");
    assert.equal(await agentControl.getAttribute("aria-expanded"), "true");
    await does(page, () => agentControl.click(), [["panel", { open: false }]]);
    assert.equal(await agentControl.getAttribute("aria-expanded"), "false");
    await does(page, () => agentControl.click(), [["panel", { open: true, tab: "agent" }]]);
    await does(page, () => button(page, "Close panel").click(), [["panel", { open: false }]]);
    assert.ok(await agentControl.evaluate((element) => element === document.activeElement), "closing returns focus to the agent");
    await does(page, () => button(page, "Reload").click(), [["reload"]]);
    await scene(page, "needs-you", { panel: { open: true, tab: "app", height: 300 } });
    assert.equal(await agentControl.getAttribute("aria-expanded"), "false");
    await does(page, () => agentControl.click(), [["panel", { open: true, tab: "agent" }]]);

    await scene(page, "choose-none");
    for (const [name, agent] of [["Get Claude Code", "claude"], ["Get Codex", "codex"], ["Get Cursor", "cursor"]]) {
      await does(page, () => button(page, name).click(), [["getAgent", agent]]);
    }
    await does(page, () => button(page, "Look again").click(), [["lookForAgents"]]);

    await scene(page, "stopped");
    await does(page, () => button(page, "Start again").click(), [["startAgent"]]);
    await scene(page, "notice");
    await does(page, () => button(page, "Close notice").click(), [["closeNotice"]]);
    console.log("[proof] every control asks for the right thing");

    // Terminals: keys go to type, size is told once, output survives hiding, null clears.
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

    // The handle, by keys and by pointer.
    const handle = page.getByRole("separator", { name: "Panel height" });
    const height = () => page.locator("#panel").evaluate((element) => element.getBoundingClientRect().height);
    assert.equal(await height(), 300);
    await handle.focus();
    for (const [key, expected] of [["ArrowUp", 316], ["ArrowDown", 300], ["Home", 160], ["End", 800 - 40 - 200], ["ArrowUp", 560]] as const) {
      await does(page, () => page.keyboard.press(key), [["panel", { height: expected }]]);
      assert.equal(await height(), expected);
      assert.equal(await handle.getAttribute("aria-valuenow"), String(expected));
    }
    assert.equal(await handle.getAttribute("aria-valuemin"), "160");
    assert.equal(await handle.getAttribute("aria-valuemax"), "560");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(600, box.y + 4);
    await page.mouse.down();
    await page.mouse.move(600, 500, { steps: 8 });
    await page.waitForTimeout(80);
    await page.mouse.up();
    assert.equal(await height(), 300);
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
          return { name: element.getAttribute("aria-label") || element.innerText.trim().split("\n")[0] || element.tagName, ringed: ringed(terminal ?? element) };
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
    assert.deepEqual(await walk("problem", 6), ["App", "Canvas", "What happened", "Try again", "Choose another folder", "Show output"]);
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
      ["ask", { app: { step: "ask", ...app, command } }],
      ["starting", { app: { step: "starting", ...app, command }, panel: { open: true, tab: "app", height: 160 } }],
      ["address", { app: { step: "address", ...app, wrong: long.repeat(3) } }],
      ["problem", { app: { step: "problem", ...app, title: `${long} stopped`, detail: long.repeat(20) } }],
      ["needs-you", { app: { step: "open", ...app, url: `http://localhost:3000/${long}` }, notice: long.repeat(3) }],
      ["choose", undefined], ["choose-none", undefined],
    ];
    for (const [name, more] of longStates) {
      await scene(narrow, name, more);
      const wide = await narrow.evaluate(() => [
        ...(document.documentElement.scrollWidth > innerWidth ? ["document"] : []),
        ...Array.from(document.querySelectorAll<HTMLElement>("header, header button, main, main button, main input, #panel, #panel button, [role=status]"))
          .filter((element) => element.checkVisibility())
          .filter((element) => element.getBoundingClientRect().right > innerWidth + 0.5 || element.getBoundingClientRect().left < -0.5 || (element.tagName === "MAIN" && element.scrollWidth > element.clientWidth))
          .map((element) => `${element.tagName} ${element.innerText.slice(0, 40)}`),
      ]);
      assert.deepEqual(wide, [], `${name} overflows at 720px`);
    }
    console.log("[proof] nothing overflows at 720px with long names, paths and commands");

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
    assert.deepEqual(await said.evaluate(() => (window as unknown as { heard: string[] }).heard), ["Claude Code needs you."]);
    console.log("[proof] a live region says needs you once");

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

main().catch((error) => { console.error(error); process.exit(1); });
