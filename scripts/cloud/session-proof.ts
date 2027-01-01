/** Real app, Chromium, editor, state machine and Convex handlers. Simulated user,
 * agent and remote services. No installation tokens or outbound operations. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { launchBrowser } from "./runner/browser";
import { testStore } from "./test-store";
import { api } from "../../convex/_generated/api";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { CloudError } from "../../lib/cloud/edits";
import { preparePlan } from "../../lib/cloud/runner/preview";
import type { CloudResponse } from "../../lib/cloud/types";
import { fixtureRunner, loadFixture, sampleOptions, sampleRefinement } from "./runner";
import { viewerHtml } from "./viewer/harness";

async function proof() {
  const baseSha = "a".repeat(40);
  const { db, auth, projectId, project, otherId, installId, store } = await testStore(baseSha);
  // One GitHub installation can be connected to two Studio accounts. Only
  // the project owner's binding can authorize a browser or its paired agent.
  const otherInstall = await db.run(async (ctx) => {
    const row = await ctx.db.get(installId);
    assert(row);
    return ctx.db.insert("githubInstallations", {
      userId: otherId, accountLogin: row.accountLogin, accountType: row.accountType,
      installationId: row.installationId, ownAccount: true, repositorySelection: row.repositorySelection,
      permissionsSnapshot: row.permissionsSnapshot, createdAt: 2, updatedAt: 2,
    });
  });
  const readLink = (agent: boolean) => store(agent).read("shared-installation", true);
  for (const agent of [false, true]) assert.equal((await readLink(agent)).link.baseSha, baseSha);
  await assert.rejects(db.query(api.cloudSessions.recent, { ...project, actingUserId: otherId }), /FORBIDDEN/);
  await db.run(ctx => ctx.db.patch(installId, { ownAccount: false }));
  for (const agent of [false, true]) await assert.rejects(readLink(agent), /RECONNECT_REQUIRED/);
  await db.run(async ctx => {
    await ctx.db.patch(installId, { ownAccount: true });
    await ctx.db.patch(otherInstall, { suspendedAt: 1 });
  });
  for (const agent of [false, true]) assert.deepEqual(await store(agent).recent!(), []);
  console.log("PASS owner and paired agent resolve only their own GitHub installation");
  const fixture = await loadFixture("vite");
  const timing: number[] = [];
  let head = baseSha;
  const owner: CloudServices = {
    role: "owner",
    projectId,
    origin: "http://localhost",
    store: store(false),
    source: async () => fixture.files,
    head: async () => head,
    plan: preparePlan,
    runner: {
      async render(input) {
        const start = Date.now();
        const frame = await fixtureRunner.render(input);
        timing.push(Date.now() - start);
        assert(!frame.targets.some((t) => t.label.includes("Orders: 1")));
        return frame;
      },
    },
  };
  const agent: CloudServices = { ...owner, role: "agent", store: store(true) };
  const intent = "The checkout feels a bit heavy. Can we make it calmer?";
  const open = { projectId, action: "open", intent, visual: true, taskId: "one-conversation" };
  const initial = (await cloudSession(agent, open)) as CloudResponse;
  const { sessionId } = initial.session;
  const req = { projectId, sessionId };
  const read = async () => (await cloudSession(owner, { ...req, action: "status" })) as CloudResponse;
  const send = async (actor: CloudServices, fields: object) =>
    cloudSession(actor, {
      ...req,
      revision: (await read()).session.revision,
      ...fields,
    }) as Promise<CloudResponse>;
  assert.equal(((await cloudSession(agent, open)) as CloudResponse).session.sessionId, sessionId);
  assert.equal(timing.length, 0);
  await assert.rejects(
    db.query(api.cloudSessions.read, {
      ...project,
      key: sessionId,
      actingUserId: otherId,
      byTask: false,
      includeFrame: true,
    }),
    /FORBIDDEN/,
  );
  await assert.rejects(send(agent, { action: "consent", digest: baseSha }), CloudError);
  const origin = initial.sessionUrl;
  const html = await viewerHtml(projectId, sessionId);
  const folder = process.env.STUDIO_CLOUD_EVIDENCE;
  if (folder) await mkdir(folder, { recursive: true });
  const browser = await launchBrowser();
  try {
    const openBrowser = async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.setDefaultTimeout(45000);
      page.on("pageerror", (error) => console.error(error.message));
      await page.route("**/*", async (r) => {
        const url = new URL(r.request().url());
        if (url.origin !== owner.origin) return r.abort();
        if (url.pathname === "/cloud") return r.fulfill({ contentType: "text/html", body: html });
        if (url.pathname !== "/api/cloud") return r.abort();
        try {
          const body = r.request().postDataJSON();
          const result = await cloudSession(owner, body);
          return r.fulfill({ json: result });
        } catch (e) {
          console.error("Editor request failed", e);
          return r.fulfill({ status: e instanceof CloudError ? e.status : 500, json: { error: String(e) } });
        }
      });
      await page.goto(origin);
      return page;
    };
    let page = await openBrowser();
    const shot = async (name: string) => {
      if (folder) await page.screenshot({ path: folder + "/" + name + ".png" });
    };
    const element = (name: string) => page.getByTestId("cloud-" + name);
    const settled = async (rev: number) =>
      page.locator('[aria-busy=false][data-revision="' + rev + '"]').waitFor();
    async function click(name: string, increment = 2) {
      const before = (await read()).session.revision;
      await element(name).click();
      await settled(before + increment);
    }
    await element("consent").waitFor();
    await shot("01-start");
    await assert.rejects(send(owner, { action: "consent", digest: "f".repeat(64) }), /launch plan/);
    await click("consent");
    const { frame } = await read();
    const target = frame!.targets.find((t) => t.selector === "#place-order")!;
    const box = (await element("frame").boundingBox())!;
    await page.mouse.click(
      box.x + ((target.x + target.width / 2) * box.width) / frame!.width,
      box.y + ((target.y + target.height / 2) * box.height) / frame!.height,
    );
    await element("confirm").waitFor();
    await shot("02-selection");
    await click("confirm", 1);
    const original = (await read()).session;
    assert.deepEqual(original.paths, ["src/Checkout.jsx"]);
    const ideas = sampleOptions("vite");
    const invalid = structuredClone(ideas[0]);
    invalid.edits[0].path = "src/main.jsx";
    await assert.rejects(send(agent, { action: "submit", options: [invalid] }), /outside/);
    for (const option of ideas) await send(agent, { action: "submit", options: [option] });
    await settled(original.revision + 3);
    await click("option-B");
    assert.equal((await read()).frame?.pressedScale, 0.97);
    const old = (await read()).session.revision;
    const press = await element("target").boundingBox();
    assert(press);
    await page.mouse.move(press.x + press.width / 2, press.y + press.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(600);
    await shot("03-hold");
    await page.mouse.up();
    assert.equal((await read()).session.revision, old);
    await element("control-depth").evaluate((slider: HTMLInputElement) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "0.94");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
    });
    await settled(old + 2);
    const tuned = await read();
    assert.equal(tuned.frame?.pressedScale, 0.94);
    await shot("04-tuned");
    await assert.rejects(send(agent, { action: "submit", options: ideas, revision: old }), /design changed/);
    await click("option-C");
    await click("option-B");
    assert.equal((await read()).frame?.pressedScale, 0.94);
    await page.context().close();
    const fresh = await cloudSession(
      { ...agent, store: store(true) },
      { projectId, action: "discover", taskId: "new-host", resume: true },
    );
    assert("recent" in fresh && fresh.recent?.[0].sessionId === sessionId);
    page = await openBrowser();
    await element("control-depth").waitFor();
    assert.equal(await element("control-depth").inputValue(), "0.94");
    assert.equal(timing.length, 5, "status launched another runner");
    await shot("05-resume");
    const note = "Keep this press, but try the spacing from C.";
    await page.getByLabel("Note for your agent", { exact: true }).fill(note);
    const beforeNote = (await read()).session.revision;
    await page.getByLabel("Save note for your agent").click();
    await settled(beforeNote + 1);
    const freshRead = (await cloudSession(agent, { ...req, action: "status" })) as CloudResponse;
    assert.equal(freshRead.session.notes.at(-1), note);
    const [a, b, c] = freshRead.session.options;
    assert.equal(b.controls[0].value, 0.94);
    const more = await send(agent, { action: "submit", options: [sampleRefinement(b, c)] });
    assert.deepEqual(more.session.options.slice(0, 3), [a, b, c]);
    await settled(more.session.revision);
    await click("option-D");
    assert.equal((await read()).frame?.pressedScale, 0.94);
    await shot("05b-refinement");
    await click("option-B");
    await click("keep", 1);
    const review = page.getByRole("dialog", { name: "Review your draft" });
    await review.getByRole("button", { name: "Keep editing" }).waitFor();
    await page.keyboard.press("Escape");
    await review.waitFor({ state: "hidden" });
    assert((await read()).session.draft, "Dismissing review must preserve the draft");
    await click("undo");
    assert.equal((await read()).session.draft, undefined);
    await click("keep", 1);
    await review.waitFor();
    const draft = (await read()).session.draft!;
    assert(draft.edits[0].replace.includes("scale(0.94)"));
    assert(!(await owner.store.read(sessionId)).record!.memory);
    await assert.rejects(send(agent, { action: "approve", digest: draft.digest }), /Owner/);
    head = "b".repeat(40);
    await assert.rejects(send(owner, { action: "approve", digest: draft.digest }), /branch/);
    head = baseSha;
    await page.reload();
    await element("review").click();
    await shot("06-review");
    await click("approve");
    const done = await read();
    assert(done.session.approval?.dryRun && done.session.approval.verified);
    assert.equal((await owner.store.read(sessionId)).record?.memory?.reason, undefined);
    assert.equal(done.pastChoices?.choices.length, 1);
    assert.equal(done.pastChoices?.choices[0].why, undefined);
    assert.equal(done.pastChoices?.choices[0].chose.title, ideas[1].title);
    await shot("07-verified");
    await send(owner, { action: "approve", digest: draft.digest });
    assert.equal(timing.length, 9);
    await assert.rejects(send(owner, { action: "cancel" }), /frozen/);
    const rows = await auth.query(api.approvals.list, { projectId });
    assert.equal(rows.length, 1, "idempotent canonical approval");
    assert.equal(rows[0].verifiedAt, undefined, "dry run cannot verify an implementation");
    const captures = await db.run(ctx => ctx.db.query("captures").collect());
    assert.equal(captures.filter(c => c.claimed && c.approvalId === rows[0].approvalId).length, 1);
    const brief = () => cloudSession(agent, { ...open, taskId: "another-host" }) as Promise<CloudResponse>;
    assert.equal((await brief()).pastChoices?.choices[0].chose.title, ideas[1].title);
    const unchanged = (revision: number) => auth.query(api.cloudSessions.unchanged, { ...project, sessionId, revision });
    assert.equal(await unchanged(done.session.revision), true);
    assert.equal(await unchanged(old), false);
    const afterError = (revision: number) => auth.query(api.cloudSessions.unchanged, {
      ...project, sessionId, revision, observedError: true,
    });
    const marker = await db.run(ctx => ctx.db.query("cloudSessionHeads")
      .withIndex("by_project_and_session", q => q.eq("projectId", projectId).eq("sessionId", sessionId)).unique());
    assert(marker);
    for (const state of [{ failed: true }, { failed: false, expiresAt: Date.now() - 1 }]) {
      await db.run(ctx => ctx.db.patch(marker._id, state));
      assert.equal(await unchanged(done.session.revision), false, "show a new failure, including expiry without a revision");
      assert.equal(await afterError(done.session.revision), true, "never reload a known failed frame on every poll");
      assert.equal(await afterError(old), false, "a known failure does not hide a changed revision");
    }
    await db.run(ctx => ctx.db.patch(marker._id, { failed: marker.failed, expiresAt: marker.expiresAt }));
    await auth.mutation(api.approvals.remove, { projectId, approvalId: rows[0].approvalId });
    assert.equal((await brief()).pastChoices?.choices.length ?? 0, 0);
    assert.equal((await read()).pastChoices?.choices.length ?? 0, 0);
    await page.context().close();
    await db.run(async (ctx) => ctx.db.patch(installId, { suspendedAt: 1 }));
    await assert.rejects(unchanged(done.session.revision), /RECONNECT_REQUIRED/);
    await assert.rejects(afterError(done.session.revision), /RECONNECT_REQUIRED/);
    await assert.rejects(read(), /RECONNECT_REQUIRED/);
    if (folder) await writeFile(folder + "/timings.json", JSON.stringify(timing));
    console.log(
      "PASS Vite, Chromium and Convex handlers with simulated agent, auth and GitHub. Measured 0.97 → 0.94, nine isolated renders (ms)",
      timing,
    );
  } finally {
    await browser.close();
  }
}
proof().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
