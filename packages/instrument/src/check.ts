import type { Browser, Page } from "playwright-core";
import { readApp } from "./app";
import { cellsOf, valuesAt } from "./control";
import { advance, apart, movedBetween } from "./discover";
import { serve } from "./server";
import { problemsIn } from "./sheet";
import type { Sheet, Take } from "./types";
import { studio } from "./vite";

/** Less of the picture than this is nothing a person would notice. */
const SEEN = 0.001;

export type Checked = {
  problems: string[];
  controls: { id: string; label: string; low: number; high: number; beyond: number; back: number; motion: boolean }[];
  /** One row for each control: low, as written, high. */
  sheet?: Buffer;
};
export type Scripts = { page: string; still: string; workshop: string };

/** Opens the app with only the sheet's numbers changeable, on a clock that waits. */
export async function openStill(folder: string, sheet: Sheet, { browser, scripts, size, cache }: { browser: Browser; scripts: Scripts; size: { width: number; height: number }; cache: string }) {
  const app = readApp(folder);
  const server = await serve(folder, [studio({ app, sheet, key: "check", page: scripts.page, workshop: true, before: `${scripts.still};StudioStill.still();${scripts.workshop};` })], { cache });
  const open = async (take?: Take) => {
    const page = await browser.newPage({ viewport: size });
    await page.goto(server.url, { waitUntil: "networkidle" });
    if (take) await page.evaluate((c) => StudioWorkshop.shop().set(c), changes(take));
    await advance(page, 0.2);
    return page;
  };
  const changes = (take: Take) => sheet.controls.flatMap((c) => [...valuesAt(c, take[c.id] ?? 0, app.cells, sheet.limits)].map(([id, value]) => [app.cells.get(id)!.slot, value] as [number, number | string]));
  return { app, open, changes, close: () => server.close() };
}

declare const StudioWorkshop: typeof import("./page/workshop");

/** Proves that each control does something you can see at both ends, and that the middle is the app as written. */
export async function check(folder: string, sheet: Sheet, { browser, scripts, moments = [3, 14, 45], size = { width: 480, height: 300 } }: { browser: Browser; scripts: Scripts; moments?: number[]; size?: { width: number; height: number } }): Promise<Checked> {
  const problems = problemsIn(sheet, readApp(folder));
  if (problems.length) return { problems, controls: [] };
  const it = await openStill(folder, sheet, { browser, scripts, size, cache: "check" });
  const controls: Checked["controls"] = [];
  const rows: { label: string; pictures: string[] }[] = [];
  const crashed: string[] = [];
  const table = await browser.newPage();
  try {
    const pages = await Promise.all(moments.map(async (seconds) => {
      const page = await it.open();
      page.on("pageerror", (error) => crashed.push(error.message));
      await advance(page, seconds);
      return page;
    }));
    const holds = (await Promise.all(pages.map((page) => page.evaluate(() => StudioWorkshop.show([]))))).every(Boolean);
    const photo = async (page: Page) => (await page.screenshot({ type: "png" })).toString("base64");
    const written = await Promise.all(pages.map(photo));
    const see = async (page: Page, take: Take) => {
      await page.evaluate((changes) => StudioWorkshop.show(changes), it.changes(take));
      const picture = await photo(page);
      return { picture, moved: await table.evaluate(movedBetween, [written[pages.indexOf(page)], picture] as const) };
    };
    for (const control of holds ? sheet.controls : []) {
      const seen = await Promise.all(pages.map(async (page) => {
        const low = await see(page, { [control.id]: -1 });
        const high = await see(page, { [control.id]: 1 });
        const beyond = Math.max((await see(page, { [control.id]: -1.6 })).moved, (await see(page, { [control.id]: 1.6 })).moved);
        return { low, high, beyond, back: await see(page, {}) };
      }));
      const most = (pick: (s: (typeof seen)[number]) => number) => Math.max(...seen.map(pick));
      const best = seen.reduce((a, b) => (b.low.moved + b.high.moved > a.low.moved + a.high.moved ? b : a));
      rows.push({ label: control.label, pictures: [best.low.picture, best.back.picture, best.high.picture] });
      const motion = control.parts.some((p) => cellsOf(p).some((id) => it.app.cells.get(id)?.clock));
      controls.push({ id: control.id, label: control.label, low: most((s) => s.low.moved), high: most((s) => s.high.moved), beyond: most((s) => s.beyond), back: most((s) => s.back.moved), motion });
    }
    if (!holds) for (const { id, label } of sheet.controls) controls.push({ id, label, low: 0, high: 0, beyond: 0, back: 0, motion: true });
    // What changes only the way it moves needs time to show.
    for (const control of controls.filter((c) => c.low < SEEN || c.high < SEEN)) {
      const run = async (t: number) => {
        const page = await it.open();
        await advance(page, moments[0]);
        await page.evaluate((changes) => StudioWorkshop.shop().set(changes), it.changes({ [control.id]: t }));
        await advance(page, 3);
        const picture = await page.evaluate(() => StudioWorkshop.picture());
        await page.close();
        return picture;
      };
      const [low, base, high] = await Promise.all([run(-1), run(0), run(1)]);
      [control.low, control.high] = [Math.max(control.low, apart(low, base)), Math.max(control.high, apart(high, base))];
      control.motion = true;
    }
    for (const c of controls) {
      if (c.low < SEEN) problems.push(`${c.label} shows nothing at its low end.`);
      if (c.high < SEEN) problems.push(`${c.label} shows nothing at its high end.`);
      if (c.back > 0.0005) problems.push(`${c.label} doesn’t come back to the app as written.`);
    }
    problems.push(...new Set(crashed));
    return { problems, controls, sheet: await contactSheet(browser, rows) };
  } finally {
    await table.close();
    await it.close();
  }
}

async function contactSheet(browser: Browser, rows: { label: string; pictures: string[] }[]) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 100 } });
  await page.setContent(`<style>body{margin:16px;font:14px system-ui;background:#111;color:#eee}div{display:grid;grid-template-columns:110px repeat(3,1fr);gap:6px;margin-bottom:6px;align-items:center}img{width:100%;display:block}</style>`);
  await page.evaluate((all) => {
    for (const { label, pictures } of all) {
      const row = document.createElement("div");
      row.append(label, ...pictures.map((src) => Object.assign(new Image(), { src: `data:image/png;base64,${src}` })));
      document.body.append(row);
    }
  }, rows);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  const png = await page.screenshot({ fullPage: true });
  await page.close();
  return png;
}
