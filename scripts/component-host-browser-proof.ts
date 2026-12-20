/** Offline test of the shipped resource, the official MCP Apps host SDK and a
 * cross-origin Studio frame. The host, ticket endpoint and inner editor are
 * test doubles. Real HTTP / Convex handlers run in proof-hosted-component.ts.
 */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";
import { resolveChromiumExecutable } from "./lib/component-proof-browser";
import { handleStudioOsMcpHttpRequest } from "../lib/agent/mcp-http-server";
import { STUDIO_CANVAS_APP_URI } from "../lib/mcp-apps/studio-canvas-app-html";

const origin = "https://studio.test";
const request = {
  projectId: "p1",
  baseSha: "b".repeat(40),
  modulePath: "src/Library.tsx",
  exportName: "Button",
};
const projectSlug = "my-library";
const tool = (data: object) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  structuredContent: data,
});
function ready(decisionId: string) {
  const resumeUrl = origin + "/projects/p1?decision=" + decisionId;
  return tool({
    ok: true,
    resumeUrl,
    canvasUrl: resumeUrl,
    projectId: request.projectId,
    decisionId,
    decision: { ...request, decisionId, revision: 1 },
  });
}

// The SDK negotiates capabilities and forwards JSON-RPC messages over postMessage.
const host = `
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
const iframe = document.querySelector("iframe");
const capabilities = { openLinks: {}, updateModelContext: {} };
if (!location.search) capabilities.serverTools = {};
const bridge = new AppBridge(null, { name: "test", version: "1" }, capabilities);
bridge.oncalltool = window.hostCall;
bridge.onupdatemodelcontext = async ({content}) => { await window.notifyModel(content[0].text); return {}; };
bridge.onopenlink = async ({url}) => { await window.noteLink(url); return {}; };
bridge.oninitialized = () => {
  window.deliver = async ({args,result}) => {
    await bridge.sendToolInput({arguments:args});
    await bridge.sendToolResult(result);
  };
};
const child = iframe.contentWindow;
bridge.connect(new PostMessageTransport(child, child)).then(() => iframe.src = "https://widget.test/app");
`;

// The inner frame may only receive the ticket after identifying its target.
const editor = `<!doctype html><script>
const decisionId = new URL(location.href).searchParams.get("decision");
const projectId = "my-library";
function send(data) { parent.postMessage(data, "https://widget.test"); }
onmessage = ({ data }) => {
  if (data.type !== "studio-os:embed-init") return;
  if (data.ticket !== "test-ticket-" + decisionId) throw Error("wrong ticket");
  send({type: "studio-os:canvas-ready", projectId, decisionId});
};
send({type: "studio-os:embed-ready", projectId, decisionId});
</script><button>Save</button><script>
document.querySelector("button").onclick = () => {
  for (const id of ["another", decisionId, decisionId])
    send({type:"studio-os:component-saved", projectId:"p1", decisionId:id, revision:2});
};
</script>`;

async function main() {
  process.env.SITE_URL = origin;
  const response = await handleStudioOsMcpHttpRequest(
    new Request(origin + "/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: STUDIO_CANVAS_APP_URI },
      }),
    }),
  );
  const [resource] = (await response.json()).result.contents;
  assert.deepEqual(resource._meta.ui.csp.frameDomains, [origin]);
  assert.ok(
    resource.text.includes('name="studio-os-origin" content="' + origin + '"'),
  );
  const script = await build({
    stdin: { contents: host, resolveDir: process.cwd() },
    bundle: true,
    format: "iife",
    write: false,
    platform: "browser",
  });
  const calls: string[] = [];
  const contexts: string[] = [];
  const links: string[] = [];
  const failures: string[] = [];
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", (e) => failures.push(e.message));
    await page.exposeFunction("notifyModel", (text: string) =>
      contexts.push(text),
    );
    await page.exposeFunction("noteLink", (url: string) => links.push(url));
    await page.exposeFunction(
      "hostCall",
      ({
        name,
        arguments: args,
      }: {
        name: string;
        arguments: Record<string, string>;
      }) => {
        calls.push(name);
        if (name === "open_component") {
          assert.deepEqual(args, request);
          return ready("d1");
        }
        assert.equal(name, "app_create_embed_ticket");
        const { projectId, decisionId } = args;
        assert.deepEqual(args, { projectId: "p1", decisionId });
        const embedUrl =
          origin +
          "/embed/canvas?project=my-library&host=mcp-app&decision=" +
          decisionId;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                projectId,
                projectSlug,
                decisionId,
                embedUrl,
              }),
            },
          ],
          _meta: { ticket: "test-ticket-" + decisionId },
        };
      },
    );
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const contentType = "text/html";
      if (url.origin === "https://agent.test")
        return route.fulfill({
          contentType,
          body: '<iframe width="850" height="570"></iframe>',
        });
      if (url.origin === "https://widget.test")
        return route.fulfill({ contentType, body: resource.text });
      if (
        url.origin === origin &&
        url.pathname === "/embed/canvas" &&
        !url.searchParams.has("ticket")
      )
        return route.fulfill({ contentType, body: editor });
      return route.abort();
    });
    const mount = async (suffix = "") => {
      await page.goto("https://agent.test/" + suffix);
      await page.addScriptTag({ content: script.outputFiles[0].text });
      await page.waitForFunction(() => "deliver" in window);
    };
    const deliver = (args: object, result: object) =>
      page.evaluate(
        (message) =>
          (
            window as Window &
              typeof globalThis & {
                deliver: (msg: object) => Promise<void>;
              }
          ).deliver(message),
        { args, result },
      );
    const widget = page.frameLocator("iframe");
    const frame = widget.locator('iframe[data-ready="true"]');
    const link = widget.getByRole("link", { name: "Open in Studio OS" });
    await mount();
    await deliver(request, {
      ...tool({
        code: "COMPONENT_PREPARING",
        ok: false,
        projectId: "p1",
        phase: "building",
        retryAfterMs: 4000,
      }),
      _meta: { componentRequest: request },
    });
    await widget
      .getByText("Building the isolated preview", { exact: false })
      .waitFor();
    assert.equal(await widget.locator("iframe").count(), 0);
    await frame.waitFor();
    assert.deepEqual(calls, ["open_component", "app_create_embed_ticket"]);
    await frame.contentFrame().getByRole("button", { name: "Save" }).click();
    await link.click();
    await deliver({ projectId: "p1", decisionId: "d2" }, ready("d2"));
    await widget
      .locator('iframe[data-ready="true"][src*="decision=d2"]')
      .waitFor();
    assert.equal(
      await link.getAttribute("href"),
      origin + "/projects/p1?decision=d2",
    );
    assert.deepEqual(links, [origin + "/projects/p1?decision=d1"]);
    assert.equal(contexts.length, 3);
    assert.match(contexts[0], /d1.*revision=1/);
    assert.match(contexts[1], /d1.*revision=2/);
    assert.match(contexts[2], /d2.*revision=1/);
    assert.ok(!JSON.stringify(contexts).includes("ticket"));
    await mount("?tools-disabled");
    await deliver({ projectId: "p1", decisionId: "d2" }, ready("d2"));
    await widget.getByText("Inline editing is unavailable").waitFor();
    assert.equal(await widget.locator("iframe").count(), 0);
    assert.equal(
      await link.getAttribute("href"),
      origin + "/projects/p1?decision=d2",
    );
    assert.deepEqual(calls, [
      "open_component",
      "app_create_embed_ticket",
      "app_create_embed_ticket",
    ]);
    assert.deepEqual(failures, []);
    console.log(
      "PASS Chromium MCP Apps SDK, progress, handshake, saved context, same-project switch, browser fallback",
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
