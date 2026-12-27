/** Real SDK and Chromium, synthetic MCP host, app source, runner and persistence. No credentials. */
import assert from "node:assert/strict";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { chromium } from "playwright";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
import { CloudError } from "../../../lib/cloud/edits";
import type { CloudOption, CloudPreference, CloudFrame } from "../../../lib/cloud/types";
import type { CloudLink, CloudRecord } from "../../../lib/cloud/store";
import { STUDIO_CANVAS_APP_URI } from "../../../lib/mcp-apps/studio-canvas-app-html";
import { verifyScreen } from "./screen-proof";

const origin = "https://studio.invalid";
const link: CloudLink = {
  repoKey: "github.com/acme/shop", rootPath: "apps/store", installationId: 1,
  branch: "main", baseSha: "1".repeat(40), repoId: 12,
};
const projectId = "shop";
const intent = "The checkout feels a bit heavy. Can we make it calmer?";
const file = "apps/store/cart.css";
const inputCss = "transform: scale(1)";
let record: CloudRecord | undefined;
let frame: CloudFrame | undefined;
let preference: CloudPreference = "visual";
let writes = 0;
let launches = 0;
let revoked = false;
let buildProblems: string[] = [];
const services: CloudServices = {
  origin, projectId, role: "agent",
  store: {
    read: async (key, byTask) => {
      const match = key === (byTask ? record?.session.taskId : record?.session.sessionId);
      return { link, preference, ...(match ? { record, frame } : {}) };
    },
    recent: async () => record && !record.session.dismissed
      ? [{ sessionId: record.session.sessionId, revision: record.session.revision, intent }] : [],
    write: async (update) => {
      assert.equal(update.expected, record?.session.revision ?? 0);
      record = structuredClone(update.record);
      if (update.frame !== undefined) frame = update.frame ?? undefined;
      preference = update.preference ?? preference;
      writes++;
    },
  },
  plan: () => ({ digest: "a".repeat(64), command: "fake command", install: "fake install" }),
  head: async () => link.baseSha,
  source: async () => ({ [file]: Buffer.from(inputCss) }),
  runner: { render: async (input) => {
    launches++;
    return {
      image: "synthetic-frame", width: 900, height: 600,
      targets: [{ selector: "#buy", label: "Checkout", x: 10, y: 10, width: 120, height: 40 }],
      pressedScale: Number(/scale\(([0-9.]+)\)/.exec(Buffer.from(input.files[file]).toString())?.[1] ?? 1),
    };
  } },
};

const current = () => {
  assert.ok(record);
  return record.session;
};
async function owner(action: string, args: Record<string, unknown> = {}) {
  const { sessionId, revision } = current();
  await cloudSession({ ...services, role: "owner" }, { projectId, sessionId, revision, action, ...args });
}

async function startHost(name: string, bound = true) {
  const { registerStudioOsMcpTools, STUDIO_OS_MCP_INSTRUCTIONS } = await import("../../../lib/agent/mcp-tool-registry");
  const server = new McpServer({ name: "studio-os", version: "test" }, { instructions: STUDIO_OS_MCP_INSTRUCTIONS });
  registerStudioOsMcpTools(server, () => ({
    apiBase: origin, defaultProjectId: bound ? projectId : undefined, headers: { Authorization: "Bearer mock-host" },
    dispatch: async (route, init) => {
      assert.equal(init.headers.Authorization, "Bearer mock-host");
      if (revoked) return Response.json({ error: "Revoked" }, { status: 401 });
      if (route === "/api/agent/projects") return Response.json({ matchedProjectId: "other", projects: [
        { id: projectId, name: "Store", slug: "shop-front", linkedRepo: link },
        { id: "other", name: "Store", linkedRepo: { ...link, rootPath: "apps/admin" }, updatedAt: 999 },
        { id: "third", name: "Lab", linkedRepo: { ...link, repoKey: "github.com/test/lab", rootPath: "projects/store" } },
      ] });
      if (route === "/api/agent/cloud/build") {
        assert.deepEqual(JSON.parse(init.body!), { projectId, repo: "acme/shop", ref: "demo", path: "apps/store/dist" });
        return Response.json({ projectId, repo: "acme/shop", sessionId: "pinned_123", sha: link.baseSha, entry: "apps/store/dist/index.html",
          checked: true, problems: buildProblems, notes: [] });
      }
      assert.equal(route, "/api/agent/cloud");
      try { return Response.json(await cloudSession(services, JSON.parse(init.body!))); }
      catch (error) {
        if (error instanceof CloudError) return Response.json({ error: error.message }, { status: error.status });
        throw error;
      }
    },
  }));
  const client = new Client({ name: "simulated-" + name, version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  assert.match(client.getInstructions()!, /even without naming Studio/);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 34);
  assert.equal(tools.find(t => t.name === "compose_cloud_option")?.annotations?.destructiveHint, false);
  assert.equal(tools.find(t => t.name === "open_cloud_session")?._meta?.["openai/outputTemplate"], STUDIO_CANVAS_APP_URI);
  assert.equal(tools.find(t => t.name === "inspect_cloud_session")?.annotations?.readOnlyHint, true);
  assert.equal(tools.some(t => /approve|publish/.test(t.name)), false);
  async function call(tool: string, args: Record<string, unknown>, fails = false) {
    const raw = await client.callTool({ name: tool, arguments: args });
    assert.equal(Boolean(raw.isError), fails, tool + " " + JSON.stringify(raw.content));
    assert.ok(Array.isArray(raw.content));
    assert.doesNotMatch(JSON.stringify(raw), /mock-host|fake command|synthetic-frame|installationId/);
    const data = fails ? {} : JSON.parse(raw.content[0].text);
    return { raw, data };
  }
  const [canvas] = (await client.readResource({ uri: STUDIO_CANVAS_APP_URI })).contents;
  assert.ok(canvas && "text" in canvas);
  const html = canvas.text;
  assert.ok(html.includes('name="studio-origin" content="' + origin + '"'));
  return { call, html, close: async () => { await client.close(); await server.close(); } };
}

async function appProof(host: Awaited<ReturnType<typeof startHost>>, initial: object) {
  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH ||
    (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : chromium.executablePath());
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 372, height: 390 } });
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" }));
    await page.goto("https://host.invalid");
    let reads = 0;
    await page.exposeFunction("readStudio", async (name: string, args: Record<string, unknown>) => {
      reads++;
      assert.equal(name, "inspect_cloud_session");
      return (await host.call(name, args, revoked)).raw;
    });
    await page.evaluate("window.__name = fn => fn");
    await page.evaluate(({ html, initial }) => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
      const post = (body: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", ...body }, "*");
      window.addEventListener("message", async ({ data, source }) => {
        if (source !== frame.contentWindow) return;
        const { method, params, id } = data;
        if (method === "ui/initialize") {
          post({ id, result: { protocolVersion: params.protocolVersion, hostInfo: { name: "mock", version: "1" },
            hostCapabilities: { serverTools: {}, updateModelContext: {}, openLinks: {} }, hostContext: {} } });
        } else if (method === "ui/notifications/initialized") {
          post({ method: "ui/notifications/tool-result", params: initial });
        } else if (method === "tools/call") {
          const host = window as Window & { readStudio?: (name: string, args: object) => Promise<object> };
          post({ id, result: await host.readStudio!(params.name, params.arguments) });
        } else if (id !== undefined) {
          if (method === "ui/update-model-context") document.body.dataset.context = JSON.stringify(params);
          if (method === "ui/open-link") document.body.dataset.link = params.url;
          post({ id, result: {} });
        }
      });
      frame.srcdoc = html;
      document.body.appendChild(frame);
    }, { html: host.html, initial });
    const card = page.frameLocator("iframe");
    await card.getByText("Checkout", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.body.dataset.link), undefined);
    await card.getByRole("button", { name: "Open in Studio" }).click();
    await page.waitForFunction(() => Boolean(document.body.dataset.link));
    assert.equal(await page.evaluate(() => document.body.dataset.link),
      origin + "/cloud?projectId=shop&sessionId=" + current().sessionId);
    await owner("tune", { controlId: "press", value: 0.94 });
    await card.getByRole("button", { name: "Refresh" }).click();
    await card.getByText("Press 0.94").waitFor();
    await page.waitForFunction(() => document.body.dataset.context?.includes("0.94"));
    await card.getByText("1 open pin").waitFor();
    assert.match(await page.evaluate(() => document.body.dataset.context!), /Lighten this edge/);
    assert.doesNotMatch(await page.evaluate(() => document.body.dataset.context!), /transform|cart.css/);
    if (process.env.STUDIO_HOST_EVIDENCE) {
      mkdirSync(process.env.STUDIO_HOST_EVIDENCE, { recursive: true });
      await page.screenshot({ path: path.join(process.env.STUDIO_HOST_EVIDENCE, "host-card.png") });
    }
    revoked = true;
    await card.getByRole("button", { name: "Refresh" }).click();
    await card.getByText("Couldn’t confirm the latest edit.").waitFor();
    assert.equal(await card.getByText("Press 0.94").count(), 0);
    revoked = false;
    const beforeBuild = reads;
    const show = (cloudSession: object) => page.evaluate((cloudSession) => {
      delete document.body.dataset.link;
      document.querySelector("iframe")!.contentWindow!.postMessage({
        jsonrpc: "2.0", method: "ui/notifications/tool-result",
        params: { content: [], structuredContent: { cloudSession } },
      }, "*");
    }, cloudSession);
    const sessionUrl = origin + "/cloud/build?p=shop&s=pinned_123";
    const args = { repo: "acme/shop", ref: "demo", path: "apps/store/dist" };
    const openBuild = async (repo: string) => {
      const { raw, data } = await host.call("open_cloud_session", { ...args, repo });
      assert.deepEqual(raw.structuredContent, { cloudSession: data });
      return data;
    };
    const ready = await openBuild(args.repo);
    await show(ready);
    const preview = card.getByRole("region", { name: "Studio preview" });
    await preview.getByText("Commit 11111111 · Opened and checked").waitFor();
    assert.equal(await page.evaluate(() => document.body.dataset.link), undefined);
    assert.equal(await preview.locator("button").count(), 1);
    await preview.getByRole("button", { name: "Open in Studio" }).click();
    await page.waitForFunction(url => document.body.dataset.link === url, sessionUrl);
    await show({ ...ready, sessionUrl: sessionUrl.replace(origin, origin + ".other.invalid") });
    await preview.waitFor({ state: "detached" });
    buildProblems = ["app.js is missing from the build folder."];
    const broken = await openBuild(args.repo);
    assert.equal(broken.status, "needs_fixes");
    assert.deepEqual(broken.problems, buildProblems);
    await show(broken);
    await preview.getByText("1 problem to fix").waitFor();
    buildProblems = [];
    const outside = await host.call("open_cloud_session", { ...args, path: "dist" }, true);
    assert.match(JSON.stringify(outside.raw.content), /apps\/store\//);
    const approvalUrl = origin + "/home?repo=github.com%2Facme%2Fnew";
    const needs = await openBuild("acme/new");
    await show(needs);
    const review = preview.getByRole("button", { name: "Review project access" });
    await review.waitFor();
    assert.equal(await page.evaluate(() => document.body.dataset.link), undefined);
    await review.click();
    await page.waitForFunction(url => document.body.dataset.link === url, approvalUrl);
    await show({ ...needs, repo: "acme/different" });
    await preview.waitFor({ state: "detached" });
    assert.equal(reads, beforeBuild, "build cards never inspect the editing session");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

async function main() {
  process.env.STUDIO_CLOUD_ENABLED = "1";
  const { verifyHttp } = await import("./http");
  const confirmed = await verifyScreen(link);
  await verifyHttp(link, confirmed);
  const first = await startHost("ChatGPT", false);
  const second = await startHost("Claude");
  const third = await startHost("Antigravity");
  try {
    const inspect = "inspect_cloud_session";
    const open = "open_cloud_session";
    const repo = "acme/shop";
    const trigger = "visual";
    const ambiguous = await first.call(inspect, { repo, trigger });
    assert.equal(ambiguous.data.reason, "choose_project");
    assert.equal(ambiguous.data.projects.length, 2);
    assert.deepEqual(ambiguous.data.projects.map((p: { rootPath: string }) => p.rootPath), ["apps/store", "apps/admin"]);
    assert.equal(ambiguous.data.projects[0].repo, link.repoKey);
    assert.equal((await first.call(inspect, { repo, rootPath: "apps" })).data.reason, "no_match");
    const named = { projectName: "SHOP", appName: "Store", trigger };
    const collision = (await first.call(inspect, { projectName: "Store", trigger })).data;
    assert.equal(collision.reason, "choose_project");
    assert.deepEqual(collision.projects.map((p: { id: string }) => p.id), [projectId, "other", "third"]);
    assert.equal((await first.call(inspect, { ...named, appName: "Sto" })).data.reason, "no_match");
    assert.equal((await first.call(inspect, { ...named, repo: "elsewhere/shop" })).data.reason, "no_match");
    assert.equal((await first.call(inspect, { ...named, rootPath: "apps/admin" })).data.reason, "no_match");
    assert.equal((await first.call(inspect, { projectName: "Shop Front" })).data.projectId, projectId);
    assert.equal((await second.call(inspect, { ...named, appName: "admin" })).data.reason, "no_match");
    assert.equal((await second.call(inspect, { trigger: "project" })).data.shouldOpen, false);
    await second.call(inspect, { projectId: "other" }, true);
    const discovery = (await first.call(inspect, named)).data;
    const { taskId } = discovery;
    assert.ok(taskId);
    assert.equal(discovery.shouldOpen, true);
    assert.equal(discovery.projectId, projectId);
    assert.equal(writes + launches, 0);
    const launch = { projectId, trigger, intent, taskId };
    const opened = await first.call(open, launch);
    assert.equal((await first.call(open, launch)).data.sessionId, opened.data.sessionId);
    assert.equal(writes, 1);
    assert.equal(launches, 0);
    const { sessionId } = current();
    const retry = (await first.call(inspect, { repo, rootPath: link.rootPath, taskId, trigger })).data;
    assert.equal(retry.sessionId, sessionId);
    assert.equal(retry.recent, undefined);
    await owner("preference", { preference: "manual" });
    assert.equal((await second.call(inspect, { trigger, taskId })).data.shouldOpen, false);
    assert.equal((await second.call(open, launch)).data.skipped, true);
    await owner("preference", { preference: "always" });
    assert.equal((await second.call(inspect, { taskId, trigger: "project" })).data.shouldOpen, true);
    await owner("dismiss");
    assert.equal((await second.call(inspect, { trigger, taskId })).data.shouldOpen, false);
    assert.equal((await second.call(open, launch)).data.skipped, true);
    const explicit = { trigger: "explicit", resume: true };
    assert.equal((await second.call(inspect, explicit)).data.reason, "no_recent_match");
    assert.deepEqual((await second.call(open, { sessionId, trigger: "explicit" })).data,
      { skipped: true, reason: "dismissed" });
    await second.call(open, { ...launch, trigger: "explicit" });
    assert.equal(current().dismissed, false);
    await owner("plan");
    await owner("consent", { digest: current().plan!.digest });
    await owner("select", { selector: "#buy", paths: [file], scope: "instance" });
    const options: CloudOption[] = ["Lift", "Settle", "Slide"].map((title, i) => ({
      id: "ABC"[i], title, summary: title + " on press", controls: i === 1 ? [
        { id: "press", label: "Press", min: 0.8, max: 1, step: 0.01, value: 0.97, unit: "scale" },
      ] : [],
      edits: [{ path: file, find: inputCss, replace: [
        "transform: translateY(-2px)", "transform: scale({{press}})", "transform: translateX(1px); padding: 14px",
      ][i] }],
    }));
    const submit = { sessionId, revision: current().revision, options };
    await second.call("submit_cloud_options", { ...submit, action: "approve" }, true);
    await second.call("submit_cloud_options", submit);
    await owner("switch", { optionId: "B" });
    await owner("annotate", { mark: { kind: "pin", points: [[55, 27]] }, text: "Lighten this edge." });
    await appProof(second, opened.raw);
    await owner("note", { text: "Keep this press, but try the spacing from C." });
    await third.call(inspect, { trigger, resume: true }, true);
    await third.call(inspect, { ...explicit, sessionId }, true);
    await third.call(inspect, { captureName: "Calm", trigger }, true);
    const history = (await third.call(inspect, explicit)).data;
    assert.equal(history.shouldOpen, true);
    assert.equal(history.recentOnly, true);
    assert.deepEqual(history.recent, [{ sessionId, revision: current().revision, intent }]);
    const result = await third.call(open, history.resumeArgs);
    assert.equal(result.data.sessionId, sessionId);
    assert.equal(result.data.notes[0], "Keep this press, but try the spacing from C.");
    assert.equal(result.data.annotations[0].text, "Lighten this edge.");
    assert.equal(result.data.annotations[0].current, false);
    assert.equal(result.data.options[1].controls[0].value, 0.94);
    assert.equal(result.data.activeId, "B");
    assert.equal(result.data.sessionUrl, opened.data.sessionUrl);
    assert.equal(result.data.options[1].edits, undefined);
    const saved = (await third.call(inspect, { sessionId, optionIds: ["B", "C"] })).data;
    assert.equal(saved.options[0].edits, undefined);
    const idea = structuredClone(saved.options[1]) as CloudOption;
    idea.id = "D";
    idea.title = "Settle with room";
    idea.edits[0].replace += "; " + saved.options[2].edits[0].replace.split("; ")[1];
    await second.call("submit_cloud_options", { ...submit, options: [idea] }, true);
    assert.equal(current().options.length, 3);
    await third.call("submit_cloud_options", { sessionId, revision: saved.revision, options: [idea] });
    assert.equal(current().options[3].edits[0].replace, "transform: scale({{press}}); padding: 14px");
    assert.equal(current().options[3].controls[0].value, 0.94);
    assert.equal(current().activeId, "B");
    await owner("note", { text: "Try another." });
    await third.call("cancel_cloud_session", { sessionId, revision: current().revision });
    assert.equal(current().status, "cancelled");
    console.log("PASS · real SDK + Chromium · three simulated hosts · simulated persistence and runner · no live OAuth");
  } finally {
    await Promise.all([first.close(), second.close(), third.close()]);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
