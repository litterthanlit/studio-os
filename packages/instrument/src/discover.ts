import type { Browser, Page } from "playwright-core";
import { keyOf, readApp, type App } from "./app";
import { moveColor, readColor, writeColor } from "./color";
import type { Change } from "./protocol";
import { serve } from "./server";
import type { Binding, Call, Cell } from "./types";
import { studio } from "./vite";

/** What trying a number showed. */
export type Finding = {
  cell: Cell;
  binding: Binding;
  /** The share of the picture that moved, at each moment. */
  effect: number[];
  /** It changes how the picture moves, not how one moment looks. */
  motion?: boolean;
  /** Values that still drew a picture without an error. */
  limits?: [number, number];
  /** Nothing showed it at these moments. It is reached the same way as this one, from the same constant or function. */
  like?: string;
  /** Milliseconds a change costs beyond drawing the frame. */
  cost?: number;
};
export type Found = { app: App; moments: number[]; findings: Finding[]; seconds: number };
export type Options = { browser: Browser; scripts: { page: string; still: string; workshop: string }; moments?: number[]; size?: { width: number; height: number }; press?: string[]; log?: (line: string) => void };

const STEP = 50;
const APART = "The app also reads it once, while it starts, so the screen and the code would not agree.";
const STUCK = "Some values stop the app from finishing a frame.";

/** Tries every number and color in the app while it runs, and measures what each one does to the picture. */
export async function discover(folder: string, { browser, scripts, moments = [3, 20, 50], size = { width: 480, height: 300 }, press = [], log = () => {} }: Options): Promise<Found> {
  const from = Date.now();
  const app = readApp(folder);
  const server = await serve(folder, [studio({ app, key: "discover", page: scripts.page, before: `${scripts.still};StudioStill.still();${scripts.workshop};` })], { cache: "discover" });
  const cells = [...app.cells.values()].filter((c) => c.lang !== "css");
  const styles = [...app.cells.values()].filter((c) => c.lang === "css");
  const findings = new Map<string, Finding>([...cells, ...styles].map((cell) => [cell.id, { cell, binding: { how: "none", why: "" }, effect: moments.map(() => 0) }]));
  const open = async () => {
    const page = await browser.newPage({ viewport: size });
    await page.goto(server.url, { waitUntil: "networkidle" });
    await advance(page, 0.2);
    for (const key of press) await page.keyboard.press(key), await advance(page, 0.1);
    return page;
  };
  try {
    const pages = await Promise.all(moments.map(open));
    const hot = new Set<string>();
    const owned = new Set<string>();
    const present = new Set<string>();
    let restless = false;
    const reach = (cell: Cell): Binding => ({ how: owned.has(cell.id) && !hot.has(cell.id) ? "owner" : "live" });
    await Promise.all(
      moments.map(async (seconds, at) => {
        const page = pages[at];
        await advance(page, seconds);
        const state = await page.evaluate(() => StudioWorkshop.state());
        for (const cell of cells) {
          if (state.read.includes(cell.slot)) hot.add(cell.id);
          if (state.owned.includes(cell.slot)) owned.add(cell.id);
          if (state.known.includes(cell.slot)) present.add(cell.id);
        }
        log(`At ${seconds} seconds`);
        // Nothing can be compared in an app that moves on with every drawing. Only longer runs show what a number does.
        if (!(await page.evaluate(() => StudioWorkshop.hold()))) return void (log(`  it never holds still`), (restless = true));
        for (const [i, cell] of cells.entries()) {
          if (!state.known.includes(cell.slot)) continue;
          const finding = findings.get(cell.id)!;
          const seen = await attempt(page, cell, !finding.limits);
          if (!seen) {
            finding.binding = { how: "none", why: STUCK };
            continue;
          }
          if (seen.effect > 0 && seen.back) {
            finding.effect[at] = seen.effect;
            finding.binding = reach(cell);
            if (cell.kind === "number") finding.limits ??= seen.range;
          } else if (seen.effect > 0 && finding.binding.how === "none") finding.binding = { how: "none", why: "The picture does not come back when the number does." };
          if (i % 100 === 99) log(`  tried ${i + 1} of ${cells.length} at ${seconds} seconds`);
        }
      }),
    );

    const whyNot = (cell: Cell) => {
      if (!present.has(cell.id)) return "This code did not run.";
      if (hot.has(cell.id) || cell.lang === "glsl") return "It runs every frame, but nothing changed on screen at these moments.";
      if (reachedBy(cell, app, safe).length > 0) return "Its code can run again, but nothing changed on screen at these moments.";
      return callersOf(cell, app).length > 0 ? "Its code runs only now and then, and running it again would leave a mark." : "The app reads it once, while it starts.";
    };
    const silent = () => cells.filter((c) => findings.get(c.id)!.effect.every((e) => e === 0) && present.has(c.id));
    const safe = restless ? new Map<string, Set<number>>() : await callsThatRepeat(pages, app, async (at) => {
      await pages[at].close();
      pages[at] = await open();
      await advance(pages[at], moments[at]);
      return pages[at];
    });
    log(`${safe.size} of ${app.calls.size} functions can run again without a trace`);
    for (const [i, cell] of silent().entries()) {
      if (i % 25 === 0) log(`  looking for another way to reach number ${i + 1}`);
      if (cell.lang !== "js" || hot.has(cell.id)) continue;
      for (const call of reachedBy(cell, app, safe)) {
        const finding = findings.get(cell.id)!;
        const tries = await Promise.all(pages.map((page) => attempt(page, cell, true, call.slot)));
        for (const [at, seen] of tries.entries()) {
          if (!seen) finding.binding = { how: "none", why: STUCK };
          if (!seen || !(seen.effect > 0 && seen.back)) continue;
          finding.effect[at] = seen.effect;
          finding.binding = { how: "replay", call: call.id };
          finding.cost = Math.max(finding.cost ?? 0, seen.cost);
          if (cell.kind === "number") finding.limits = widest(finding.limits, seen.range);
        }
        if (finding.binding.how === "replay" || finding.binding.how === "none" && finding.binding.why) break;
      }
    }
    await Promise.all(pages.slice(1).map((page) => page.close()));
    log(`Trying ${styles.length} numbers in the styles`);
    for (const [cell, moved] of await tryStyles(styles, pages[0], browser)) findings.set(cell.id, { cell, binding: moved > 0 ? { how: "live" } : { how: "none", why: "Nothing on the page showed it at this size." }, effect: moments.map((_, at) => (at === 0 ? moved : 0)) });
    await pages[0].close();

    const moving = silent().filter((c) => c.kind === "number" && (hot.has(c.id) || owned.has(c.id) || c.lang === "glsl" || c.inside === ""));
    log(`${moving.length} left that may only change how it moves`);
    for (const cell of await changesInMotion(moving, open, moments[0])) {
      const finding = findings.get(cell.id)!;
      finding.motion = true;
      finding.binding = reach(cell);
    }
    const playable = cells.filter((c) => findings.get(c.id)!.binding.how !== "none");
    log(`Starting the app again with ${playable.length} numbers already in its code`);
    for (const cell of await startsApart(playable, findings, app, browser, server.url, size, press, moments[0])) Object.assign(findings.get(cell.id)!, { binding: { how: "none", why: APART }, motion: undefined });
    // A palette has colors for other pictures than the ones that were on screen, and two limits in one line can hide each other.
    const family = ({ kind, file, inside, lang, name }: Cell) => (lang !== "js" ? undefined : inside === "" ? `${kind} ${file}#${name.split(".")[0]}` : `${file}#${inside}()`);
    const reached = new Map([...findings.values()].filter((f) => (f.cell.inside === "" ? f.binding.how !== "none" && !f.motion : f.binding.how === "replay")).map((f) => [family(f.cell), f]));
    for (const finding of findings.values()) {
      if (finding.binding.how !== "none" || finding.binding.why) continue;
      const { cell } = finding;
      const sibling = reached.get(family(cell));
      if (sibling && family(cell) && (cell.inside === "" || reachedBy(cell, app, safe).some((c) => c.id === (sibling.binding as { call: string }).call))) Object.assign(finding, { binding: sibling.binding, like: sibling.cell.id });
      else finding.binding.why = whyNot(cell);
    }
  } finally {
    await server.close();
  }
  return { app, moments, findings: [...findings.values()], seconds: Math.round((Date.now() - from) / 1000) };
}

declare const StudioWorkshop: typeof import("./page/workshop");

// A busy computer can also be slow for that long, so it has to happen twice.
const attempt = async (...asked: Parameters<typeof attemptOnce>) => (await attemptOnce(...asked)) ?? (await attemptOnce(...asked));

async function attemptOnce(page: Page, cell: Cell, far: boolean, call?: number) {
  const test = { slot: cell.slot, value: cell.value, tests: testsFor(cell), limits: far ? farther(cell) : [], call };
  // A number can be how far a loop steps, and then a frame never ends. Only the browser can stop that.
  const session = await page.context().newCDPSession(page);
  let stuck = false;
  const timer = setTimeout(() => ((stuck = true), void session.send("Runtime.terminateExecution").catch(() => {})), 8000);
  try {
    return await page.evaluate((t) => StudioWorkshop.tryCell(t), test);
  } catch (error) {
    if (!stuck) throw error;
    await page.evaluate((t) => StudioWorkshop.recover(t), test);
  } finally {
    clearTimeout(timer);
    await session.detach();
  }
}

export async function advance(page: Page, seconds: number, step = STEP) {
  const steps = Math.round((seconds * 1000) / step);
  for (let done = 0; done < steps; done += 40) await page.evaluate(([n, each]) => (globalThis as unknown as { __still: { step(n: number, each: number): Promise<void> } }).__still.step(n, each), [Math.min(40, steps - done), step] as const);
}

// A whole number above one in a script often counts something, so it is tried as one and never as none.
const counts = (cell: Cell) => cell.lang === "js" && /^\d+$/.test(cell.text) && cell.value !== 1;
const nudges = (cell: Cell) => around(cell, [0.4, -0.4], [1.4, 0.65]);
const farther = (cell: Cell) => (cell.kind === "color" ? [] : around(cell, [-2, 2], counts(cell) ? [0.2, 3, 8] : [0, 0.2, 3, 8]));
function around(cell: Cell, plus: number[], times: number[]) {
  const base = Number(cell.value);
  if (base === 0) return plus;
  return times.map((x) => (counts(cell) ? Math.max(1, Math.round(base * x)) : base * x)).filter((x) => x !== base);
}
const testsFor = (cell: Cell) => (cell.kind === "color" ? [turned(cell)] : nudges(cell));
const turned = (cell: Cell) => writeColor(moveColor(readColor(cell.value).rgb, { turn: 120, chroma: 1.3, light: 0.75 }), cell.value);
const widest = (a: [number, number] | undefined, b: [number, number]): [number, number] => (a ? [Math.max(a[0], b[0]), Math.min(a[1], b[1])] : b);

async function callsThatRepeat(pages: Page[], app: App, fresh: (at: number) => Promise<Page>) {
  const names = new Map([...app.calls.values()].map((c) => [c.slot, c.id]));
  const safe = new Map<string, Set<number>>();
  const broken = new Set<number>();
  await Promise.all(
    pages.map(async (page, at) => {
      for (let left = [...names.keys()]; left.length > 0; ) {
        const { good, broke } = await page.evaluate((slots) => StudioWorkshop.callsThatRepeat(slots), left);
        for (const { call, reads } of good) safe.set(names.get(call)!, new Set([...(safe.get(names.get(call)!) ?? []), ...reads]));
        if (broke === undefined) return;
        broken.add(broke);
        left = left.slice(left.indexOf(broke) + 1).filter((slot) => !broken.has(slot));
        page = await fresh(at);
      }
    }),
  );
  for (const slot of broken) safe.delete(names.get(slot)!);
  return safe;
}

/** Functions that read the number when they run again. A constant is read once, so its users are found by name. */
const reachedBy = (cell: Cell, app: App, safe: Map<string, Set<number>>) =>
  callersOf(cell, app).filter((call) => safe.has(call.id) && (cell.inside === "" || safe.get(call.id)!.has(cell.slot))).slice(0, 4);

// The function the number is in, or those that use the constant, then what calls it, then what calls that.
function callersOf(cell: Cell, app: App): Call[] {
  const all = [...app.calls.values()];
  const users = cell.inside === "" ? app.usersOf(keyOf(cell)) : new Set<string>();
  const order: Call[] = all.filter((c) => (cell.inside === "" ? c.uses.some((key) => users.has(key)) : c.file === cell.file && c.name === cell.inside));
  let names = new Set([cell.inside, ...order.map((c) => c.name)].filter(Boolean));
  for (let level = 0; level < 5 && names.size > 0; level += 1) {
    const next = all.filter((c) => !order.includes(c) && c.calls.some((name) => names.has(name)));
    order.push(...next);
    names = new Set(next.map((c) => c.name));
  }
  return order;
}

// Styles are drawn by the browser, not by the app, so they show only in a picture of the whole page.
async function tryStyles(cells: Cell[], page: Page, browser: Browser) {
  const table = await browser.newPage();
  const see = async (changes: Change[]) => {
    await page.evaluate((c) => (StudioWorkshop.shop().set(c), StudioWorkshop.shop().redraw()), changes);
    return (await page.screenshot({ type: "png", animations: "disabled" })).toString("base64");
  };
  const out: [Cell, number][] = [];
  const base = await see([]);
  for (const cell of cells) {
    const now = await see([[cell.slot, testsFor(cell)[0]]]);
    await see([[cell.slot, cell.value]]);
    out.push([cell, now === base ? 0 : await table.evaluate(movedBetween, [base, now] as const)]);
  }
  await table.close();
  return out;
}

/** The share of two pictures of a page that differs. Runs in a page of its own. */
export const movedBetween = async (pictures: readonly [string, string]) => {
  const [a, b] = await Promise.all(
    pictures.map(async (data) => {
      const image = Object.assign(new Image(), { src: `data:image/png;base64,${data}` });
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d")!;
      canvas.drawImage(image, 0, 0);
      return canvas.getImageData(0, 0, image.width, image.height).data;
    }),
  );
  let moved = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) moved += 1;
  return moved / (a.length / 4);
};

/** The share of two pictures from `StudioWorkshop.picture()` that differs. */
export function apart(one: string, other: string) {
  const [a, b] = [Buffer.from(one, "base64"), Buffer.from(other, "base64")];
  let moved = 0;
  for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) > 8) moved += 1;
  return moved / a.length;
}

/** A page that starts with these numbers, as if they were in the code. */
export const givenFrom = (page: Page, changes: Change[]) => page.addInitScript((c) => ((globalThis as { __studioGiven?: unknown }).__studioGiven = c), changes);

// The app started with a number in its code, and the app given the same number right after it started. When they
// differ, some copy did not follow, and what is on screen is not what Keep would write.
async function startsApart(cells: Cell[], findings: Map<string, Finding>, app: App, browser: Browser, url: string, size: { width: number; height: number }, press: string[], start: number) {
  const run = async (group: Cell[], early: boolean) => {
    const changes = together(group);
    const page = await browser.newPage({ viewport: size });
    try {
      if (early) await givenFrom(page, changes);
      await page.goto(url, { waitUntil: "networkidle" });
      const replays = group.flatMap((c) => { const b = findings.get(c.id)!.binding; return b.how === "replay" ? [[c.slot, app.slot("call", b.call)] as const] : []; });
      if (!early) await page.evaluate(([c, calls]) => { const shop = StudioWorkshop.shop(); for (const [slot, call] of calls) shop.replays.set(slot, call); shop.set(c); }, [changes, replays] as const);
      await advance(page, 0.2);
      for (const key of press) await page.keyboard.press(key), await advance(page, 0.1);
      await advance(page, start);
      return await page.evaluate(() => StudioWorkshop.picture());
    } finally {
      await page.close();
    }
  };
  return split(cells, async (group) => apart(...((await Promise.all([run(group, true), run(group, false)])) as [string, string])) > 0.001);
}

/** One value for each. Neighbours go opposite ways, because `speed` and the 1000 it is divided by would cancel out. */
const together = (group: Cell[]) => group.map((c, i) => [c.slot, testsFor(c)[i % 2] ?? testsFor(c)[0]] as Change);

/** Many numbers share a run, and only groups that showed something are split further. */
async function split(cells: Cell[], shows: (group: Cell[]) => Promise<boolean>) {
  const out: Cell[] = [];
  let groups = Array.from({ length: Math.ceil(cells.length / 12) }, (_, i) => cells.slice(i * 12, i * 12 + 12));
  while (groups.length > 0) {
    const next: Cell[][] = [];
    for (let i = 0; i < groups.length; i += 3)
      await Promise.all(
        groups.slice(i, i + 3).map(async (group) => {
          if (!(await shows(group))) return;
          if (group.length === 1) out.push(group[0]);
          else next.push(group.slice(0, group.length >> 1), group.slice(group.length >> 1));
        }),
      );
    groups = next;
  }
  return out;
}

// Two runs of the same seconds, one with the numbers changed.
async function changesInMotion(cells: Cell[], open: () => Promise<Page>, start: number) {
  const run = async (group: Cell[]) => {
    const page = await open();
    try {
      await advance(page, start);
      await page.evaluate((changes) => StudioWorkshop.shop().set(changes), together(group));
      await advance(page, 3);
      return await page.evaluate(() => StudioWorkshop.picture());
    } finally {
      await page.close();
    }
  };
  if (cells.length === 0) return [];
  const [base, again] = await Promise.all([run([]), run([])]);
  const noise = apart(base, again);
  return split(cells, async (group) => apart(await run(group), base) > noise + 0.001);
}
