/** In-memory Convex functions and storage only. Never connect to a real project. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import type { MutationCtx } from "../../convex/_generated/server";
import type { Id } from "../../convex/_generated/dataModel";
import { deleteProject } from "../../convex/projects";
import { testStore } from "../cloud/test-store";

test("a failed file deletion cannot leave a public file behind and report success", async () => {
  const { db, auth, projectId, ownerId } = await testStore("0".repeat(40));
  const asset = await db.run(async ctx => {
    const storageId = await ctx.storage.store(new Blob(["private work"]));
    return ctx.db.insert("assets", { ownerId, projectId, storageId, url: "https://studio.invalid/image",
      hash: "a".repeat(64), mime: "image/png", byteSize: 12, source: "upload", createdAt: 1 });
  });
  // Use the real transaction but make the storage provider fail on delete.
  const remove = (deleteProject as unknown as {
    _handler(ctx: MutationCtx, args: { projectId: Id<"projects"> }): Promise<unknown>;
  })._handler;
  await assert.rejects(auth.run(ctx => remove({
    ...ctx, storage: { ...ctx.storage, delete: async () => { throw new Error("storage unavailable"); } },
  }, { projectId })), /storage unavailable/);
  assert.equal((await db.run(ctx => ctx.db.get(projectId)))?.status, "active");
  assert(await db.run(ctx => ctx.db.get(asset)), "The storage link survives for retry");
  assert.deepEqual(await auth.mutation(api.projects.deleteProject, { projectId }), { deleted: true });
  assert.equal(await db.run(ctx => ctx.db.get(asset)), null);
});

test("only the owner can delete a project, its editor pages, frames and exclusive files", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { db, auth, projectId, ownerId, otherId, installId } = await testStore("0".repeat(40));
  const { sibling, shared, exclusive, capture } = await db.run(async ctx => {
    const sibling = await ctx.db.insert("projects", { ownerId, slug: "sibling", name: "Sibling", status: "active",
      visibility: "private", color: "#123", createdAt: 1, updatedAt: 1 });
    const shared = await ctx.storage.store(new Blob(["reused"]));
    const exclusive = await ctx.storage.store(new Blob(["exclusive"]));
    const capture = await ctx.storage.store(new Blob(["capture"]));
    for (const [id, storageId] of [[projectId, exclusive], [projectId, shared], [sibling, shared]] as const) {
      await ctx.db.insert("assets", { ownerId, projectId: id, storageId, url: "https://studio.invalid/image",
        hash: storageId, mime: "image/png", byteSize: 12, source: "upload", createdAt: 1 });
    }
    await ctx.db.insert("captures", { projectId, storageId: capture, role: "current-screen", createdAt: 1,
      metadata: { version: 1, scope: "viewport", stateKey: "home", width: 10, height: 10, dpr: 1,
        scrollX: 0, scrollY: 0, pixelWidth: 10, pixelHeight: 10, sha256: "c".repeat(64) } });
    for (const id of [projectId, sibling]) {
      await ctx.db.insert("cloudFrames", { projectId: id, sessionId: "session", frame: "preview" });
      await ctx.db.insert("editorDesigns", { projectId: id, designId: "one", kind: "component", revision: 1,
        selection: null, updatedAt: 1 });
      await ctx.db.insert("editorDesignStates", { projectId: id, designId: "one", state: "edit" });
      for (let part = 0; part < 14; part++) await ctx.db.insert("editorPages", {
        projectId: id, designId: "one", page: "page", part, last: part === 13, text: "page fragment",
      });
    }
    return { sibling, shared, exclusive, capture };
  });
  await assert.rejects(db.withIdentity({ subject: otherId }).mutation(api.projects.deleteProject, { projectId }), /PROJECT_FORBIDDEN/);
  assert.deepEqual(await auth.mutation(api.projects.deleteProject, { projectId }), { deleted: true });
  await assert.rejects(auth.query(api.projects.loadCanvas, { projectId }), /PROJECT_NOT_FOUND/);
  assert.equal((await db.run(ctx => ctx.db.get(projectId)))?.status, "deleted", "Large projects purge in batches");
  await db.finishAllScheduledFunctions(() => t.mock.timers.tick(1));
  await db.run(async ctx => {
    assert.equal(await ctx.db.get(projectId), null);
    for (const table of ["assets", "editorDesigns", "editorDesignStates", "editorPages", "cloudFrames"] as const) {
      const rows = await ctx.db.query(table).collect();
      assert.equal(rows.length, table === "editorPages" ? 14 : 1);
      assert(rows.every(row => row.projectId === sibling));
    }
    assert.equal(await ctx.db.query("captures").first(), null);
    assert.equal(await ctx.storage.get(capture), null);
    assert.equal(await ctx.storage.get(exclusive), null);
    assert.equal(await (await ctx.storage.get(shared))?.text(), "reused");
    assert(await ctx.db.get(installId), "Deleting one project preserves the GitHub connection");
  });
  assert.deepEqual(await auth.mutation(api.projects.deleteProject, { projectId }), { deleted: false });
});
