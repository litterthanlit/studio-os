/**
 * One full round in a simulated chat app: open, go large, edit by hand, the
 * agent hears about it, the agent edits, the same view updates. Real MCP SDK,
 * tools, rules, Convex functions and Chromium. No real Claude or ChatGPT.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as esbuild from "esbuild";
import { chromium, type Browser } from "playwright";
import { DesignError, designRequest, designSession } from "../../lib/editor/session";
import type { ChatPage } from "./host";
import { testDesigns } from "./store";

process.env.STUDIO_EDITOR_ENABLED = "1";
const evidence = process.env.STUDIO_EDITOR_EVIDENCE;
type Hosted = Window & { chat: ChatPage };

/** Studio itself, when STUDIO_MCP_URL and STUDIO_MCP_TOKEN point at a running copy. */
async function liveStudio() {
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "simulated-chat", version: "test" });
  await client.connect(new StreamableHTTPClientTransport(new URL(process.env.STUDIO_MCP_URL!), {
    requestInit: { headers: { Authorization: `Bearer ${process.env.STUDIO_MCP_TOKEN}` } },
  }));
  return { client, projectId: process.env.STUDIO_MCP_PROJECT, close: () => client.close() };
}

async function localStudio() {
  const { store, projectId } = await testDesigns();
  const { registerStudioOsMcpTools, STUDIO_OS_MCP_INSTRUCTIONS } = await import("../../lib/agent/mcp-tool-registry");
  const server = new McpServer({ name: "studio-os", version: "test" }, { instructions: STUDIO_OS_MCP_INSTRUCTIONS });
  registerStudioOsMcpTools(server, () => ({
    apiBase: "https://studio.invalid", defaultProjectId: projectId, headers: {},
    dispatch: async (route, init) => {
      assert.equal(route, "/api/agent/editor");
      try { return Response.json(await designSession(store, designRequest.parse(JSON.parse(init.body!)))); }
      catch (error) {
        if (error instanceof DesignError) return Response.json({ error: error.message }, { status: error.status });
        throw error;
      }
    },
  }));
  const client = new Client({ name: "simulated-chat", version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return { client, projectId: undefined, close: async () => { await client.close(); await server.close(); } };
}

async function connect() {
  const { MCP_TOOL_COUNTS } = await import("../../lib/agent/mcp-tool-registry");
  const { client, projectId, close } = await (process.env.STUDIO_MCP_URL ? liveStudio() : localStudio());
  const net = { down: false };
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, MCP_TOOL_COUNTS.total);
  const ui = (name: string) => tools.find((tool) => tool.name === name)?._meta?.ui as { resourceUri?: string; visibility?: string[] } | undefined;
  // A tool with a page makes the chat open a new view. Only opening may do that.
  assert.ok(ui("open_design_editor")?.resourceUri);
  assert.equal(ui("edit_open_design")?.resourceUri, undefined);
  assert.equal(ui("read_open_design")?.resourceUri, undefined);
  assert.deepEqual(ui("app_sync_design")?.visibility, ["app"]);
  const { contents: [page] } = await client.readResource({ uri: ui("open_design_editor")!.resourceUri! });
  assert.equal((page!._meta?.ui as { preferredDisplayMode?: string }).preferredDisplayMode, "fullscreen");
  const call = async (name: string, args: Record<string, unknown>) => {
    if (net.down) throw new Error("No connection");
    return client.callTool({ name, arguments: { ...(projectId ? { projectId } : {}), ...args } });
  };
  const agent = async (name: string, args: Record<string, unknown>) => {
    const raw = await call(name, args);
    const text = (raw.content as { text: string }[])[0]!.text;
    assert.ok(!raw.isError, text);
    return JSON.parse(text);
  };
  return { html: (page as { text: string }).text, call, agent, net, close };
}

async function openChat(browser: Browser, studio: Awaited<ReturnType<typeof connect>>, options: { width: number; height: number; theme?: string; panel?: boolean; video?: string }) {
  const { width, height } = options;
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: evidence ? 2 : 1,
    ...(options.video ? { recordVideo: { dir: options.video, size: { width, height } } } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [], requests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/font|\[blocked/i.test(message.text())) errors.push(message.text()); });
  page.on("request", (request) => { if (/^https?:/.test(request.url()) && !request.url().startsWith("https://host.invalid")) requests.push(request.url()); });
  const script = esbuild.buildSync({
    stdin: { contents: 'import {chatPage,chatStyle} from "./host"; window.chatPage=chatPage; document.head.append(Object.assign(document.createElement("style"),{textContent:chatStyle}))', resolveDir: import.meta.dirname ?? __dirname },
    bundle: true, format: "iife", write: false,
  }).outputFiles[0]!.text;
  await page.route("https://host.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>' }));
  await page.goto("https://host.invalid/");
  await page.exposeFunction("callStudio", studio.call);
  await page.addScriptTag({ content: script });
  await page.evaluate(({ html, theme, panel }) => {
    const w = window as unknown as Hosted & { chatPage: typeof import("./host").chatPage; callStudio: never };
    w.chat = w.chatPage({ html, call: w.callStudio, theme, panel } as never);
  }, { html: studio.html, theme: options.theme, panel: options.panel });
  const view = page.frameLocator("iframe");
  const state = () => page.evaluate(() => (window as unknown as Hosted).chat.state);
  const say = (who: string, text: string) => page.evaluate(([who, text]) => (window as unknown as Hosted).chat.say(who as "you", text!), [who, text]);
  const open = (args = { fresh: true }) => page.evaluate((args) => (window as unknown as Hosted).chat.open(args), args);
  const shot = async (name: string) => { if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") }); };
  const heard = async (pattern: RegExp) => {
    await page.waitForFunction(([source]) => new RegExp(source!, "s").test((window as unknown as Hosted).chat.state.context), [pattern.source])
      .catch(async () => { await shot("missing"); assert.fail(`The agent never heard ${pattern}. It heard: ${JSON.stringify(await state())}`); });
    return (await state()).context;
  };
  return { page, view, state, say, open, shot, heard, errors, requests, context };
}

const card = '.object [data-k="person"]';

/** Desktop: the card, the panel, a drag, the agent, a drop in the connection, a reload. */
async function desktop(browser: Browser) {
  const studio = await connect();
  const chat = await openChat(browser, studio, { width: 1440, height: 900 });
  const { page, view, heard } = chat;
  const css = (selector: string, name: string) => view.locator(selector).first().evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), name);
  const shows = (selector: string, name: string, value: string) => view.locator(selector).first().evaluate(async (el, [name, value]) => {
    for (let i = 0; i < 300; i++) { if (getComputedStyle(el).getPropertyValue(name!) === value) return; await new Promise((done) => setTimeout(done, 20)); }
    throw new Error(`${name} is ${getComputedStyle(el).getPropertyValue(name!)}, not ${value}`);
  }, [name, value]);
  try {
    await chat.say("you", "Open the money transfer screen in Studio.");
    const opened = await chat.open() as { structuredContent: { designId: string; revision: number } };
    const { designId } = opened.structuredContent;
    assert.doesNotMatch(JSON.stringify({ ...opened, _meta: undefined }), /"boards"/, "the model isn't handed the document");
    const edit = view.getByRole("button", { name: "Edit", exact: true });
    await edit.waitFor();
    await page.waitForTimeout(250);
    await chat.shot("1-card");
    // The agent can edit while only the card is showing.
    await studio.agent("edit_open_design", { designId, revision: opened.structuredContent.revision, note: "Softer recipient", ops: [{ op: "style", part: "person", set: { background: "#E3EBFF" } }] });
    await view.getByText("1 change", { exact: true }).waitFor();
    await edit.click();
    await view.locator(card).waitFor();
    assert.equal(await css(card, "background-color"), "rgb(227, 235, 255)", "going large keeps the same design");

    // Drag the corner by hand. Nothing is sent until the pointer lifts.
    await view.locator(".rail-tabs").getByRole("button", { name: "Style", exact: true }).click();
    const handle = view.locator(".handle.east");
    const box = (await handle.boundingBox())!;
    const radius = await css(card, "border-radius");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const during = (await chat.state()).calls.length;
    await page.mouse.move(box.x + 14, box.y - 10, { steps: 8 });
    // The agent edits in the middle of the drag. The screen stays under the hand.
    const midway = await studio.agent("read_open_design", {});
    assert.equal(midway.design.selected.id, "person");
    await studio.agent("edit_open_design", { designId, revision: midway.revision, note: "Warmer button", ops: [{ op: "style", part: "send", set: { background: "#C2410C" } }] });
    await page.waitForTimeout(2200);
    assert.equal((await chat.state()).calls.length, during, "no requests during a drag");
    assert.notEqual(await css('.object [data-k="send"]', "background-color"), "rgb(194, 65, 12)");
    await page.mouse.move(box.x - 10, box.y - 16, { steps: 4 });
    const dragged = await css(card, "border-radius");
    assert.notEqual(dragged, radius);
    await page.mouse.up();
    await shows('.object [data-k="send"]', "background-color", "rgb(194, 65, 12)");
    assert.equal(await css(card, "border-radius"), dragged, "the agent's edit arrives and the drag stays");

    const text = await heard(/Selected: Recipient.*since your last edit:\n- Recipient, radius: .* to /);
    await chat.shot("2-beside-the-chat");
    const revision = Number(/revision (\d+)/.exec(text)![1]);

    // The person keeps going while the agent thinks. Same property, so theirs stays.
    await view.getByLabel("Padding value", { exact: true }).fill("22");
    await page.keyboard.press("Enter");
    await heard(/padding: 16px to 22px/);
    await page.getByLabel("Message").click();
    const start = Date.now();
    const reply = await studio.agent("edit_open_design", { designId, revision, note: "Calmer spacing", ops: [
      { op: "style", part: "person", set: { padding: 10 } }, { op: "layout", gap: 24 }, { op: "text", part: "heading", text: "Send to Maya" },
    ] });
    assert.deepEqual(reply.keptHandEdits, ["Recipient padding"]);
    await view.locator(".object .headline").getByText("Send to Maya").waitFor();
    const took = Date.now() - start;
    await view.getByText("Calmer spacing").waitFor();
    await page.waitForTimeout(450);
    await chat.shot("3-agent-replied");
    assert.equal(await css(card, "padding-top"), "22px");
    assert.equal((await chat.state()).loads, 1, "the view never reloads");
    assert.ok(took < 4000, `the edit took ${took} ms to appear`);

    // One undo takes back the agent's whole edit and nothing of the person's.
    await view.getByRole("button", { name: /^Undo/ }).click();
    await view.locator(".object .headline").getByText("Send money").waitFor();
    assert.equal(await css(card, "padding-top"), "22px");

    // The connection drops. Work stays on screen, says so, and saves when it is back.
    studio.net.down = true;
    await view.getByLabel("Padding value", { exact: true }).fill("19");
    await page.keyboard.press("Enter");
    await view.getByText("Not saved yet. Trying again.").waitFor();
    studio.net.down = false;
    await view.getByText("Not saved yet. Trying again.").waitFor({ state: "detached" });
    const after = await studio.agent("read_open_design", {});
    assert.equal(after.design.parts.find((p: { id: string }) => p.id === "person").style.padding.top, 19);

    // The chat reloads the view. It comes back from the server, not from the old tool result.
    await page.evaluate(() => { const frame = document.querySelector("iframe")!; frame.srcdoc = frame.srcdoc + " "; });
    await view.locator(card).waitFor();
    await shows(card, "padding-top", "19px");
    const state = await chat.state();
    assert.deepEqual([state.refused, state.messages, chat.errors, chat.requests], [[], [], [], []]);
    return took;
  } finally { await chat.context.close(); await studio.close(); }
}

/** Phone and narrow panel: everything stays on screen and out from under the composer. */
async function small(browser: Browser, name: string, width: number, height: number, theme: string) {
  const studio = await connect();
  const chat = await openChat(browser, studio, { width, height, theme });
  const { page, view } = chat;
  try {
    await chat.say("you", "Open the money transfer screen in Studio.");
    await chat.open();
    const edit = view.getByRole("button", { name: "Edit", exact: true });
    await edit.waitFor();
    assert.ok((await edit.boundingBox())!.height >= 44);
    await page.waitForTimeout(250);
    await chat.shot(name + "-card");
    await edit.click();
    await view.locator(".object .transfer").waitFor();
    await page.waitForTimeout(400);
    await chat.shot(name + "-editor");
    const [editor, fit] = await Promise.all([view.locator(".editor").boundingBox(), view.locator(".rail-fit").boundingBox()]);
    assert.deepEqual([editor!.width, editor!.y + editor!.height], [width, height - 96], "the editor ends above the composer");
    assert.ok(fit!.y + fit!.height <= height - 96);
    if (theme === "dark") assert.match(await view.locator(".editor main").getAttribute("class") ?? "", /dark/);
    assert.deepEqual(chat.errors, []);
  } finally { await chat.context.close(); await studio.close(); }
}

async function main() {
  if (evidence) mkdirSync(evidence, { recursive: true });
  // Take evidence with Playwright's own browser. Full Chrome draws a sandboxed frame at half width at 2x.
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
  try {
    const [took] = await Promise.all([desktop(browser), small(browser, "phone", 390, 844, "light"), small(browser, "phone-dark", 390, 844, "dark")]);
    console.log(`PASS · one full round · agent's edit on screen in ${took} ms · drag, stale edit, undo, lost connection, reload, phone, dark · simulated chat app · ${process.env.STUDIO_MCP_URL ? "running Studio over HTTP" : "Studio’s tools in memory"}`);
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
