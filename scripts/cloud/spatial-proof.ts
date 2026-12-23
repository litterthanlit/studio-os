/** Real Studio editor, Chromium and MCP SDK. No account, external traffic or app process. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import sharp from "sharp";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { CloudError } from "../../lib/cloud/edits";
import type { CloudRecord } from "../../lib/cloud/store";
import type { CloudAction, CloudFrame, CloudOption } from "../../lib/cloud/types";
import { screenHost } from "./hosts/screen";
import { viewerHtml } from "./viewer/harness";
import { launchBrowser } from "./runner/browser";
import { testStore } from "./test-store";

async function proof() {
  const { projectId, store } = await testStore("a".repeat(40), "studio/art");
  const path = "art.css", origin = "http://localhost";
  const image = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800">
    <rect width="1280" height="800" fill="#141728"/>
    <circle cx="640" cy="400" r="248" fill="#ffb57d"/><circle cx="712" cy="410" r="195" fill="#141728"/>
    <circle cx="640" cy="400" r="322" stroke="#958780" stroke-width="2" fill="none"/></svg>`)).png().toBuffer();
  let current: CloudRecord | undefined, frame: CloudFrame | undefined;
  let renders = 0;
  function monitor(agent: boolean): CloudServices["store"] {
    const backend = store(agent);
    return {
      ...backend,
      async write(change) {
        assert.equal(change.expected, current?.session.revision ?? 0);
        await backend.write(change);
        current = structuredClone(change.record);
        if (change.frame !== undefined) frame = change.frame ?? undefined;
      },
    };
  }
  const services: CloudServices = {
    projectId, origin, role: "owner", store: monitor(false),
    source: async () => ({ [path]: Buffer.from("fill: black") }),
    head: async link => link.baseSha,
    plan: () => ({ command: "offline", install: "", digest: "a".repeat(64) }),
    runner: { async render(input) {
      renders++;
      return {
        image: "data:image/png;base64," + image.toString("base64"),
        width: 1280, height: 800, scrollHeight: 2400, scrollY: input.scrollY ?? 0,
        targets: [{ x: 220, y: 120, width: 200, height: 200, selector: "#title", label: "Title", path: "unselected.tsx" }],
      };
    } },
  };
  const host = await screenHost({ ...services, role: "agent", store: monitor(true) });
  const browser = await launchBrowser();
  try {
    const open = await host.call("open_cloud_session", {
      trigger: "explicit", taskId: "art", route: "/art", intent: "Art direction",
    });
    const sessionId: string = open.data.sessionId;
    const identity = () => ({ sessionId, revision: current!.session.revision });
    const owner = (req: CloudAction) => cloudSession(services, { projectId, ...identity(), ...req });
    const inspect = "inspect_cloud_session";
    await owner({ action: "plan" });
    await owner({ action: "consent", digest: current!.session.plan!.digest });
    await owner({ action: "view", scrollY: 800 });
    const html = await viewerHtml(projectId, sessionId);
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", async r => {
      const url = new URL(r.request().url());
      if (url.origin !== origin) return r.abort();
      if (url.pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: html });
      if (url.pathname !== "/api/cloud") return r.abort();
      try {
        return await r.fulfill({ json: await cloudSession(services, r.request().postDataJSON()) });
      } catch (e) {
        if (e instanceof CloudError) return r.fulfill({ status: e.status, json: { error: e.message } });
        throw e;
      }
    });
    await page.goto(origin + "/cloud");
    async function draw(kind: "pin" | "box" | "lasso", points: number[][]) {
      await page.getByTestId("cloud-annotate").click();
      if (kind !== "pin") await page.getByRole("button", { name: kind === "box" ? "Box" : "Lasso", exact: true }).click();
      const bounds = (await page.getByRole("button", { name: "Mark this preview" }).boundingBox())!;
      for (const [i, [x, y]] of points.entries()) {
        await page.mouse.move(bounds.x + x * bounds.width / 1280, bounds.y + y * bounds.height / 800);
        if (!i) await page.mouse.down();
      }
      await page.mouse.up();
    }
    await draw("pin", [[320, 200]]);
    await page.getByTestId("cloud-brief").fill("Place the title here");
    await page.getByTestId("cloud-confirm").click();
    await page.getByRole("button", { name: "Show pin 1" }).waitFor();
    const first = (await host.call(inspect, { sessionId })).data.annotations[0];
    assert.deepEqual(first.points, [[320, 200]]);
    assert.equal(first.viewport.scrollY, 800);
    assert.equal(first.target.selector, "#title");
    assert.equal(first.target.path, undefined);
    assert.equal(first.text, "Place the title here");
    assert.equal(first.optionId, null);
    assert.equal(first.current, true);

    const mark = { kind: "pin" as const, points: [[320, 200] as [number, number]] };
    const request = { ...identity(), projectId, action: "annotate", text: "forged", mark };
    await assert.rejects(cloudSession({ ...services, role: "agent" }, request), /Owner/);
    await assert.rejects(cloudSession(services, { ...request, revision: 1 }), /changed/);
    await assert.rejects(cloudSession(services, { ...request, route: "/other" }), /Invalid/);
    await assert.rejects(cloudSession(services, { ...request, mark: { kind: "pin", points: [[1280, 0]] } }), /within/);
    await assert.rejects(cloudSession(services, { ...request, section: "Unrelated" }), /section/);
    assert.equal(renders, 2);
    const clean = await host.call(inspect, { ...identity(), includeScreen: true });
    const painted = await host.call(inspect, { ...identity(), includeScreen: true, markup: true });
    assert.equal(clean.raw.content[1].data, image.toString("base64"));
    assert.notEqual(painted.raw.content[1].data, clean.raw.content[1].data);
    assert.equal(frame!.image, "data:image/png;base64," + image.toString("base64"));
    assert.equal(painted.data.markup, true);
    const overlay = await sharp(Buffer.from(painted.raw.content[1].data, "base64")).ensureAlpha().raw().toBuffer();
    const original = await sharp(image).ensureAlpha().raw().toBuffer();
    const pixel = (buffer: Buffer, x: number, y: number) => buffer.subarray((y * 1280 + x) * 4, (y * 1280 + x + 1) * 4);
    assert.notDeepEqual(pixel(overlay, 320, 200), pixel(original, 320, 200));
    assert.deepEqual(pixel(overlay, 540, 200), pixel(original, 540, 200));
    await owner({ action: "select", selector: "#title", paths: [path], scope: "component" });
    assert.deepEqual((await host.call(inspect, { sessionId })).data.annotations, []);
    await host.call(inspect, { ...identity(), includeScreen: true, markup: true }, true);
    await owner({ action: "select", selector: ":screen", paths: [path], scope: "screen" });
    assert.equal((await host.call(inspect, { sessionId })).data.annotations[0].id, first.id);
    const option: CloudOption = {
      id: "A", title: "Lunar", summary: "Make the title brighter", controls: [],
      edits: [{ path, section: "Title", find: "fill: black", replace: "fill: white" }],
    };
    const submit = "submit_cloud_options";
    await host.call(submit, { ...identity(), options: [option], resolvePins: [{ id: first.id, optionId: "B" }] }, true);
    assert.equal(current!.session.options.length, 0);
    await host.call(submit, { ...identity(), options: [option], resolvePins: [{ id: first.id, optionId: "A" }] });
    assert.equal(current!.session.annotations?.[0].resolved?.by, "agent");
    assert.equal(current!.session.approval, undefined);
    await owner({ action: "switch", optionId: "A" });
    await page.reload();
    await page.getByTestId("cloud-frame").waitFor();
    await draw("box", [[798, 532], [506, 332]]);
    await page.getByTestId("cloud-detail").fill("Add a reflection");
    await page.getByLabel("Section", { exact: true }).selectOption("Title");
    await page.getByTestId("cloud-detail-save").click();
    await page.getByRole("button", { name: "Show pin 2" }).waitFor();
    const box = current!.session.annotations![1];
    assert.equal(box.section, "Title");
    assert.equal(box.optionId, "A");
    assert.equal(box.target, undefined);
    assert(Math.abs(box.bounds.x - 506) <= 1 && Math.abs(box.bounds.y - 332) <= 1);
    assert(Math.abs(box.bounds.width - 292) <= 2 && Math.abs(box.bounds.height - 200) <= 2);

    await draw("lasso", [[492, 205], [682, 284], [405, 380], [382, 290]]);
    await page.getByTestId("cloud-detail").fill("Brighten this rim");
    await page.getByTestId("cloud-detail-save").click();
    await page.getByRole("button", { name: "Show pin 3" }).click();
    await page.getByText("Brighten this rim").waitFor();
    await page.locator(".ce-pin-list summary").click();
    await page.getByRole("button", { name: "Show pin 3" }).click();
    await page.getByText("Brighten this rim").waitFor();
    assert.equal(renders, 3);
    const pins = (await host.call(inspect, { sessionId })).data.annotations;
    assert.equal(pins[0].current, false);
    assert.equal(pins[2].kind, "lasso");
    assert.equal(pins[2].points.length, 4);
    assert.equal(pins[2].current, true);
    const regionRead = await host.call(inspect, { ...identity(), includeScreen: true, markup: true });
    const region = await sharp(Buffer.from(regionRead.raw.content[1].data, "base64")).ensureAlpha().raw().toBuffer();
    assert.notDeepEqual(pixel(region, 480, 290), pixel(original, 480, 290));
    assert.notDeepEqual(pixel(region, 700, 500), pixel(original, 700, 500));
    if (process.env.STUDIO_VIEWER_OUT) {
      await mkdir(process.env.STUDIO_VIEWER_OUT, { recursive: true });
      await page.screenshot({ path: process.env.STUDIO_VIEWER_OUT + "/marks.png" });
    }
    await page.reload();
    await page.getByRole("button", { name: "Show pin 3" }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByTestId("cloud-annotate").click();
    const input = page.getByRole("button", { name: "Mark this preview" });
    await input.press("Shift+ArrowLeft");
    await input.press("Enter");
    await page.getByTestId("cloud-detail").fill("Add a dot");
    await page.getByTestId("cloud-detail-save").click();
    await page.getByRole("button", { name: "Show pin 4" }).waitFor();
    assert.deepEqual(current!.session.annotations![3].points, [[639, 400]]);
    await page.getByRole("button", { name: "Select Title" }).click();
    await page.getByTestId("cloud-detail").fill("Tighten this title");
    await page.getByTestId("cloud-detail-save").click();
    await page.getByRole("button", { name: "Show pin 5" }).waitFor();
    assert.deepEqual(current!.session.annotations![4].points, [[220, 120], [419, 319]]);
    assert.equal(current!.session.annotations![4].target?.selector, "#title");
    await owner({ action: "keep" });
    await assert.rejects(owner({ action: "pin_status", state: "open", id: first.id }), /Refresh/);
    await owner({ action: "undo" });
    assert.equal(current!.session.canRedo, true);
    await owner({ action: "pin_status", state: "open", id: first.id });
    assert.equal(current!.session.canRedo, false);
    await owner({ action: "pin_status", state: "remove", id: box.id });
    await owner({ action: "view", scrollY: 0 });
    assert((await host.call(inspect, { sessionId })).data.annotations.every((p: { current: boolean }) => !p.current));
    await host.call(inspect, { ...identity(), includeScreen: true, markup: true }, true);
    await owner({ action: "dismiss" });
    assert.deepEqual((await host.call(inspect, { sessionId })).data.annotations, []);
    await owner({ action: "resume" });
    await owner({ action: "keep" });
    await owner({ action: "approve", digest: current!.session.draft!.digest });
    assert.equal((await services.store.read(sessionId)).record?.memory, undefined);
    const ledger = (await host.call(inspect, { sessionId })).data.pastChoices;
    assert.equal(ledger.choices.length, 1);
    assert.equal(ledger.choices[0].why, undefined);
    assert.match(ledger.choices[0].notes, /Brighten this rim/);
    assert.doesNotMatch(ledger.choices[0].notes, /Add a reflection/);
    assert.deepEqual(errors, []);
    console.log("PASS spatial notes · Chromium + SDK + convex-test · pin, rectangle, lasso, marked PNG, access, resolution, resume and approval");
  } finally { await browser.close(); await host.close(); }
}

void proof().catch(err => { console.error(err); process.exitCode = 1; });
