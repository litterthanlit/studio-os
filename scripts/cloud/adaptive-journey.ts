/** Real Vite build, editor, MCP client and Convex handlers. Only the identity,
 * repository and remote infrastructure are replaced with a reviewed fixture. */
import assert from "node:assert/strict";
import type { Browser } from "playwright";
import { api } from "../../convex/_generated/api";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { CloudError } from "../../lib/cloud/edits";
import { suggestDrawing } from "../../lib/cloud/adaptive/suggest";
import type { PlayResponse } from "../../lib/cloud/live";
import { preparePlan } from "../../lib/cloud/runner/preview";
import type { CloudAction, CloudResponse, RenderInput } from "../../lib/cloud/types";
import { testStore } from "./test-store";
import { viewerHtml } from "./viewer/harness";
import { launchBrowser } from "./runner/browser";
import { adaptiveFixture, localAdaptive } from "./runner/adaptive-fixture";
import { proveAdaptiveRuntime } from "./adaptive-runtime-proof";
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
    assert.equal(plan.session.suggestedDrawing, "src/field.js");
    assert.equal((await send({ action: "resume" }, agent)).session.suggestedDrawing, undefined);
    assert.deepEqual(plan.session.paths, []);
    assert.equal(stills.length, 0);
    await assert.rejects(send({ action: "discover_controls" }), CloudError);
    const rendered = await send({ action: "consent", digest: plan.session.plan!.digest });
    assert.equal(rendered.session.suggestedDrawing, "src/field.js");
    assert.deepEqual(rendered.session.paths, []);
    // Nested Vite roots, import indirection and an unrelated drawing module.
    const demo = {
      "art/index.html": Buffer.from('<script type="module" src="/src/boot.js"></script>'),
      "art/src/boot.js": Buffer.from('import "./scene"; import "../../escape.js";'),
      "art/src/scene.ts": Buffer.from('export * from "./dots";'),
      "art/src/dots.ts": Buffer.from('const radius = 3; context.arc(0,0,radius);'),
      "art/src/unused.js": Buffer.from('const density = 8; new ShaderMaterial({});'),
      "escape.js": Buffer.from('new ShaderMaterial({});'),
    };
    const screenHint = { ...rendered.session, rootPath: "art", availablePaths: Object.keys(demo) };
    assert.equal(suggestDrawing(demo, screenHint), "art/src/dots.ts");
    assert.equal(suggestDrawing(demo, { ...screenHint, route: "/other" }), undefined);
    assert.equal(suggestDrawing({ ...demo, "art/src/scene.ts": Buffer.from('import "./dots"; context.arc(0,0,radius)') }, screenHint), undefined);
    assert.equal(suggestDrawing({ ...demo, "art/src/scene.ts": Buffer.from('import "./private"') }, screenHint), undefined);
    const styled = {
      ...demo, "art/src/scene.ts": Buffer.from('import "./theme.css"'),
      "art/src/theme.css": Buffer.from(".hero { padding: 2rem }"),
      "art/src/base.css": Buffer.from("body { font-size: 15px }"),
    };
    const home = { ...screenHint, availablePaths: Object.keys(styled) };
    assert.equal(suggestDrawing(styled, home), "art/src/theme.css");
    assert.equal(suggestDrawing(styled, { ...home, route: "/other" }), undefined);
    const scene = (code: string) => ({ ...styled, "art/src/scene.ts": Buffer.from('import "./theme.css"; ' + code) });
    assert.equal(suggestDrawing(scene('import "./base.css"'), home), undefined);
    assert.equal(suggestDrawing(scene('import "./dots"'), home), "art/src/dots.ts");
    assert.equal(suggestDrawing(scene('import "./dots"; context.arc(0,0,radius)'), home), undefined);

    assert.equal((await send({ action: "resume" }, agent)).session.suggestedDrawing, undefined);
    // Inspect the recommended file before approving. Opening the dialog or
    // switching to manual selection must not share any source with the agent.
    const review = await browser.newPage();
    const loaded = await viewerHtml(projectId, sessionId);
    const reviewActions: string[] = [];
    await review.route("**/*", r => {
      if (new URL(r.request().url()).pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: loaded });
      if (new URL(r.request().url()).pathname !== "/api/cloud") return r.abort();
      reviewActions.push(r.request().postDataJSON().action);
      return r.fulfill({ json: rendered });
    });
    await review.goto(services.origin + "/cloud");
    await review.getByTestId("cloud-play-suggested").click({ timeout: 5000 });
    assert.match(await review.getByRole("dialog").innerText(), /src\/field.js/);
    await review.getByRole("button", { name: "Choose another file" }).click();
    assert.equal(await review.getByTestId("cloud-path").inputValue(), "src/field.js");
    assert(reviewActions.every(a => ["resume", "status"].includes(a)));
    await review.close();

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
    const mappedPlays: string[] = [];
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
        const result = (await cloudSession(services, body)) as PlayResponse;
        if (result.live?.kind === "adaptive" && result.live.hitMap)
          mappedPlays.push(JSON.stringify(result.live.hitMap));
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
    assert.equal(mappedPlays.length, 1);
    assert.doesNotMatch(JSON.stringify(opened), /"hitMap":/);
    const control = opened.session.options[0].controls.find((c) => c.label === "Spread")!;
    const slider = screen("cloud-control-" + control.id);
    await proveAdaptiveRuntime(page);
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 1280, height: 800 });
    const stage = (await screen("live-screen").boundingBox())!;
    assert(stage.width * stage.height >= 1280 * 800 * .7, "Reserve most of the view for the live drawing");
    assert.equal(await screen("live-player").getAttribute("data-editor-theme"), "dark");
    assert.equal(opened.session.theme, "light", "The room adapts without changing the app theme");
    assert.match((await slider.getAttribute("aria-valuetext"))!, /times the original/);
    await shot("00-stage");
    await page.setViewportSize(desktop);
    // The left disc's edge is local to Radius. A first drag should take it
    // directly, without a trip through the axes menu or a preliminary click.
    const pad = screen("live-surface-drag");
    const spot = (await pad.boundingBox())!;
    const px = spot.x + spot.width * 350 / 1280, py = spot.y + spot.height * 380 / 800;
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.mouse.move(px + 95, py, { steps: 5 });
    await page.mouse.up();
    const radius = opened.session.options[0].controls.find(c => c.label === "Radius")!;
    const knob = screen("cloud-control-" + radius.id);
    assert(Number(await knob.inputValue()) > 0);
    assert.match(await screen("play-target").innerText(), /Radius/);
    const tag = (await screen("play-target").boundingBox())!;
    assert(Math.abs(tag.y + tag.height / 2 - py) > spot.height / 3, "Keep the tag away from the focused detail");
    await shot("00-focused");
    await page.getByRole("button", { name: "Undo adjustment" }).click();
    for (const cancel of ["escape", "visibility"]) {
      await page.mouse.move(px, py);
      await page.mouse.down();
      await page.mouse.move(px + 95, py, { steps: 5 });
      assert(await screen("play-target").isHidden());
      if (cancel === "escape") await page.keyboard.press("Escape");
      else await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.mouse.up();
      assert.match(await screen("play-target").innerText(), /Radius/);
      assert.equal(await knob.inputValue(), "0");
      assert(await page.getByRole("button", { name: "Undo adjustment" }).isDisabled());
    }
    await page.getByRole("button", { name: "Clear point" }).click();
    await pad.press("ArrowLeft");
    await pad.press("Enter");
    await screen("play-target").waitFor();
    await page.keyboard.press("Escape");
    await page.mouse.move(0, 0);
    assert.deepEqual(writes, ["discover_controls"]);
    // Measure what the designer sees through both opaque frames. The test
    // must not depend on access to the private drawing's DOM or canvas.
    const pixels = async () => {
      // Fractional edges include a row of the changing toolbar's shadow.
      // Compare only pixels wholly inside the preview.
      const rect = (await screen("live-screen").boundingBox())!;
      const x = Math.ceil(rect.x), y = Math.ceil(rect.y);
      return page.screenshot({ animations: "disabled", clip: { x, y,
        width: Math.floor(rect.x + rect.width) - x, height: Math.floor(rect.y + rect.height) - y } });
    };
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
    const mode = (name: string) => page.getByRole("button", { name, exact: true });
    const pause = async () => page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    });
    const drag = async () => {
      const area = (await screen("live-navigation").boundingBox())!;
      await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      await page.mouse.down();
      await page.mouse.move(area.x + area.width * .6, area.y + area.height * .55, { steps: 4 });
      await page.mouse.up();
      await pause();
    };
    await mode("Pan").click();
    await drag();
    const shifted = await pixels();
    assert(!changed.equals(shifted), "pan must move the live stage");
    await page.mouse.wheel(0, -180);
    await pause();
    assert(!shifted.equals(await pixels()), "wheel zoom must change the view");
    await mode("Fit").click();
    await pause();
    assert(changed.equals(await pixels()), "Fit restores the tuned view");
    await mode("Orbit").click();
    await drag();
    const rotated = await pixels();
    assert(!changed.equals(rotated), "canvas must receive the orbit gesture");
    await page.mouse.wheel(0, -90);
    await pause();
    assert(!rotated.equals(await pixels()), "camera receives wheel input");
    const noClipping = () => page.locator(".ce-modes button, .ce-navigation button")
      .evaluateAll(buttons => buttons.every(b => b.scrollWidth <= b.clientWidth + 1));
    assert(await noClipping(), "mode labels must fit");
    await shot("02-orbit");
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await noClipping(), "mode labels must fit on a phone");
    await shot("02-orbit-phone");
    for (const viewport of [{ width: 900, height: 720 }, { width: 1000, height: 560 }]) {
      await page.setViewportSize(viewport);
      assert(await mode("Reset to opening values").isVisible());
      for (const label of ["Zoom in", "Zoom out"]) assert(await mode(label).locator("svg").isVisible());
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(await slider.inputValue(), "1");
    assert.deepEqual(writes, ["discover_controls"]);
    await mode("Restart view").click();
    await ready();
    await pause();
    assert(changed.equals(await pixels()), "restart keeps current sliders");
    await mode("Tune").click();
    assert.deepEqual(writes, ["discover_controls"]);

    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot("03-phone");
    await page.setViewportSize({ width: 1440, height: 900 });
    const transform = () => screen("live-screen").locator(".ce-instrument").evaluate(el => el.style.transform);
    const fit = await transform();
    await mode("Pan").click();
    await drag();
    await mode("Zoom in").click();
    await pause();
    const framing = await transform();
    assert.notEqual(framing, fit);
    await mode("Tune").click();
    await page.mouse.click(spot.x + spot.width * .5, spot.y + spot.height * .5);
    await screen("play-target").waitFor();
    await mode("Pan").click();
    await page.getByLabel("Moment name").fill("Wider");
    await screen("live-capture").click();
    await screen("live-recall").waitFor();
    await mode("Fit").click();
    assert.equal(await transform(), fit);
    await screen("live-recall").click();
    assert.equal(await transform(), framing);
    await screen("live-my-edits").click();
    assert.equal(await transform(), fit);
    assert.deepEqual(writes, ["discover_controls", "capture"]);
    assert.equal(stills.length, 2);
    assert.notEqual(stills[1], stills[0]);
    const receipt = (await host.call("inspect_cloud_session", { sessionId })).data;
    assert.equal(receipt.captures[0].name, "Wider");
    assert.doesNotMatch(JSON.stringify(receipt), /base64|<html|"cells":|"spans":|"hitMap":/);
    const saved = await send({ action: "resume" });
    assert.notEqual(saved.capture, selected.capture);
    assert(saved.session.playView && saved.session.playView.x > 0 && saved.session.playView.scale > 1);
    assert.deepEqual(saved.captures?.[0].view, saved.session.playView);
    assert.deepEqual(saved.captures?.[0].focus, saved.session.playFocus);
    const savedPoint = saved.session.playFocus!.point!;
    assert(Math.abs(savedPoint[0] - 512) < 3 && Math.abs(savedPoint[1] - 360) < 3,
      "Save the original artboard coordinates under pan and zoom");
    assert.doesNotMatch(JSON.stringify(receipt), /playFocus|"focus":/);
    await page.reload();
    await stable();
    await screen("cloud-play").click();
    if (await screen("cloud-start-live").isVisible()) await screen("cloud-start-live").click();
    await ready();
    assert.equal(await slider.inputValue(), "1");
    assert.equal(await transform(), framing);
    assert.equal(builds, 2);
    assert.equal(mappedPlays.length, 2);
    assert.equal(mappedPlays[1], mappedPlays[0]);
    await screen("play-target").waitFor();
    await shot("04-resume");
    await mode("Add note for agent").click();
    await page.getByLabel("Request for your agent").fill("Let this area breathe");
    assert.deepEqual(writes, ["discover_controls", "capture", "play"]);
    await mode("Save & share").click();
    await page.getByText(/Note saved/).waitFor();
    const copy = mode("Copy for chat");
    const writesBeforeCopy = writes.slice();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { async writeText() { throw Error("denied"); } },
    }));
    await copy.click();
    const manual = page.getByLabel("Prompt for your agent");
    const prompt = await manual.inputValue();
    assert.match(prompt, /current pin #1/);
    assert(!prompt.includes(sessionId) && !prompt.includes("Let this area breathe"));
    await mode("Close prompt").click();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      value: { async writeText(text: string) { document.body.dataset.copied = text; } },
    }));
    await copy.click();
    await mode("Paste in chat").waitFor();
    assert.equal(await page.evaluate(() => document.body.dataset.copied), prompt);
    assert.deepEqual(writes, writesBeforeCopy);
    const marked = (await host.call("inspect_cloud_session", { sessionId })).data;
    assert.deepEqual(marked.annotations[0].points, [savedPoint]);
    assert.equal(marked.annotations[0].text, "Let this area breathe");
    assert.equal(stills.length, 2, "Unchanged edits reuse their checked frame");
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
        variation: {
          captureId: receipt.captures[0].id,
          values: [{ id: control.id, value: -0.5 }],
          guides: [{ id: control.id, label: "Field spacing", min: -0.6, max: 0.8 }],
        },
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
    const guide = variation.composition.variation.guides[0];
    for (const guides of [
      [guide, guide], [{ ...guide, id: "missing" }], [{ ...guide, min: -0.2 }],
      [{ ...guide, max: 1.1 }], [{ ...guide, max: 0.7777 }], [{ ...guide, label: "Bad\nname" }],
    ]) await host.call("compose_cloud_option", {
      ...variation,
      composition: { ...variation.composition, variation: { ...variation.composition.variation, guides } },
    }, true);
    await host.call("compose_cloud_option", variation);
    const varied = await send({ action: "resume" });
    assert.equal(varied.session.activeId, receipt.activeId);
    assert.deepEqual(varied.session.options[0], saved.session.options[0]);
    const guided = varied.session.options[1].controls.find((c) => c.id === control.id)!;
    assert.deepEqual([guided.label, guided.min, guided.max], ["Field spacing", -0.6, 0.8]);
    assert.equal(varied.session.options[1].controls.find((c) => c.id === control.id)?.value, -0.5);
    assert.equal(varied.capture, saved.capture);
    assert.deepEqual(varied.captures, saved.captures);
    assert.equal(stills.length, 2);
    // Keep working while another host proposes an idea. Capture during a
    // drag must save the sample under the hand, not the later release.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator('[data-testid="live-player"][data-revision="' + varied.session.revision + '"]').waitFor();
    await page.getByText("1 new idea · Back to compare").waitFor();
    const audition = screen("live-variation");
    await audition.focus();
    const beforeHold = await pixels();
    const count = writes.length;
    await page.keyboard.down("Space");
    await page.keyboard.press("c");
    assert(await screen("live-capture").isDisabled());
    await page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    });
    assert(!beforeHold.equals(await pixels()), "Hold should preview the agent's variation");
    await page.keyboard.up("Space");
    await page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    });
    assert(beforeHold.equals(await pixels()), "Release should restore the designer's settings");
    assert.equal(writes.length, count);
    await page.getByLabel("Moment name").fill("In between");
    const position = (await pad.boundingBox())!;
    const settings = () => page.locator(".ce-knobs input[type=range]")
      .evaluateAll(sliders => sliders.map(el => (el as HTMLInputElement).valueAsNumber));
    const start = await settings();
    const cx = position.x + position.width * .75, cy = position.y + position.height * .65;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 90, cy + 40, { steps: 4 });
    const mid = await settings();
    assert.notDeepEqual(mid, start);
    await page.keyboard.press("c");
    await page.mouse.move(cx - 180, cy + 70, { steps: 3 });
    await page.mouse.up();
    await page.getByText(/Saved In between in Studio/).waitFor();
    const end = await settings();
    assert.notDeepEqual(mid, end);
    const captured = (await send({ action: "resume" })).captures?.find(c => c.name === "In between");
    assert.deepEqual(captured?.values.map(c => c.value), mid);
    assert.deepEqual(errors, []);
    await page.close();
    const restored = await send({ action: "undo" });
    assert.equal(restored.capture, varied.capture);
    const draft = await send({ action: "keep" });
    const context = await send({ action: "review_context" });
    assert.equal(context.session.revision, draft.session.revision);
    assert.ok(context.reviewContext?.some(c => c.ids.length && c.line > 0 && c.left.includes("\n")));
    assert.equal((await send({ action: "resume" })).reviewContext, undefined);
    await assert.rejects(send({ action: "review_context" }, agent), (e: CloudError) => e.status === 403);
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
