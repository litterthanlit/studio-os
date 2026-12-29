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
    await view.getByRole("button", { name: "Write to my files" }).click();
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

async function main() {
  const browser = await launchBrowser();
  try {
    await round(browser);
    console.log("PASS · a real component · found, opened, edited by hand and by the agent, checked, approved and written to its file · restart and changed code · server started over stdio · simulated chat app");
  } finally {
    await browser.close();
    for (const it of temporary) rmSync(it, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
