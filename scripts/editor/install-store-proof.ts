/** Real owner checks, transactions and scheduled jobs.
 * The deployment URL and Vercel Drives are simulated. No live requests. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import { deletionHeader, installLifetime, maxArchiveBytes } from "../../lib/editor/cloud/install";
import { cloudStore, installStore } from "../../lib/editor/cloud/store";
import { testStore } from "../cloud/test-store";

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
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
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
    t.mock.timers.tick(ms);
    await db.finishInProgressScheduledFunctions();
    t.mock.timers.tick(1);
    await db.finishInProgressScheduledFunctions();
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
