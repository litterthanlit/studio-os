/** Browser interactions with a real Vite capture and simulated session replies.
 * No accounts, model, infrastructure or repository writes. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { launchBrowser } from "../runner/browser";
import type { CloudRequest, CloudSession } from "../../../lib/cloud/types";
import { loadFixture, fixtureRunner, sampleOptions } from "../runner";
import { FakeConvex, installConvexAuthStub, seedOwner } from "../../lib/fake-convex";
import { mergeStudioProjects, type RemoteStudioProject } from "../../../lib/studio-projects";
import { viewerHtml } from "./harness";
import { sliderRecovery } from "./slider-recovery";

async function projectCards() {
  installConvexAuthStub();
  const projects = await import("../../../convex/projects");
  const db = new FakeConvex();
  const { userId, projectId } = seedOwner(db, "owner");
  db.as(userId);
  async function eligible() {
    const remote = await db.run<RemoteStudioProject[]>(projects.listMine, {});
    return !!mergeStudioProjects([], remote, true)[0]?.cloudEligible;
  }
  assert.equal(await eligible(), false);
  const repo = {
    source: "github", fullName: "owner/shop", lastSyncedRef: "a".repeat(40),
    installationId: 7, githubRepoId: 8, defaultBranch: "main",
  };
  await db.ctx().db.patch(projectId, { linkedRepo: repo });
  assert.equal(await eligible(), false);
  const install = db.insertRaw("githubInstallations", { userId, installationId: 7, accountLogin: "Owner", accountType: "User" });
  assert.equal(await eligible(), false);
  await db.ctx().db.patch(install, { ownAccount: true });
  assert.equal(await eligible(), true);
  await db.ctx().db.patch(install, { suspendedAt: 123 });
  assert.equal(await eligible(), false);
  await db.ctx().db.patch(install, { suspendedAt: undefined, accountType: "Organization" });
  assert.equal(await eligible(), false);
  await db.ctx().db.patch(install, { accountType: "User" });
  for (const change of [{ fullName: "another/shop" }, { source: "folder-upload" }, { githubRepoId: undefined }, { lastSyncedRef: "main" }]) {
    await db.ctx().db.patch(projectId, { linkedRepo: { ...repo, ...change } });
    assert.equal(await eligible(), false);
  }
  await db.ctx().db.patch(projectId, { linkedRepo: repo });
  assert.equal(await eligible(), true);
  db.insertRaw("embedSessionScopes", { userId, projectId, sessionId: "embed", expiresAt: Date.now() + 60000 });
  db.as(userId, "embed");
  assert.equal(await eligible(), false);
}

async function proof() {
  await projectCards();
  const html = await viewerHtml("tea", "checkout");
  const frame = await fixtureRunner.render({ ...await loadFixture("vite"), pressSelector: "#place-order" });
  const sample = await (await import("sharp")).default(Buffer.from(frame.image.split(",")[1], "base64"))
    .resize(320).jpeg().toBuffer();
  frame.motion = [0, 125, 250].map(ms => ({ ms, image: "data:image/jpeg;base64," + sample.toString("base64") }));
  const button = frame.targets.find(t => t.selector === "#place-order")!;
  assert.ok(button && button.path);
  const session: CloudSession = {
    projectId: "tea", sessionId: "checkout", taskId: "task", revision: 1,
    repoKey: "studio/Flora", baseSha: "01234567", rootPath: "", installationId: 1,
    intent: "Give checkout a lighter feel", preference: "visual", dismissed: false,
    route: "/", theme: "light", reducedMotion: false, selection: button,
    scope: "instance", paths: [button.path], options: sampleOptions("vite"),
    activeId: "B", consented: true, canUndo: false, canRedo: false,
    notes: [], availablePaths: [button.path], publicationEnabled: false, status: "ready",
  };
  const writes: CloudRequest[] = [];
  const output = process.env.STUDIO_VIEWER_OUT;
  if (output) await mkdir(output, { recursive: true });
  const browser = await launchBrowser();
  try {
    await sliderRecovery(browser, html, structuredClone(session), frame);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", e => { console.error(e); errors.push(e.message); });
    const option = session.options[1];
    const control = option.controls[0];
    option.controls.push(
      { id: "tone", label: "Tone", min: 0, max: 360, value: 15, step: 5, unit: "deg" },
      { id: "size", label: "Size", min: 10, max: 100, value: 40, step: 2, unit: "px" },
      { id: "phase", label: "Hue", min: 0, max: 100, value: 50, step: 1, unit: "number" },
    );
    option.edits.push(
      { path: "style.css", find: "body {}", replace: "body { filter: hue-rotate({{tone}}deg); }" },
      { path: "style.css", find: "#place-order {}", replace: "#place-order { height: {{size}}px; }" },
      { path: "shader.ts", find: "1", replace: "{{phase}}" },
    );
    let stale = false, revoked = false, polls = 0;
    await page.route("**/*", async r => {
      const url = new URL(r.request().url());
      if (url.origin !== "http://localhost") return r.abort();
      if (url.pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: html });
      if (url.pathname !== "/api/cloud") return r.abort();
      const request: CloudRequest = r.request().postDataJSON();
      if (revoked) return r.fulfill({ status: 403, json: { error: "Access revoked." } });
      if (request.action === "status" && request.revision === session.revision) {
        polls++;
        return r.fulfill({ status: 204 });
      }
      if (request.action === "review_context") {
        assert.equal(request.revision, session.revision);
        return r.fulfill({ json: { session, reviewContext: option.edits.map((_, i) => ({
          line: 42 + i, ids: [option.controls[i].id], left: ".button {\n", right: "\n}",
        })) } });
      }
      if (!["resume", "status"].includes(request.action)) {
        writes.push(request);
        if (stale) {
          stale = false;
          session.revision++;
          control.value = 0.96;
          return r.fulfill({ status: 409, json: { error: "Changed in another tab" } });
        }
        session.revision++;
        if (request.action === "tune") {
          control.value = request.value;
          session.canUndo = true;
        }
        if (request.action === "keep") {
          session.status = "kept";
          session.draft = { digest: "review", edits: option.edits, optionId: "B" };
        }
        if (request.action === "view" && request.theme) session.theme = request.theme;
      }
      frame.pressedScale = control.value;
      return r.fulfill({ json: { session, frame, sessionUrl: "http://localhost/cloud" } });
    });
    const target = page.getByTestId("cloud-target");
    const slider = page.getByTestId("cloud-control-depth");
    const latest = (revision: number) => page.locator(`[data-revision="${revision}"][aria-busy=false]`).waitFor();
    await page.goto("http://localhost/cloud");
    await latest(1);
    const instant = page.getByTestId("cloud-instant");
    const adjust = async (id: string) => {
      await page.getByTestId("cloud-control-" + id).focus();
      await page.keyboard.down("ArrowRight");
      await instant.waitFor();
      assert.ok(await page.getByTestId("cloud-annotate").isDisabled());
    };
    const cancel = async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.up("ArrowRight");
      await instant.waitFor({ state: "hidden" });
      assert.ok(await page.getByTestId("cloud-annotate").isEnabled());
      assert.equal(writes.length, 0);
    };
    const filter = () => page.getByAltText("App preview").evaluate(el => getComputedStyle(el).filter);
    await adjust("tone");
    assert.equal(await filter(), "hue-rotate(5deg)");
    assert.match(await instant.innerText(), /Preview/);
    await cancel();
    assert.equal(await filter(), "none");
    await adjust("size");
    const guide = await page.locator(".ce-bounds").boundingBox();
    assert.ok(guide && Math.abs(guide.height - (await target.boundingBox())!.height * 1.05) < 1);
    await cancel();
    await adjust("phase");
    assert.match(await instant.innerText(), /Adjusting/);
    assert.equal(await filter(), "none", "an arbitrary shader control has no CSS mapping");
    await cancel();
    await page.getByRole("button", { name: "Preview motion" }).click();
    await page.getByRole("button", { name: "Pause sample" }).click();
    const scrub = page.getByRole("slider", { name: "Sample frame" });
    await scrub.press("End");
    assert.equal(await scrub.inputValue(), "2");
    await page.keyboard.press("Escape");
    assert.equal(writes.length, 0);
    assert.equal(await page.getByRole("dialog", { name: "Motion preview" }).count(), 0);
    const box = (await target.boundingBox())!;
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(620);
    const depth = async () => {
      const ratio = await page.getByTestId("cloud-press").evaluate(el => ({
        measured: el.getAttribute("data-pressed-frame") === "true",
        scale: new DOMMatrix(getComputedStyle(el).transform).a,
      }));
      assert.equal(ratio.measured, !!frame.pressImage);
      return Number((ratio.scale * (ratio.measured ? frame.pressedScale! : 1)).toFixed(4));
    };
    assert.equal(await depth(), 0.97);
    await page.mouse.up();
    assert.equal(writes.length, 0, "holding an inert target never sends input");
    await page.mouse.down();
    const start = performance.now();
    await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2, { steps: 4 });
    assert.equal(await depth(), 0.94);
    const simulatedDragMs = Math.round(performance.now() - start);
    assert.equal(writes.length, 0, "dragging should stay local");
    await page.mouse.up();
    await latest(2);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].action, "tune");
    assert.equal(control.value, 0.94);
    if (output) await page.screenshot({ path: output + "/viewer.png" });
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(writes.length, 1, "escape cancels shaping");
    await slider.press("ArrowRight");
    await latest(3);
    assert.equal(control.value, 0.95);
    stale = true;
    await slider.press("ArrowLeft");
    await page.getByRole("alert").waitFor();
    assert.equal(await instant.count(), 0, "discard optimistic feedback on conflict");
    assert.equal(await slider.inputValue(), "0.96", "preserve newer edit after conflict");
    assert.equal(writes.length, 3, "never retry stale writes");
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await latest(5);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const [width, height] of [[1280,800],[820,650],[390,844],[320,568]]) {
      await page.setViewportSize({ width, height });
      const stage = (await target.boundingBox())!;
      const range = (await slider.boundingBox())!;
      assert.ok(stage.width > 0 && stage.height > 0 && range.width > 0);
      assert.ok(stage.x + stage.width <= range.x || stage.y + stage.height <= range.y, "target stays visible");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no page overflow at " + width);
      if (output && width === 390) await page.screenshot({ path: output + "/viewer-mobile.png" });
    }
    await page.waitForTimeout(3600);
    assert.ok(polls > 0, "Passive status checks include revision");
    assert.equal(await page.getByRole("alert").count(), 0, "204 preserves latest frame and selection");
    await page.getByRole("button", { name: "Review changes" }).click();
    const modal = page.getByRole("dialog");
    await modal.getByText(/Line 43 · Tone 15°/).waitFor();
    assert.equal(await modal.getByText("style.css", { exact: true }).count(), 1);
    assert(await modal.getByRole("button", { name: "Keep editing" }).isEnabled());
    assert(!writes.some(r => r.action === "approve"));
    await page.keyboard.press("Escape");
    await page.getByTestId("cloud-review").click();
    assert.ok(await page.getByRole("dialog").isVisible());
    assert.match(await page.getByTestId("cloud-approve").innerText(), /run checks/);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.ok(!writes.some(r => r.action === "approve"));
    revoked = true;
    await page.getByTestId("cloud-undo").click();
    await page.getByText("Access revoked.").waitFor();
    assert.equal(await page.getByTestId("cloud-frame").count(), 0);
    // A verified dry run may be handed to the owner's coding agent explicitly.
    // Declining clipboard access must leave a selectable request and make no writes.
    revoked = false;
    session.status = "verified";
    session.revision++;
    const edits = [{ path: button.path, find: "0.97", replace: "0.94" }];
    const digest = "d".repeat(64);
    session.draft = { digest, edits, optionId: "B" };
    session.approval = { digest, verified: true, dryRun: true, reason: "Private reasoning" };
    const writesBefore = writes.length;
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
    await page.setViewportSize({ width: 390, height: 820 });
    await page.reload();
    await latest(session.revision);
    await page.getByRole("button", { name: "Draft PR with agent" }).click();
    await page.getByRole("button", { name: "Copy PR request" }).click();
    const request = await page.getByLabel("Draft PR request").inputValue();
    assert.deepEqual(JSON.parse(request.split("\n").at(-1)!).edits, edits);
    assert.doesNotMatch(request, /Private reasoning/);
    await page.getByLabel("Close draft request").click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(writes.length, writesBefore);
    assert.deepEqual(errors, []);
    console.log("Cloud editor · Chromium passed. Vite frame, simulated session.", { simulatedDragMs });
  } finally { await browser.close(); }
}

void proof().catch(error => { console.error(error); process.exitCode = 1; });
