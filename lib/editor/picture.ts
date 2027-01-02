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

/** `wants` names code the page came without. `drawn` is unset until there is something to see, and false for a page with nothing but a reason on it. */
type Now = { wants: string[]; drawn?: boolean; at?: string };
type Holder = Window & { now: Now; give(names: string[], scripts: string[]): void };

/** Runs in the server's browser, and does for the page what the canvas does: hands it its code, and makes it as tall as it says. */
function hold(html: string, protocol: number, height: number) {
  const holder = window as unknown as Holder;
  const frame = document.createElement("iframe"), channel = new MessageChannel();
  holder.now = { wants: [] };
  holder.give = (names, scripts) => channel.port1.postMessage({ type: "later", names, scripts });
  addEventListener("message", (event) => {
    if (event.source === frame.contentWindow && event.data?.studio === "editable" && event.data.protocol === protocol)
      frame.contentWindow!.postMessage({ studio: "edit" }, "*", [channel.port2]);
  });
  channel.port1.onmessage = ({ data }) => {
    if (data.type === "links") holder.now.at = data.at;
    else if (data.type === "later") holder.now.wants.push(...data.names);
    else if (data.type === "size") {
      frame.style.height = `${Math.max(height, data.height)}px`;
      if (holder.now.drawn !== false) holder.now.drawn = data.waiting ? undefined : true;
    } else if (data.type === "problem" && data.blank !== false) holder.now.drawn = false;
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
  const take = (quality: number) => tab.screenshot({ type: "jpeg", quality });
  await tab.evaluate(hold, html, PROTOCOL, HEIGHT);
  let last: Uint8Array | undefined, settled: number | undefined;
  for (;;) {
    const { drawn, wants, at } = await tab.evaluate(() => {
      const { now } = window as unknown as Holder;
      return { ...now, wants: now.wants.splice(0) };
    });
    if (drawn === false) return;
    if (wants.length) await tab.evaluate((names, code) => (window as unknown as Holder).give(names, code), wants, await later(wants));
    else if (drawn) {
      // Fonts, pictures and whatever fades in are there once two pictures in a row are the same.
      const taken = await take(80);
      settled ??= Date.now() + SETTLED_MS;
      if ((last && Buffer.compare(last, taken) === 0) || Date.now() > settled) {
        const jpeg = taken.length > MOST_BYTES ? await take(60) : taken;
        return jpeg.length > MOST_BYTES ? undefined : { jpeg, at };
      }
      last = taken;
    } else if (Date.now() > deadline) return;
    await pause(drawn ? 200 : 50);
  }
}

/** The top of the page at each of these addresses, as JPEG, and where the app went from there. Nothing for one that draws nothing. */
export async function pictures({ html, later }: { html: string; later: Later }, at: (string | undefined)[], signal?: AbortSignal) {
  const browser = await launchRenderBrowser({ signal });
  const stop = () => void closeBrowserForcefully(browser);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const taken: Awaited<ReturnType<typeof picture>>[] = [];
    for (const place of at) {
      const tab = await browser.newPage();
      await lockDownPage(tab, "sealed");
      await tab.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE });
      await tab.setContent(HOLDER);
      // A page that never lets go of its tab can't hold up the others.
      taken.push(await within(DRAWN_MS + SETTLED_MS * 2, picture(tab, startingAt(html, place), later)));
      await within(SETTLED_MS, tab.close());
    }
    return { taken, width: WIDTH * SCALE, height: HEIGHT * SCALE };
  } finally {
    signal?.removeEventListener("abort", stop);
    await closeBrowserForcefully(browser);
  }
}
