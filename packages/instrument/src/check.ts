import type { Browser, Page } from "playwright-core";
import { readApp } from "./app";
import { BEYOND, cellsOf, valuesAt } from "./control";
import { advance, apart, givenFrom, movedBetween } from "./discover";
import { serve } from "./server";
import { problemsIn, type Maps } from "./sheet";
import type { Sheet, Take } from "./types";
import { studio } from "./vite";

/** Less of the picture than this is nothing a person would notice. */
const SEEN = 0.001;
/** Two pictures closer than this are the same picture. */
const SAME = 0.0005;

export type Checked = {
  problems: string[];
  /** Worth a look, but nothing is wrong. */
  notes: string[];
  controls: { id: string; label: string; low: number; high: number; beyond: number; back: number; motion: boolean }[];
  /** One picture for each moment, with a row for each control: pushed low, low, as written, high, pushed high. */
  sheets: { seconds: number; picture: Buffer }[];
  maps: Maps;
};
export type Scripts = { page: string; still: string; workshop: string };

/** Opens the app with only the sheet's numbers changeable, on a clock that waits. */
export async function openStill(folder: string, sheet: Sheet, { browser, scripts, size, cache }: { browser: Browser; scripts: Scripts; size: { width: number; height: number }; cache: string }) {
  const app = readApp(folder);
  const server = await serve(folder, [studio({ app, sheet, key: "check", page: scripts.page, workshop: true, before: `${scripts.still};StudioStill.still();${scripts.workshop};` })], { cache });
  /** `written` starts the app with these numbers in its code, the way it starts after Keep. */
  const open = async (take?: Take, written = false) => {
    const page = await browser.newPage({ viewport: size });
    if (take && written) await givenFrom(page, changes(take));
    await page.goto(server.url, { waitUntil: "networkidle" });
    if (take && !written) await page.evaluate((c) => StudioWorkshop.shop().set(c), changes(take));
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
  if (problems.length) return { problems, notes: [], controls: [], sheets: [], maps: {} };
  const it = await openStill(folder, sheet, { browser, scripts, size, cache: "check" });
  const controls: Checked["controls"] = [];
  const rows: { label: string; pictures: string[] }[][] = moments.map(() => []);
  const notes = heldBack(sheet);
  const crashed: string[] = [];
  const maps: Maps = {};
  const table = await browser.newPage();
  try {
    const photo = async (page: Page) => (await page.screenshot({ type: "png", animations: "disabled" })).toString("base64");
    const heldAt = async (seconds: number) => {
      const page = await it.open();
      page.on("pageerror", (error) => crashed.push(error.message));
      await advance(page, seconds);
      const holds = await page.evaluate(() => StudioWorkshop.show([]));
      return { page, holds, base: await photo(page) };
    };
    type Held = Awaited<ReturnType<typeof heldAt>>;
    const held = await Promise.all(moments.map(heldAt));
    const holds = held.every((h) => h.holds);
    const see = async ({ page, base }: Held, take: Take) => {
      await page.evaluate((changes) => StudioWorkshop.show(changes), it.changes(take));
      const picture = await photo(page);
      return { picture, moved: await table.evaluate(movedBetween, [base, picture] as const), burnt: (await table.evaluate(whiteIn, picture)) - (await table.evaluate(whiteIn, base)) };
    };
    for (const control of holds ? sheet.controls : []) {
      const look = async (moment: Held) => {
        const under = await see(moment, { [control.id]: -BEYOND });
        const low = await see(moment, { [control.id]: -1 });
        const high = await see(moment, { [control.id]: 1 });
        const over = await see(moment, { [control.id]: BEYOND });
        const back = await see(moment, {});
        return { low, high, beyond: Math.max(under.moved, over.moved), back, pictures: [under, low, back, high, over].map((x) => x.picture) };
      };
      const seen = await Promise.all(moments.map(async (seconds, at) => {
        const first = await look(held[at]);
        if (first.back.moved <= SAME) return first;
        // Some apps count the frames they draw, for example to pick a resolution. Only a change that also stays in a new page is the control's.
        await held[at].page.close();
        held[at] = await heldAt(seconds);
        return look(held[at]);
      }));
      for (const [at, { pictures }] of seen.entries()) rows[at].push({ label: control.label, pictures });
      maps[control.id] = await table.evaluate(mapOf, rows.map((r) => r.at(-1)!.pictures.slice(1, 4)));
      const most = (pick: (s: (typeof seen)[number]) => number) => Math.max(...seen.map(pick));
      for (const end of ["low", "high"] as const) if (most((s) => s[end].burnt) > 0.08) notes.push(`${control.label} burns out to white at its ${end} end. Lower a brightness together with it.`);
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
    // What is on screen has to be what the code would show with the same numbers in it.
    for (const { id, label } of sheet.controls) {
      const run = async (t: number, written: boolean) => {
        const page = await it.open({ [id]: t }, written);
        await advance(page, moments[0]);
        const picture = await page.evaluate(() => StudioWorkshop.picture());
        await page.close();
        return picture;
      };
      const [low, lowWritten, high, highWritten] = await Promise.all([run(-1, false), run(-1, true), run(1, false), run(1, true)]);
      if (Math.max(apart(low, lowWritten), apart(high, highWritten)) >= SEEN) problems.push(`${label} doesn’t look the way the code would. The app also reads one of its numbers once, while it starts.`);
    }
    for (const c of controls) {
      if (c.low < SEEN) problems.push(`${c.label} shows nothing at its low end.`);
      if (c.high < SEEN) problems.push(`${c.label} shows nothing at its high end.`);
      for (const end of ["low", "high"] as const) if (c[end] >= SEEN && c[end] < 0.01 && !c.motion) notes.push(`${c.label} changes less than 1% of the picture at its ${end} end.`);
      if (c.back > SAME) problems.push(`${c.label} doesn’t come back to the app as written.`);
    }
    problems.push(...new Set(crashed));
    return { problems, notes, controls, maps, sheets: holds ? await Promise.all(moments.map(async (seconds, at) => ({ seconds, picture: await contactSheet(browser, rows[at]) }))) : [] };
  } finally {
    await table.close();
    await it.close();
  }
}

// Ends that go farther than discovery found safe stop there, and the person writing the sheet should know.
function heldBack(sheet: Sheet) {
  const notes: string[] = [];
  for (const { label, parts } of sheet.controls)
    for (const part of parts) {
      if (!("cell" in part)) continue;
      const [least, most] = sheet.limits[part.cell] ?? [-Infinity, Infinity];
      for (const end of ["low", "high"] as const) if (part[end] < least || part[end] > most) notes.push(`${label}: ${part.cell} is safe from ${least} to ${most}, so its ${end} end stops there and not at ${part[end]}.`);
    }
  return notes;
}

/** Where each end differs from the app as written, at the moment it differs the most. Rows of 48, from 0 to 9. */
const mapOf = async (moments: string[][]) => {
  const width = 48;
  let most: number[] = [];
  for (const pictures of moments) {
    const [low, base, high] = await Promise.all(pictures.map(async (data) => {
      const image = Object.assign(new Image(), { src: `data:image/png;base64,${data}` });
      await image.decode();
      const height = Math.max(1, Math.round((width * image.height) / image.width));
      const canvas = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d")!;
      canvas.imageSmoothingQuality = "high";
      canvas.drawImage(image, 0, 0, width, height);
      return canvas.getImageData(0, 0, width, height).data;
    }));
    const moved = Array.from({ length: base.length / 4 }, (_, i) => Math.max(...[low, high].map((end) => (Math.abs(end[i * 4] - base[i * 4]) + Math.abs(end[i * 4 + 1] - base[i * 4 + 1]) + Math.abs(end[i * 4 + 2] - base[i * 4 + 2])) / 765)));
    most = moved.map((x, i) => Math.max(x, most[i] ?? 0));
  }
  // A third of the way from black to white is as strong as it gets for a hand choosing between words.
  return { width, map: most.map((x) => Math.min(9, Math.round(x * 27))).join("") };
};

/** The share of a picture that is plain white. */
const whiteIn = async (picture: string) => {
  const image = Object.assign(new Image(), { src: `data:image/png;base64,${picture}` });
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d")!;
  canvas.drawImage(image, 0, 0);
  const { data } = canvas.getImageData(0, 0, image.width, image.height);
  let white = 0;
  for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) > 248) white += 1;
  return white / (data.length / 4);
};

async function contactSheet(browser: Browser, rows: { label: string; pictures: string[] }[]) {
  const page = await browser.newPage({ viewport: { width: 1720, height: 100 } });
  await page.setContent(`<style>body{margin:16px;font:14px system-ui;background:#111;color:#eee}div{display:grid;grid-template-columns:90px repeat(5,1fr);gap:6px;margin-bottom:6px;align-items:center}img{width:100%;display:block}</style>`);
  await page.evaluate((all) => {
    const head = document.createElement("div");
    head.append(...["", "Pushed low", "Low", "As written", "High", "Pushed high"].map((text) => Object.assign(document.createElement("span"), { textContent: text })));
    document.body.append(head);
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
