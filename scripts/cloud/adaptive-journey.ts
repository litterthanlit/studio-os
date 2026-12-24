/** Real Vite build, editor, MCP client and Convex handlers. Only the identity,
 * repository and remote infrastructure are replaced with a reviewed fixture. */
import assert from "node:assert/strict";
import type { Browser } from "playwright";
import { api } from "../../convex/_generated/api";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { CloudError } from "../../lib/cloud/edits";
import { preparePlan } from "../../lib/cloud/runner/plan";
import type { CloudAction, CloudResponse, RenderInput } from "../../lib/cloud/types";
import { testStore } from "./test-store";
import { viewerHtml } from "./viewer/harness";
import { launchBrowser } from "./runner/browser";
import { adaptiveFixture, localAdaptive } from "./runner/adaptive-fixture";
import { screenHost } from "./hosts/screen";

// Independent cold still of this test's known canvas, without live instrumentation.
async function still(browser: Browser, { files }: RenderInput) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.route("**/*", async (r) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/")
        return r.fulfill({
          contentType: "text/html",
          body: files["index.html"]
            .toString()
            .replace("</head>", '<link rel="stylesheet" href="/src/style.css"></head>'),
        });
      if (path === "/src/field.js")
        return r.fulfill({
          contentType: "text/javascript",
          body: files["src/field.js"]
            .toString()
            .replace('import "./style.css";', "")
            .replace("import.meta.env.BASE_URL", '"/"'),
        });
      if (path === "/src/style.css")
        return r.fulfill({ contentType: "text/css", body: Buffer.from(files["src/style.css"]) });
      if (path.startsWith("/data/")) return r.fulfill({ body: Buffer.from(files["public" + path]) });
      await r.abort();
    });
    await page.goto("https://field.test/");
    await page.waitForFunction(
      () => document.querySelector("canvas")!.getContext("2d")!.getImageData(5, 5, 1, 1).data[3] === 255,
    );
    const image = "data:image/png;base64," + (await page.screenshot()).toString("base64");
    return { image, width: 1280, height: 800, scrollY: 0, scrollHeight: 800, targets: [] };
  } finally {
    await page.close();
  }
}

async function main() {
  const { files } = await adaptiveFixture();
  const sha = "a".repeat(40);
  const { auth, store, projectId } = await testStore(sha, "studio/field", "");
  const browser = await launchBrowser();
  let builds = 0;
  const stills: string[] = [];
  const services: CloudServices = {
    projectId,
    store: store(false),
    role: "owner",
    origin: "https://studio.test",
    source: async () => files,
    head: async () => sha,
    plan: preparePlan,
    runner: {
      async render(input) {
        stills.push(input.files["src/field.js"].toString());
        return still(browser, input);
      },
      async adaptive(input, paths, recipe) {
        assert.equal(!!recipe, builds++ > 0);
        return localAdaptive(input, paths, recipe);
      },
    },
  };
  const agent: CloudServices = { ...services, role: "agent", store: store(true) };
  const host = await screenHost(agent);
  try {
    const {
      data: { sessionId },
    } = await host.call("open_cloud_session", {
      trigger: "explicit",
      intent: "Explore the field",
      taskId: "live-field",
      route: "/",
    });
    const send = async (action: CloudAction, who = services) =>
      cloudSession(who, {
        projectId,
        sessionId,
        revision: (await services.store.read(sessionId)).record!.session.revision,
        ...action,
      }) as Promise<CloudResponse>;
    const plan = await send({ action: "plan" });
    await assert.rejects(send({ action: "discover_controls" }), CloudError);
    await send({ action: "consent", digest: plan.session.plan!.digest });
    const selected = await send({
      action: "select",
      selector: ":screen",
      scope: "screen",
      paths: ["src/field.js", "src/style.css"],
    });
    await assert.rejects(send({ action: "discover_controls" }, agent), (e: CloudError) => e.status === 403);
    assert.equal(builds, 0);
    // A failed probe must leave the original available, without an orphaned
    // job or an empty option, so the owner can try again from the same page.
    const unavailable = {
      ...services,
      runner: {
        ...services.runner,
        async adaptive(): Promise<never> {
          throw new CloudError("No visible change", 422);
        },
      },
    };
    await assert.rejects(send({ action: "discover_controls" }, unavailable), /No visible change/);
    const retry = await services.store.read(sessionId);
    assert(!retry.record!.job);
    assert.equal(retry.record!.session.options.length, 0);
    assert.equal(retry.record!.frameDigest, selected.capture);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(45000);
    const html = await viewerHtml(projectId, sessionId);
    const writes: string[] = [],
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (r) => {
      const url = new URL(r.request().url());
      if (url.origin !== services.origin) {
        errors.push(url.origin);
        return r.abort();
      }
      if (url.pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: html });
      if (url.pathname !== "/api/cloud") {
        errors.push(url.pathname);
        return r.abort();
      }
      const body = r.request().postDataJSON();
      try {
        if (!["status", "resume", "capture_image"].includes(body.action)) writes.push(body.action);
        const result = (await cloudSession(services, body)) as CloudResponse;
        if (body.action === "status" && body.revision === result.session.revision)
          return r.fulfill({ status: 204 });
        return r.fulfill({ json: result });
      } catch (e) {
        console.error("API", body.action, e);
        return r.fulfill({
          status: e instanceof CloudError ? e.status : 500,
          json: { error: (e as Error).message },
        });
      }
    });
    const screen = (value: string) => page.getByTestId(value);
    const stable = () => page.locator('[data-testid="cloud-editor"][aria-busy=false]').waitFor();
    const ready = () => page.locator('[data-testid="live-player"][data-state="ready"]').waitFor();
    const shot = async (name: string) => {
      if (process.env.STUDIO_CLOUD_EVIDENCE)
        await page.screenshot({ path: process.env.STUDIO_CLOUD_EVIDENCE + "/" + name + ".png" });
    };
    await page.goto(services.origin + "/cloud");
    await stable();
    await screen("cloud-discover").click();
    await screen("cloud-start-live").click();
    await ready();
    const opened = await send({ action: "resume" });
    assert.equal(opened.capture, selected.capture);
    assert(!("live" in opened));
    assert(!opened.session.options[0].adaptive);
    const control = opened.session.options[0].controls.find((c) => c.label === "Spread")!;
    const slider = screen("cloud-control-" + control.id);
    // Measure what the designer sees through both opaque frames. The test
    // must not depend on access to the private drawing's DOM or canvas.
    const pixels = () => screen("live-screen").screenshot({ animations: "disabled" });
    const original = await pixels();
    await shot("01-field");
    for (let i = 0; i < 5; i++) {
      await slider.press("Home");
      await slider.press("End");
    }
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    });
    const changed = await pixels();
    assert(!original.equals(changed));
    const hold = screen("live-original");
    await hold.focus();
    await page.keyboard.down("Space");
    await page.waitForFunction(
      () => document.querySelector('[data-testid="live-original"]')?.getAttribute("aria-pressed") === "true",
    );
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    });
    assert(original.equals(await pixels()), "Original must reproduce the starting pixels");
    await page.keyboard.up("Space");
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    });
    assert(changed.equals(await pixels()), "Releasing Original must restore the tuned pixels");
    assert.equal(await slider.inputValue(), "1");
    assert.deepEqual(writes, ["discover_controls"]);
    assert.equal(stills.length, 1);
    await shot("02-tuned");
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot("03-phone");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByLabel("Moment name").fill("Wider");
    await screen("live-capture").click();
    await screen("live-recall").waitFor();
    assert.equal(stills.length, 2);
    assert.notEqual(stills[1], stills[0]);
    const receipt = (await host.call("inspect_cloud_session", { sessionId })).data;
    assert.equal(receipt.captures[0].name, "Wider");
    assert.doesNotMatch(JSON.stringify(receipt), /base64|<html|"cells":|"spans":/);
    const saved = await send({ action: "resume" });
    assert.notEqual(saved.capture, selected.capture);
    await page.reload();
    await stable();
    await screen("cloud-play").click();
    if (await screen("cloud-start-live").isVisible()) await screen("cloud-start-live").click();
    await ready();
    assert.equal(await slider.inputValue(), "1");
    assert.equal(builds, 2);
    await shot("04-resume");
    await page.close();
    assert.deepEqual(errors, []);
    assert.equal(receipt.options[0].adaptive, true);
    const variation = {
      sessionId,
      revision: (await send({ action: "resume" })).session.revision,
      composition: {
        id: "quieter",
        baseId: receipt.activeId,
        title: "Quieter",
        summary: "Try a tighter spacing",
        variation: { captureId: receipt.captures[0].id, values: [{ id: control.id, value: -0.5 }] },
      },
    };
    await host.call(
      "compose_cloud_option",
      {
        ...variation,
        composition: {
          ...variation.composition,
          variation: { ...variation.composition.variation, captureId: "unknown" },
        },
      },
      true,
    );
    await host.call(
      "compose_cloud_option",
      {
        ...variation,
        composition: {
          ...variation.composition,
          variation: { ...variation.composition.variation, values: [{ id: control.id, value: 2 }] },
        },
      },
      true,
    );
    await host.call("compose_cloud_option", variation);
    const varied = await send({ action: "resume" });
    assert.equal(varied.session.activeId, receipt.activeId);
    assert.equal(varied.session.options[1].controls.find((c) => c.id === control.id)?.value, -0.5);
    assert.equal(varied.capture, saved.capture);
    assert.deepEqual(varied.captures, saved.captures);
    assert.equal(stills.length, 2);
    const draft = await send({ action: "keep" });
    const approve = { action: "approve", digest: draft.session.draft!.digest } as const;
    await assert.rejects(send(approve, agent), (e: CloudError) => e.status === 403);
    assert.equal((await auth.query(api.approvals.list, { projectId })).length, 0);
    const approved = await send(approve);
    assert.equal(approved.session.approval?.dryRun, true);
    assert.equal((await auth.query(api.approvals.list, { projectId })).length, 1);
    assert.equal(stills.at(-1), stills[1]);
    console.log(
      "PASS adaptive discovery, independent pixel change without writes, capture, MCP, resume, owner-only cold approval",
    );
  } finally {
    await host.close();
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
