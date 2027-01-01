/**
 * A real component, from the chat to the file. The server is started the way a
 * desktop chat app starts it: its own process, over stdio, with no shell, no
 * working folder and no network. The chat app is simulated.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Browser } from "playwright";
import { applyOps, carry, parseDoc, type EditorDoc } from "../../lib/editor/document";
import { accept, group, layersOf, leaveOut, rename, tidied, ungroup, type Layer } from "../../lib/editor/groups";
import { diff, patch, type Json } from "../../lib/editor/patch";
import { fileStore } from "../../lib/editor/files";
import { designSession, type DesignSnapshot } from "../../lib/editor/session";
import { editorPage } from "../../prototypes/matter-editor/page.mjs";
import { serveEditor } from "../../lib/editor/source/serve";
import { folderWorkshop } from "../../lib/editor/source/folder";
import { pages, type Written } from "../../lib/editor/workshop";
import { changedFiles } from "../../lib/editor/source/rebuild";
import { changeFor, hashOf, type Kept } from "../../lib/editor/source/write";
import { openParts } from "../../lib/editor/source/open";
import { launchBrowser, openChat } from "./browser";
import { launch } from "./local";

const root = process.cwd();
const temporary: string[] = [];
const temp = () => { const it = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-chat-proof-"))); temporary.push(it); return it; };

function project() {
  const repo = temp(), folder = path.join(repo, "apps/web");
  cpSync(path.join(root, "scripts/fixtures/editor/tailwind"), folder, { recursive: true });
  mkdirSync(path.join(repo, "node_modules"));
  for (const it of readdirSync(path.join(root, "node_modules"))) if (!it.startsWith(".")) symlinkSync(path.join(root, "node_modules", it), path.join(repo, "node_modules", it));
  // The two ways an app follows the theme: a rule in its styles, and code that listens.
  appendFileSync(path.join(folder, "src/app.css"), "\n@media (prefers-color-scheme: dark) { h1 { letter-spacing: 3px } }\n");
  const index = path.join(folder, "index.html");
  writeFileSync(index, readFileSync(index, "utf8").replace("</head>", `<script>const dark = matchMedia("(prefers-color-scheme: dark)"); dark.addEventListener("change", (e) => { document.documentElement.lang = e.matches ? "dark" : "light"; });</script></head>`));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const at = path.join(folder, "src/Team.tsx");
  return { folder, home: temp(), read: () => readFileSync(at, "utf8"), write: (text: string) => writeFileSync(at, text) };
}

async function connect(app: ReturnType<typeof project>) {
  const client = new Client({ name: "simulated-chat", version: "test" });
  await client.connect(new StdioClientTransport({ ...launch(app.folder), cwd: "/", env: { HOME: app.home, PATH: "/usr/bin:/bin" }, stderr: "inherit" }));
  const { tools } = await client.listTools();
  const uri = (tools.find((t) => t.name === "open_design_editor")!._meta!.ui as { resourceUri: string }).resourceUri;
  const page = (await client.readResource({ uri })).contents[0] as { text: string };
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const it = await call(name, args);
    return { failed: !!it.isError, it: JSON.parse((it.content as { text: string }[])[0].text) };
  };
  const agent = async (name: string, args?: Record<string, unknown>) => {
    const { failed, it } = await raw(name, args);
    assert.ok(!failed, JSON.stringify(it));
    return it;
  };
  return { html: page.text, call, raw, agent, tools, close: () => client.close() };
}

const heading = "src/Team.tsx#Team.h1.1", list = "src/Team.tsx#Team.ul.1";

/** Reopening an unchanged design must not make an implicit read point at a different one. */
async function handoff() {
  const app = project();
  let studio = await connect(app);
  try {
    const component = { file: "src/Team.tsx", name: "Team" };
    const a = await studio.agent("open_design_editor", { component });
    assert.equal((await studio.agent("read_open_design")).designId, a.designId, "A single local design is unambiguous");
    const b = await studio.agent("open_design_editor", { component, fresh: true });
    assert.notEqual(a.designId, b.designId);
    const reopened = await studio.agent("open_design_editor", { designId: a.designId });
    assert.deepEqual([reopened.designId, reopened.revision], [a.designId, a.revision]);
    await studio.agent("app_sync_design", { projectId: "this-computer", designId: a.designId, revision: a.revision,
      selection: { id: heading, label: "Team" } });
    await studio.close();
    studio = await connect(app);

    type Choice = { component: typeof component; title: string; lastEdited: string; designId: string };
    const choices = async (tool: string, args = {}) => {
      const implicit = await studio.raw(tool, args);
      assert(implicit.failed, `${tool} must ask which design to use`);
      const [message, ...rows] = (implicit.it.error as string).split("\n");
      assert.match(message, /several.*designId/i);
      const matches = rows.map((row) => JSON.parse(row) as Choice);
      const times = matches.map((match) => Date.parse(match.lastEdited));
      assert(times.every(Number.isFinite));
      assert.deepEqual(times, [...times].sort((a, b) => b - a));
      return matches;
    };
    const matches = await choices("open_design_editor");
    assert.deepEqual(matches.map((m) => m.designId), [b.designId, a.designId], "List both designs newest first, ignoring selection changes");
    for (const match of matches) assert.deepEqual([match.component, match.title], [component, a.title]);
    assert.deepEqual(await choices("read_open_design"), matches);
    const other = { file: "src/Button.tsx", name: "Button" };
    const c = await studio.agent("open_design_editor", { component: other });
    assert.deepEqual((await choices("read_open_design")).map((m) => m.designId), [c.designId, b.designId, a.designId]);
    const team = await choices("open_design_editor", { component });
    assert.deepEqual(team, matches, "A component request lists only matching designs");
    const selected = await studio.agent("open_design_editor", { designId: team[1].designId });
    assert.equal(selected.designId, a.designId);
    await studio.agent("edit_open_design", { designId: selected.designId, revision: selected.revision, note: "Larger heading",
      ops: [{ op: "style", part: heading, set: { fontSize: 35 } }] });
    assert.deepEqual((await choices("read_open_design")).map((m) => m.designId), [a.designId, c.designId, b.designId]);
    for (const { designId } of [a, b]) assert.equal((await studio.agent("read_open_design", { designId })).designId, designId);
    console.log("PASS · local stdio restart lists matching designs newest first and reopens the exact choice");
  } finally { await studio.close(); }
}

/** A second tab rebuilt the same server's component with a different heading at the same part ID. */
async function standalone() {
  const app = project();
  const server = await serveEditor({ folder: app.folder, root: "apps/web", file: "src/Team.tsx", name: "Team" }, () => "");
  const url = new URL(server.url);
  async function post<T>(action: string, body: object = {}): Promise<T> {
    const response = await fetch(new URL(action, url), {
      method: "POST", headers: { "content-type": "application/json", "x-studio-key": url.searchParams.get("key")! },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  try {
    const { doc } = await post<{ doc: EditorDoc }>("open");
    const edit = (doc: EditorDoc) => applyOps(doc, { op: "style", part: heading, set: { fontSize: 35 } }).doc;
    const pending = edit(doc);
    const original = app.read();
    const changed = original.replace(">Team</h1>", ">Delete</h1>");
    app.write(changed);
    const { doc: fresh } = await post<{ doc: EditorDoc }>("open");
    assert.match(fresh.parts[heading].name, /Delete/);
    const keep = (doc: EditorDoc) => post<Kept>("keep", { doc });
    for (const stale of [pending, { ...pending, parts: fresh.parts }, { ...pending, source: fresh.source }]) {
      const result = await keep(stale);
      assert(!result.ok, "A stale draft must not produce a patch for the replacement heading");
      assert.match(result.why, /changed/);
    }
    const current = await keep(edit(fresh));
    assert(current.ok && current.edits.length, "A fresh tab can still keep its own edit");
    assert.equal(app.read(), changed);
    app.write(original);
    await post("open");
    const recovered = await keep(pending);
    assert(recovered.ok && /35px/.test(recovered.diff), "The pending edit is usable again on the original code");
    console.log("PASS · standalone Keep checks source and part identity across tabs");
  } finally { await server.close(); }
}

/** Signup wasn't open when checkout was approved, but a change there can make style forwarding unsafe. */
async function onlyHere() {
  const { folder } = project();
  const workshop = folderWorkshop({ folder, root: "apps/web" });
  const button = path.join(folder, "src/Button.tsx"), checkout = path.join(folder, "src/Checkout.tsx"), signup = path.join(folder, "src/Signup.tsx");
  const shared = `export function Button({ children }: import("react").ComponentProps<"button">) { return <button>{children}</button>; }`;
  const pay = `import { Button } from "./Button";\nexport default function Checkout() { return <Button>Pay</Button>; }`;
  const join = pay.replace("Checkout", "Signup").replace("Pay", "Join");
  writeFileSync(button, shared);
  writeFileSync(checkout, pay);
  writeFileSync(signup, join);
  const { doc } = await workshop.open({ file: "src/Checkout.tsx" });
  const edit = applyOps(doc, { op: "style", part: "src/Checkout.tsx#Checkout.Button.1", set: { fontSize: 24 } }).doc;
  const approve = async () => {
    const change = await workshop.keep(edit, []);
    assert(change.ok && change.edits.length === 2, "Only here adds style support to the shared Button");
    assert((await workshop.approve(change.id, "")).ok);
    return change.id;
  };
  const stale = await approve();
  const styled = join.replace("<Button>", `<Button style={{ color: "red" }}>`);
  writeFileSync(signup, styled);
  const refused = await workshop.write(stale);
  assert(!refused.ok, "Write must not activate a style added to Signup after approval");
  assert.deepEqual([button, checkout, signup].map((p) => readFileSync(p, "utf8")), [shared, pay, styled]);

  writeFileSync(signup, join);
  assert(!(await workshop.write(stale)).ok, "A rejected write needs fresh approval");
  const safe = await approve();
  const renamed = join.replace("Join", "Sign up");
  writeFileSync(signup, renamed);
  assert((await workshop.write(safe)).ok, "An unrelated text edit must not block checkout");
  assert.match(readFileSync(checkout, "utf8"), /fontSize: 24/);
  assert.equal(readFileSync(signup, "utf8"), renamed);
  console.log("PASS · Only here rechecks callers before writing an approved change");
}

async function writes(test: "undo" | "late" | "switch" | "during" | "rename") {
  const app = project();
  const store = fileStore(app.folder, app.home);
  const code = { workshop: folderWorkshop({ folder: app.folder, root: "apps/web" }), pages: pages() };
  const projectId = "this-computer", component = { file: "src/Team.tsx", name: "Team" };
  const send = (input: Parameters<typeof designSession>[1]) => designSession(store, input, { code });
  async function approve(text: string) {
    const { designId, revision } = await send({ action: "open", projectId, component, fresh: true }) as DesignSnapshot;
    const edited = await send({ action: "edit", projectId, designId, revision, note: text, ops: [{ op: "text", part: heading, text }] }) as { revision: number };
    const { kept } = await send({ action: "keep", projectId, designId, revision: edited.revision, lost: [] }) as { kept: Kept };
    assert(kept.ok);
    const change = kept.id;
    const approved = await send({ action: "approve", projectId, designId, change, reason: "" });
    assert("ok" in approved && approved.ok);
    return { designId, revision: edited.revision, change };
  }
  if (test === "rename") {
    const { designId, revision } = await send({ action: "open", projectId, component, fresh: true }) as DesignSnapshot;
    const edits = { [heading]: { style: { fontSize: 35 } } };
    const styled = await send({ action: "sync", projectId, designId, revision, steps: [
      { path: ["variants", "b"], value: { id: "b", name: "Other", edits } },
      { path: ["captures", "c"], value: { id: "c", name: "Backup", at: 10, edits } },
      { path: ["variants", "a", "edits", heading], value: { style: {}, text: "ONE" } },
    ] }) as { revision: number };
    const { kept } = await send({ action: "keep", projectId, designId, revision: styled.revision, lost: [] }) as { kept: Kept };
    assert(kept.ok);
    await send({ action: "approve", projectId, designId, change: kept.id, reason: "" });
    const wrote = await send({ action: "write", projectId, designId, change: kept.id }) as Written;
    assert(wrote.ok);
    const refresh = async () => {
      const page = await send({ action: "page", projectId, designId, again: true, at: 0 });
      const doc = "doc" in page && parseDoc(page.doc);
      assert(doc, "Reopening returns a valid component document");
      return doc;
    };
    const matches = (doc: EditorDoc) => assert.deepEqual([doc.variants[1].edits, doc.captures[0].edits], [edits, edits]);
    matches(await refresh());
    await send({ action: "undo", projectId, designId, receipt: wrote.receipt });
    matches(await refresh());
    // Same tag, parent and part ID, but Studio did not make this replacement.
    const before = await store.read(designId);
    app.write(app.read().replace(">Team</h1>", ">Someone else</h1>"));
    await assert.rejects(refresh(), /35px/);
    assert.deepEqual(await store.read(designId), before, "Keep ambiguous values available for review");
    console.log("PASS · approved rename and Undo preserve another version and a capture, external replacement stops for review");
    return;
  }
  if (test !== "undo") {
    const current = app.read();
    const { designId, revision, change } = await approve("ONE");
    const edit = () => send({ action: "edit", projectId, designId, revision, note: "Another idea",
      ops: test === "switch" ? [{ op: "variant", id: "b", name: "Other" }] : [{ op: "style", part: heading, set: { fontSize: 35 } }] });
    if (test === "during") {
      const write = code.workshop.write;
      code.workshop.write = async (...args) => { const result = await write(...args); await edit(); return result; };
    } else await edit();
    const result = await send({ action: "write", projectId, designId, change }) as Written;
    const doc = (await store.read(designId))!.doc as unknown as EditorDoc;
    if (test === "during") {
      assert(result.ok);
      assert.match(app.read(), />ONE<\/h1>/);
      assert.deepEqual(doc.variants[0].edits[heading], { style: { fontSize: 35 } }, "Clear only the text actually written");
    } else {
      assert(!result.ok, "A " + test + " edit after approval must stop the write");
      assert.equal(app.read(), current);
      assert.equal(doc.active, test === "late" ? "a" : "b");
      assert.equal(doc.variants[0].edits[heading].text, "ONE");
      if (test === "late") assert.equal(doc.variants[0].edits[heading].style.fontSize, 35);
    }
    console.log("PASS · approval and concurrent edits ·", test);
    return;
  }
  const write = async (text: string) => {
    const { designId, change } = await approve(text);
    const wrote = await send({ action: "write", projectId, designId, change }) as Written;
    assert(wrote.ok);
    return { designId, receipt: wrote.receipt };
  };
  const undo = (args: Awaited<ReturnType<typeof write>>) => send({ action: "undo", projectId, ...args });
  const a = await write("ONE"), one = app.read();
  const b = await write("TWO"), two = app.read();
  assert.match(two, />TWO<\/h1>/);
  await undo(a);
  assert.equal(app.read(), two, "Stale Undo in the first design must leave the second write alone");
  assert.ok(a.receipt && b.receipt && a.receipt !== b.receipt);
  await undo({ ...b, designId: a.designId });
  await undo({ ...b, receipt: a.receipt });
  assert.equal(app.read(), two, "Undo requires both the design and this write's receipt");
  app.write(two + "// someone else's edit");
  await undo(b);
  assert.equal(app.read(), two + "// someone else's edit");
  app.write(two);
  await undo(b);
  assert.equal(app.read(), one);
  console.log("PASS · Undo checks the design, write receipt and exact file contents");
}

async function round(browser: Browser) {
  const app = project();
  const before = app.read();
  let studio = await connect(app);
  const chat = await openChat(browser, { html: studio.html, call: (name, args) => studio.call(name, args) }, { width: 1440, height: 900 });
  const { page, view, heard } = chat;
  const inside = view.frameLocator(".object iframe");
  const css = (selector: string, name: string) => inside.locator(selector).first().evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), name);
  const until = async (what: string, ready: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) { if (await ready()) return; await page.waitForTimeout(20); }
    await chat.shot("missing");
    assert.fail(what);
  };
  try {
    // The agent finds the file. Nobody has to know its name.
    assert.equal((await studio.raw("open_design_editor")).failed, true, "with nothing opened before, it asks which one");
    const { components } = await studio.agent("find_component", { words: "team list" });
    assert.deepEqual(components[0], { file: "src/Team.tsx", names: ["Team"] });
    await chat.say("you", "Open the team list in Studio.");
    const opened = await chat.open({ component: { file: components[0].file } }) as { content: { text: string }[]; structuredContent: { designId: string; revision: number; title: string } };
    const { designId, title } = opened.structuredContent;
    assert.equal(title, "Team");
    assert.doesNotMatch(JSON.stringify([opened.content, opened.structuredContent]), /<ul|"look"|studio-os\/key/, "the model isn't handed the page, the document or the key");

    const edit = view.getByRole("button", { name: "Edit", exact: true });
    await view.frameLocator(".chat-card-stage iframe").getByText("Maya").waitFor();
    await page.waitForTimeout(300);
    await chat.shot("component-1-card");
    const start = await studio.agent("read_open_design");
    assert.match(start.code["src/Team.tsx"], /text-xl font-semibold/, "the agent can read the values it is about to change");
    assert.ok(start.design.parts.some((p: { id: string; at: string }) => p.id === heading && /^src\/Team\.tsx:\d+$/.test(p.at)));

    await edit.click();
    await inside.getByText("Maya").waitFor();
    await inside.getByText("Team", { exact: true }).evaluate((el) => { (el as HTMLElement & { mine: boolean }).mine = true; });

    // By hand: pick the title, change its size, and watch the running component follow.
    const title1 = (await inside.getByText("Team", { exact: true }).boundingBox())!;
    await page.mouse.click(title1.x + 12, title1.y + title1.height / 2);
    await view.getByLabel("Type size value", { exact: true }).fill("30");
    await page.keyboard.press("Enter");
    await until("the running component follows the hand", async () => await css("h1", "font-size") === "30px");
    const text = await heard(/Selected: “Team” \(part src\/Team\.tsx#Team\.h1\.1\).*since your last edit:\n- “Team”, font-size: 30px/);

    // Typing shows at once. The unit is welcome, nonsense changes nothing, and Escape goes back.
    const size = view.getByLabel("Type size value", { exact: true });
    for (const [text, px] of [["3", "30px"], ["36", "36px"], ["36 px", "36px"], ["36em", "30px"], ["33px", "33px"]]) {
      await size.fill(text);
      await until(`“${text}” shows as ${px}`, async () => await css("h1", "font-size") === px);
    }
    await page.keyboard.press("Escape");
    await until("Escape puts it back", async () => await css("h1", "font-size") === "30px" && await size.inputValue() === "30");
    await size.fill("34px");
    await page.keyboard.press("Tab");
    await until("leaving the field keeps it", async () => await css("h1", "font-size") === "34px" && await size.inputValue() === "34");

    // The agent answers with something of its own, and with one thing the person has just set.
    await view.getByLabel("Type size value", { exact: true }).fill("28");
    await page.keyboard.press("Enter");
    await heard(/font-size: 28px/);
    const reply = await studio.agent("edit_open_design", {
      designId, revision: Number(/revision (\d+)/.exec(text)![1]), note: "Roomier list",
      ops: [{ op: "style", part: heading, set: { fontSize: 40 } }, { op: "style", part: list, set: { padding: 16 } }, { op: "layout", gap: 8 }],
    });
    assert.deepEqual([reply.keptHandEdits, reply.refused.length], [["“Team” font size"], 1]);
    await until("the agent's edit arrives in the open view", async () => await css("ul", "padding-top") === "16px");
    assert.equal(await css("h1", "font-size"), "28px");
    await page.waitForTimeout(500);
    await chat.shot("component-2-beside-the-chat");

    // Light and dark change in place. The component isn't started again.
    await view.getByRole("button", { name: "Toggle theme (T)" }).click();
    await until("the component turns dark", async () => await css("html", "color-scheme") === "dark");
    assert.deepEqual([await css("h1", "letter-spacing"), await inside.locator("html").getAttribute("lang")], ["3px", "dark"], "its styles and its code both hear of it");
    assert.equal(await inside.getByText("Team", { exact: true }).evaluate((el) => (el as HTMLElement & { mine: boolean }).mine), true);
    await view.getByRole("button", { name: "Toggle theme (T)" }).click();
    await until("and light again", async () => await css("h1", "letter-spacing") !== "3px" && await inside.locator("html").getAttribute("lang") === "light");

    // Keep builds a copy and checks it. The person's file is still as it was, and only a person can go on.
    await view.getByRole("button", { name: "Keep", exact: true }).click();
    await view.getByText("Built and compared with what you made.", { exact: false }).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(600);
    await chat.shot("component-3-review");
    assert.equal(app.read(), before);
    await view.getByRole("button", { name: "View code" }).click();
    const diff = await view.locator(".code-diff").innerText();
    assert.match(diff, /apps\/web\/src\/Team\.tsx/);
    assert.match(diff, /^\+.*text-\[28px\]/m);
    for (const step of ["approve", "write"]) assert.deepEqual((await studio.raw("app_keep_design", { projectId: "this-computer", designId, key: "guess", step, change: "x" })).it, { error: "Only the person can do this, in the editor." });
    await view.getByRole("button", { name: "Approve", exact: true }).click();
    await heard(/approved the change they kept\. It isn’t in their code yet/);
    assert.equal(app.read(), before, "approving writes nothing");
    // An identical-looking version is a separate choice. The old approval
    // must disappear as soon as the agent switches the open design to it.
    const write = view.getByRole("button", { name: "Write to my files" });
    await write.waitFor();
    await studio.agent("edit_open_design", {
      designId, revision: (await studio.agent("read_open_design")).revision, note: "Another version",
      ops: [{ op: "variant", id: "another", name: "Alternative" }],
    });
    await write.waitFor({ state: "detached" });
    assert.equal(app.read(), before);
    await view.getByRole("button", { name: "Keep", exact: true }).click();
    await view.getByRole("button", { name: "Approve", exact: true }).click({ timeout: 60_000 });
    await write.click();
    await heard(/wrote their approved change to the code/);
    const after = app.read();
    assert.match(after, /text-\[28px\]/);
    assert.equal(after.split("\n").length, before.split("\n").length, "only the changed lines change");

    // The editor is on the new code, with nothing left over.
    await until("the component runs from the new code", async () => await css("h1", "font-size") === "28px");
    assert.deepEqual((await studio.agent("read_open_design")).design.changed, []);

    // Which code is open isn't an edit, and only the app's own files can be.
    const at = await studio.agent("read_open_design");
    await studio.agent("app_sync_design", { projectId: "this-computer", designId, revision: at.revision, steps: [{ path: ["source", "entry", "file"], value: "../../secret.tsx" }, { path: ["parts", heading, "file"], value: "../../secret.tsx" }] });
    assert.deepEqual((await studio.agent("read_open_design")).design, at.design);
    assert.match((await studio.raw("open_design_editor", { component: { file: "../../secret.tsx" } })).it.error, /isn't a component in this app/);

    // The chat app restarts. Work that wasn't kept is there again, on code that has moved since.
    const again = await studio.agent("read_open_design");
    await studio.agent("edit_open_design", { designId, revision: again.revision, note: "Lighter title", ops: [{ op: "style", part: heading, set: { opacity: 0.6 } }] });
    await until("the edit is drawn", async () => await css("h1", "opacity") === "0.6");
    await studio.close();
    app.write(`// A note from someone else\n${app.read()}`);
    studio = await connect(app);
    await page.evaluate(() => { const frame = document.querySelector("iframe")!; frame.srcdoc = frame.srcdoc + " "; });
    await until("the view loads again", async () => await css("h1", "opacity").catch(() => "") === "0.6");
    const resumed = await studio.agent("open_design_editor");
    assert.deepEqual([resumed.designId, resumed.changed], [designId, ["“Team”, opacity: 0.6"]]);
    const state = await chat.state();
    assert.deepEqual([state.refused, chat.errors, chat.requests], [[], [], []]);
  } finally { await chat.context.close(); await studio.close(); }
}

const at = (rest: string) => `src/Checkout.jsx#Checkout.${rest}`;
const lines = (layers: Layer[]): unknown[] => layers.map((it) => {
  const name = it.kind === "part" ? it.id.split("#")[1] : `${it.kind} ${it.name}`;
  return it.layers.length ? [name, ...lines(it.layers)] : name;
});

/** Groups tidy a list. Whatever anyone does to them, the design and the code are as they were. */
async function rules() {
  const folder = path.join(root, "scripts/fixtures/editor/plain");
  const { doc } = await openParts({ folder, file: "src/Checkout.jsx", root: "" });
  const files = Object.fromEntries(Object.keys(doc.source.files).map((f) => [f, readFileSync(path.join(folder, f))]));
  const styled = applyOps(doc, { op: "style", part: at("h2.1"), set: { fontSize: 28 } }).doc;
  const op = (name: string, ...parts: string[]) => ({ op: "group", name, parts });

  const asked = applyOps(styled, [
    op("Total and pay", at("button.1"), at("p.1")),
    op("Item", at("span.1"), at("span.2")),
    op("Mixed", at("h2.1"), at("span.1")),
    op("Alone", at("h2.1"), at("h2.1")),
    op("Unknown", at("h2.1"), at("h9.1")),
  ]);
  assert.deepEqual(asked.refused.map((r) => r.why), ["Only layers in the same place can be grouped.", "A group needs two or more layers.", `There is no part “${at("h9.1")}” in this component.`]);
  assert.equal(asked.doc.groups, undefined, "an agent only suggests");
  assert.deepEqual(lines(layersOf(asked.doc)), lines(layersOf(doc)), "a suggestion moves nothing in the list");
  const [pay, item] = Object.keys(asked.doc.suggested!);
  assert.deepEqual(asked.doc.suggested![pay].parts, [at("p.1"), at("button.1")], "layers keep the order of the code");

  const taken = accept(rename(asked.doc, pay, "Payment"), [pay]);
  assert.deepEqual([Object.keys(taken.groups!), Object.keys(taken.suggested!)], [[pay], [item]]);
  assert.deepEqual(lines(layersOf(taken)), [["Checkout.section.1", "Checkout.h2.1", ["Checkout.div.1", "Checkout.span.1", "Checkout.span.2"], ["group Payment", "Checkout.p.1", "Checkout.button.1"], "Checkout.p.2"]]);
  assert.deepEqual(changeFor(taken, files), changeFor(styled, files), "the change to the code is the same with and without groups");
  assert.deepEqual(parseDoc(JSON.parse(JSON.stringify(taken))), taken, "groups are saved with the design");
  assert.match(applyOps(taken, op("Again", at("h2.1"), at("p.1"))).refused[0].why, /already has some of these in their group “Payment”/);
  assert.equal(ungroup(taken, [pay]).groups, undefined);

  // By hand a layer can move to another group, and a group with one layer left goes away.
  const three = group(doc, [at("h2.1"), at("p.1"), at("button.1")], "Three", "a");
  assert.deepEqual(group(three, [at("button.1"), at("p.2")], "Two", "b").groups, { a: { name: "Three", parts: [at("h2.1"), at("p.1")] }, b: { name: "Two", parts: [at("button.1"), at("p.2")] } });
  assert.equal(leaveOut(leaveOut(three, "a", at("p.1")), "a", at("h2.1")).groups, undefined);

  // The person takes one suggestion while the agent replaces the other. Both stand, and no layer is in two groups.
  const from = asked.doc as unknown as Json;
  const byHand = diff(from, accept(asked.doc, [pay]) as unknown as Json);
  const byAgent = applyOps(asked.doc, [op("Row", at("span.1"), at("span.2")), op("Heading and total", at("h2.1"), at("p.1"))]).doc;
  const both = tidied(patch(byAgent as unknown as Json, byHand) as unknown as EditorDoc);
  assert.deepEqual([Object.values(both.groups!).map((g) => g.name), Object.values(both.suggested!).map((g) => g.name)], [["Total and pay"], ["Row"]]);
  // Taking, dismissing or ungrouping the last one must not take one that arrived meanwhile.
  const item1 = [at("span.1"), at("span.2")], pay1 = [at("p.1"), at("button.1")];
  const names = (groups: EditorDoc["groups"]) => Object.values(groups ?? {}).map((g) => g.name);
  const one = applyOps(doc, op("Item", ...item1)).doc, [last] = Object.keys(one.suggested!);
  const meanwhile = (act: (d: EditorDoc) => EditorDoc, from: EditorDoc, theirs: EditorDoc) =>
    tidied(patch(theirs as unknown as Json, diff(from as unknown as Json, act(from) as unknown as Json)) as unknown as EditorDoc);
  const more = applyOps(one, op("Pay", ...pay1)).doc;
  assert.deepEqual(names(meanwhile((d) => ungroup(d, [last]), one, more).suggested), ["Pay"]);
  const accepted = meanwhile((d) => accept(d, [last]), one, more);
  assert.deepEqual([names(accepted.groups), names(accepted.suggested)], [["Item"], ["Pay"]]);
  const held = group(doc, item1, "Mine", "g1");
  assert.deepEqual(names(meanwhile((d) => ungroup(d, ["g1"]), held, group(held, pay1, "Theirs", "g2")).groups), ["Theirs"]);

  // A large component can have as many groups as it has layers for.
  const wide = { ...doc, parts: Object.fromEntries(Array.from({ length: 140 }, (_, i) => [`src/Wide.tsx#Wide.p.${i + 1}`, { ...doc.parts[at("p.1")], parent: null }])) };
  const ids = Object.keys(wide.parts);
  const pairs = Array.from({ length: 70 }, (_, i) => op(`Pair ${i}`, ids[2 * i], ids[2 * i + 1]));
  const first = applyOps(wide, pairs);
  assert.deepEqual([first.applied.length, first.refused.length], [60, 10]);
  const some = accept(first.doc, Object.keys(first.doc.suggested!));
  // The editor sends one change in one request of up to 400 steps.
  assert.ok(diff(first.doc as unknown as Json, some as unknown as Json).length <= 400);
  const rest = applyOps(some, pairs.slice(60)).doc;
  assert.equal(Object.keys(accept(rest, Object.keys(rest.suggested!)).groups!).length, 70);

  // The code changes. A group keeps the layers that are still there, and the person hears of one that can't stand.
  const parts = { ...doc.parts };
  delete parts[at("p.1")];
  const moved = carry({ ...doc, parts }, accept(asked.doc, [pay, item]));
  assert.deepEqual([Object.values(moved.doc.groups!).map((g) => g.name), moved.left], [["Item"], ["the group “Total and pay”"]]);
  // Work saved when a plain container was still called “Group” finds its place.
  const older = { ...styled, parts: { ...styled.parts, [at("div.1")]: { ...styled.parts[at("div.1")], name: "Group" } } };
  assert.deepEqual(carry(doc, applyOps(older, { op: "style", part: at("div.1"), set: { gap: 9 } }).doc).left, []);

  // Junk from storage or another process is dropped, and what is usable stays.
  const junk = { good: { name: "Good", parts: [at("p.1"), at("button.1"), 4, "nope"] }, twice: { name: "Twice", parts: [at("p.1"), at("p.2")] }, empty: null, "bad id": { name: "x", parts: [at("h2.1"), at("p.2")] } };
  assert.deepEqual(parseDoc({ ...doc, groups: junk, suggested: "no" })!.groups, { good: { name: "Good", parts: [at("p.1"), at("button.1")] } });
}

/** “Group this”, from the button to the list, beside a simulated chat. */
async function grouping(browser: Browser) {
  const app = project(), before = app.read();
  const studio = await connect(app);
  const chat = await openChat(browser, { html: studio.html, call: (name, args) => studio.call(name, args) }, { width: 1440, height: 900, panel: true });
  const { page, view } = chat;
  const inside = view.frameLocator(".object iframe");
  const layer = (name: string | RegExp) => view.getByRole("treeitem", { name, exact: typeof name === "string" });
  const button = (name: string) => view.getByRole("button", { name, exact: true });
  const until = async (what: string, ready: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) { if (await ready()) return; await page.waitForTimeout(20); }
    await chat.shot("missing");
    assert.fail(what);
  };
  const design = async () => (await studio.agent("read_open_design")).design;
  try {
    const opened = await chat.open({ component: { file: "src/Team.tsx" } }) as { structuredContent: { designId: string } };
    const { designId } = opened.structuredContent;
    await inside.getByText("Maya").waitFor();

    await button("Layers (L)").click();
    // A layer in the list is the same thing as the part on the page.
    await layer("“Team”").click();
    // There is no room for both panels beside a chat, so the controls take the list's place until it is asked for.
    await button("Open the panel ([)").click();
    await view.getByLabel("Type size value", { exact: true }).waitFor();
    assert.equal(await layer("“Team”").count(), 0);
    await button("Layers (L)").click();
    await layer(/Export/).click();
    await until("the use of Button is selected", async () => await layer(/Export/).getAttribute("aria-selected") === "true");
    await layer("Team").click();

    // The button writes to the chat. The agent answers with suggestions, and nothing moves yet.
    await button("Group this").click();
    await until("the agent is asked", async () => /Suggest groups for the layers of “Team”.*edit_open_design/.test((await chat.state()).messages.join()));
    const read = await studio.agent("read_open_design");
    const card = "src/Team.tsx#Team.main.1";
    const reply = await studio.agent("edit_open_design", {
      designId, revision: read.revision, note: "Two groups to look at",
      ops: [
        { op: "group", name: "People", parts: [heading, list] },
        { op: "group", name: "Person", parts: ["src/Team.tsx#Team.span.1", "src/Team.tsx#Team.span.2"] },
      ],
    });
    assert.deepEqual([reply.refused, reply.design.suggestedGroups.length, reply.design.groups], [undefined, 2, []]);
    await view.getByRole("heading", { name: "2 suggested groups" }).waitFor();
    await until("they are outlined on the page, one for each person", async () => await view.locator(".idea-mark").count() === 4);
    // The outline is around the layers it names.
    const mark = (await view.locator(".idea-mark").filter({ hasText: "People" }).boundingBox())!;
    const text = (await inside.getByText("Team", { exact: true }).boundingBox())!;
    assert.ok(mark.x <= text.x && mark.y <= text.y && mark.y + mark.height > text.y + text.height, JSON.stringify([mark, text]));
    assert.equal(await layer("People, group").count(), 0);
    await page.waitForTimeout(400);
    await chat.shot("groups-1-suggested");

    // Change one, take it, and dismiss the other.
    await view.getByLabel("Name of People", { exact: true }).fill("Team list");
    await button("Accept People").click();
    await layer("Team list, group").waitFor();
    await button("Dismiss Person").click();
    await until("the agent can read what was decided", async () => {
      const it = await design();
      return JSON.stringify([it.groups, it.suggestedGroups]) === JSON.stringify([[{ name: "Team list", parts: [heading, list] }], []]);
    });

    // An agent that hasn't seen the dismissal can't bring the same idea back.
    const late = await studio.agent("edit_open_design", {
      designId, revision: reply.revision, note: "The same idea again",
      ops: [{ op: "group", name: "Each person", parts: ["src/Team.tsx#Team.span.2", "src/Team.tsx#Team.span.1"] }],
    });
    assert.deepEqual([late.keptHandEdits, late.design.suggestedGroups], [["a suggested group they dismissed"], []]);

    // By hand, with the pointer and with keys.
    const row = "src/Team.tsx#Team.li.1";
    await layer("Export").or(layer(/Export/)).click();
    await layer(/Invite/).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("ControlOrMeta+g");
    await view.getByLabel("Group name", { exact: true }).fill("Actions");
    await page.keyboard.press("Enter");
    await layer("Actions, group").waitFor();
    await page.waitForTimeout(400);
    await chat.shot("groups-2-list");
    await button("Undo (⌘Z)").click();
    await button("Undo (⌘Z)").click();
    await until("undo takes the group away", async () => await layer(/group$/).count() === 1);
    // Keeping the first name is not a change of its own, so one undo is enough.
    await layer(/Export/).click();
    await layer(/Invite/).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("ControlOrMeta+g");
    await view.getByLabel("Group name", { exact: true }).press("Enter");
    await layer("New group, group").waitFor();
    await button("Undo (⌘Z)").click();
    await until("one undo takes it away", async () => await layer(/group$/).count() === 1);
    await layer("Team list, group").focus();
    await page.keyboard.press("ArrowLeft");
    await until("a group folds", async () => await layer(/List item/).count() === 0);
    await page.keyboard.press("ArrowRight");
    await layer(/List item/).waitFor();

    // Neither the design nor the code knows about any of it.
    const after = await design();
    assert.deepEqual(after.changed, []);
    assert.ok(after.parts.every((p: { id: string; edited?: unknown }) => !p.edited) && after.parts.some((p: { id: string; inside: string }) => p.id === row && p.inside === list) && after.parts.some((p: { id: string; inside: string }) => p.id === heading && p.inside === card));
    assert.equal(app.read(), before);

    // Another view of the design has the groups too.
    await page.evaluate(() => { const frame = document.querySelector("iframe")!; frame.srcdoc = frame.srcdoc + " "; });
    await button("Layers (L)").click();
    await layer("Team list, group").waitFor();
    const state = await chat.state();
    assert.deepEqual([state.refused, chat.errors, chat.requests], [[], [], []]);
  } finally { await chat.context.close(); await studio.close(); }

  const phone = await connect(app);
  const small = await openChat(browser, { html: phone.html, call: (name, args) => phone.call(name, args) }, { width: 390, height: 844, panel: true, theme: "dark" });
  try {
    await small.open({});
    await small.view.frameLocator(".object iframe").getByText("Maya").waitFor();
    await small.view.getByRole("button", { name: "Layers", exact: true }).click();
    const title = small.view.getByRole("heading", { name: "Layers", exact: true });
    const [ink, row] = [await title.evaluate((e) => getComputedStyle(e).color), await small.view.getByRole("treeitem", { name: "Team list, group" }).evaluate((e) => getComputedStyle(e).color)];
    assert.equal(ink, row, "the title reads as well as the list in dark mode");
    const it = (await small.view.getByRole("treeitem", { name: "Team list, group" }).boundingBox())!;
    assert.ok(it.height >= 44 && it.x >= 0 && it.x + it.width <= 390, JSON.stringify(it));
    await small.page.waitForTimeout(400);
    await small.shot("groups-3-phone");
    await small.view.getByRole("treeitem", { name: /Invite/ }).click();
    await small.view.getByRole("complementary", { name: "Layers" }).waitFor({ state: "detached" });
    await small.view.getByRole("button", { name: "Collapse inspector ([)" }).waitFor();
  } finally { await small.context.close(); await phone.close(); }
}

/** The standalone editor has only the local draft after a reload. */
async function standaloneConflict(browser: Browser) {
  const app = project();
  const file = "src/Team.tsx";
  const entry = { folder: app.folder, root: "apps/web", file, name: "Team" };
  const html = await editorPage({ entry: "code.jsx", title: "Team", connect: "'self'" });
  const server = await serveEditor(entry, () => html);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    // A server can stop answering after the editor document has loaded.
    // Shorten the request deadline only. Never return an HTTP response.
    await page.addInitScript(`{
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      if (!sessionStorage.getItem("tested")) {
        sessionStorage.setItem("tested", "1");
        AbortSignal.timeout = ms => {
          AbortSignal.timeout = timeout;
          return timeout(ms >= 20000 ? 500 : ms);
        };
      }
    }`);
    await page.route("**/open", () => {}, { times: 1 });
    await page.goto(server.url);
    const retry = page.getByRole("button", { name: "Retry opening" });
    await retry.waitFor({ timeout: 5000 });
    assert.match(await page.getByRole("alert").innerText(), /too long/);
    await retry.click();
    await page.frameLocator(".object iframe").getByText("Maya").waitFor();
    console.log("PASS · the standalone editor can retry a stalled build");
    // A click made as the page appears has to land on what was under it.
    await page.addInitScript(`{
      const tops = window.tops = new Set();
      const look = () => { const it = document.querySelector(".object"); if (it) tops.add(it.style.top); requestAnimationFrame(look); };
      look();
    }`);
    await page.goto(server.url);
    await page.locator(".code-hit").waitFor();
    await page.frameLocator(".object iframe").getByText("Maya").waitFor();
    await page.waitForTimeout(500);
    const tops = await page.evaluate<string[]>("[...tops]");
    assert.equal(tops.length, 2, "The page takes its place once and never slides there: " + tops);
    console.log("PASS · a page that just opened doesn’t slide into place");
    const { doc } = await openParts(entry, "void 0");
    const styled = applyOps(doc, { op: "style", part: heading, set: { fontSize: 35 } }).doc;
    const key = ["studio-editor", doc.source.repo, doc.source.root, file, "Team"].join(":");
    await page.evaluate(([key, text]) => localStorage.setItem(key, text), [key, JSON.stringify(styled)]);
    const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
    app.write(app.read().replace(">Team</h1>", ">New heading</h1>"));
    await page.reload();
    const lost = page.getByLabel("Edits that no longer fit");
    await page.getByRole("alert").waitFor();
    assert.equal(await lost.count(), 1, "A standalone reload must offer a way past the conflict");
    assert.match(await lost.inputValue(), /Team.*35px/);
    await page.getByRole("button", { name: "Copy values" }).click();
    assert.deepEqual(await read(), styled);
    await page.reload();
    await lost.waitFor();
    await page.getByRole("button", { name: "Open without these edits" }).click();
    await page.frameLocator(".object iframe").getByText("New heading").waitFor();
    assert.deepEqual((await read()).variants[0].edits, {});
    console.log("PASS · standalone reload offers the previous heading style and waits for a decision");
  } finally { await page.close(); await server.close(); }
}

async function headingConflict(browser: Browser) {
  const app = project();
  const studio = await connect(app);
  const chat = await openChat(browser, { html: studio.html, call: studio.call }, { width: 1440, height: 900 });
  const button = (name: string) => chat.view.getByRole("button", { name, exact: true });
  try {
    const { designId, revision } = await studio.agent("open_design_editor", { component: { file: "src/Team.tsx", name: "Team" } });
    await studio.agent("edit_open_design", { designId, revision, note: "Larger heading",
      ops: [{ op: "style", part: heading, set: { fontSize: 35 } }] });
    await chat.open({ designId });
    await button("Edit").click();
    const frame = chat.view.frameLocator(".object iframe");
    await frame.getByText("Team", { exact: true }).waitFor();
    app.write(app.read().replace(">Team</h1>", ">New heading</h1>"));
    await button("Studio OS · Project menu").click();
    await button("Open the code again").click();
    await chat.view.getByRole("dialog").waitFor();
    const lost = chat.view.getByLabel("Edits that no longer fit");
    assert.equal(await lost.count(), 1, "The local chat must let the person review the saved heading style");
    assert.match(await lost.inputValue(), /Team.*35px/);
    await button("Copy values").click();
    const read = () => studio.agent("read_open_design", { designId });
    assert.match(JSON.stringify((await read()).design.changed), /35px/);
    await button("Open without these edits").click();
    await frame.getByText("New heading").waitFor();
    assert.deepEqual((await read()).design.changed, []);
    console.log("PASS · local chat offers Copy values and Open without these edits for a changed heading");
  } finally { await chat.context.close(); await studio.close(); }
}

/** A new local process must ask before attaching edits to the new first field. */
async function fieldConflict(browser: Browser) {
  const app = project();
  const field = "src/Team.tsx#Team.input.1";
  app.write('export function Team(){return <form><input name="email"/></form>}');
  const first = await connect(app);
  const component = { file: "src/Team.tsx", name: "Team" };
  const { designId, revision } = await first.agent("open_design_editor", { component });
  await first.agent("edit_open_design", { designId, revision, note: "Larger email field",
    ops: [{ op: "style", part: field, set: { fontSize: 35 } }] });
  await first.close();
  app.write(app.read().replace("<form>", '<form><input name="phone"/>'));
  const studio = await connect(app);
  const chat = await openChat(browser, { html: studio.html, call: studio.call }, { width: 1440, height: 900 });
  const button = (name: string) => chat.view.getByRole("button", { name, exact: true });
  try {
    const guidance = await studio.agent("open_design_editor", { designId });
    assert.equal(guidance.needsReview, true);
    assert.match(guidance.next, /person.*review/i);
    const args = { projectId: "this-computer", designId, again: true };
    const review = await studio.call("app_load_design", args);
    const { conflict } = review.structuredContent as { conflict: { confirmation: string } };
    const refused = await studio.raw("app_load_design", { ...args, without: conflict.confirmation });
    assert.match(refused.it.error, /Only the person/, "An agent cannot discard edits on the person's behalf");
    const reply = await chat.open({ designId }) as { isError?: boolean };
    assert(!reply.isError, "Open the saved design for review instead of failing before the panel opens");
    await button("Edit").click({ timeout: 20_000 });
    const lost = chat.view.getByLabel("Edits that no longer fit");
    await lost.waitFor({ timeout: 20_000 });
    assert.match(await lost.inputValue(), /35px/);
    const read = () => studio.agent("read_open_design", { designId });
    assert.match(JSON.stringify((await read()).design.changed), /35px/);
    assert.equal(await chat.view.locator(".object iframe").count(), 0, "Never paint the stale edit on the new first field");
    // A second tab updates the old edit while the cold-open dialog is the only view.
    await studio.agent("app_sync_design", { projectId: args.projectId, designId, revision: (await read()).revision,
      steps: [{ path: ["variants", "a", "edits", field, "style", "fontSize"], value: 48 }] });
    await button("Open without these edits").click();
    await chat.view.locator('textarea[aria-label="Edits that no longer fit"]:has-text("48px")').waitFor({ timeout: 12_000 });
    assert.match(await lost.inputValue(), /48px/, "Review the other tab's newer edit before accepting");
    assert.match(JSON.stringify((await read()).design.changed), /48px/);
    await button("Open without these edits").click();
    const phone = chat.view.frameLocator(".object iframe").locator('input[name="phone"]');
    await phone.waitFor({ timeout: 20_000 });
    assert.notEqual(await phone.evaluate(el => getComputedStyle(el).fontSize), "35px");
    assert.deepEqual((await read()).design.changed, []);
    console.log("PASS · local restart shows unmatched edits before opening changed JSX");
  } finally { await chat.context.close(); await studio.close(); }
}

/** The owner's agent can apply the Keep diff after the original local server is gone. */
async function landed() {
  const app = project(), file = "src/Team.tsx";
  let studio = await connect(app);
  try {
    const opened = await studio.call("open_design_editor", { component: { file, name: "Team" } });
    const { designId, revision } = opened.structuredContent as DesignSnapshot;
    const projectId = "this-computer", key = (opened._meta as Record<string, string>)["studio-os/key"];
    const edits = { [heading]: { style: { fontSize: 41 } } };
    const sync = await studio.agent("app_sync_design", { projectId, designId, revision, steps: [
      { path: ["variants", "b"], value: { id: "b", name: "Other", edits } },
      { path: ["captures", "c"], value: { id: "c", name: "Saved", at: 1, edits } },
      { path: ["variants", "a", "edits", heading], value: { style: { fontSize: 32 } } },
    ] });
    const response = await studio.call("app_keep_design", { projectId, designId, revision: sync.revision, key, step: "keep" });
    const { kept } = response.structuredContent as { kept: Kept };
    assert(kept.ok);
    const path = "apps/web/" + file;
    const after = changedFiles({ [path]: app.read() }, kept, "apps/web").get(path)!;
    assert.match(after, /text-\[32px\]/);
    await studio.close();
    app.write(after);
    studio = await connect(app);
    const resumed = await studio.call("open_design_editor", { designId });
    assert(!resumed.isError);
    assert(!(resumed.structuredContent as { needsReview?: boolean }).needsReview, "A fresh local process must recognize the exact kept file");
    const doc = parseDoc((resumed._meta as Record<string, unknown>)["studio-os/design"])!;
    assert.deepEqual(doc.variants[1].edits, edits);
    assert.deepEqual(doc.captures[0].edits, edits);
    assert.equal(doc.source.files[file], hashOf(after));
    console.log("PASS · exact Keep patch preserves variants and captures across a local MCP process restart");
  } finally { await studio.close(); }
}

async function main() {
  let browser: Browser | undefined;
  try {
    if (!process.argv[2] || process.argv[2] === "landed") await landed();
    if (!process.argv[2] || process.argv[2] === "handoff") await handoff();
    if (!process.argv[2] || process.argv[2] === "standalone") await standalone();
    if (!process.argv[2] || process.argv[2] === "scope" || process.argv[2] === "writes") await onlyHere();
    for (const test of ["undo", "late", "switch", "during", "rename"] as const) {
      if (!process.argv[2] || process.argv[2] === "writes" || process.argv[2] === test) await writes(test);
    }
    if (process.argv[2] === "heading") return await headingConflict(browser = await launchBrowser());
    if (process.argv[2] === "reload") return await standaloneConflict(browser = await launchBrowser());
    if (process.argv[2] === "conflict") return await fieldConflict(browser = await launchBrowser());
    if (process.argv[2]) return;
    await rules();
    browser = await launchBrowser();
    await standaloneConflict(browser);
    await headingConflict(browser);
    await fieldConflict(browser);
    await grouping(browser);
    console.log("PASS · groups · suggested by the agent, renamed, taken, dismissed and made by hand · the design and the code stay the same · simulated chat app");
    await round(browser);
    console.log("PASS · a real component · found, opened, edited by hand and by the agent, checked, approved and written to its file · restart and changed code · server started over stdio · simulated chat app");
  } finally {
    await browser?.close();
    for (const it of temporary) rmSync(it, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
