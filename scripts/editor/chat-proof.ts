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

async function connect() {
  const { store, projectId } = await testDesigns();
  const { registerStudioOsMcpTools, STUDIO_OS_MCP_INSTRUCTIONS, MCP_TOOL_COUNTS } = await import("../../lib/agent/mcp-tool-registry");
  const net = { down: false };
  const server = new McpServer({ name: "studio-os", version: "test" }, { instructions: STUDIO_OS_MCP_INSTRUCTIONS });
  registerStudioOsMcpTools(server, () => ({
    apiBase: "https://studio.invalid", defaultProjectId: projectId, headers: {},
    dispatch: async (route, init) => {
      assert.equal(route, "/api/agent/editor");
      if (net.down) return Response.json({ error: "Down" }, { status: 503 });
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
  const call = async (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const agent = async (name: string, args: Record<string, unknown>) => {
    const raw = await call(name, args);
    const text = (raw.content as { text: string }[])[0]!.text;
    assert.ok(!raw.isError, text);
    return JSON.parse(text);
  };
  return { html: (page as { text: string }).text, call, agent, net, close: async () => { await client.close(); await server.close(); } };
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
  const open = (args = {}) => page.evaluate((args) => (window as unknown as Hosted).chat.open(args), args);
  const shot = async (name: string) => { if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") }); };
  const heard = async (pattern: RegExp) => {
    await page.waitForFunction(([source]) => new RegExp(source!, "s").test((window as unknown as Hosted).chat.state.context), [pattern.source]);
    return (await state()).context;
  };
  return { page, view, state, say, open, shot, heard, errors, requests, context };
}

const card = '.object [data-k="person"]';
const label = (name: string) => `.editor-inspector input[aria-label="${name}"]`;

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

    const text = await heard(/Selected: Recipient.*radius: .* to /);
    await chat.shot("2-beside-the-chat");
    const revision = Number(/revision (\d+)/.exec(text)![1]);

    // The person keeps going while the agent thinks. Same property, so theirs stays.
    await view.locator(label("padding")).or(view.locator(label("Padding"))).first().fill("28");
    await page.keyboard.press("Enter");
    await heard(/padding: .*28/i);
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
    assert.equal(await css(card, "padding-top"), "28px");
    assert.equal((await chat.state()).loads, 1, "the view never reloads");
    assert.ok(took < 4000, `the edit took ${took} ms to appear`);

    // One undo takes back the agent's whole edit and nothing of the person's.
    await view.getByRole("button", { name: /^Undo/ }).click();
    await view.locator(".object .headline").getByText("Send money").waitFor();
    assert.equal(await css(card, "padding-top"), "28px");

    // The connection drops. Work stays on screen, says so, and saves when it is back.
    studio.net.down = true;
    await view.locator(label("padding")).or(view.locator(label("Padding"))).first().fill("22");
    await page.keyboard.press("Enter");
    await view.getByText("Not saved yet. Trying again.").waitFor();
    studio.net.down = false;
    await view.getByText("Not saved yet. Trying again.").waitFor({ state: "detached" });
    const after = await studio.agent("read_open_design", {});
    assert.equal(after.design.parts.find((p: { id: string }) => p.id === "person").style.padding.top, 22);

    // The chat reloads the view. It comes back from the server, not from the old tool result.
    await page.evaluate(() => { const frame = document.querySelector("iframe")!; frame.srcdoc = frame.srcdoc + " "; });
    await view.locator(card).waitFor();
    await shows(card, "padding-top", "22px");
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
    const bottom = await view.locator(".editor").evaluate((el) => {
      const limit = el.getBoundingClientRect();
      return [...el.querySelectorAll("main > *, main button")].filter((x) => { const r = x.getBoundingClientRect(); return r.height && getComputedStyle(x).visibility !== "hidden" && !x.closest("[inert]") && (x.matches("button") && r.bottom > limit.bottom + 1 && r.top < limit.bottom); }).length;
    });
    assert.equal(bottom, 0, "no button is cut off by the composer");
    if (theme === "dark") assert.match(await view.locator(".editor main").getAttribute("class") ?? "", /dark/);
    assert.deepEqual(chat.errors, []);
  } finally { await chat.context.close(); await studio.close(); }
}

async function main() {
  if (evidence) mkdirSync(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const [took] = await Promise.all([desktop(browser), small(browser, "phone", 390, 844, "light"), small(browser, "phone-dark", 390, 844, "dark")]);
    console.log(`PASS · one full round · agent's edit on screen in ${took} ms · drag, stale edit, undo, lost connection, reload, phone, dark · simulated chat app`);
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
