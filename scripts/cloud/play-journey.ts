/** Exercise the real editor, cloud session and MCP client with a simulated
 * authenticated Convex store and isolated browser fixture. No hosted calls. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Browser } from "playwright";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { CloudError, exactEdits } from "../../lib/cloud/edits";
import { capture } from "../../lib/cloud/runner/capture.mjs";
import { preparePlan } from "../../lib/cloud/runner/preview";
import { sanitizeFrame, type LayoutRequest } from "../../lib/cloud/runner/sandbox";
import { playInSandbox } from "../../lib/cloud/runner/play";
import type { LiveSurface } from "../../lib/cloud/live";
import type { CloudAction, CloudOption, CloudResponse, RenderInput } from "../../lib/cloud/types";
import { testStore } from "./test-store";
import { viewerHtml } from "./viewer/harness";
import { launchBrowser } from "./runner/browser";
import { screenFixture } from "./runner/screen";
import { screenHost } from "./hosts/screen";

const title = "#title { font-size: 64px; }", space = "#post { gap: 18px; }";
const poster = `<!doctype html><meta charset="utf-8"><style>
* { box-sizing:border-box; margin:0 }
body { font:18px Arial; color:#183127; background:#f6f7ed; padding:56px }
header,footer { display:flex; justify-content:space-between; }
header { padding-bottom:28px; border-bottom:1px solid; }
section { display:grid; align-content:center; height:598px; position:relative }
h1 { font-family:Georgia; font-weight:normal; line-height:1.04; letter-spacing:-.05em; max-width:540px }
#series { display:flex; align-items:center; gap:12px; }
#series span { background:#183127; border-radius:50%; width:12px; height:12px; }
figure { position:absolute; top:54px; right:40px; width:490px; height:490px; }
figure div { position:absolute; border:1.4px solid #34734a; border-radius:50%; }
footer { border-top:1px solid; padding-top:28px; }
${title}
${space}
</style><header><strong>Fieldwork</strong><span>Collection 04</span></header>
<section id="post"><div id="series"><span></span>Form studies</div><h1 id="title">The geometry<br>of seeds</h1>
<p>Botanical archive, 2026</p>
<figure>${Array.from({ length: 60 }, (_, i) =>
  '<div style="width:68%;height:100%;left:16%;transform:rotate(' + (i*3) + 'deg)"></div>').join("")}</figure>
</section><footer><span>04 / 16</span><strong>Next study →</strong></footer>`;

function sample(gallery: boolean) {
  const path = gallery ? "gallery/src/gallery/pages/00-showcase.tsx" : "study.html";
  const jsx = (find: string, value: string) => ({
    path, find, replace: find.slice(0, -1) + " style={{ " + value + " }}>"
  });
  const option: CloudOption = {
    title: gallery ? "Exhibition" : "Field notes", id: "first", summary: "Try a larger headline with lighter spacing.",
    controls: [
      { id: "size", label: "Headline size", min: 32, max: 96, step: 2, value: 64, unit: "px" },
      { id: "gap", label: "Spacing", min: 8, max: 48, step: 2, value: 18, unit: "px" },
    ],
    edits: gallery ? [
      jsx('<h1 id="page-showcase" tabIndex={-1} className="text-h1 text-balance text-fg outline-none">',
        'fontFamily:"Georgia, serif",fontSize:{{size}},lineHeight:1'),
      jsx('<section aria-labelledby="showcase-world-heading" className="@container grid gap-6">', "gap:{{gap}}"),
      jsx('<article aria-labelledby="page-showcase" className="@container grid gap-10 pb-24">', "gap:{{gap}}"),
    ] : [
      { path, find: title, replace: "#title { font-size: {{size}}px; }" },
      { path, find: space, replace: "#post { gap: {{gap}}px; }" },
    ],
  };
  return { path, option };
}

async function renderPoster(browser: Browser, input: RenderInput, layout?: LayoutRequest) {
  const server = createServer((_, res) => {
    res.setHeader("Content-Type","text/html");
    res.end(input.files["study.html"]);
  });
  const origin = await new Promise<string>((resolve, reject) => {
    server.on("error", reject).listen(0, "127.0.0.1", () => {
      const bound = server.address();
      assert(bound && typeof bound !== "string");
      resolve("http://127.0.0.1:" + bound.port);
    });
  });
  try {
    const frame = await capture(browser, origin, { ...input, route: "/", warm: true, live: layout?.option });
    layout?.receive(frame.liveLayout);
    return sanitizeFrame(frame, input);
  } finally { server.close(); }
}

async function run() {
  const checkout = process.argv[2];
  const output = process.env.STUDIO_CLOUD_EVIDENCE;
  if (output) await mkdir(output, { recursive: true, mode: 0o700 });
  const { option, path } = sample(!!checkout);
  const updated = structuredClone(option);
  updated.controls[0].value = 96;
  updated.controls[1].value = 48;
  const altered = structuredClone(updated);
  altered.controls[1].value = 8;
  const sourceSha = checkout ? "4fdbcc358943a4b003deba6c25d24be96e7483a1" : "a".repeat(40);
  const { store, projectId } = await testStore(sourceSha, checkout ? "litterthanlit/litt.md" : "studio/fieldwork", checkout ? "gallery" : "");
  let callback: LayoutRequest | undefined;
  const fixture = checkout ? await screenFixture(checkout, [option, updated, altered].map(exactEdits),
    packet => callback?.receive(packet)) : undefined;
  const files = fixture ? fixture.files : { [path]: Buffer.from(poster) };
  const browser = await launchBrowser();
  let renders = 0;
  let live: LiveSurface | undefined;
  const services: CloudServices = {
    projectId, store: store(false), role: "owner", origin: "https://studio.test",
    source: async () => files, head: async () => sourceSha, plan: preparePlan,
    runner: { async render(input) {
      renders++;
      const draw = async (layout?: LayoutRequest) => {
        callback = layout;
        return fixture ? fixture.runner.render({ ...input, option: layout ? input.option : undefined })
          : renderPoster(browser, input, layout);
      };
      return input.before ? playInSandbox(input, draw, surface => { live = surface; }) : draw();
    } },
  };
  const host = await screenHost({ ...services, store: store(true) });
  const route = checkout ? "/showcase" : "/_studio/static/study.html";
  try {
    const { data: opened } = await host.call("open_cloud_session", {
      trigger: "explicit", intent: "Tune the type and spacing", taskId: "play-journey", route,
    });
    const { sessionId } = opened;
    const owner = async (action: CloudAction) => cloudSession(services, {
      projectId, sessionId, revision: (await services.store.read(sessionId)).record!.session.revision, ...action,
    }) as Promise<CloudResponse>;
    const plan = await owner({ action: "plan" });
    await owner({ action: "consent", digest: plan.session.plan!.digest });
    const selected = await owner({ action: "select", selector: ":screen", scope: "screen", paths: [path] });
    await host.call("submit_cloud_options", { sessionId, revision: selected.session.revision, options: [option] });
    const version = await owner({ action: "switch", optionId: option.id });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(45000);
    const html = await viewerHtml(projectId, sessionId);
    const errors: string[] = [];
    const writes: string[] = [];
    const traffic: string[] = [];
    let offline = false;
    let denied = 0;
    let dropCapture = false;
    let releasePlay!: () => void;
    const playGate = new Promise<void>(resolve => { releasePlay = resolve; });
    let verifyOwner!: () => void;
    const ownerGate = new Promise<void>(resolve => { verifyOwner = resolve; });
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", async r => {
      const url = new URL(r.request().url());
      if (url.origin !== services.origin) { traffic.push(url.origin); return r.abort(); }
      if (url.pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: html });
      if (url.pathname !== "/api/cloud") { traffic.push(url.pathname); return r.abort(); }
      const body = r.request().postDataJSON();
      if (body.action === "play") await playGate;
      if (body.action === "status" && r.request().headers().authorization === "Bearer renewed") await ownerGate;
      if (denied && body.action === "status") return r.fulfill({ status: denied, json: { error: "Access interrupted" } });
      if (offline && body.action === "status") {
        return r.fulfill({ status: 503, json: { error: "Connection lost during Play" } });
      }
      try {
        if (!["status", "resume", "capture_image"].includes(body.action)) writes.push(body.action);
        const result = await cloudSession(services, body) as CloudResponse;
        if (dropCapture && body.action === "capture") {
          dropCapture = false;
          return r.abort("connectionreset");
        }
        if (body.action === "status" && body.revision === result.session.revision) return r.fulfill({status: 204});
        return r.fulfill({ json: body.action === "play" ? { ...result, live } : result });
      } catch (e) {
        console.error("API", body.action, (e as Error).message);
        return r.fulfill({ status: e instanceof CloudError ? e.status : 500, json: { error: (e as Error).message } });
      }
    });
    const shot = async (name: string) => {
      if (output) await page.screenshot({path: output + "/" + name + ".png"});
    };
    const screen = (value: string) => page.getByTestId(value);
    const stable = () => page.locator('[data-testid="cloud-editor"][aria-busy=false]').waitFor();
    await page.goto(services.origin + "/cloud");
    await stable();
    const note = page.getByLabel("Note for your agent", { exact: true });
    const unsent = "Hold this thought until I compare the spacing.";
    await note.fill(unsent);
    const firstPlay = page.waitForRequest(r => r.url().endsWith("/api/cloud") && r.postDataJSON().action === "play");
    const nextStatus = (token: string) => page.waitForResponse(r => r.url().endsWith("/api/cloud") &&
      r.request().headers().authorization === "Bearer " + token && r.request().postDataJSON().action === "status");
    await screen("cloud-play").click();
    if (!checkout) await screen("cloud-start-live").click();
    await firstPlay;
    const checked = nextStatus("renewed");
    await page.evaluate("window.rotateToken('renewed')");
    await page.getByText("Reconnecting to Studio…").waitFor();
    assert(!await note.isVisible(), "the previous owner's draft must stay private");
    verifyOwner();
    await checked;
    await note.waitFor();
    assert.equal(await note.inputValue(), unsent);
    releasePlay();
    await page.locator('[data-testid="live-player"][data-state="ready"]').waitFor();
    const mirror = await (await page.locator('iframe[title="Live layout"]').elementHandle())!.contentFrame();
    assert(mirror);
    const heading = checkout ? "#page-showcase" : "#title";
    const measured = () => mirror.locator(heading).evaluate(h => getComputedStyle(h).fontSize);
    assert.equal(await measured(), "64px");
    offline = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const interruption = page.getByRole("alert").filter({ hasText: "Connection lost during Play" });
    await interruption.waitFor({ timeout: 8000 });
    offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await interruption.waitFor({ state: "hidden", timeout: 8000 });
    await shot("01-open");
    assert.equal(renders, 3);
    const size = screen("cloud-control-size");
    const gap = screen("cloud-control-gap");
    const pad = (await screen("live-surface-drag").boundingBox())!;
    const location = await mirror.locator(heading).evaluate(h => {
      const rect = h.getBoundingClientRect();
      return [(rect.x + rect.width * .3) / innerWidth, (rect.y + rect.height / 2) / innerHeight];
    });
    const px = pad.x + pad.width * location[0], py = pad.y + pad.height * location[1];
    await page.mouse.click(px, py);
    await screen("play-target").waitFor();
    assert.match(await screen("play-target").innerText(), /Headline size/);
    assert.equal(await size.inputValue(), "64");
    await page.mouse.down();
    const rechecked = nextStatus("again");
    await page.evaluate("window.rotateToken('again')");
    await rechecked;
    await screen("live-surface-drag").waitFor();
    assert(!mirror.isDetached(), "a token refresh must preserve the live frame");
    await page.mouse.move(px + 95, py, { steps: 6 });
    await page.mouse.up();
    await mirror.waitForFunction(sel => parseFloat(getComputedStyle(document.querySelector(sel)!).fontSize) > 64, heading);
    assert.equal(await gap.inputValue(), "18");
    await shot("01-point");
    await page.getByRole("button", { name: "Clear point" }).click();
    await page.getByRole("button", { name: "Undo adjustment" }).click();
    assert.equal(await size.inputValue(), "64");
    assert.deepEqual(writes, ["play"]);
    // Adjust both controls repeatedly with no renderer call between gestures.
    for (let i = 0; i < 4; i++) {
      await size.press("Home"); await size.press("End");
      await gap.press("Home"); await gap.press("End");
    }
    await mirror.waitForFunction(sel => getComputedStyle(document.querySelector(sel)!).fontSize === "96px", heading);
    await page.getByRole("button", { name: "Undo adjustment" }).click();
    assert.equal(await gap.inputValue(), "8");
    await page.getByRole("button", { name: "Redo adjustment" }).click();
    assert.equal(await gap.inputValue(), "48");
    assert.deepEqual(writes, ["play"]);
    assert.equal(renders, 3);
    await shot("02-tuned");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("03-phone");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const reset = page.getByRole("button", { name: "Reset to opening values" });
    assert(await reset.isVisible());
    await reset.click();
    assert.equal(await gap.inputValue(), "18");
    await page.getByRole("button", { name: "Undo adjustment" }).click();
    assert.equal(await gap.inputValue(), "48");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByLabel("Moment name").fill("Room to breathe");
    await screen("live-capture").click();
    await gap.press("Home");
    await screen("live-recall").waitFor();
    assert.equal(await gap.inputValue(), "8", "a late save must not overwrite the next gesture");
    await screen("live-recall").click();
    assert.equal(await gap.inputValue(), "48");
    assert.equal(renders, 4);
    await shot("04-captured");
    const receipt = (await host.call("inspect_cloud_session", { sessionId })).data;
    assert.equal(receipt.captures[0].name, "Room to breathe");
    assert.deepEqual(receipt.captures[0].values.map((p: { value:number }) => p.value), [96,48]);
    assert.doesNotMatch(JSON.stringify(receipt), /base64|liveLayout|<html|"nodes":/);
    const saved = await owner({ action: "resume" });
    assert.notEqual(saved.capture, version.capture);
    assert(!JSON.stringify(saved).includes("liveLayout"));
    await gap.press("Home");
    await screen("live-apply").click();
    await stable();
    assert.equal(await note.inputValue(), unsent, "Playing must preserve an unsent note");
    assert.equal(writes.includes("note"), false, "Studio must not send a draft for me");
    assert.equal((await owner({ action: "resume" })).session.options[0].controls[1].value, 8);
    await page.reload();
    await stable();
    await screen("cloud-capture-item").click();
    await shot("05-reopened");
    await screen("cloud-fork").click();
    await stable();
    const copy = await owner({ action: "resume" });
    assert.equal(copy.session.options.length, 2);
    assert.equal(copy.capture, saved.capture);
    assert.equal(copy.session.options[0].controls[1].value, 8);
    assert.equal(copy.session.options[1].controls[1].value, 48);
    assert.equal(copy.pastChoices, undefined);
    await shot("06-forked");
    await screen("cloud-undo").click();
    await stable();
    await screen("cloud-capture-item").click();
    await screen("cloud-restore").click();
    await stable();
    const replay = await owner({ action: "resume" });
    assert.equal(replay.session.activeId, option.id);
    assert.equal(replay.capture, saved.capture);
    // A proposal can arrive while a different, unsaved hand edit is visible.
    // Trying a moment and returning to that edit must still be local.
    await screen("cloud-play").click();
    if (!checkout) await screen("cloud-start-live").click();
    await page.locator('[data-testid="live-player"][data-state="ready"]').waitFor();
    const activeFrame = await page.locator('iframe[title="Live layout"]').elementHandle();
    await gap.press("Home");
    const before = await owner({ action: "resume" });
    await host.call("submit_cloud_options", { sessionId, revision: before.session.revision,
      options: [{ ...altered, id: "closer", title: "Closer" }] });
    const proposed = await owner({ action: "resume" });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator('[data-testid="live-player"][data-revision="' + proposed.session.revision + '"]').waitFor();
    assert.equal(await gap.inputValue(), "8");
    await gap.press("ArrowRight");
    await page.getByRole("button", { name: "Undo adjustment" }).click();
    const count = renders;
    await screen("live-recall").click();
    assert.equal(await gap.inputValue(), "48");
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot("07-phone-compare");
    await screen("live-apply").click();
    assert.match(await page.getByRole("dialog").innerText(), /earlier edits/);
    await page.getByRole("button", { name: "Keep playing" }).click();
    await screen("live-my-edits").click();
    assert.equal(await gap.inputValue(), "8");
    await page.getByRole("button", { name: "Redo adjustment" }).click();
    assert.equal(await gap.inputValue(), "10", "Comparing a moment must preserve redo");
    await page.getByRole("button", { name: "Undo adjustment" }).click();
    await screen("live-recall").click();
    assert.equal(renders, count);
    assert.equal(writes.at(-1), "play");
    await screen("live-branch").click();
    await screen("live-branch").waitFor({ state: "hidden" });
    await screen("live-my-edits").click();
    assert(await activeFrame?.evaluate(frame => frame.isConnected), "A branch must keep the player warm");
    assert.equal(await gap.inputValue(), "8");
    assert.equal(renders, count + 1);
    const branch = await owner({ action: "resume" });
    assert.equal(branch.capture, saved.capture);
    assert.equal(branch.session.activeId, branch.session.options.at(-1)?.id);
    assert.equal(branch.session.options.length, proposed.session.options.length + 1);
    await screen("live-apply").click();
    await stable();
    const edited = await owner({ action: "resume" });
    assert.deepEqual(edited.session.options.slice(0, -1), proposed.session.options);
    assert.deepEqual(edited.captures, saved.captures);
    assert.equal(edited.session.options.at(-1)?.controls[1].value, 8);
    assert.equal(edited.session.approval, undefined);
    assert.equal(edited.session.draft, undefined);
    if (!checkout) {
      const wake = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
      // While the pointer stays down, a new option arrives from a real MCP
      // submission. The active option is unchanged. Release writes once.
      const box = (await gap.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * .3, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * .75, y, { steps: 4 });
      const held = await gap.inputValue();
      assert.notEqual(held, "8");
      const late = structuredClone(altered);
      late.controls[0].value = 40;
      late.controls[1].value = 42;
      const submission = (await host.call("submit_cloud_options", { sessionId, revision: edited.session.revision,
        options: [{ ...late, id: "late", title: "Late" }] })).data;
      await wake();
      await page.locator('[data-testid="cloud-editor"][data-revision="' + submission.revision + '"]').waitFor();
      assert.equal(await gap.inputValue(), held);
      await page.mouse.move(box.x + box.width * .85, y, { steps: 2 });
      const released = await gap.inputValue();
      assert.notEqual(released, held);
      const requestCount = writes.length;
      await page.mouse.up();
      await stable();
      const resumed = await owner({ action: "resume" });
      assert.deepEqual(writes.slice(requestCount), ["tune"]);
      assert.equal(resumed.session.options.find(o => o.id === edited.session.activeId)!.controls[1].value, Number(released));
      assert(resumed.session.options.some(o => o.id === "late"));
      await screen("cloud-play").click();
      await screen("cloud-start-live").click();
      await page.locator('[data-testid="live-player"][data-state="ready"]').waitFor();
      await gap.press("End");
      denied = 401;
      await wake();
      await page.getByRole("status").filter({ hasText: "Reconnecting to Studio." }).waitFor();
      assert(!await gap.isVisible());
      denied = 0;
      await page.getByRole("button", { name: "Try again" }).click();
      await gap.waitFor();
      assert.equal(await gap.inputValue(), "48");
      const beforeSave = writes.length;
      dropCapture = true;
      await page.getByLabel("Moment name").fill("Lost receipt");
      await screen("live-capture").click();
      await gap.press("ArrowLeft");
      await page.getByText(/Saved Lost receipt in Studio/).waitFor();
      assert.equal(await gap.inputValue(), "46");
      assert(await screen("live-apply").isEnabled());
      assert.deepEqual(writes.slice(beforeSave), ["capture"]);
      const recovered = await owner({ action: "resume" });
      assert.equal(recovered.captures?.filter(c => c.name === "Lost receipt").length, 1);
      assert.equal(recovered.captures?.[0].values[1].value, 48);
      assert(recovered.lastPlaySaveId);
      assert(!JSON.stringify((await host.call("inspect_cloud_session", { sessionId })).data).includes(recovered.lastPlaySaveId));
      await owner({ action: "tune", controlId: "gap", value: 8 });
      await wake();
      const download = page.getByRole("link", { name: "Download settings" });
      await download.waitFor();
      assert.equal(JSON.parse(decodeURIComponent((await download.getAttribute("href"))!.split(",")[1])).values[1].value, 46);
      assert(await screen("live-apply").isDisabled());
      denied = 403;
      await page.evaluate("window.rotateToken('another-account')");
      await page.getByText("Access interrupted").waitFor();
      assert.equal(await screen("live-player").count(), 0);
    }
    assert.deepEqual(traffic, []);
    assert.deepEqual(errors, []);
    const stats = {
      fixture: checkout ? "Pinned gallery" : "Fieldwork", controls: 2, gestures: 16,
      rendersDuringGestures: 0, rendersDuringChangedCapture: 1, renders, writes,
      sourceCommit: sourceSha, restoredDigest: replay.capture, copiedDigest: copy.capture,
      draftPreserved: true, transientErrorCleared: true, liveBranchPreservedEdits: true,
      privateThumbnailsWithheld: true, prematureApprovals: 0,
    };
    console.log("PASS", stats);
    if (output) await writeFile(output + "/play.json", JSON.stringify(stats, null, 2));
  } finally {
    await browser.close();
    await host.close();
    await fixture?.close();
  }
}

void run().catch(error => { console.error(error); process.exitCode = 1; });
