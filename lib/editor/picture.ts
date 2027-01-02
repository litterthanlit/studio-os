// Server-only: pictures of a page Studio built, for the canvas. An app needs no public address for them.
import type { Page } from "puppeteer-core";
import { closeBrowserForcefully, launchRenderBrowser, lockDownPage } from "@/lib/render/browser";
import type { Later } from "./frame";
import { PROTOCOL, startingAt } from "./page/protocol";

/** A laptop's window, as the import pictures a public site. */
const WIDTH = 1440, HEIGHT = 900;
/** As large as the canvas keeps a picture, so it stays sharp when it fills a window. */
const SCALE = 2048 / WIDTH;
/** From an empty tab to the page's first content. */
const DRAWN_MS = 15_000;
/** A page can have something on it that never stops moving. */
const SETTLED_MS = 4_000;
/** Three of them have to fit in one reply of the host the site runs on. */
const MOST_BYTES = 850_000;

/** The same rule keeps a page in its frame on the canvas. */
const HOLDER = `<!doctype html><meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><style>body{margin:0;overflow:hidden;background:#fff}iframe{display:block;border:0;width:100%}</style><body></body>`;

type Said = { later: string[] } | { drawn: boolean };
type Holder = Window & { said(): Promise<Said>; give(names: string[], scripts: string[]): void };

/** Runs in the server's browser, and does for the page what the canvas does: hands it its code, and makes it as tall as it says. */
function hold(html: string, protocol: number, height: number) {
  const holder = window as unknown as Holder;
  const frame = document.createElement("iframe"), channel = new MessageChannel();
  const heard: Said[] = [];
  let wake: ((value: void) => void) | undefined;
  holder.said = async () => {
    while (!heard.length) await new Promise<void>((resolve) => { wake = resolve; });
    return heard.shift()!;
  };
  holder.give = (names, scripts) => channel.port1.postMessage({ type: "later", names, scripts });
  addEventListener("message", (event) => {
    if (event.source === frame.contentWindow && event.data?.studio === "editable" && event.data.protocol === protocol)
      frame.contentWindow!.postMessage({ studio: "edit" }, "*", [channel.port2]);
  });
  channel.port1.onmessage = ({ data }) => {
    if (data.type === "size") frame.style.height = `${Math.max(height, data.height)}px`;
    if (data.type === "later") heard.push({ later: data.names });
    else if (data.type === "size" && !data.waiting) heard.push({ drawn: true });
    else if (data.type === "problem" && data.blank !== false) heard.push({ drawn: false });
    wake?.();
  };
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.height = `${height}px`;
  frame.srcdoc = html;
  document.body.replaceChildren(frame);
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** What it comes to, or nothing when it takes longer. */
async function within<T>(ms: number, work: Promise<T>) {
  let late: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<undefined>((done) => { late = setTimeout(() => done(undefined), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(late));
}

async function picture(tab: Page, html: string, later: Later) {
  const deadline = Date.now() + DRAWN_MS;
  await tab.evaluate(hold, html, PROTOCOL, HEIGHT);
  for (;;) {
    const said = await within(deadline - Date.now(), tab.evaluate(() => (window as unknown as Holder).said()));
    if (!said || ("drawn" in said && !said.drawn)) return;
    if ("drawn" in said) break;
    const scripts = await later(said.later);
    await tab.evaluate((names, code) => (window as unknown as Holder).give(names, code), said.later, scripts);
  }
  // Fonts, pictures and whatever fades in are there once two pictures in a row are the same.
  const take = (quality: number) => tab.screenshot({ type: "jpeg", quality });
  const settled = Date.now() + SETTLED_MS;
  let taken = await take(80);
  for (let last: Uint8Array | undefined; !(last && Buffer.compare(last, taken) === 0) && Date.now() < settled; taken = await take(80)) {
    last = taken;
    await pause(200);
  }
  if (taken.length > MOST_BYTES) taken = await take(60);
  return taken.length > MOST_BYTES ? undefined : taken;
}

/** The top of the page at each of these addresses, as JPEG. Nothing for one that draws nothing. */
export async function pictures({ html, later }: { html: string; later: Later }, at: (string | undefined)[], signal?: AbortSignal) {
  const browser = await launchRenderBrowser({ signal });
  const stop = () => void closeBrowserForcefully(browser);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const taken: (Uint8Array | undefined)[] = [];
    for (const place of at) {
      const tab = await browser.newPage();
      await lockDownPage(tab, "sealed");
      await tab.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE });
      await tab.setContent(HOLDER);
      taken.push(await picture(tab, startingAt(html, place), later));
      await tab.close();
    }
    return { taken, width: WIDTH * SCALE, height: HEIGHT * SCALE };
  } finally {
    signal?.removeEventListener("abort", stop);
    await closeBrowserForcefully(browser);
  }
}
