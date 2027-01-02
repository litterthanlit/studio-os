/** Apps of a few files, built for real and opened the way the editor opens them. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import type { Browser } from "playwright";
import type { checkPlace } from "../../lib/editor/check";
import type { openFrame } from "../../lib/editor/frame";
import { writePage } from "../../lib/editor/lock";
import { openParts, type Opening } from "../../lib/editor/source/open";

const script = (file: string, globalName: string) => buildSync({
  entryPoints: [file], globalName, format: "iife", bundle: true, write: false, minify: true, target: "es2022",
}).outputFiles[0].text;
const runtime = script("lib/editor/page/runtime.ts", "StudioEditable");
const bridge = script("lib/editor/frame.ts", "bridge");
const check = script("lib/editor/check.ts", "check");

export type Files = Record<string, string | Buffer>;
export const nextFiles = (files: Files): Files => ({
  "package.json": `{ "dependencies": { "next": "16", "react": "19", "react-dom": "19" }, "scripts": { "dev": "next dev" } }`, ...files });
export const viteFiles = (files: Files, html = ""): Files => ({
  "package.json": `{ "dependencies": { "vite": "8", "react": "19", "react-dom": "19" }, "scripts": { "dev": "vite" } }`,
  "index.html": `<!doctype html><html lang="en"${html}><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  "src/main.jsx": `import "./index.css";
import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);`, "src/index.css": "", ...files });

type How = { /** To save, and not to show beside three others. */ large?: boolean; /** In the editor on a person's own machine. */ local?: boolean };
/** The app in a folder of its own, for as long as `run` takes. */
export async function smallApp<T>(files: Files, run: (folder: string, open: (opening: Omit<Opening, "folder">, how?: How) => Promise<Awaited<ReturnType<typeof openParts>> & { html: string }>) => Promise<T>) {
  const folder = mkdtempSync(join(tmpdir(), "studio-small-"));
  try {
    symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
    return await run(folder, async (opening, { large, local } = {}) => {
      const opened = await openParts({ folder, ...opening }, local ? undefined : runtime, large);
      return { ...opened, html: writePage(opened.page) };
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The page in a frame that is as tall as the page says, as the editor's is. */
export async function framed(browser: Browser, html: string, width = 1440) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.route("https://studio.invalid/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body style='margin:0'><iframe style='border:0;height:500px'></iframe>" }));
  await page.goto("https://studio.invalid/");
  await page.addScriptTag({ content: bridge });
  const problems: string[] = [];
  await page.exposeFunction("problem", (message: string) => void problems.push(message));
  await page.evaluate(([html, width]) => {
    const { bridge, problem } = window as unknown as { bridge: { openFrame: typeof openFrame }; problem(message: string): void };
    const frame = document.querySelector("iframe")!;
    frame.style.width = width + "px";
    bridge.openFrame(frame, html, message => {
      if (message.type === "problem" && message.message) problem(message.message);
      if (message.type !== "size") return;
      frame.dataset.heard = "";
      frame.style.height = Math.max(24, message.height) + "px";
    });
  }, [html, width] as const);
  return {
    page, app: page.frames()[1], problems,
    /** As tall as the page wants it, once it asks for nothing more. */
    height: () => page.evaluate(async () => {
      const frame = document.querySelector("iframe")!;
      for (let same = 0, was = 0, looks = 0; same < 12; looks++) {
        if (looks > 240) throw new Error("The page is " + frame.offsetHeight + " px tall and still growing.");
        await new Promise(requestAnimationFrame);
        same = "heard" in frame.dataset && frame.offsetHeight === was ? same + 1 : 0;
        was = frame.offsetHeight;
      }
      return frame.offsetHeight;
    }),
    resize: (width: number) => page.evaluate(width => { document.querySelector("iframe")!.style.width = width + "px"; }, width),
    /** What the editor says about this page next to another copy of it. */
    async compared() {
      await page.addScriptTag({ content: check });
      return page.evaluate(html => (window as unknown as { check: { checkPlace: typeof checkPlace } }).check.checkPlace({ before: html, after: html, width: 1440 }), html);
    },
  };
}
