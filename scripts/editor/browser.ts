/** The simulated chat in Chromium, with someone's Studio on the other end. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";
import { chromium, type Browser, type FrameLocator, type Locator, type Page } from "playwright";
import type { ChatPage } from "./host";

export const evidence = process.env.STUDIO_EDITOR_EVIDENCE;
type Hosted = Window & { chat: ChatPage };
export type ChatServer = { html: string; call(name: string, args: Record<string, unknown>): Promise<unknown> };

export function launchBrowser() {
  if (evidence) mkdirSync(evidence, { recursive: true });
  // Take evidence with Playwright's own browser. Full Chrome draws a sandboxed frame at half width at 2x.
  return chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
}

// Chromium may report unscaled child coordinates across a sandboxed frame.
// Aim at the first line (a wrapped heading can have separately editable children).
export async function selectInArtboard(page: Page, element: Locator, clickCount = 1, root: FrameLocator | Page = page) {
  // The page can be there before people see it, and nobody clicks what is still covered.
  await root.getByText(/^(Opening|Still opening) /).waitFor({ state: "hidden" });
  const box = (await root.locator(".object iframe").boundingBox())!;
  const point = await element.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const line = parseFloat(getComputedStyle(el).lineHeight) || rect.height;
    return { x: (rect.left + Math.min(rect.width / 2, 24)) / innerWidth,
      y: (rect.top + Math.min(line, rect.height) / 2) / innerHeight };
  });
  await page.mouse.click(box.x + point.x * box.width, box.y + point.y * box.height, { clickCount });
}

export async function openChat(browser: Browser, studio: ChatServer, options: { width: number; height: number; theme?: string; panel?: boolean; video?: string }) {
  const { width, height } = options;
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: evidence ? 2 : 1,
    ...(options.video ? { recordVideo: { dir: options.video, size: { width, height } } } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [], requests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/font|\[blocked/i.test(message.text())) errors.push(message.text()); });
  page.on("request", (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith("https://host.invalid")) requests.push(request.url()); });
  const script = esbuild.buildSync({
    stdin: { contents: 'import {chatPage,chatStyle} from "./host"; window.chatPage=chatPage; document.head.append(Object.assign(document.createElement("style"),{textContent:chatStyle}))', resolveDir: import.meta.dirname ?? __dirname },
    bundle: true, format: "iife", write: false,
  }).outputFiles[0]!.text;
  await page.route("https://host.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>' }));
  await page.goto("https://host.invalid/");
  await page.exposeFunction("callStudio", studio.call);
  await page.addScriptTag({ content: script });
  await page.evaluate(({ html, theme, panel }) => {
    const w = window as unknown as Hosted & { chatPage: typeof import("./host").chatPage; callStudio: never };
    w.chat = w.chatPage({ html, call: w.callStudio, theme, panel } as never);
  }, { html: studio.html, theme: options.theme, panel: options.panel });
  const view = page.frameLocator("iframe");
  const state = () => page.evaluate(() => (window as unknown as Hosted).chat.state);
  const say = (who: string, text: string) => page.evaluate(([who, text]) => (window as unknown as Hosted).chat.say(who as "you", text!), [who, text]);
  const open = (args: Record<string, unknown> = { fresh: true }) => page.evaluate((args) => (window as unknown as Hosted).chat.open(args), args);
  const shot = async (name: string) => { if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") }); };
  const heard = async (pattern: RegExp) => {
    await page.waitForFunction(([source]) => new RegExp(source!, "s").test((window as unknown as Hosted).chat.state.context), [pattern.source])
      .catch(async () => { await shot("missing"); assert.fail(`The agent never heard ${pattern}. It heard: ${JSON.stringify(await state())}`); });
    return (await state()).context;
  };
  return { page, view, state, say, open, shot, heard, errors, requests, context };
}
