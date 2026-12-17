/** Drive the shipped HTML in Chromium with a minimal MCP Apps parent. No external traffic. */
import assert from "node:assert/strict";
import { STUDIO_CANVAS_APP_HTML } from "../lib/mcp-apps/studio-canvas-app-html";
import { launchProofBrowser } from "./fixtures/browser-proof";

async function main() {
  const browser = await launchProofBrowser();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(String(error)));
    page.setDefaultTimeout(6000);
    await page.setViewport({ width: 390, height: 640 });
    await page.setRequestInterception(true);
    page.on("request", req => req.respond({ contentType: "text/html", body: "<!doctype html><body>" }));
    await page.goto("https://host.invalid/");
    // tsx adds a function-name helper to nested functions serialized by Puppeteer.
    await page.evaluate("window.__name = fn => fn");
    await page.evaluate((html) => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
      const keys: string[] = [];
      const home = "https://studio-os.io/home";
      const projects = [{ id: "p1", name: "Onboarding" }, { id: "p2", name: "Dashboard" }];
      const send = (payload: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", ...payload }, "*");
      const content = (projectId: string | null, canCreateProject: boolean) => ({
        content: [],
        structuredContent: {
          projectId, projectName: projects.find(p => p.id === projectId)?.name ?? "Studio OS",
          projects: projectId ? projects : [], canCreateProject, items: [],
          canvasUrl: projectId ? "https://studio-os.io/canvas?project=" + projectId : home,
        },
      });
      window.addEventListener("saved-without-canvas", () => {
        const saved = content("p1", false);
        send({ method: "ui/notifications/tool-result", params: {
          ...saved, structuredContent: { ...saved.structuredContent, reloadRequired: true },
        } });
      });
      window.addEventListener("message", event => {
        if (event.source !== frame.contentWindow) return;
        const { method, params, id } = event.data;
        if (method === "ui/initialize") {
          send({ id, result: {
            protocolVersion: params.protocolVersion, hostInfo: { name: "proof", version: "1" },
            hostCapabilities: { serverTools: {}, updateModelContext: {} }, hostContext: {},
          } });
        } else if (method === "ui/notifications/initialized") {
          send({ method: "ui/notifications/tool-result", params: content(null, true) });
        } else if (method === "tools/call") {
          if (params.name === "create_project") {
            keys.push(params.arguments.requestId);
            document.body.dataset.keys = JSON.stringify(keys);
            send({ id, result: keys.length === 1 ? { isError: true, content: [] } : content("p1", true) });
          } else if (params.name === "open_canvas") {
            send({ id, result: content(params.arguments.projectId, false) });
          } else {
            // A host without live embeds should still be able to use the gallery.
            send({ id, result: { isError: true, content: [] } });
          }
        } else if (id !== undefined) send({ id, result: {} });
      });
      frame.srcdoc = html;
      document.body.appendChild(frame);
    }, STUDIO_CANVAS_APP_HTML);
    const frame = await page.waitForFrame(f => f.url() === "about:srcdoc");
    const primary = ".sos-gallery .sos-btn-primary";
    await frame.waitForSelector(primary);
    assert.equal(await frame.$eval(".sos-gallery a", el => el.getAttribute("href")), "https://studio-os.io/home");
    await frame.click(primary);
    await frame.type("#sos-project-title", "Onboarding");
    await frame.click(primary);
    await frame.waitForSelector('[role="alert"]');
    await frame.click(primary);
    const browse = '[aria-label="Switch Studio OS project"]';
    await frame.waitForSelector(browse);
    const keys = JSON.parse(await page.evaluate(() => document.body.dataset.keys!));
    assert.equal(keys.length, 2);
    assert.ok(keys[0] && keys[0] === keys[1], "retry must reuse the original requestId");
    await frame.click(browse);
    const other = '.sos-project-card[data-project-id="p2"]';
    await frame.waitForSelector(other);
    assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await frame.click(other);
    await frame.waitForFunction(() => document.body.innerText.includes("Dashboard") && !document.querySelector("dialog[open]"));
    await frame.click(browse);
    await frame.waitForSelector(other);
    assert.equal(await frame.$(primary), null, "creation capability must not survive scope changes");
    // If the write succeeded but the follow-up read failed, retry only the read.
    await page.evaluate(() => { window.dispatchEvent(new Event("saved-without-canvas")); });
    await frame.waitForFunction(() => document.body.innerText.includes("Retry opening canvas"));
    assert.equal(await frame.$eval(".sos-gallery a", el => el.getAttribute("href")), "https://studio-os.io/canvas?project=p1");
    await frame.click(".sos-gallery button");
    await frame.waitForFunction(() => document.body.innerText.includes("Onboarding") && !document.querySelector(".sos-gallery"));
    assert.equal(await page.evaluate(() => document.body.dataset.keys), JSON.stringify(keys));
    assert.deepEqual(errors, []);
    console.log("Cloud gallery passed: host handshake, browser fallback, create retry, switch and permissions");
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
