/** A running app becomes an instrument. Its numbers are found, played by hand, compared and kept, and its code is never lost. */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { planFor, readApp } from "../packages/instrument/src/app";
import { deckScript, pageScript, stillScript, workshopScript } from "../packages/instrument/src/bundle";
import { check, openStill } from "../packages/instrument/src/check";
import { valuesOf } from "../packages/instrument/src/control";
import { deckPage } from "../packages/instrument/src/deck/page";
import type { Deck } from "../packages/instrument/src/deck/main";
import { advance, discover } from "../packages/instrument/src/discover";
import { editsNow, keep } from "../packages/instrument/src/keep";
import { lift } from "../packages/instrument/src/app";
import { play } from "../packages/instrument/src/play";
import { serve, viteOf } from "../packages/instrument/src/server";
import { bind } from "../packages/instrument/src/sheet";
import type { Sheet, Take } from "../packages/instrument/src/types";
import { studio } from "../packages/instrument/src/vite";

const root = process.cwd();
const fixture = path.join(root, "scripts/fixtures/instrument");
const size = { width: 480, height: 300 };
const temporary: string[] = [];

function copy() {
  const at = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-instrument-proof-")));
  temporary.push(at);
  cpSync(fixture, at, { recursive: true });
  symlinkSync(path.join(root, "node_modules"), path.join(at, "node_modules"));
  return at;
}
const sourceOf = (folder: string) => new Map([...readdirSync(path.join(folder, "src")).map((f) => `src/${f}`), "index.html"].map((f) => [f, readFileSync(path.join(folder, f), "utf8")]));

const controls: Sheet["controls"] = [
  { id: "spread", label: "Spread", parts: [{ cell: "src/look.js#SPREAD", low: 0.2, high: 1.1 }] },
  { id: "dots", label: "Dots", hint: "How large each dot is", parts: [{ cell: "src/rows.js#rowsOf", low: 0.01, high: 0.09 }] },
  { id: "spin", label: "Spin", parts: [{ cell: "src/shaders.js#vertex.turn", low: 0.05, high: 3 }] },
  { id: "hue", label: "Hue", parts: [{ color: "src/look.js#PAINT.ink", low: { turn: -120 }, high: { turn: 120 } }] },
  { id: "zoom", label: "Zoom", parts: [{ cell: "src/main.js#constructor.zoom", low: 0.4, high: 1.6 }] },
  // The app works out a scale from this one and from the shape of the window, the way a camera does.
  { id: "lens", label: "Lens", parts: [{ cell: "src/main.js#constructor.Lens", low: 0.5, high: 1.8 }] },
  { id: "words", label: "Words", parts: [{ cell: "src/style.css##count letter-spacing", low: 0, high: 12 }] },
];

/* The code itself */

function reading() {
  const folder = copy();
  const before = sourceOf(folder);
  const app = readApp(folder);
  assert.deepEqual(app.skipped, []);
  const ids = [...app.cells.keys()];
  for (const id of controls.flatMap((c) => c.parts.map((p) => ("cell" in p ? p.cell : String(p.color))))) assert.ok(ids.includes(id), `${id} is not one of\n${ids.join("\n")}`);
  for (const cell of app.cells.values()) assert.equal(before.get(cell.file)!.slice(cell.start, cell.end), cell.text, `${cell.id} points at another place`);
  assert.ok(!ids.some((id) => id.includes("FIXED")), "A GLSL constant cannot be a uniform");
  for (const [file, code] of before) {
    if (file === "index.html") continue;
    const lifted = lift(code, file, { slot: app.slot });
    assert.equal(lifted.code.split("\n").length, code.split("\n").length, `${file} moved to other lines, so errors would point at the wrong ones`);
    const nothing = lift(code, file, planFor(app, { version: 1, title: "", controls: [], bindings: {}, limits: {} }));
    assert.equal(nothing.code, code, `${file} changed although nothing in it is played`);
  }
  assert.deepEqual(sourceOf(folder), before);
  console.log(`ok reading · ${app.cells.size} numbers and colors in ${before.size - 1} files, each at its exact place`);
}

/* Finding out what the numbers do */

async function finding(browser: Browser, scripts: Scripts): Promise<Sheet> {
  const folder = copy();
  const before = sourceOf(folder);
  const found = await discover(folder, { browser, scripts, moments: [2, 5], size });
  const how = (id: string) => found.findings.find((f) => f.cell.id === id)!;
  assert.equal(how("src/look.js#SPREAD").binding.how, "live");
  assert.equal(how("src/look.js#PAINT.ink").binding.how, "owner");
  assert.equal(how("src/main.js#constructor.zoom").binding.how, "owner", "An object keeps its own copy of this one");
  assert.equal(how("src/rows.js#rowsOf").binding.how, "replay", "Only drawing the rows again can show this one");
  assert.equal(how("src/style.css##count letter-spacing").binding.how, "live");
  const spin = how("src/shaders.js#vertex.turn");
  assert.equal(spin.binding.how, "live");
  assert.equal(spin.cell.clock, "uTime");
  assert.ok(spin.motion, "Changing a speed must not jump, so one held moment shows nothing");
  const once = how("src/main.js#constructor.show");
  assert.equal(once.binding.how, "none");
  assert.match((once.binding as { why: string }).why, /leave a mark|once, while it starts/, "A number the app reads once is reported, never offered");
  assert.deepEqual(sourceOf(folder), before, "Looking must not write");
  const sheet = bind(controls, "Fixture", found);
  const checked = await check(folder, sheet, { browser, scripts, moments: [2, 5], size });
  assert.deepEqual(checked.problems, []);
  // This one sits in an object that only the rows read, and the rows are built once.
  const deep = await check(folder, bind([{ id: "scale", label: "Scale", parts: [{ cell: "src/look.js#DOT.scale", low: 0.5, high: 2 }] }], "Fixture", found), { browser, scripts, moments: [2, 5], size });
  assert.deepEqual(deep.problems, [], "A control has to work the way it did when it was found");
  const weak = await check(folder, { ...sheet, controls: [{ id: "none", label: "None", parts: [{ cell: "src/look.js#SPREAD", low: 0.61999, high: 0.62001 }] }] }, { browser, scripts, moments: [2, 5], size });
  assert.equal(weak.problems.length, 2, "A control that shows nothing must not pass");
  const wrong = await check(folder, bind([{ id: "count", label: "Count", parts: [{ cell: "src/main.js#constructor.show", low: 10, high: 90 }] }], "Fixture", found), { browser, scripts });
  assert.match(wrong.problems.join(), /can’t change while the app runs/);

  // An app that turns a little with every drawing has no moment to hold. Longer runs still show what a number does.
  const main = path.join(folder, "src/main.js");
  writeFileSync(main, before.get("src/main.js")!.replace("this.time += delta;", "this.time += 0.02;"));
  const restless = await discover(folder, { browser, scripts, moments: [1], size });
  const spread = restless.findings.find((f) => f.cell.id === "src/look.js#SPREAD")!;
  assert.ok(spread.binding.how === "live" && spread.motion, JSON.stringify(spread));
  console.log(`ok finding · ${found.findings.filter((f) => f.binding.how !== "none").length} of ${found.findings.length} can be played, and the rest say why not`);
  return sheet;
}

/* Playing */

type DeckTest = { readings: { asked: number; drawn: number }[]; take(): Take; history(): { now: { tries: { take: Take }[]; at: number }; past: unknown[] }; look(on: boolean): void };
declare const studioDeck: DeckTest;

async function openDeck(browser: Browser, url: string) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  const app = () => page.frames().find((f) => f !== page.mainFrame())!;
  await page.waitForFunction(() => studioDeck.readings.length > 0);
  await page.evaluate(() => studioDeck.look(false));
  return { page, app, errors };
}
const word = (page: Page, name: string) => page.getByRole("slider", { name, exact: true });
const taken = (page: Page) => page.evaluate(() => studioDeck.take());
async function drag(page: Page, name: string, by: number, { steps = 12, release = true } = {}) {
  const box = (await word(page, name).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps });
  if (release) await page.mouse.up();
}

async function playing(browser: Browser, sheet: Sheet) {
  const folder = copy();
  const before = sourceOf(folder);
  const it = await play(folder, { sheet });
  const { page, app, errors } = await openDeck(browser, it.url);
  try {
    const born = await app().evaluate(() => performance.timeOrigin);
    const slot = it.app.cells.get("src/look.js#SPREAD")!.slot;
    const inPage = () => app().evaluate((s) => (globalThis as unknown as { __studio: { v: Float64Array } }).__studio.v[s], slot);
    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url()));

    await drag(page, "Spread", 150, { release: false });
    await page.waitForTimeout(80);
    const during = (await taken(page)).spread!;
    assert.ok(during > 0.3 && during < 0.7, `half the reach of a hand is half the control, not ${during}`);
    assert.ok((await inPage()) > 0.7, "The app has the number while the mouse is still down");
    await page.mouse.up();
    assert.deepEqual(requests, [], "A drag must not reach the network");
    assert.equal(await app().evaluate(() => performance.timeOrigin), born, "The app must not reload");
    assert.deepEqual(sourceOf(folder), before, "Playing must not write");

    // The app keeps its own copy of a number, and builds buffers from another.
    await drag(page, "Zoom", 200);
    await drag(page, "Dots", 200);
    await page.waitForTimeout(100);
    const art = await app().evaluate(() => { const a = (globalThis as unknown as { art: { zoom: number; rows: Float32Array } }).art; return { zoom: a.zoom, row: a.rows[2], rows: a.rows.length }; });
    assert.ok(art.zoom > 1.1 && art.row > 0.05 && art.rows === 180, JSON.stringify(art));
    await drag(page, "Words", 200);
    await page.waitForTimeout(100);
    assert.ok(parseFloat(await app().evaluate(() => getComputedStyle(document.getElementById("count")!).letterSpacing)) > 2);

    // Past the end the control gives way more slowly, and stops.
    await drag(page, "Hue", 2000);
    assert.equal((await taken(page)).hue, 1.6);
    await page.mouse.move(400, 200);

    // The app still hears the hand.
    const heard = parseInt((await app().locator("#count").textContent())!);
    await page.mouse.move(420, 230, { steps: 5 });
    await page.waitForFunction((n) => parseInt(document.querySelector("iframe")!.contentDocument!.getElementById("count")!.textContent!) >= n + 4, heard);

    // One drag is one step back.
    const full = await taken(page);
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForFunction(() => !studioDeck.take().hue);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.waitForFunction(() => studioDeck.take().hue === 1.6);

    // A second version, and the first is untouched.
    await page.getByRole("button", { name: "Duplicate this version" }).click();
    await word(page, "Spread").dblclick();
    await page.waitForFunction(() => studioDeck.take().spread === 0);
    await page.getByRole("button", { name: "Version 1", exact: true }).click();
    await page.waitForFunction((t) => JSON.stringify(studioDeck.take()) === JSON.stringify(t), full);

    // Holding the first picture shows the app as written, for as long as it is held.
    const original = (await page.getByRole("button", { name: "Hold to see the original" }).boundingBox())!;
    await page.mouse.move(original.x + 10, original.y + 10);
    await page.mouse.down();
    await page.waitForFunction(() => Object.values(studioDeck.take()).every((t) => !t));
    await page.waitForTimeout(80);
    assert.equal(await inPage(), 0.62);
    await page.mouse.up();
    await page.waitForFunction((t) => JSON.stringify(studioDeck.take()) === JSON.stringify(t), full);

    // Wandering moves everything, and letting go catches it as one step.
    const steps = await page.evaluate(() => studioDeck.history().past.length);
    const wander = (await page.getByRole("button", { name: "Wander" }).boundingBox())!;
    await page.mouse.move(wander.x + 10, wander.y + 10);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    const caught = await taken(page);
    assert.notDeepEqual(caught, full);
    await page.waitForTimeout(150);
    assert.deepEqual(await taken(page), caught, "It must stay where it was caught");
    assert.equal(await page.evaluate(() => studioDeck.history().past.length), steps + 1);

    // By keyboard, with a name and a value for a screen reader.
    await word(page, "Spin").focus();
    await page.keyboard.press("End");
    assert.equal(await word(page, "Spin").getAttribute("aria-valuetext"), "+100");
    await page.keyboard.press("Backspace");
    assert.equal(await word(page, "Spin").getAttribute("aria-valuetext"), "As written");

    // What was tried is still there after the page reloads.
    await page.reload();
    await page.waitForFunction(() => studioDeck.readings.length > 0);
    assert.equal(await page.evaluate(() => studioDeck.history().now.tries.length), 2);
    assert.deepEqual(errors, []);
    console.log("ok playing · by hand and by keyboard, with no reload, no request and nothing written");
  } finally {
    await page.close();
    await it.close();
  }
}

/* A speed can change without a jump */

async function moving(browser: Browser, scripts: Scripts, sheet: Sheet) {
  const folder = copy();
  const it = await openStill(folder, sheet, { browser, scripts, size, cache: "check" });
  try {
    const page = await it.open();
    await advance(page, 20);
    const angle = () => page.evaluate(([slot]) => { const s = globalThis as unknown as { __studio: { v: Float64Array }; art: { time: number } }; return s.__studio.v[slot] * s.art.time; }, [it.app.cells.get("src/shaders.js#vertex.turn")!.slot]);
    const set = (take: Take) => page.evaluate((c) => StudioWorkshop.shop().set(c), it.changes(take));
    const before = await angle();
    await set({ spin: 1 });
    await advance(page, 0.05);
    const after = await angle();
    // At 3 radians a second one frame of 50 ms turns 0.15. Without care it would jump by more than 50.
    assert.ok(Math.abs(after - before) < 0.2, `The picture jumped from ${before} to ${after}`);
    await advance(page, 1);
    assert.ok(Math.abs((await angle()) - after - 3) < 0.05, "It turns at the new speed");
    console.log(`ok moving · the speed grew nine times over and the picture moved ${(after - before).toFixed(2)} radians in that frame`);
  } finally {
    await it.close();
  }
}
declare const StudioWorkshop: typeof import("../packages/instrument/src/page/workshop");

/* Keeping */

const values = (app: ReturnType<typeof readApp>, sheet: Sheet, take: Take) => Object.fromEntries(valuesOf(sheet, take, app.cells));
const take: Take = { spread: 0.7, dots: 0.5, hue: -0.8, zoom: -0.4, spin: 0.5, lens: 0.6, words: 0.5 };

async function pictureOf(page: Page) {
  return (await page.screenshot({ type: "png", animations: "disabled" })).toString("base64");
}

async function keeping(browser: Browser, scripts: Scripts, sheet: Sheet) {
  const folder = copy();
  const before = sourceOf(folder);
  const played = await openStill(folder, sheet, { browser, scripts, size, cache: "check" });
  const { spin: _, ...unmoved } = take;
  let onScreen: string;
  let asWritten: string;
  let changedLate: string;
  try {
    const page = await played.open(take);
    await advance(page, 6);
    onScreen = await pictureOf(page);
    const plain = await played.open();
    await advance(plain, 3);
    await plain.evaluate((c) => StudioWorkshop.shop().set(c), played.changes(unmoved));
    await advance(plain, 3);
    changedLate = await pictureOf(plain);
    const untouched = await played.open();
    await advance(untouched, 6);
    asWritten = await pictureOf(untouched);
  } finally {
    await played.close();
  }
  assert.notEqual(onScreen, asWritten);

  // The same app again, from its own files, with nothing of Studio in it but a clock that waits.
  const clean = async () => {
    const server = await serve(folder, [{ name: "clock", transformIndexHtml: () => [{ tag: "script", children: `${scripts.still};StudioStill.still();`, injectTo: "head-prepend" }] } as never], { cache: "clean" });
    try {
      const page = await browser.newPage({ viewport: size });
      await page.goto(server.url, { waitUntil: "networkidle" });
      assert.equal(await page.evaluate(() => "__studio" in globalThis), false);
      await advance(page, 6.2);
      return await pictureOf(page);
    } finally {
      await server.close();
    }
  };
  assert.equal(await clean(), asWritten, "Being playable must not change how the app looks");

  const app = readApp(folder);
  const written = readApp(copy());
  const kept = keep(app, values(written, sheet, take));
  assert.ok(kept.ok, JSON.stringify(kept));
  assert.equal(kept.lines.length, 7);
  const after = sourceOf(folder);
  let changed = 0;
  for (const [file, code] of after) code.split("\n").forEach((text, i) => (changed += text === before.get(file)!.split("\n")[i] ? 0 : 1));
  assert.equal(changed, 7, "Only the lines with those numbers change");
  assert.equal(await clean(), onScreen, "The code now draws what was on screen, to the pixel");

  // A speed changed halfway leaves the motion where it was, so it can only match from the start. Everything else matches from any moment.
  assert.ok(keep(app, values(written, sheet, unmoved)).ok);
  assert.equal(await clean(), changedLate, "What was changed after three seconds matches as well");
  assert.ok(keep(app, values(written, sheet, take)).ok);

  const again = keep(app, values(written, sheet, take));
  assert.ok(again.ok && again.lines.length === 0, "Keeping twice changes nothing");
  const back = values(written, sheet, {});
  assert.ok(keep(app, back).ok);
  assert.deepEqual(sourceOf(folder), before, "Keeping the original puts every byte back");
  console.log("ok keeping · 7 numbers in 5 files, the rebuilt app matches the screen to the pixel, and it goes back byte for byte");
}

/* What it refuses */

async function refusing(sheet: Sheet) {
  const folder = copy();
  const app = readApp(folder);
  const kept = values(app, sheet, take);
  const look = path.join(folder, "src/look.js");
  const original = readFileSync(look, "utf8");

  // Edits around a number are fine. Edits to it are not.
  writeFileSync(look, `// A note from the builder\n${original}`);
  assert.equal(editsNow(app, kept).edits.length, 7);
  writeFileSync(look, original.replace("0.62", "0.5"));
  const before = sourceOf(folder);
  const no = keep(app, kept);
  assert.ok(!no.ok && /changed since you opened it/.test(no.why));
  assert.deepEqual(sourceOf(folder), before, "One file that cannot be written means none are");
  writeFileSync(look, original);

  for (const bad of [{ "src/look.js#SPREAD": Number.NaN }, { "src/look.js#SPREAD": "1;alert(1)" }, { "src/look.js#PAINT.ink": '#fff"; alert(1); "' }, { "src/none.js#x": 1 }]) assert.equal(keep(app, bad as never).ok, false, JSON.stringify(bad));

  const outside = path.join(copy(), "outside.js");
  writeFileSync(outside, original);
  rmSync(look);
  symlinkSync(outside, look);
  assert.equal(keep(app, kept).ok, false);
  assert.equal(readFileSync(outside, "utf8"), original, "A link must not lead out of the app");
  rmSync(look);
  writeFileSync(look, original);

  const it = await play(folder, { sheet });
  try {
    const key = new URL(it.url).searchParams.get("key")!;
    const post = (headers: Record<string, string>, body: unknown = { values: kept }) => fetch(new URL("/__studio/keep", it.url), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }).then((r) => r.status);
    assert.equal((await fetch(new URL("/__studio/", it.url))).status, 403);
    assert.equal(await post({}), 403);
    assert.equal(await post({ "x-studio-key": key, origin: "https://example.test" }), 403);
    assert.equal(await post({ "x-studio-key": key }, { values: { "src/main.js#constructor.show": 3 } }), 400, "Only what the controls move can be kept");
    assert.equal(readFileSync(look, "utf8"), original);
    assert.equal(await post({ "x-studio-key": key }), 200);
    assert.notEqual(readFileSync(look, "utf8"), original);
  } finally {
    await it.close();
  }
  console.log("ok refusing · changed code, values that aren’t numbers, links and other websites");
}

/* The same thing from built files on another origin, in a sandbox, which is how a cloud preview would do it */

async function elsewhere(browser: Browser, scripts: Scripts, sheet: Sheet) {
  const folder = copy();
  const app = readApp(folder);
  const key = "a-key-for-one-session";
  const out = path.join(folder, "built");
  const vite = await viteOf(folder);
  await vite.build({ root: folder, base: "./", logLevel: "error", plugins: [studio({ app, sheet, key, page: scripts.page })], build: { outDir: out, minify: true } });
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const asked: string[] = [];
  const preview = createServer((request, response) => {
    asked.push(request.url!);
    const file = path.join(out, new URL(request.url!, "http://x").pathname.replace(/\/$/, "/index.html"));
    if (!file.startsWith(out) || !existsSync(file) || !statSync(file).isFile()) return void response.writeHead(404).end();
    const self = `http://127.0.0.1:${(preview.address() as AddressInfo).port}`;
    response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*", "content-security-policy": `default-src 'none'; script-src 'unsafe-inline' ${self}; style-src 'unsafe-inline' ${self}; img-src data: blob:` }).end(readFileSync(file));
  });
  await new Promise<void>((done) => preview.listen(0, "127.0.0.1", done));
  const deck: Deck = { key, app: `http://127.0.0.1:${(preview.address() as AddressInfo).port}/`, sandbox: "allow-scripts", sheet, cells: [...planFor(app, sheet).cells!].map((id) => app.cells.get(id)!) };
  const html = deckPage(deck, await deckScript());
  const host = createServer((_, response) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  await new Promise<void>((done) => host.listen(0, "127.0.0.1", done));
  const { page, app: frame, errors } = await openDeck(browser, `http://localhost:${(host.address() as AddressInfo).port}/`);
  try {
    assert.equal(await frame().evaluate(() => origin), "null", "The app has no origin of its own to reach from");
    asked.length = 0;
    await drag(page, "Spread", 150);
    await drag(page, "Zoom", 200);
    await page.waitForTimeout(100);
    assert.ok((await frame().evaluate(() => (globalThis as unknown as { art: { zoom: number } }).art.zoom)) > 1.1);
    assert.deepEqual(asked, [], "The preview hears nothing while someone plays");
    const given = await page.evaluate(() => new Promise<{ values: Record<string, number | string> }>((done) => {
      addEventListener("studio-keep", (e) => done((e as CustomEvent).detail));
      ([...document.querySelectorAll("button")].find((b) => b.textContent === "Keep") as HTMLButtonElement).click();
    }));
    const { edits } = editsNow(app, given.values);
    assert.deepEqual(edits.map((e) => e.file), ["src/look.js", "src/main.js"]);
    assert.deepEqual(errors, []);
    console.log("ok elsewhere · built files in a sandbox on another origin, and the change comes back as exact edits");
  } finally {
    await page.close();
    preview.close();
    host.close();
  }
}

type Scripts = { page: string; still: string; workshop: string };

async function main() {
  mkdirSync(path.join(root, "node_modules/.cache"), { recursive: true });
  reading();
  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") return void console.log("skip the browser part (STUDIO_OS_DISABLE_SCREENSHOT is set)");
  const [page, still, workshop] = await Promise.all([pageScript(), stillScript(), workshopScript()]);
  const scripts = { page, still, workshop };
  const executablePath = [process.env.PUPPETEER_EXECUTABLE_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome"].find((file) => file && existsSync(file));
  const browser = await chromium.launch({ executablePath, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  try {
    const sheet = await finding(browser, scripts);
    await playing(browser, sheet);
    await moving(browser, scripts, sheet);
    await keeping(browser, scripts, sheet);
    await refusing(sheet);
    await elsewhere(browser, scripts, sheet);
  } finally {
    await browser.close();
  }
}

main()
  .finally(() => temporary.forEach((at) => rmSync(at, { recursive: true, force: true })))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
