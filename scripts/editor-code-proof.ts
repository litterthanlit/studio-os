/** A real component is edited by hand, and what comes out is an exact change to the code that draws it. */
import assert from "node:assert/strict";
import { unreadable } from "../lib/editor/contrast";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { cloudOptionSchema } from "../lib/cloud/schema";
import { applyOps, type EditorDoc } from "../lib/editor/document";
import type { Values } from "../lib/editor/frame";
import { fromPage, type FromPage } from "../lib/editor/page/protocol";
import type { Checked } from "../lib/editor/check";
import { editorPage } from "../prototypes/matter-editor/page.mjs";
import { openComponent } from "../lib/editor/source/open";
import { serveEditor } from "../lib/editor/source/serve";
import { changedFiles, openChanged } from "../lib/editor/source/rebuild";
import { changeFor, optionFor, type Change, type Kept } from "../lib/editor/source/write";
import { tailwindKeepProof } from "./editor/tailwind-keep-proof";

const root = process.cwd();
const temporary: string[] = [];
type Op = { op: "style"; part: string; set: Record<string, unknown> } | { op: "text"; part: string; text: string };
type Trip = { doc: EditorDoc; parts: string[]; refused: string[]; kept: Kept; checked: Checked; problems: string[]; drew: Values };

/** The app in a repo of its own, two folders down, with this repo's packages. */
function copy(name: string) {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-editor-proof-")));
  temporary.push(repo);
  const folder = path.join(repo, "apps", name);
  cpSync(path.join(root, "scripts/fixtures/editor", name), folder, { recursive: true });
  mkdirSync(path.join(repo, "node_modules"));
  for (const it of readdirSync(path.join(root, "node_modules"))) if (!it.startsWith(".")) symlinkSync(path.join(root, "node_modules", it), path.join(repo, "node_modules", it));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  return { repo, folder, app: `apps/${name}`, read: (file: string) => readFileSync(path.join(folder, file), "utf8") };
}

async function script() {
  const { outputFiles } = await build({
    stdin: { contents: ["frame", "document", "check", "local"].map((f) => `export * from "./lib/editor/${f}";`).join("\n"), resolveDir: root },
    alias: { "@": root }, bundle: true, write: false, format: "iife", globalName: "Editor", define: { "process.env.NODE_ENV": '"production"' },
  });
  return outputFiles[0].text.replace(/<\/script/g, "<\\/script");
}

async function trip(browser: Browser, code: string, app: ReturnType<typeof copy>, file: string, ops: Op[]) {
  const server = await serveEditor({ folder: app.folder, file, root: app.app }, () => `<!doctype html><body><script>${code};window.host=Editor.serverHost(new URLSearchParams(location.search).get("key"))</script>`);
  const page = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
  await page.goto(server.url);
  await page.evaluate("window.__name = (it) => it");
  const result = await page.evaluate(async (ops) => {
    const { Editor, host } = window as unknown as { Editor: typeof import("../lib/editor/frame") & typeof import("../lib/editor/document") & typeof import("../lib/editor/check"); host: import("../lib/editor/local").CodeHost };
    const { doc: opened, html } = await host.load();
    const frame = document.createElement("iframe");
    Object.assign(frame.style, { width: "800px", height: "900px" });
    document.body.append(frame);
    const problems: string[] = [];
    const live = await new Promise<ReturnType<typeof Editor.openFrame>>((done) => {
      const it = Editor.openFrame(frame, html!, (m: FromPage) => (m.type === "size" ? done(it) : m.type === "problem" ? void problems.push(m.message) : undefined));
    });
    const parts = Object.keys(await live.read(Object.fromEntries(Object.keys(opened.parts).map((p) => [p, []]))));
    const { doc, refused } = Editor.applyOps(opened, ops);
    live.show(Editor.shownIn(doc), false);
    const drew = await live.read(Object.fromEntries(ops.flatMap((o) => (o.op === "style" ? [[o.part, ["padding-top", "font-size", "opacity", "background-color"]]] : []))));
    let kept = await host.keep(doc);
    let checked: Checked = { lost: [], unseen: [], before: {} };
    if (kept.ok && kept.html) checked = await Editor.checkChange(doc, kept, html!, kept.html, 800);
    if (kept.ok && checked.lost.length) {
      kept = await host.keep(doc, checked.lost);
      if (kept.ok) checked = await Editor.checkChange(doc, kept, html!, kept.html!, 800);
    }
    return { doc, parts, refused: refused.map((r) => r.why), kept, checked, problems, drew };
  }, ops) as Trip;
  const call = (name: string, body: object, key = new URL(server.url).searchParams.get("key")!) =>
    fetch(new URL(`/${name}`, server.url), { method: "POST", headers: { "x-studio-key": key }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...((await r.json()) as { ok?: boolean; why?: string; note?: string }) }));
  return { ...result, call, close: async () => (await page.close(), server.close()) };
}

function ready(kept: Kept): Change {
  assert.ok(kept.ok, JSON.stringify(kept));
  return kept;
}
const added = (diff: string) => diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1).trim());

/** The diff, the cloud edits and the files Studio would write are three ways to say one thing. */
function agrees(app: ReturnType<typeof copy>, doc: EditorDoc, change: Change) {
  const option = cloudOptionSchema.parse(optionFor(doc, change));
  assert.ok(option.edits.length <= 8);
  const files = Object.fromEntries(change.edits.map((e) => [e.path, readFileSync(path.join(app.repo, e.path))]));
  const after = changedFiles(files, change, app.app);
  const patch = path.join(app.repo, "change.patch");
  writeFileSync(patch, change.diff);
  execFileSync("git", ["apply", patch], { cwd: app.repo });
  for (const [file, text] of after) {
    assert.equal(readFileSync(path.join(app.repo, file), "utf8"), text, `git and Studio disagree about ${file}`);
    writeFileSync(path.join(app.repo, file), files[file]);
  }
}

/** The page runs other people's code, so what it says is checked before the editor believes it. */
function outside() {
  const box = { x: 0, y: 0, w: 10, h: 10 };
  const selected = { type: "selected", part: "a", copy: 0, boxes: [box], look: { padding: { top: 1 }, fontSize: 12 }, text: "", drives: { size: true, ink: false } };
  assert.ok(fromPage(selected) && fromPage({ type: "size", width: 1, height: 2 }) && fromPage({ type: "at", seq: 1, path: [{ part: "a", copy: 0, box }] }));
  for (const bad of [
    null, "size", { type: "toString" }, { type: "size", width: NaN, height: 1 }, { ...selected, copy: 4 }, { ...selected, look: {} },
    { ...selected, boxes: Array(5001).fill(box) }, { type: "at", seq: 1, path: [{ part: "a", copy: 0, box: { ...box, w: Infinity } }] },
    { type: "read", seq: 1, values: JSON.parse('{"__proto__":{"color":"red"}}') }, { type: "problem", message: "x".repeat(10_001) },
  ]) assert.equal(fromPage(bad), undefined, JSON.stringify(bad)?.slice(0, 80));
}

/** What needs no browser: the component opens, an edit becomes its code, and the app still builds with it. */
async function toTheCode() {
  outside();
  for (const { name, file, part, says } of [
    { name: "plain", file: "src/Checkout.jsx", part: "src/Checkout.jsx#Checkout.h2.1", says: /fontSize: 28/ },
    { name: "tailwind", file: "src/Team.tsx", part: "src/Team.tsx#Team.h1.1", says: /text-\[28px\]/ },
  ]) {
    const app = copy(name);
    const opening = { folder: app.folder, file, root: app.app };
    const opened = await openComponent(opening);
    const { doc, refused } = applyOps(opened.doc, [
      { op: "style", part, set: { fontSize: 28 } },
      { op: "text", part, text: "Changed by hand" },
    ]);
    assert.deepEqual(refused, []);
    const files = Object.fromEntries(Object.keys(opened.doc.source.files).map((f) => [`${app.app}/${f}`, readFileSync(path.join(app.folder, f))]));
    const change = ready(changeFor(doc, files));
    assert.match(added(change.diff).join("\n"), says);
    assert.deepEqual(change.unresolved, []);
    agrees(app, doc, change);
    assert.ok(!opened.html.includes("Changed by hand"));
    assert.ok((await openChanged(opening, files, change)).html.includes("Changed by hand"));
    const stale = Object.fromEntries(Object.entries(files).map(([f, text]) => [f, `// mine\n${text}`]));
    assert.equal(changeFor(doc, stale).ok, false, "a file that changed since it was opened is refused");
  }
}

/** The first screen of a Vite app is drawn inside what its entry file puts around it. One that can't be drawn that way is drawn alone. */
async function provided(browser: Browser) {
  const app = copy("plain");
  const write = (file: string, text: string) => writeFileSync(path.join(app.folder, file), text);
  const main = /src="\/?([^"]+\.jsx?)"/.exec(app.read("index.html"))![1];
  write("src/Theme.jsx", 'import { createContext } from "react";\nexport const Tone = createContext();\nexport const Theme = ({ tone, children }) => <Tone.Provider value={tone}>{children}</Tone.Provider>;');
  write("src/Broken.jsx", 'export default function Broken() { throw new Error("no server"); }');
  write("src/Home.jsx", 'import { useContext } from "react";\nimport { Tone } from "./Theme";\nexport default function Home({ greets = "nobody" }) { return <h1>{greets} {useContext(Tone) ?? "alone"}</h1>; }');
  const entry = (around: (it: string) => string) => write(main, `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport Broken from "./Broken";\nimport { Theme } from "./Theme";\nimport Home from "./Home";\ncreateRoot(document.getElementById("root")).render(${around('<Home greets="Ada" />')});`);
  for (const [around, says] of [
    [(it: string) => `<StrictMode><Theme tone="warm">${it}</Theme></StrictMode>`, "Ada warm"],
    [(it: string) => `<Broken><Theme tone="warm">${it}</Theme></Broken>`, "Ada alone"],
  ] as const) {
    entry(around);
    const { html } = await openComponent({ folder: app.folder, file: "src/Home.jsx", root: app.app });
    const page = await browser.newPage();
    await page.setContent(html);
    await page.getByRole("heading", { name: says, exact: true }).waitFor({ timeout: 10_000 });
    await page.close();
  }
}

async function plain(browser: Browser, code: string) {
  const app = copy("plain");
  const id = (rest: string) => `src/Checkout.jsx#Checkout.${rest}`;
  const t = await trip(browser, code, app, "src/Checkout.jsx", [
    { op: "style", part: id("section.1"), set: { padding: { top: 32, right: 32, bottom: 32, left: 32 }, background: "#F4F1EA" } },
    { op: "style", part: id("h2.1"), set: { fontSize: 28 } },
    { op: "text", part: id("h2.1"), text: "Your {basket}" },
    { op: "style", part: id("div.1"), set: { padding: { top: 14 } } },
    { op: "style", part: id("span.1"), set: { foreground: "#334455" } },
    { op: "text", part: id("span.1"), text: "No" },
    { op: "style", part: id("button.1"), set: { borderRadius: 20, opacity: 0.9 } },
    { op: "style", part: id("section.9"), set: { opacity: 1 } },
    { op: "style", part: id("p.1"), set: { background: "red}body{display:none" } },
  ]);
  assert.deepEqual(t.problems, []);
  assert.deepEqual(t.refused, [`There is no part “${id("section.9")}” in this component.`, "That isn't a value background can have."]);
  assert.ok(!t.parts.includes(id("p.2")), "a part that isn't drawn yet isn't on screen");
  assert.equal(t.drew[id("section.1")]["padding-top"], "32px");

  const change = ready(t.kept);
  assert.deepEqual([t.checked.lost, t.checked.unseen], [[], []]);
  const now = added(change.diff);
  assert.ok(now.includes("padding: 32px;") && now.includes("background: #F4F1EA;") || now.includes("background-color: #F4F1EA;"), change.diff);
  assert.ok(now.some((l) => l.includes("fontSize: 28") && l.includes(`{"Your {basket}"}`)), change.diff);
  // `.line` is only used here, so its own rule changes. `.quiet` is used twice, so only this element does.
  assert.ok(now.some((l) => l.startsWith(".line") && l.includes("padding-top: 14px")), change.diff);
  assert.ok(now.some((l) => l.includes(`className="quiet" style={{ color: "#334455" }}`)), change.diff);
  assert.ok(now.some((l) => l.startsWith(".pay") && l.includes("border-radius: 20px")), change.diff);
  assert.deepEqual(change.unresolved.map((u) => [u.part, u.field]), [[id("span.1"), "words"], [id("button.1"), "opacity"]]);
  agrees(app, t.doc, change);

  // Keep, approval and writing are three steps, and none of them stands in for another.
  const before = app.read("src/Checkout.jsx");
  assert.equal((await t.call("write", { id: change.id })).ok, false);
  assert.equal((await t.call("approve", { id: "0".repeat(64) })).ok, false);
  assert.equal((await t.call("approve", { id: change.id }, "wrong")).status, 403);
  assert.equal((await t.call("approve", { id: change.id, reason: "Calmer" })).ok, true);
  assert.equal(app.read("src/Checkout.jsx"), before, "an approval alone writes nothing");

  // Someone's own edit wins over the change that was worked out before it.
  writeFileSync(path.join(app.folder, "src/Checkout.jsx"), `// mine\n${before}`);
  const css = app.read("src/Checkout.module.css");
  assert.equal((await t.call("write", { id: change.id })).ok, false);
  assert.equal(app.read("src/Checkout.jsx"), `// mine\n${before}`);
  assert.equal(app.read("src/Checkout.module.css"), css, "all of the files or none");
  assert.match((await t.call("keep", { doc: t.doc })).why!, /changed since you opened it/);

  writeFileSync(path.join(app.folder, "src/Checkout.jsx"), before);
  const written = await t.call("write", { id: change.id });
  assert.equal(written.ok, true, written.why);
  assert.match(app.read("src/Checkout.jsx"), /fontSize: 28/);
  assert.equal((await t.call("write", { id: change.id })).ok, false, "one approval, one write");
  await t.close();
}

async function tailwind(browser: Browser, code: string) {
  const app = copy("tailwind");
  const t = await trip(browser, code, app, "src/Team.tsx", [
    { op: "style", part: "src/Team.tsx#Team.main.1", set: { padding: { top: 20, right: 20, bottom: 20, left: 20 }, borderRadius: 14 } },
    { op: "style", part: "src/Team.tsx#Team.h1.1", set: { fontSize: 30 } },
    { op: "text", part: "src/Team.tsx#Team.h1.1", text: "People" },
    { op: "style", part: "src/Team.tsx#Team.li.1", set: { gap: 18, padding: { top: 16 } } },
    { op: "style", part: "src/Team.tsx#Team.Button.1", set: { background: "#111111", states: { hover: { background: "#333333" } } } },
    { op: "style", part: "src/Button.tsx#Button.button.1", set: { borderRadius: 14 } },
  ]);
  assert.deepEqual(t.problems, []);
  const change = ready(t.kept);
  assert.deepEqual([t.checked.lost, t.checked.unseen], [[], []]);
  const now = added(change.diff).join("\n");
  assert.match(now, /<main className="[^"]*\bp-5\b[^"]*">/);
  assert.doesNotMatch(now, /\bp-6\b|md:p-10/);
  assert.match(now, /rounded-card/);
  assert.match(now, /<h1 className="text-3xl\/\[1\.4\] font-semibold">People<\/h1>/);
  assert.doesNotMatch(now, /\btext-xl\b/);
  assert.match(now, /gap-4\.5/);
  assert.match(now, /<Button className="bg-\[#111111\]!? hover:bg-\[#333333\]!?">Invite/);
  assert.match(now, /className=\{`rounded-card bg-blue-600/);
  assert.equal(change.notes.length, 1);
  assert.deepEqual(change.unresolved.map((u) => [u.part, u.field]), [["src/Team.tsx#Team.li.1", "padding-top"]]);
  agrees(app, t.doc, change);
  await t.close();
}

/** The same trip by hand, in the editor someone opens. */
async function byHand(browser: Browser) {
  const app = copy("tailwind");
  const html = await editorPage({ entry: "code.jsx", title: "Team", connect: "'self'" });
  const server = await serveEditor({ folder: app.folder, file: "src/Team.tsx", root: app.app }, () => html);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.goto(server.url);
  const hit = page.locator(".code-hit");
  await hit.waitFor();
  const inside = () => page.frames()[1];
  await inside().getByText("Export").waitFor();
  const point = async (selector: string) => {
    await page.waitForTimeout(350);
    const box = (await hit.boundingBox())!;
    const at = await inside().locator(selector).first().evaluate((e) => (({ x, y, width, height }) => [x + width / 2, y + height / 2])(e.getBoundingClientRect()));
    return [box.x + at[0] * (box.width / 816), box.y + at[1] * (box.width / 816)] as const;
  };
  const value = (selector: string, property: string) => inside().locator(selector).first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), property);
  const selected = async (name: RegExp) => {
    await page.waitForFunction(([s, f]) => new RegExp(s, f).test(document.querySelector(".inshead .selector > .b")?.textContent ?? ""), [name.source, name.flags]);
  };

  // A button on a screen is that button first, and the code all of them share second.
  await page.mouse.click(...(await point("button:has-text('Export')")));
  await selected(/Button.*Export/);
  assert.equal(await page.locator(".code-copy").count(), 0);
  await page.getByRole("button", { name: "Every Button" }).click();
  await page.locator(".code-copy").waitFor();
  assert.equal(await page.locator(".code-copy").count(), 1, "the other button is shown to change too");
  await page.getByRole("button", { name: "Only here" }).click();
  await selected(/Button.*Export/);
  await page.keyboard.press("Escape");
  await selected(/^(?!.*Export)/);

  await page.mouse.click(...(await point("h1")));
  await selected(/Team/);
  await page.getByLabel("Words", { exact: true }).fill("People");
  const size = page.locator("#s-font");
  const track = (await page.locator(".tune:has(#s-font) .matter-tray").boundingBox())!;
  const y = track.y + track.height / 2;
  await page.mouse.move(track.x + track.width * 0.2, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(track.x + track.width * (0.2 + i * 0.03), y);
  await page.mouse.up();
  const shown = await size.getAttribute("aria-valuenow");
  assert.ok(Number(shown) > 25);
  assert.equal(await value("h1", "font-size"), `${shown}px`);
  assert.equal(await inside().locator("h1").innerText(), "People");
  await page.getByRole("button", { name: "Undo (⌘Z)" }).click();
  await page.waitForTimeout(150);
  assert.equal(await value("h1", "font-size"), "20px", "one drag is one step");
  await page.getByRole("button", { name: "Redo (⇧⌘Z)" }).click();

  // The full inspector edits the same document.
  await page.getByRole("button", { name: "All properties" }).click();
  await page.locator(".editor-inspector").waitFor();
  await page.getByRole("button", { name: "Main controls" }).click();

  // A reload brings the work back.
  await page.waitForTimeout(100);
  await page.reload();
  await inside()?.getByText("Export").waitFor().catch(() => {});
  await page.waitForFunction(() => document.querySelector(".code-hit"));
  await page.waitForTimeout(500);
  assert.equal(await value("h1", "font-size"), `${shown}px`);

  const before = app.read("src/Team.tsx");
  await page.keyboard.press("k");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Built with the change").waitFor({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "View code" }).click();
  assert.match(await dialog.locator(".code-diff").innerText(), />People</);
  assert.equal(await dialog.getByRole("button", { name: "Write to my files" }).count(), 0);
  await dialog.getByRole("button", { name: "Approve" }).click();
  await dialog.getByRole("button", { name: "Write to my files" }).waitFor();
  assert.equal(app.read("src/Team.tsx"), before);
  const preview = await page.locator(".object iframe").elementHandle();
  await dialog.getByRole("button", { name: "Write to my files" }).click();
  await dialog.waitFor({ state: "hidden", timeout: 30_000 });
  const scaleName: Record<string, string> = { "30": "text-3xl", "36": "text-4xl", "48": "text-5xl", "60": "text-6xl", "72": "text-7xl" };
  const expectedSize = scaleName[shown!] ?? `text-[${shown}px]`;
  const written = app.read("src/Team.tsx");
  assert.ok(written.includes(`<h1 className="${expectedSize}/[1.4] font-semibold">People</h1>`), written);
  assert.doesNotMatch(written, /\btext-xl\b/);
  // The dialog closes on write. The old preview already shows the hand
  // edit, so only a new frame can prove what the rebuilt files render.
  await page.waitForFunction(old => !old.isConnected, preview);
  const heading = page.frameLocator(".object iframe").locator("h1");
  assert.equal(await heading.innerText(), "People");
  assert.equal(await heading.evaluate(el => getComputedStyle(el).fontSize), `${shown}px`, "the code says it now");
  assert.deepEqual(problems, []);
  await page.close();
  await server.close();
}

const ROW = "div:has(> button)";
/** What docs/editor-look.md asks of the controls: typed, by keyboard, on the canvas, and back to where it started. */
async function controls(browser: Browser) {
  const app = copy("tailwind");
  const html = await editorPage({ entry: "code.jsx", title: "Team", connect: "'self'" });
  const server = await serveEditor({ folder: app.folder, file: "src/Team.tsx", root: app.app }, () => html);
  for (const [width, height] of [[1440, 900], [390, 844], [320, 700]] as const) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    await page.goto(server.url);
    await page.locator(".code-hit").waitFor();
    const css = (selector: string, property: string) => page.frames()[1].locator(selector).first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), property);
    const until = async (what: string, selector: string, property: string, want: string) => {
      for (let i = 0; i < 40 && (await css(selector, property)) !== want; i += 1) await page.waitForTimeout(25);
      assert.equal(await css(selector, property), want, what);
    };
    const pick = async (name: string) => {
      if (!(await page.getByRole("tree").isVisible())) await page.getByRole("button", { name: "Layers", exact: true }).click();
      await page.getByRole("treeitem", { name }).first().click();
      await page.locator(".inshead").waitFor();
    };
    const keep = (await page.getByRole("button", { name: "Keep", exact: true }).boundingBox())!;
    assert.ok(keep.x + keep.width <= width, "Keep stays on screen");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

    await pick("“Team”");
    const typed = page.getByLabel("Type size value", { exact: true });
    const handle = page.locator("#s-font");
    const from = await css("h1", "font-size");
    await typed.fill("30");
    await page.keyboard.press("Tab");
    await until("a typed number stays after Tab", "h1", "font-size", "30px");
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await until("arrows move the handle", "h1", "font-size", "31px");
    assert.equal(await typed.inputValue(), "31");
    if (width < 1000) {
      const tray = (await page.locator(".tune:has(#s-font) .matter-tray").boundingBox())!;
      assert.equal(tray.height, 24);
      assert.deepEqual(problems, []);
      await page.close();
      continue;
    }

    // Words that are hard to read say so, and one press fixes them.
    assert.equal(await page.getByText("Hard to read.").count(), 0);
    await page.getByLabel("Ink", { exact: true }).fill("#dddddd");
    await page.getByLabel("Ink", { exact: true }).blur();
    await page.getByText("Hard to read.").waitFor();
    await page.getByRole("button", { name: /^Use #/ }).click();
    await page.getByText("Hard to read.").waitFor({ state: "detached" });

    // The space between parts is pulled on the canvas, and Studio's own Layout block says the same number.
    assert.equal(await page.locator(".gap-handle").count(), 0, "words have nothing to space out");
    const button = (await page.frameLocator(".object iframe").getByText("Export").boundingBox())!;
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await page.getByRole("button", { name: "Every Button" }).waitFor();
    await page.keyboard.press("Escape");
    const gap = page.locator(".gap-handle").first();
    const close = await css(ROW, "column-gap");
    const at = (await gap.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + 12, at.y + at.height / 2, { steps: 4 });
    await page.mouse.up();
    // The last move can still be on its way to the page and the field.
    let wide = close, said = "";
    for (let i = 0; i < 40 && !(parseFloat(wide) > parseFloat(close) + 8 && said === String(parseFloat(wide))); i += 1) {
      await page.waitForTimeout(25);
      [wide, said] = [await css(ROW, "column-gap"), await page.getByLabel("Column gap", { exact: true }).inputValue()];
    }
    assert.ok(parseFloat(wide) > parseFloat(close) + 8, `${close} to ${wide}`);
    assert.equal(said, String(parseFloat(wide)));

    // Keep lists the old and the new value.
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator(".diffrow", { hasText: "Type size" }).getByText(from, { exact: true }).waitFor({ timeout: 30_000 });
    assert.match(await dialog.locator(".diffrow", { hasText: "Type size" }).innerText(), new RegExp(`${from}\\s+to\\s+31px`));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    // Back to what the code says, in one step that can be undone.
    await page.getByRole("button", { name: "Undo all" }).click();
    await until("undo all", "h1", "font-size", from);
    await until("undo all takes back every part", ROW, "column-gap", close);
    await page.getByRole("button", { name: "Undo (⌘Z)" }).click();
    await until("and back", "h1", "font-size", "31px");
    assert.deepEqual(problems, []);
    await page.close();
  }
  await server.close();
}

const SPACES = `export function Team() {
  return (
    <main className="w-full bg-white p-6 text-sm">
      <section className="relative h-20 overflow-hidden">
        <div className="absolute inset-0 bg-gray-900" />
        <h2 className="relative text-white">Over a layer</h2>
      </section>
      <section className="relative h-20 overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gray-900" />
        <h2 className="relative text-white">Over a click-through layer</h2>
      </section>
      <section className="relative h-20 before:absolute before:inset-0 before:bg-gray-900">
        <h2 className="relative text-white">Over a drawn layer</h2>
      </section>
      <section className="relative h-20">
        <div className="absolute inset-0 bg-gray-900 opacity-0" />
        <h2 className="relative text-gray-200">On the page itself</h2>
      </section>
      <div id="two" className="flex flex-wrap gap-x-6 gap-y-2"><b>One</b><b>Two</b><b>Three</b></div>
      <div id="stack" className="flex flex-col gap-x-2 gap-y-6"><b>Four</b><b>Five</b></div>
      <div id="end" className="bg-gray-100 flex justify-end gap-6"><b>Six</b><b>Seven</b></div>
      <div id="middle" className="flex justify-center gap-6"><b>Eight</b><b>Nine</b></div>
      <div id="back" className="flex flex-row-reverse gap-6"><b>Ten</b><b>Eleven</b></div>
      <div id="share" className="flex gap-[5%]"><b>Twelve</b><b>Thirteen</b></div>
      <div id="open" className="flex flex-col gap-y-[10%]"><b>Fourteen</b><b>Fifteen</b></div>
    </main>
  );
}
`;
/** The spaces between parts, and what is behind words, on layouts a screen really has. */
async function spaces(browser: Browser) {
  const app = copy("tailwind");
  writeFileSync(path.join(app.folder, "src/Team.tsx"), SPACES);
  const html = await editorPage({ entry: "code.jsx", title: "Team", connect: "'self'" });
  const server = await serveEditor({ folder: app.folder, file: "src/Team.tsx", root: app.app }, () => html);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(server.url);
  await page.locator(".code-hit").waitFor();
  const gaps = (selector: string) => page.frames()[1].locator(selector).evaluate((e) => [getComputedStyle(e).rowGap, getComputedStyle(e).columnGap].map((it) => (it.endsWith("%") ? it : parseFloat(it))));
  const until = async (what: string, now: () => Promise<unknown>, want: unknown) => {
    for (let i = 0; i < 80 && JSON.stringify(await now()) !== JSON.stringify(want); i += 1) await page.waitForTimeout(25);
    assert.deepEqual(await now(), want, what);
  };
  const chosen = () => page.locator(".inshead").innerText();
  const pick = async (words: string) => {
    if (!(await page.getByRole("tree").isVisible())) await page.getByRole("button", { name: "Layers", exact: true }).click();
    await page.getByRole("treeitem", { name: `“${words}”`, exact: true }).click();
    await until("picked", () => page.getByRole("textbox", { name: "Words", exact: true }).inputValue(), words);
  };
  /** The part that holds these words. */
  const around = async (words: string) => {
    await pick(words);
    await page.keyboard.press("Escape");
    await page.locator(".gap-handle").first().waitFor();
  };

  // What is behind the words has to be known before anyone can say they are hard to read.
  const faint = page.getByText("Hard to read.");
  await pick("On the page itself");
  await faint.waitFor();
  for (const words of ["Over a layer", "Over a click-through layer", "Over a drawn layer"]) {
    await pick(words);
    await until(`${words} says nothing`, () => faint.count(), 0);
    await page.waitForTimeout(300);
    assert.equal(await faint.count(), 0, words);
  }

  // Only the gap that is pulled changes, and the edge that was taken hold of stays under the pointer.
  for (const [id, words, by, want, edge] of [
    ["#two", "One", [20, 0], [8, 44], "right"],
    ["#stack", "Four", [0, 20], [44, 8], "bottom"],
    ["#end", "Six", [-20, 0], [24, 44], "left"],
    ["#middle", "Eight", [20, 0], [24, 64], "right"],
    ["#back", "Ten", [-20, 0], [24, 44], "left"],
  ] as const) {
    await around(words);
    const handle = page.locator(".gap-handle").first();
    const at = (await handle.boundingBox())!;
    const zoom = at[edge === "bottom" ? "height" : "width"] / 24;
    const edgeOf = (b: typeof at) => ({ left: b.x, right: b.x + b.width, bottom: b.y + b.height })[edge];
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + by[0] * zoom, at.y + at.height / 2 + by[1] * zoom, { steps: 4 });
    await until(`${id} while pulled`, () => gaps(id), want);
    const pulled = `Gap ${id === "#stack" ? want[0] : want[1]}`;
    await until(`${id} says the gap that is pulled`, () => page.locator(".measurement").innerText(), pulled);
    await until(`${id} follows the pointer`, async () => Math.abs(edgeOf((await handle.boundingBox())!) - edgeOf(at) - (by[0] + by[1]) * zoom) < 1.5, true);
    await page.mouse.up();
    await until(`${id} stays`, () => gaps(id), want);
  }

  // Closing a gap doesn't let go of it.
  await around("One");
  const closing = (await page.locator(".gap-handle").first().boundingBox())!;
  await page.mouse.move(closing.x + closing.width / 2, closing.y + closing.height / 2);
  await page.mouse.down();
  await page.mouse.move(closing.x - 200, closing.y + closing.height / 2, { steps: 4 });
  await until("closed", () => gaps("#two"), [8, 0]);
  await page.mouse.move(closing.x + closing.width / 2, closing.y + closing.height / 2, { steps: 4 });
  await until("opened again", () => gaps("#two"), [8, 44]);
  await page.mouse.up();
  await page.locator(".measurement").waitFor({ state: "detached" });

  // A share of the width is pulled from the pixels it comes to.
  assert.deepEqual(await gaps("#share"), ["5%", "5%"]);
  await around("Twelve");
  const share = (await page.locator(".gap-handle").first().boundingBox())!;
  const real = await page.frames()[1].locator("#share").evaluate((e) => e.children[1].getBoundingClientRect().left - e.children[0].getBoundingClientRect().right);
  await page.mouse.move(share.x + share.width / 2, share.y + share.height / 2);
  await page.mouse.down();
  await page.mouse.move(share.x + share.width / 2 + (10 * share.width) / real, share.y + share.height / 2, { steps: 4 });
  await until("pulled from where it was", async () => Math.abs(Number((await gaps("#share"))[1]) - real - 10) <= 1, true);
  await page.mouse.up();

  await around("Twelve");
  assert.equal(await page.getByLabel("Column gap", { exact: true }).inputValue(), String((await gaps("#share"))[1]));
  // A share of a height that follows its content is no space at all.
  await pick("Fourteen");
  await page.keyboard.press("Escape");
  await until("no space", () => page.getByLabel("Row gap", { exact: true }).inputValue(), "0");

  // Escape in a gap field takes back what was typed, and nothing else.
  await page.getByRole("button", { name: "Undo all" }).click();
  await until("as the code has it", () => gaps("#end"), [24, 24]);
  const undo = page.getByRole("button", { name: "Undo (⌘Z)" });
  await undo.click();
  await until("and back", () => gaps("#end"), [24, 44]);
  await around("Six");
  const part = await chosen();
  for (const all of [false, true]) {
    if (all) {
      await page.getByRole("button", { name: "All properties" }).click();
      await page.getByRole("button", { name: "Main controls" }).waitFor();
    }
    const field = page.getByLabel("Column gap", { exact: true });
    await field.fill("70");
    await until("typed", async () => (await gaps("#end"))[1], 70);
    await field.press("Escape");
    await until("taken back", () => gaps("#end"), [24, 44]);
    await until("the field too", () => field.inputValue(), "44");
    assert.equal(await chosen(), part, "the part stays selected");
  }
  // In a picker, Escape closes the picker. The color that was picked stays, as one step.
  const fill = () => page.frames()[1].locator("#end").evaluate((e) => getComputedStyle(e).backgroundColor);
  const unfilled = await fill();
  await page.getByRole("button", { name: "Pick Fill colour", exact: true }).click();
  const hex = page.getByLabel("Hex color");
  await hex.fill("FF0000");
  await hex.press("Enter");
  await until("picked color", fill, "rgb(255, 0, 0)");
  await hex.press("Escape");
  await hex.waitFor({ state: "detached" });
  await page.waitForTimeout(100);
  assert.equal(await fill(), "rgb(255, 0, 0)", "the picked color stays");
  assert.equal(await chosen(), part, "closing the picker keeps the part selected");
  await undo.click();
  await until("one step", fill, unfilled);
  await page.getByRole("button", { name: "Main controls" }).click();
  // Neither Escape left a step behind, so the first undo is the pull before them.
  await undo.click();
  await until("the step before typing", async () => (await gaps("#share"))[0], "5%");
  assert.deepEqual(problems, []);
  await page.close();
  await server.close();
}

function reads() {
  assert.equal(unreadable({ ink: "#767676", on: "#FFFFFF", size: 14, weight: 400 }), undefined);
  assert.deepEqual(unreadable({ ink: "#777777", on: "#FFFFFF", size: 14, weight: 400 }), { ratio: 4.4, need: 4.5, fix: "#767676" });
  assert.equal(unreadable({ ink: "#777777", on: "#FFFFFF", size: 24, weight: 400 }), undefined, "large words need 3 to 1");
  assert.equal(unreadable({ ink: "#777777", on: undefined, size: 14, weight: 400 }), undefined, "nobody can say over a picture");
}

async function main() {
  let browser: Browser | undefined;
  try {
    await toTheCode();
    console.log("ok an edit becomes the code, and the app builds with it");
    if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
      await tailwindKeepProof();
      return void console.log("skip the browser part (STUDIO_OS_DISABLE_SCREENSHOT is set)");
    }
    browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
    await tailwindKeepProof(browser);
    const code = await script();
    await plain(browser, code);
    console.log("ok plain CSS, CSS modules, inline styles and words");
    await provided(browser);
    console.log("ok a Vite app's first screen inside its own providers");
    await tailwind(browser, code);
    console.log("ok Tailwind classes, component uses and states");
    reads();
    await Promise.all([byHand(browser), controls(browser), spaces(browser)]);
    console.log("ok the editor, from a click to the file");
    console.log("ok the controls, typed, by keyboard, on the canvas and on a phone");
    console.log("ok the spaces between parts follow the pointer, and nothing is said about words over another layer");
  } finally {
    await browser?.close();
    for (const at of temporary) rmSync(at, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
