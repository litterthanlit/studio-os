/** Real owner checks, transactions and scheduled jobs. Vite uses npm ci.
 * The deployment URL and Vercel Drives are simulated. */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { deletionHeader, installLifetime, maxArchiveBytes } from "../../lib/editor/cloud/install";
import { cloudStore, installStore } from "../../lib/editor/cloud/store";
import { answerFetch, testStore } from "../cloud/test-store";
import { fixture } from "./benchmark-fixtures";
import { testBuild, type BuildTimes } from "./test-build";

const first = "a".repeat(64), changed = "b".repeat(64);
const receipt = { runtime: "c".repeat(64), sha256: "d".repeat(64), bytes: 42 };
const site = "https://studio.invalid";

test("private installs serialize publication, reject stale writes, expire and follow project deletion", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const { db, auth, project, projectId, ownerId, otherId, installId } = await testStore("0".repeat(40));
  const pin = await cloudStore(auth as never, project).link();
  const store = () => installStore(auth as never, project, ownerId, pin);
  const cleanup = new Set<string>();
  const attempts: string[] = [];
  let busy = false;
  answerFetch(t, async (url: string, init: RequestInit) => {
    assert.equal(url, site + "/api/cloud/editor/expire");
    assert.equal(init.redirect, "error");
    assert(!JSON.stringify(init).includes(project.serviceSecret));
    const header = new Headers(init.headers).get("authorization")!;
    const drive = header.split(".")[1];
    assert.equal(header, await deletionHeader(drive, Date.now(), project.serviceSecret));
    attempts.push(drive);
    if (busy) return new Response(null, { status: 503 });
    cleanup.add(drive);
    return new Response(null, { status: 204 });
  });
  const tick = async (ms: number) => {
    // An alarm can be due a fraction of a millisecond late, and what it schedules runs after it.
    for (const step of [ms, 1, 1]) {
      t.mock.timers.tick(step);
      await db.finishInProgressScheduledFunctions();
    }
  };
  const rows = () => db.run(ctx => ctx.db.query("editorInstalls").take(25));
  const active = async () => (await rows()).filter(row => row.projectId === projectId);

  delete process.env.SITE_URL;
  assert.equal(await store().reserve(first), null, "Don't allocate a drive without a cleanup site");
  process.env.SITE_URL = site;
  const [a, b] = await Promise.all([store().reserve(first), store().reserve(first)]);
  assert.equal(Number(!!a) + Number(!!b), 1);
  const writer = (a ?? b)!;
  assert.equal(writer.ready, undefined);
  assert.equal(await store().reserve(first), null, "A partial write is invisible");
  await store().finish(writer.drive, receipt);
  const saved = { ...writer, ready: receipt };
  assert.deepEqual(await Promise.all([store().reserve(first), store().reserve(first)]), [saved, saved]);
  assert.equal((await active()).length, 1);
  const other = db.withIdentity({ subject: otherId });
  await assert.rejects(installStore(other as never, project, otherId, pin).reserve(first), /FORBIDDEN/);
  await assert.rejects(installStore(db as never, project, ownerId, pin).finish(writer.drive), /UNAUTHENTICATED/);
  await assert.rejects(installStore(auth as never, project, ownerId, { ...pin, repoId: 99 }).reserve(first), /LINK_CHANGED/);
  await db.run(ctx => ctx.db.patch(installId, { suspendedAt: Date.now() }));
  await assert.rejects(store().reserve(first), /RECONNECT_REQUIRED/);
  await db.run(ctx => ctx.db.patch(installId, { suspendedAt: undefined }));
  const resync = (baseSha: string) => db.run(async ctx => {
    const { linkedRepo } = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: baseSha } });
  });
  await resync("f".repeat(40));
  const now = await cloudStore(auth as never, project).link();
  for (const link of [pin, now]) assert.deepEqual(await installStore(auth as never, project, ownerId, link).reserve(first), saved,
    "A change to the code alone reuses the same install");
  await assert.rejects(installStore(auth as never, project, ownerId, { ...pin, rootPath: "other" }).reserve(first), /LINK_CHANGED/);
  await resync(pin.baseSha);

  const secondId = await db.run(async ctx => {
    const { ownerId, linkedRepo } = (await ctx.db.get(projectId))!;
    return ctx.db.insert("projects", { ownerId, linkedRepo, name: "Other", slug: "other", color: "#123",
      status: "active", visibility: "private", createdAt: 1, updatedAt: 1 });
  });
  const second = installStore(auth as never, { ...project, projectId: secondId }, ownerId, pin);
  const unfinished = (await second.reserve(first))!;
  assert(!unfinished.ready && unfinished.drive !== writer.drive);
  await tick(5 * 60_000);
  assert(cleanup.has(unfinished.drive), "Crashed writer is reaped");
  assert.deepEqual(await store().reserve(first), saved);

  // Even a new authorized owner of the same project and GitHub installation
  // must start from a different drive.
  const before = (await second.reserve(first))!;
  await second.finish(before.drive, receipt);
  await db.run(async ctx => {
    const installation = (await ctx.db.get(installId))!;
    await ctx.db.insert("githubInstallations", { userId: otherId, installationId: installation.installationId,
      accountLogin: installation.accountLogin, accountType: "User", ownAccount: true, repositorySelection: "selected",
      permissionsSnapshot: { contents: "read", metadata: "read" }, createdAt: 1, updatedAt: 1 });
    await ctx.db.patch(secondId, { ownerId: otherId });
  });
  await assert.rejects(second.reserve(first), /FORBIDDEN/);
  const newOwner = installStore(other as never, { ...project, projectId: secondId }, otherId, pin);
  const after = (await newOwner.reserve(first))!;
  assert(!after.ready && after.drive !== before.drive && after.drive !== writer.drive);
  await other.mutation(api.projects.deleteProject, { projectId: secondId });
  await assert.rejects(newOwner.finish(after.drive, receipt), /FORBIDDEN/);
  await tick(5 * 60_000);
  assert(cleanup.has(before.drive) && cleanup.has(after.drive), "Deletion also covers in-flight writers");

  const replacement = (await store().reserve(changed))!;
  assert(!replacement.ready && replacement.drive !== writer.drive);
  await store().finish(writer.drive);
  await store().finish(writer.drive, receipt);
  await tick(1);
  assert(cleanup.has(writer.drive));
  assert.equal((await active())[0].drive, replacement.drive);
  await store().finish(replacement.drive, { ...receipt, bytes: maxArchiveBytes + 1 });
  assert.equal((await active()).length, 0);
  const last = (await store().reserve(first))!;
  await store().finish(last.drive, receipt);
  await tick(installLifetime + 10);
  assert(cleanup.has(last.drive) && cleanup.has(replacement.drive));
  assert.equal((await rows()).length, 0);

  const final = (await store().reserve(changed))!;
  await store().finish(final.drive, receipt);
  busy = true;
  assert.deepEqual(await auth.mutation(api.projects.deleteProject, { projectId }), { deleted: true });
  assert.equal((await active()).length, 0);
  await assert.rejects(store().finish(final.drive, receipt), /FORBIDDEN/);
  await tick(10);
  assert(!cleanup.has(final.drive));
  assert(!JSON.stringify(await rows()).includes(projectId));
  busy = false;
  await tick(15 * 60_000);
  assert(cleanup.has(final.drive));
  assert.equal(attempts.filter(name => name === final.drive).length, 2);
  assert.equal((await rows()).length, 0);
});

test("two simultaneous Vite opens build once each, then reuse until the raw lock changes", async t => {
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  process.env.STUDIO_EDITOR_SAVED_INSTALLS = "1";
  process.env.SITE_URL = site;
  await buildEditorRunner(process.cwd());
  // Hold Convex's expiry timers. The two real npm installs and builds still run concurrently.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  answerFetch(t, async () => new Response(null, { status: 204 }));
  const { files, file } = fixture("vite");
  const commit = "a".repeat(40), repo = "test/vite";
  const { auth, project, ownerId } = await testStore(commit, repo);
  const pin = await cloudStore(auth as never, project).link();
  const installs = installStore(auth as never, project, ownerId, pin);
  const drives = mkdtempSync(join(tmpdir(), "studio-vite-drives-"));
  t.after(() => rmSync(drives, { recursive: true, force: true }));
  const open = async () => {
    let stats!: BuildTimes;
    const { html } = await testBuild({ files, rootPath: "", repo, commit, wanted: { file }, installs },
      [], /private-value/, { drives, framework: "vite", measure: times => { stats = times; } });
    return { html, ...stats };
  };
  const pair = await Promise.all([open(), open()]);
  assert(pair.every(build => build.appMs > 0 && !build.hit && build.html.includes("Spring sencha")));
  assert.equal(pair.filter(build => build.saveMs > 0).length, 1);
  assert.equal(readdirSync(drives).length, 1);

  files[file] = Buffer.from(files[file].toString().replaceAll("Spring sencha", "Autumn tea"));
  const edit = await open();
  assert(edit.hit && !edit.appMs && edit.html.includes("Autumn tea") && !edit.html.includes("Spring sencha"));

  files["package-lock.json"] = Buffer.from(files["package-lock.json"] + "\n");
  const changed = await open();
  assert(!changed.hit && changed.appMs > 0 && changed.saveMs > 0);
  assert.equal(readdirSync(drives).length, 2, "A new generation was written");
  assert((await open()).hit);
});
