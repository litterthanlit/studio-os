/** Real Studio registry, component, Convex functions and browser. Simulated chat, identity, and owner sandbox. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { hostedRequest, hostedSession } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import { writePage } from "../../lib/editor/lock";
import { openParts } from "../../lib/editor/source/open";
import { serveFiles, testStore } from "../cloud/test-store";
import { launchBrowser, openChat, selectInArtboard } from "./browser";
import { entry, files, laterApp } from "./later-app";

async function main() {
  process.env.STUDIO_EDITOR_ENABLED = process.env.STUDIO_CLOUD_ENABLED = "1";
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  const { registerStudioOsMcpTools, MCP_TOOL_COUNTS, COMPACT_MCP_MODEL_TOOLS } = await import("../../lib/agent/mcp-tool-registry");
  const { db, auth, project, projectId } = await testStore("a".repeat(40), "test/checkout", "web");
  serveFiles(db);
  const ownerId = await db.run(async (ctx) => (await ctx.db.get(projectId))!.ownerId);
  const owner = cloudStore(auth as never, project);
  const agent = cloudStore(db as never, { ...project, actingUserId: ownerId });
  const origin = "https://studio.invalid";
  const denied = async () => assert.fail("An agent cannot read the repo or run a build");
  const server = new McpServer({ name: "studio-os", version: "test" });
  const actions: string[] = [];
  registerStudioOsMcpTools(server, () => ({
    apiBase: origin, defaultProjectId: projectId, headers: {},
    dispatch: async (route, init) => {
      assert.equal(route, "/api/agent/editor");
      const input = hostedRequest.parse(JSON.parse(init.body!));
      assert.equal(input.projectId, projectId);
      actions.push(input.action);
      return Response.json(await hostedSession({
        store: agent, origin, role: "agent", source: denied, head: denied, build: denied,
      }, input));
    },
  }));
  const client = new Client({ name: "simulated-chat", version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const browser = await launchBrowser();
  const file = "src/Checkout.jsx", name = "Checkout";
  const shop = laterApp();
  try {
    const tools = (await client.listTools()).tools;
    assert.equal(tools.length, MCP_TOOL_COUNTS.total);
    assert.ok(COMPACT_MCP_MODEL_TOOLS.has("find_component"));
    assert.ok(!tools.some((t) => t.name === "app_keep_design"));
    const ui = (name: string) => tools.find((t) => t.name === name)?._meta?.ui as { resourceUri?: string; visibility?: string[] };
    assert.deepEqual(ui("app_load_design").visibility, ["app"]);
    const resource = await client.readResource({ uri: ui("open_design_editor").resourceUri! });
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const studio = { call, html: (resource.contents[0] as { text: string }).text };
    const request = await openChat(browser, studio, { width: 390, height: 844, theme: "dark" });
    const waiting = await request.open({ words: "checkout" }) as { structuredContent: { needsConsent: boolean; sessionUrl: string } };
    assert.equal(waiting.structuredContent.needsConsent, true);
    assert.equal(new URL(waiting.structuredContent.sessionUrl).searchParams.get("words"), "checkout");
    await request.view.getByRole("button", { name: "Open in Studio" }).waitFor();
    await request.shot("cloud-editor-consent");
    await request.view.getByRole("button", { name: "Open in Studio" }).press("Enter");
    assert.equal(await request.view.getByRole("link").getAttribute("href"), waiting.structuredContent.sessionUrl);
    const background = await request.view.getByRole("dialog").evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.notEqual(background, "rgba(0, 0, 0, 0)");
    await request.shot("cloud-editor-link");
    assert.deepEqual(actions, ["open"]);
    assert.ok((await call("open_design_editor", { component: { file, example: "export default 1" } })).isError);
    assert.ok((await call("open_design_editor", { component: { file: "../Checkout.jsx" } })).isError);
    const values = await call("open_design_editor", { fresh: true, component: { file: "src/ConfidenceBadge.tsx", name: "ConfidenceBadge", props: { confidence: 0.85 } } });
    const suggested = new URL((values.structuredContent as { sessionUrl: string }).sessionUrl).searchParams;
    assert.deepEqual([suggested.get("props"), suggested.get("fresh")], ['{"confidence":0.85}', "1"]);
    assert.ok((await call("open_design_editor", { component: { file, name, props: { text: "x".repeat(2000) } } })).isError);
    await request.context.close();

    // Simulate the signed-in owner completing the approved build in Studio. The fixture is local and trusted.
    const pin = await owner.link();
    const { doc: drawn, page: parts } = await openParts({ folder: resolve("scripts/fixtures/editor/plain"), file, name,
      repo: pin.repoKey, commit: pin.baseSha, root: pin.rootPath });
    // Include a local font so the page exceeds a single MCP reply even with aggressive compression.
    const font = readFileSync("prototypes/matter-editor/geist.woff2").toString("base64");
    parts.styles.push(`@font-face{font-family:Fixture;src:url(data:font/woff2;base64,${font})}`);
    const built = { doc: drawn, html: writePage(parts) };
    // A large class map and the first page piece would exceed the chat's response limit together.
    for (let i = 0; i < 1600; i++) built.doc.source.look.classes["fixture-" + i] = { base: ["padding"] };
    const { designId } = await owner.create(built, pin);
    const found = await call("find_component", { words: "checkout" });
    assert.match(JSON.stringify(found.content), /Checkout\.jsx/);
    const chat = await openChat(browser, studio, { width: 1440, height: 900 });
    const opened = await chat.open({ component: { file, name } }) as { structuredContent: { designId: string; sessionUrl: string } };
    assert.equal(opened.structuredContent.designId, designId);
    assert.equal(new URL(opened.structuredContent.sessionUrl).searchParams.get("designId"), designId);
    assert.doesNotMatch(JSON.stringify(opened), /studio-os\/(key|design)|<html|fixture-157/);
    const { view, page } = chat;
    await view.frameLocator(".chat-card-stage iframe").getByText("Your order").waitFor();
    assert.ok(actions.filter((s) => s === "page").length > 2, "The panel loaded the document and a real page in pieces");
    await view.getByRole("button", { name: "Edit", exact: true }).click();
    const inside = view.frameLocator(".object iframe");
    const title = inside.getByText("Your order", { exact: true });
    // The title moves when the component reports its measured height. Wait for the card to settle before aiming.
    await view.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    const box = (await title.boundingBox())!;
    await page.mouse.click(box.x + 12, box.y + box.height / 2);
    await view.getByLabel("Type size value", { exact: true }).fill("30");
    await page.keyboard.press("Enter");
    await chat.heard(/Selected: “Your order” .*font-size: 30px/);
    assert.equal(await title.evaluate((el) => getComputedStyle(el).fontSize), "30px");
    await chat.shot("cloud-editor-desktop");
    await view.getByRole("button", { name: "Open in Studio", exact: true }).click();
    assert.equal(await view.getByRole("link").getAttribute("href"), opened.structuredContent.sessionUrl);
    assert.match(JSON.stringify((await call("read_open_design", { designId })).content), /30px/);
    assert.deepEqual([chat.errors, chat.requests], [[], []]);
    await chat.context.close();

    // The first load fails. Asking for the same design again brings it back in the same view.
    let broken = true, offline = () => false, slow = Promise.resolve();
    const flaky = await openChat(browser, { html: studio.html, call: async (name, args) => {
      if (broken && name === "app_load_design") return { isError: true, content: [{ type: "text", text: "Studio is busy." }] };
      if (offline() && name === "app_sync_design") throw new Error("offline");
      if (name === "app_load_design") await slow;
      return call(name, args);
    } }, { width: 1440, height: 900, panel: true });
    await flaky.open({ designId });
    await flaky.view.getByRole("heading", { name: "Continue in Studio" }).waitFor();
    broken = false;
    await flaky.open({ designId });
    await flaky.view.frameLocator(".object iframe").getByText("Your order", { exact: true }).waitFor();
    // An error in between must not cost an edit that isn't saved yet.
    let down = false;
    const order = flaky.view.frameLocator(".object iframe").getByText("Your order", { exact: true });
    const sizeOf = async (px: string) => { for (let i = 0; i < 200 && await order.evaluate((el) => getComputedStyle(el).fontSize).catch(() => "") !== px; i++) await flaky.page.waitForTimeout(30); return order.evaluate((el) => getComputedStyle(el).fontSize); };
    offline = () => down;
    await flaky.view.locator('.object iframe:not([style*="height: 700px"])').waitFor();
    assert.equal(await sizeOf("30px"), "30px");
    const place = (await order.boundingBox())!;
    await flaky.page.mouse.click(place.x + 12, place.y + place.height / 2);
    down = true;
    await flaky.view.getByLabel("Type size value", { exact: true }).fill("34");
    await flaky.page.keyboard.press("Enter");
    await flaky.view.getByText("Not saved yet").waitFor();
    await flaky.open({ component: { file: "../Checkout.jsx" } });
    await flaky.view.getByRole("heading", { name: "Continue in Studio" }).waitFor();
    await flaky.open({ designId });
    assert.equal(await sizeOf("34px"), "34px", "The unsaved edit is still on screen");
    down = false;
    for (let i = 0; i < 200 && !/34px/.test(JSON.stringify((await call("read_open_design", { designId })).content)); i++) await flaky.page.waitForTimeout(100);
    assert.match(JSON.stringify((await call("read_open_design", { designId })).content), /34px/);

    // The owner opens it on newer code meanwhile. An open view follows, instead of drawing the old page.
    const { linkedRepo } = (await db.run(ctx => ctx.db.get(projectId)))!;
    const lastSyncedRef = "b".repeat(40);
    await db.run(ctx => ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef } }));
    const mine = (await owner.read(designId))!;
    const doc = { ...(mine.doc as unknown as typeof built.doc) };
    doc.source = { ...doc.source, commit: lastSyncedRef };
    const newer = writePage({ ...parts, main: parts.main.replaceAll("Your order", "Your basket") });
    let arrive = () => {};
    slow = new Promise<void>((done) => { arrive = done; });
    assert.ok(await owner.reopen(mine, { doc, html: newer }, await owner.link()));
    // What the person does while the page is on its way stays. Nothing can be picked on the old page.
    await flaky.view.getByText("Opening newer code…").waitFor({ timeout: 40_000 });
    assert.equal(await flaky.view.getByLabel("Type size value", { exact: true }).count(), 0);
    const old = (await order.boundingBox())!;
    await flaky.page.mouse.click(old.x + 12, old.y + old.height / 2);
    // It can't be saved yet either, so only this panel has it.
    down = true;
    await flaky.page.keyboard.press("Control+d");
    await flaky.view.getByText(/· Version B$/).waitFor();
    assert.equal(await flaky.view.getByLabel("Type size value", { exact: true }).count(), 0, "A part of the old page was picked");
    arrive();
    const basket = flaky.view.frameLocator(".object iframe").getByText("Your basket", { exact: true });
    await basket.waitFor({ timeout: 40_000 });
    await flaky.view.getByText(/· Version B$/).waitFor();
    down = false;
    const kept = async () => (await owner.read(designId))!.doc as unknown as typeof built.doc;
    for (let i = 0; i < 100 && (await kept()).variants.length < 2; i++) await flaky.page.waitForTimeout(100);
    assert.deepEqual([(await kept()).variants.length, (await kept()).source.commit], [2, lastSyncedRef], "The edit made while the page loaded was lost");
    const now = (await basket.boundingBox())!;
    await flaky.page.mouse.click(now.x + 12, now.y + now.height / 2);
    await flaky.view.getByLabel("Type size value", { exact: true }).waitFor();
    await flaky.context.close();

    // A fresh panel restores the same design and hand edits without another build or local state.
    const phone = await openChat(browser, studio, { width: 390, height: 844, panel: true });
    const resumed = await phone.open({}) as { structuredContent: { designId: string } };
    assert.equal(resumed.structuredContent.designId, designId);
    const heading = phone.view.frameLocator(".object iframe").getByText("Your basket", { exact: true });
    const size = () => heading.evaluate((el) => getComputedStyle(el).fontSize);
    for (let i = 0; i < 200 && await size() !== "34px"; i++) await phone.page.waitForTimeout(30);
    assert.equal(await size(), "34px", "The new panel lost the hand edit");
    await phone.shot("cloud-editor-phone");
    const button = (await phone.view.getByRole("button", { name: "Open in Studio", exact: true }).boundingBox())!;
    assert.ok(button.height >= 44 && button.x >= 0 && button.x + button.width <= 390, JSON.stringify(button));
    assert.deepEqual([phone.errors, phone.requests], [[], []]);
    await phone.context.close();

    // A big app's page asks the chat for the rest of its code. What came can be edited like any other part.
    const link = await owner.link();
    const { designId: big } = await owner.create(await shop.build({ files, repo: link.repoKey, commit: link.baseSha, rootPath: link.rootPath, wanted: entry, large: true }), link);
    const later = await openChat(browser, studio, { width: 1440, height: 900 });
    await later.open({ designId: big });
    await later.view.frameLocator(".chat-card-stage iframe").getByText("Delivery settings").waitFor();
    await later.view.getByRole("button", { name: "Edit", exact: true }).click();
    const settings = later.view.frameLocator(".object iframe").getByText("Delivery settings", { exact: true });
    await settings.waitFor();
    await later.page.waitForTimeout(500);
    await selectInArtboard(later.page, settings, 1, later.view);
    await later.view.getByLabel("Type size value", { exact: true }).fill("30");
    await later.page.keyboard.press("Enter");
    await later.heard(/Selected: “Delivery settings” .*font-size: 30px/);
    await later.shot("cloud-editor-later");
    assert.match(JSON.stringify((await call("read_open_design", { designId: big })).content), /30px/);
    assert.deepEqual([later.errors, later.requests], [[], []]);
    assert.ok(actions.every((s) => ["open", "find", "sync", "page", "read"].includes(s)));
    console.log("PASS · hosted MCP editor · consent, real component in chat, saved hand edit, owner handoff, phone resume, no build or approval from chat");
  } finally { await browser.close(); await client.close(); await server.close(); shop.remove(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
