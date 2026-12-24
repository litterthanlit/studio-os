import type { Browser, Frame, Page } from "playwright-core";
import { play } from "./play";
import { serve } from "./server";

/** Milliseconds. */
export type Spread = { typical: number; worst: number; many: number };
export type Measured = {
  /** The app by itself, then with its controls and nobody touching them. */
  plain: Pace;
  resting: Pace;
  playing: { label: string; pace: Pace; delay: Spread; reloads: number; requests: number }[];
};
type Pace = { fps: number; frame: Spread };

/** How the app runs by itself, with its controls, and while a hand keeps moving each one. */
export async function measure(folder: string, { browser, seconds = 3, size = { width: 1280, height: 800 } }: { browser: Browser; seconds?: number; size?: { width: number; height: number } }): Promise<Measured> {
  const alone = await serve(folder, [], { cache: "plain" });
  let plain: Pace;
  try {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height - 64 } });
    await page.goto(alone.url, { waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    plain = await pace(page.mainFrame(), seconds);
    await page.close();
  } finally {
    await alone.close();
  }
  const it = await play(folder);
  try {
    const page = await browser.newPage({ viewport: size });
    await page.goto(it.url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => (globalThis as unknown as Deck).studioDeck.readings.length > 0);
    await page.waitForTimeout(1500);
    // Looking for what matters under the pointer draws extra frames, and here only the hand is measured.
    await page.evaluate(() => (globalThis as unknown as Deck).studioDeck.look(false));
    const app = page.frames().find((f) => f !== page.mainFrame())!;
    const resting = await pace(app, seconds);
    const playing: Measured["playing"] = [];
    for (const { label } of it.sheet.controls) {
      const requests: string[] = [];
      const hear = (r: { url(): string }) => requests.push(r.url());
      const born = await app.evaluate(() => performance.timeOrigin);
      const from = await page.evaluate(() => (globalThis as unknown as Deck).studioDeck.readings.length);
      page.on("request", hear);
      const [result] = await Promise.all([pace(app, seconds), sweep(page, label, seconds)]);
      page.off("request", hear);
      const readings = await page.evaluate((n) => (globalThis as unknown as Deck).studioDeck.readings.slice(n), from);
      playing.push({ label, pace: result, delay: spread(readings.map((r) => r.drawn - r.asked)), reloads: (await app.evaluate(() => performance.timeOrigin)) === born ? 0 : 1, requests: requests.length });
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForTimeout(400);
    }
    await page.close();
    return { plain, resting, playing };
  } finally {
    await it.close();
  }
}
type Deck = { studioDeck: { readings: { asked: number; drawn: number }[]; look(on: boolean): void } };

async function sweep(page: Page, label: string, seconds: number) {
  const box = (await page.getByRole("slider", { name: label, exact: true }).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  const start = Date.now();
  for (let s = 0; s < seconds; s = (Date.now() - start) / 1000) {
    await page.mouse.move(x + 300 * Math.sin(s * 2.4), y);
    await page.waitForTimeout(6);
  }
  await page.mouse.up();
}

async function pace(frame: Frame, seconds: number): Promise<Pace> {
  const gaps = await frame.evaluate(
    (ms) =>
      new Promise<number[]>((done) => {
        const at: number[] = [];
        const step = (now: number) => {
          at.push(now);
          if (now - at[0] < ms) requestAnimationFrame(step);
          else done(at.slice(1).map((t, i) => t - at[i]));
        };
        requestAnimationFrame(step);
      }),
    seconds * 1000,
  );
  return { fps: (gaps.length * 1000) / gaps.reduce((a, b) => a + b, 0), frame: spread(gaps) };
}

function spread(list: number[]): Spread {
  const sorted = list.toSorted((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
  return { typical: at(0.5), worst: at(0.95), many: list.length };
}
