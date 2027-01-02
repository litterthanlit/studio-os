/** In-memory Convex functions and storage only. Never connect to a real project. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { build } from "esbuild";
import { api, internal } from "../../convex/_generated/api";
import type { MutationCtx } from "../../convex/_generated/server";
import type { Id } from "../../convex/_generated/dataModel";
import { deleteProject, expireUnfinishedImport, purgeDeletedProjectBatch } from "../../convex/projects";
import {
  deleteProject as deleteBrowserProject,
  getProjectById,
  LOCAL_PROJECT_SAVE_ERROR,
  localProjectRemovalCheck,
  saveProject,
} from "../../lib/project-store";
import { analyzeRepoFiles } from "../../lib/repo/analyze-repo";
import { createProjectFromAnalysis } from "../../lib/repo/create-project-from-analysis";
import { resyncProject } from "../../lib/repo/resync-project";
import { setupErrorFrom } from "../../lib/repo/setup-requests";
import { createEmptyCanvas } from "../../lib/canvas/unified-canvas-state";
import { answerFetch, stopClock, testStore } from "../cloud/test-store";
import { launchBrowser } from "./browser";

function guestStorage(t: TestContext) {
  const entries = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage, dispatchEvent() {} } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  return { entries, localStorage };
}

test("local tabs retain their project across edits but recognize replacement within a single clock tick", t => {
  const { entries } = guestStorage(t);
  const project = { id: "tea", name: "Tea", brief: "", color: "#222222", createdAt: "2026-03-01T00:00:00.000Z" };
  entries.set("studio-os:projects", JSON.stringify([project]));
  const legacyRemoved = localProjectRemovalCheck(project.id)!;
  assert(saveProject({ ...project, name: "Renamed" }));
  assert.equal(legacyRemoved(), false, "Editing a legacy card preserves its identity");
  assert(deleteBrowserProject(project.id));
  assert(saveProject(project));
  assert.equal(legacyRemoved(), true, "A new project must not revive the legacy tab");
  const removed = localProjectRemovalCheck(project.id)!;
  assert(saveProject({ ...project, brief: "Edited" }));
  assert.equal(removed(), false);
  assert(deleteBrowserProject(project.id));
  assert(saveProject(project));
  assert.equal(removed(), true, "Two new projects can also share the same creation time");
});

test("Re-sync cannot join a different project with the same name", async t => {
  const linkedRepo = { source: "github" as const, fullName: "owner/tea", githubRepoId: 7, installationId: 11 };
  const failure = Promise.withResolvers<Response>();
  const request = answerFetch(t, () => failure.promise);
  const sync = (convexProjectId: string) => resyncProject({ id: "tea", convexProjectId, linkedRepo }, { convex: null });
  const first = sync("old"), second = sync("new");
  failure.resolve(Response.json({}, { status: 502 }));
  const results = await Promise.allSettled([first, second]);
  assert.notEqual(first, second, "The new project needs its own request");
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(results.map(r => r.status), ["rejected", "rejected"]);
});

test("Re-sync cannot leave a caller waiting for capture once the shared save starts", async t => {
  guestStorage(t);
  const analysis = analyzeRepoFiles({
    source: "github", fullName: "owner/tea", ref: "b".repeat(40),
    githubRepoId: 7, installationId: 11, rootPath: "", defaultBranch: "main",
    files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
  });
  const read = Promise.withResolvers<Response>();
  const fetcher = answerFetch(t, () => read.promise);
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const saving: string[] = [], warnings: string[] = [];
  const project = { id: "tea", convexProjectId: "cloud", linkedRepo: analysis.linkedRepo };
  const join = (name: string, signal?: AbortSignal) => resyncProject(project, {
    signal, applyCanvas: () => createEmptyCanvas(),
    convex: { mutation: async () => { started.resolve(); await finish.promise; } } as never,
    onSaving: () => saving.push(name),
    onWarnings: items => { if (items.length) warnings.push(name); },
  });
  const left = new AbortController();
  const first = join("canvas");
  assert.equal(first, join("closed", left.signal));
  assert.equal(first, join("settings"));
  left.abort();
  assert.deepEqual(saving, []);
  read.resolve(Response.json({ analysis, appRoots: [], previewUrl: null }));
  await started.promise;
  assert.equal(first, join("reopened"));
  const beforeReply = [...saving];
  finish.resolve();
  assert.equal(await first, "applied");
  assert.equal(fetcher.mock.callCount(), 1);
  assert.deepEqual(beforeReply, ["canvas", "settings", "reopened"]);
  assert.deepEqual(saving, beforeReply);
  assert.deepEqual(warnings, beforeReply);
});

test("Re-sync cannot start a write if its last warning closed the project", async t => {
  guestStorage(t);
  const analysis = analyzeRepoFiles({
    source: "github", fullName: "owner/tea", ref: "b".repeat(40),
    githubRepoId: 7, installationId: 11, rootPath: "", defaultBranch: "main",
    files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
  });
  answerFetch(t, async () => Response.json({ analysis, appRoots: [], previewUrl: null }));
  const controller = new AbortController();
  let changes = 0;
  const result = await resyncProject({ id: "tea", convexProjectId: "cloud", linkedRepo: analysis.linkedRepo }, {
    applyCanvas: () => { ++changes; return createEmptyCanvas(); },
    convex: { mutation: async () => { ++changes; } } as never,
    signal: controller.signal, onWarnings: () => controller.abort(),
  });
  assert.equal(result, "aborted");
  assert.equal(changes, 0);
});

for (const failed of [false, true]) {
  test(`Re-sync cannot abandon or duplicate an in-flight save after leaving the page (failed: ${failed})`, async t => {
    guestStorage(t);
    const analysis = analyzeRepoFiles({
      source: "github", fullName: "owner/tea", ref: "b".repeat(40),
      githubRepoId: 7, installationId: 11, rootPath: "", defaultBranch: "main",
      files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
    });
    answerFetch(t, async () => Response.json({ analysis, appRoots: [], previewUrl: null }));
    const controller = new AbortController();
    const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    let merges = 0, writes = 0;
    const project = { id: "tea", convexProjectId: "cloud", linkedRepo: analysis.linkedRepo };
    const options = {
      applyCanvas: () => { ++merges; return createEmptyCanvas(); },
      convex: { mutation: async () => { ++writes; started.resolve(); await finish.promise; } } as never,
    };
    const first = resyncProject(project, { ...options, signal: controller.signal });
    await started.promise;
    controller.abort();
    const second = resyncProject(project, options);
    const results = Promise.allSettled([first, second]);
    if (failed) finish.reject(new Error("PRIVATE backend details"));
    else finish.resolve();
    for (const result of await results) {
      if (failed) {
        assert.equal(result.status, "rejected", "The live canvas changed. A failed save cannot report a clean cancellation.");
        const issue = setupErrorFrom(result.reason);
        assert.match(issue.message, /sav.*try again/i);
        assert.doesNotMatch(issue.message, /PRIVATE/);
      } else {
        assert.deepEqual(result, { status: "fulfilled", value: "applied" });
      }
    }
    assert.equal(first, second);
    assert.equal(merges, 1);
    assert.equal(writes, 1);
  });
}

for (const timing of ["before the read", "during the read", "during an online save"]) {
  test("Re-sync cannot update a replacement project " + timing, async t => {
    const { entries } = guestStorage(t);
    const analysis = analyzeRepoFiles({
      source: "github", fullName: "owner/tea", ref: "b".repeat(40),
      githubRepoId: 7, installationId: 11, rootPath: "", defaultBranch: "main",
      files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
    });
    const cloud = timing === "during an online save";
    const card = { id: "tea", name: "Tea", brief: "Mine", color: "#222222", createdAt: "2026-03-01T00:00:00.000Z",
      linkedRepo: { ...analysis.linkedRepo, lastSyncedRef: "a".repeat(40) } };
    assert(saveProject(cloud ? { ...card, convexProjectId: "old" } : card));
    const original = getProjectById(card.id)!;
    let expected: Map<string, string> | undefined;
    function replace() {
      assert(deleteBrowserProject(card.id));
      assert(saveProject(cloud ? { ...card, convexProjectId: "new" } : card));
      entries.set("studio-os:canvas-v3:tea", "The replacement canvas");
      expected = new Map(entries);
    }
    if (timing === "before the read") replace();
    let calls = 0, merges = 0;
    answerFetch(t, async () => {
      ++calls;
      if (timing === "during the read") replace();
      return Response.json({ analysis, appRoots: [], previewUrl: null });
    });
    const run = resyncProject(original, {
      convex: cloud ? { mutation: async () => { replace(); } } as never : null,
      applyCanvas: () => { ++merges; return createEmptyCanvas(); },
    });
    if (cloud) assert.equal(await run, "applied");
    else await assert.rejects(run, /project.*changed|open.*project/i);
    assert.equal(calls, timing === "before the read" ? 0 : 1);
    assert.equal(merges, cloud ? 1 : 0);
    assert.deepEqual(entries, expected, "The replacement keeps its own link, screen list and edits");
  });
}

for (const replace of [false, true]) {
  test(`local import rollback deletes only its original project (replacement: ${replace})`, async t => {
    const { entries, localStorage } = guestStorage(t);
    const card = { id: "tea", name: "Tea", brief: "Mine", color: "#222222", createdAt: "2026-03-01T00:00:00.000Z" };
    const body = "studio-os:canvas-v3:tea";
    t.mock.method(localStorage, "setItem", (key: string, value: string) => {
      if (key !== "studio-os:project-state:tea") return entries.set(key, value);
      if (replace) {
        entries.set("studio-os:projects", JSON.stringify([card]));
        entries.set(body, "My new project");
      }
      throw new Error("Cannot save the import");
    });
    const analysis = analyzeRepoFiles({
      source: "github", fullName: "owner/tea", ref: "a".repeat(40),
      githubRepoId: 7, installationId: 11, rootPath: "", defaultBranch: "main",
      files: [{ path: "app/page.tsx", content: "export default function Cup(){ return <h1>Tea</h1>; }" }],
    });
    await assert.rejects(createProjectFromAnalysis(analysis, { name: "Tea" }), { message: LOCAL_PROJECT_SAVE_ERROR });
    assert.deepEqual(JSON.parse(entries.get("studio-os:projects")!), replace ? [card] : []);
    assert.equal(entries.get(body), replace ? "My new project" : undefined);
  });
}

for (const failure of ["conflict backup", "tasks with a card", "tasks with metadata", "tasks with session fallback"]) {
  test(`deletion retry keeps the slug binding after a failed write to ${failure}`, t => {
    const body = "studio-os:canvas-v3:studio";
    const sync = "studio-os:canvas-v3-sync:studio";
    const backup = "studio-os:canvas-conflict-backup:studio";
    const tasks = "studio-os-tasks";
    const projects = "studio-os:projects";
    const other = { projectId: "another", text: "keep me" };
    const local = new Map([
      [body, "canvas"], [backup, "conflict"], [tasks, JSON.stringify([{ projectId: "studio" }, other])],
    ]);
    const session = new Map<string, string>();
    const meta = JSON.stringify({ revision: 1, savedAt: 1, cloudId: "cloud", source: "remote" });
    if (failure === "tasks with a card") local.set(projects, JSON.stringify([{ id: "studio", convexProjectId: "cloud" }]));
    else if (failure === "tasks with session fallback") session.set(sync, meta);
    else local.set(sync, meta);
    let blocked = failure === "conflict backup" ? backup : tasks;
    const write = (key: string, value?: string) => {
      if (key === blocked) {
        blocked = "";
        throw new Error("storage unavailable");
      }
      if (value === undefined) local.delete(key);
      else local.set(key, value);
    };
    const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      localStorage: { getItem: (key: string) => local.get(key) ?? null, setItem: write, removeItem: write },
      sessionStorage: { getItem: (key: string) => session.get(key) ?? null, removeItem: (key: string) => session.delete(key) },
      dispatchEvent() {},
    } });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, "window", previous);
      else Reflect.deleteProperty(globalThis, "window");
    });
    const clear = () => deleteBrowserProject("cloud", { cloudSlug: "studio" });
    if (failure === "conflict backup") assert.throws(clear, /storage unavailable/);
    else assert.equal(clear(), false);
    assert.equal(clear(), true);
    assert.equal(local.get(backup), undefined);
    assert.equal(local.get(tasks), JSON.stringify([other]));
    assert.equal(local.get(body), undefined);
    assert.equal(local.get(sync), undefined);
    assert.equal(session.get(sync), undefined);
    assert.deepEqual(JSON.parse(local.get(projects) ?? "[]"), []);
  });
}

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

test("an abandoned import releases the name and retries the first file after a storage outage", async () => {
  const { db, auth, projectId, ownerId } = await testStore("0".repeat(40));
  const linkedRepoKey = "github.com/test/flora";
  const { assetId, storageId, linkedRepo } = await db.run(async ctx => {
    await ctx.db.patch(projectId, { preparingImport: true, linkedRepoKey });
    const storageId = await ctx.storage.store(new Blob(["private work"]));
    const assetId = await ctx.db.insert("assets", { ownerId, projectId, storageId, url: "https://studio.invalid/image",
      hash: "a".repeat(64), mime: "image/png", byteSize: 12, source: "upload", createdAt: 1 });
    return { assetId, storageId, linkedRepo: (await ctx.db.get(projectId))!.linkedRepo };
  });
  const retry = { name: "Retry", slug: "flora", linkedRepo, linkedRepoKey, failIfRepoExists: true, failIfExists: true };
  await assert.rejects(auth.mutation(api.projects.upsertBySlug, retry), /PROJECT_REPO_EXISTS/);
  const queue: number[] = [];
  const expire = (expireUnfinishedImport as unknown as {
    _handler(ctx: MutationCtx, args: { projectId: Id<"projects"> }): Promise<null>;
  })._handler;
  await db.run(ctx => expire({
    ...ctx,
    storage: { ...ctx.storage, delete: async () => { throw new Error("storage unavailable"); } },
    scheduler: { ...ctx.scheduler, runAfter: async (delay, _, ...args) => {
      assert.deepEqual(args[0], { projectId });
      queue.push(delay);
      return "fixture" as Id<"_scheduled_functions">;
    } },
  }, { projectId }));
  assert(queue.length === 1 && queue[0] >= 1000, "Retry without a tight loop");
  assert.equal((await db.run(ctx => ctx.db.get(projectId)))?.status, "deleted");
  assert(await db.run(ctx => ctx.db.get(assetId)), "Keep the file ID until cleanup succeeds");
  const replacement = await auth.mutation(api.projects.upsertBySlug, retry);
  assert.notEqual(replacement, projectId);
  await db.mutation(internal.projects.purgeDeletedProjectBatch, { projectId });
  assert.equal(await db.run(ctx => ctx.storage.get(storageId)), null);
  assert.equal(await db.run(ctx => ctx.db.get(projectId)), null);
  assert.equal((await db.run(ctx => ctx.db.get(replacement)))?.status, "active");
});

test("the 61st file survives a failed cleanup batch and is retried in the background", async () => {
  const { db, auth, projectId, ownerId } = await testStore("0".repeat(40));
  await db.run(async ctx => {
    for (let i = 0; i < 61; i++) {
      const storageId = await ctx.storage.store(new Blob(["file " + i]));
      await ctx.db.insert("assets", { ownerId, projectId, storageId, url: "https://studio.invalid/image",
        hash: storageId, mime: "image/png", byteSize: 12, source: "upload", createdAt: i });
    }
  });
  // Capture scheduled runs so just the second batch can see a storage outage.
  const queue: number[] = [];
  const invoke = (action: typeof deleteProject | typeof purgeDeletedProjectBatch, fail = false) => auth.run(ctx => {
    const handler = (action as unknown as {
      _handler(ctx: MutationCtx, args: { projectId: Id<"projects"> }): Promise<unknown>;
    })._handler;
    return handler({
      ...ctx,
      storage: fail ? { ...ctx.storage, delete: async () => { throw new Error("storage unavailable"); } } : ctx.storage,
      scheduler: { ...ctx.scheduler, runAfter: async (delay, _, ...args) => {
        assert.deepEqual(args[0], { projectId });
        queue.push(delay);
        return "fixture" as Id<"_scheduled_functions">;
      } },
    }, { projectId });
  });
  await invoke(deleteProject);
  assert.equal(queue.shift(), 0);
  const last = await db.run(ctx => ctx.db.query("assets").unique());
  assert(last);
  await invoke(purgeDeletedProjectBatch, true);
  assert(queue.shift()! >= 1000, "Retry without a tight loop");
  assert(await db.run(ctx => ctx.db.get(last._id)), "Retain the storage ID for retry");
  assert(await db.run(ctx => ctx.storage.get(last.storageId).then(Boolean)));
  await assert.rejects(auth.query(api.projects.loadCanvas, { projectId }), /PROJECT_NOT_FOUND/);
  await invoke(purgeDeletedProjectBatch);
  assert.equal(queue.length, 0);
  assert.equal(await db.run(ctx => ctx.storage.get(last.storageId)), null);
  assert.equal(await db.run(ctx => ctx.db.get(projectId)), null);
});

test("only the owner can delete a project, its editor pages, frames and exclusive files", async t => {
  t.after(stopClock(t.mock.timers));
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
  assert.deepEqual((await auth.query(api.projects.listMine, {})).map(p => p._id), [sibling]);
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

/** Real Home, Owner and draft storage. The signed-in account and mutation
 * use fixtures so a test click can never reach a project outside this page. */
async function bundle() {
  const mocks: Record<string, string> = {
    "next/link": "export default 'a'",
    "next/navigation": "export const useRouter = () => ({push() {}}), useSearchParams = () => new URLSearchParams(location.search)",
    "@/components/new-project-modal": "export const useNewProjectModal = () => ({})",
    "./ProjectPlay": "export const ProjectPlay = () => null",
    "@/convex/_generated/api": `export const api = { users: { current: 'user' }, canvasPresence: {},
      projects: { getBySlug: 'get', listMine: 'list', deleteProject: 'delete' } }`,
    "@/lib/convex/is-configured": "export const isConvexConfigured = () => true",
    "convex/react": `
      export const useConvex = () => ({ url: location.origin });
      export const useConvexAuth = () => ({ isAuthenticated: !!window.account, isLoading: !!window.checking });
      export const useQueries = args => ({user: {_id: window.account}, canvas: args.canvas && window.canvasDoc});
      export const useQuery = (key, args) => args === "skip" ? undefined : key === "user" ? window.account && {_id: window.account}
        : key === "get" ? window.projects[0] ?? null : key === "list" ? window.projects : null;
      const noop = async () => {};
      const remove = async ({projectId}) => {
        window.attempts.push(projectId);
        if (window.delay) await new Promise(resolve => { window.finishDelete = resolve; });
        if (window.fail) throw new Error("CONVEX private diagnostic");
        window.removed.push(projectId);
        return { deleted: true };
      };
      export const useMutation = name => name === "delete" ? remove : noop;`,
    "@convex-dev/auth/react": "export const useAuthToken = () => window.account ? 'fixture' : null, useConvexAuth = () => ({})",
    "convex/browser": "export class ConvexHttpClient {}",
    "./Workshop": `
      import { useEffect } from "react";
      import { ownerDraft } from "./lib/editor/cloud/draft";
      export const Status = ({children}) => <main>{children}</main>;
      export function Workshop({ ownerId, query, onOpened }) {
        useEffect(() => {
          const projectId = new URLSearchParams(query).get("projectId");
          const controller = new AbortController();
          const draft = ownerDraft(ownerId, projectId, "home", () => {});
          const doc = { source: {commit: "a"}, variants: [{id:"a", edits:{}}], captures: [], active: "a" };
          draft.reserve(controller.signal).then(() => {
            if (controller.signal.aborted) return;
            onOpened();
            window.backup = text => draft.save(doc, {...doc, variants:[{id:"a", edits:{title:{style:{},text}}}]}, 1);
            window.backup("offline");
          });
          return () => { controller.abort(); window.backup?.("last save"); };
        }, [ownerId, query, onOpened]);
        return <p>Current design</p>;
      }`,
  };
  const result = await build({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {HomeClient} from "./app/(dashboard)/home/home-client";
      import {Owner} from "./app/cloud/editor/Owner";
      import {CanvasProvider, useCanvas} from "./lib/canvas/canvas-context";
      import {createEmptyCanvas, createCodeItem} from "./lib/canvas/unified-canvas-state";
      window.canvasDoc = {state: {...createEmptyCanvas(), items: [createCodeItem({id:"item", x:0, y:0})]},
        revision: 1, updatedAt: 1, lastSavedAt: 1};
      function Canvas() {
        const { savedCanvasLoaded, dispatch } = useCanvas();
        if (!savedCanvasLoaded) return null;
        return guest ? <button onClick={() => dispatch({
          type: "ADD_ITEM", item: createCodeItem({ id: "private-change", x: 0, y: 0 }),
        })}>Edit sample</button> : <p>{window.projects.length ? "Canvas loaded" : "Lookup empty"}</p>;
      }
      const guest = location.search === "?guest";
      window.account = guest ? null : "owner";
      window.attempts = [];
      window.removed = [];
      window.projects = location.search === "?missing" ? [] : [{_id:"cloud", slug:"studio", ownerId:"owner", name:"Tea", preview:{rects:[]}}];
      const root = createRoot(document.querySelector("#app"));
      window.unmount = () => root.unmount();
      window.leaveHome = () => root.render(null);
      window.show = patch => {
        Object.assign(window, patch);
        root.render(location.pathname === "/home" ? <HomeClient /> : location.pathname === "/canvas"
          ? <CanvasProvider projectId={guest ? "starter-canvas" : "studio"}><Canvas /></CanvasProvider> : <Owner query={location.search.slice(1)} />);
      };
      window.show({});
    `, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, outdir: "build/test", platform: "browser", jsx: "automatic", minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "test-projects", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => {
        if (Object.hasOwn(mocks, path)) return { path, namespace: "fixture" };
      });
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) =>
        ({ contents: mocks[path], loader: "tsx", resolveDir: process.cwd() }));
    } }],
  });
  return result.outputFiles.find(file => !file.path.endsWith(".css"))!.text;
}

const origin = "https://studio.invalid";
async function homeFixture(suite: TestContext) {
  const script = await bundle();
  const browser = await launchBrowser();
  suite.after(() => browser.close());
  async function open() {
    const home = await (await browser.newContext()).newPage();
    home.context().setDefaultTimeout(10_000);
    await home.context().route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/fixture.js") return route.fulfill({ contentType: "text/javascript", body: script });
      return route.fulfill({ contentType: "text/html", body: '<div id="app"></div><script src="/fixture.js"></script>' });
    });
    await home.goto(origin + "/home");
    const ask = () => home.getByRole("button", { name: "Delete Tea" }).click();
    const dialog = home.getByRole("dialog");
    const confirm = () => dialog.getByRole("button", { name: "Delete Project" }).click();
    return { home, dialog, ask, confirm };
  }
  return open;
}

test("a replacement account cannot see the previous project in the deletion dialog", async suite => {
  const open = await homeFixture(suite);
  for (const phase of ["confirm", "waiting", "cleanup"]) {
    await suite.test(phase, async t => {
      const { home, dialog, ask, confirm } = await open();
      t.after(() => home.context().close());
      await home.getByRole("textbox", { name: "Search projects" }).fill("Tea");
      await ask();
      if (phase === "waiting") {
        await home.evaluate("window.delay = true");
        await confirm();
        await home.waitForFunction("!!window.finishDelete");
      } else if (phase === "cleanup") {
        await home.evaluate(() => {
          const remove = Storage.prototype.removeItem;
          Storage.prototype.removeItem = function(item) {
            if (item === "studio-os:canvas-v3:cloud") throw new Error("storage offline");
            remove.call(this, item);
          };
        });
        await confirm();
        await dialog.getByRole("alert").waitFor();
      }
      await home.evaluate(`window.show({account:"visitor",projects:[
        {_id:'other', ownerId:'visitor', name:'Cake', slug:'cake', preview:{rects:[]}}]})`);
      await home.waitForFunction(() => document.body.innerText.includes("Cake") || document.body.innerText.includes("No projects match"));
      assert.doesNotMatch(await home.locator("body").innerText(), /Tea/);
      assert.equal(await home.locator('input[placeholder="Search projects"]').inputValue(), "");
      assert.equal(await dialog.getByRole("button", { name: /Delete Project|Try again/ }).count(), 0);
      if (phase === "waiting") {
        await home.evaluate("window.finishDelete()");
        await home.waitForFunction("window.removed.length === 1");
      }
      await home.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await home.getByRole("button", { name: "Delete Cake" }).click();
      assert.match(await dialog.innerText(), /Cake/);
      assert.doesNotMatch(await dialog.innerText(), /Tea/);
      assert.deepEqual(await home.evaluate("window.attempts"), phase === "confirm" ? [] : ["cloud"]);
    });
  }
});

test("Home distinguishes a project cover from saved edits and clears the label if the image fails", async suite => {
  const open = await homeFixture(suite);
  const { home } = await open();
  suite.after(() => home.context().close());
  await home.setViewportSize({ width: 390, height: 844 });
  const project = {
    _id: "cloud", ownerId: "owner", name: "Tea", slug: "studio", cloudEligible: true,
    linkedRepo: { source: "github", fullName: "flora/tea-shop" },
    preview: { rects: [], screenCount: 3, coverImageUrl: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>' },
  };
  await home.evaluate(`window.show({ projects: [${JSON.stringify(project)}] })`);
  const card = home.getByRole("listitem").filter({ hasText: "flora/tea-shop" });
  const cover = card.getByRole("img", { name: "Tea" });
  await cover.waitFor();
  await cover.evaluate(image => (image as HTMLImageElement).decode());
  assert.match(await card.innerText(), /Cover excludes drafts/);
  assert.equal(await card.getByRole("link", { name: "Open Tea" }).count(), 1);
  await cover.dispatchEvent("error");
  await cover.waitFor({ state: "detached" });
  assert.doesNotMatch(await card.innerText(), /Cover excludes drafts/);
  assert.match(await card.innerText(), /flora\/tea-shop/);
});

test("Home explains when deletion takes effect and how long a sample lasts", async suite => {
  const open = await homeFixture(suite);
  const { home, ask, dialog } = await open();
  suite.after(() => home.context().close());
  await ask();
  const warning = await dialog.innerText();
  assert.doesNotMatch(warning, /immediately/);
  assert.match(warning, /once Studio (receives|confirms)/i);
  await home.goto(origin + "/home?guest");
  await home.getByRole("button", { name: "Open starter canvas", exact: true }).waitFor();
  assert.match(await home.locator("body").innerText(), /signing out (clears|erases)/i);
});

test("Home deletes the confirmed project and only that project", async suite => {
  const open = await homeFixture(suite);
  await suite.test("keyboard focus stays in the named Delete dialog and returns to the card on Cancel", async t => {
    const { home, dialog } = await open();
    t.after(() => home.context().close());
    await home.setViewportSize({ width: 390, height: 844 });
    const trigger = home.getByRole("button", { name: "Delete Tea" });
    await trigger.focus();
    await home.keyboard.press("Enter");
    await dialog.waitFor();
    assert.equal(await home.getByRole("dialog", { name: "Delete project?" }).count(), 1);
    const focused = () => home.evaluate(() => document.activeElement?.textContent?.trim());
    assert.equal(await focused(), "Cancel");
    for (const [key, name] of [["Shift+Tab", "Delete Project"], ["Tab", "Cancel"]]) {
      await home.keyboard.press(key);
      assert.equal(await focused(), name);
    }
    await home.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await trigger.evaluate(el => el === document.activeElement));
    assert.deepEqual(await home.evaluate("window.attempts"), []);
  });
  for (const phase of ["sign-in", "project list"]) {
    await suite.test("Home never claims an empty account while waiting for " + phase, async t => {
      const { home } = await open();
      t.after(() => home.context().close());
      await home.clock.install();
      const remove = home.getByRole("button", { name: "Delete Tea" });
      await remove.waitFor();
      await home.evaluate(phase === "sign-in"
        ? "window.show({checking:true,account:null})" : "window.show({projects:undefined})");
      await remove.waitFor({ state: "hidden" });
      assert.doesNotMatch(await home.locator("body").innerText(), /Nothing here yet|Bring in your React app|Start from a repo/);
      await home.clock.fastForward(16_000);
      const retry = home.getByRole("button", { name: "Retry loading projects" });
      await retry.waitFor();
      assert.match(await home.locator("body").innerText(), /connection/i);
      await retry.focus();
      await home.keyboard.press("Enter");
      await remove.waitFor();
      assert.equal(await retry.count(), 0);
    });
  }
  await suite.test("a stalled project list clears its warning as soon as the connection returns", async t => {
    const { home } = await open();
    t.after(() => home.context().close());
    await home.clock.install();
    const remove = home.getByRole("button", { name: "Delete Tea" });
    await remove.waitFor();
    await home.evaluate("window.show({projects:undefined})");
    await remove.waitFor({ state: "hidden" });
    await home.clock.fastForward(16_000);
    await home.getByRole("button", { name: "Retry loading projects" }).waitFor();
    await home.evaluate("window.show({projects:[]})");
    await home.getByRole("button", { name: /^Start from a repo/ }).waitFor();
    assert.doesNotMatch(await home.locator("body").innerText(), /connection|Retry loading projects/i);
  });
  await suite.test("a failed request leaves the local copy intact", async t => {
    const { home, ask, confirm, dialog } = await open();
    t.after(() => home.context().close());
    await home.evaluate(() => localStorage.setItem("studio-os:canvas-v3:cloud", "keep"));
    await ask();
    assert.match(await dialog.innerText(), /in the background/i, "Large project files can outlast the first batch");
    await home.evaluate("window.fail = true");
    await confirm();
    const error = dialog.getByRole("alert");
    assert.match(await error.innerText(), /try again/i);
    assert.doesNotMatch(await error.innerText(), /convex|private/i);
    assert.equal(await home.evaluate(() => localStorage.getItem("studio-os:canvas-v3:cloud")), "keep");
  });
  for (const result of ["success", "failure", "cleanup failure"]) {
    await suite.test(`closing a stalled deletion keeps the request separate from the next dialog (${result})`, async t => {
      const { home, ask, confirm, dialog } = await open();
      t.after(() => home.context().close());
      await home.evaluate(`window.show({delay:true,projects:[...window.projects,
        {_id:'other', ownerId:'owner', name:'Cake', slug:'cake', preview:{rects:[]}}]})`);
      const key = "studio-os:canvas-v3:cloud";
      await home.evaluate(key => localStorage.setItem(key, "unsent"), key);
      await ask();
      await confirm();
      await home.waitForFunction("!!window.finishDelete");
      // Motion also uses the native document timeline. Keep it in sync with
      // performance.now() throughout this real disconnect and dialog exit.
      await new Promise(resolve => setTimeout(resolve, 16_000));
      assert.match(await dialog.innerText(), /connection/i);
      assert.match(await dialog.innerText(), /may still|won’t cancel/i);
      assert.equal(await dialog.getByRole("button", { name: /Cancel|Delete Project/i }).count(), 0);
      if (result === "failure") await home.keyboard.press("Escape");
      else await dialog.getByRole("button", { name: "Back to projects" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.match(await home.locator("body").innerText(), /Tea.*(delet|remov)|(delet|remov).*Tea/i);
      assert.equal(await home.evaluate(key => localStorage.getItem(key), key), "unsent");
      // Leaving Home and returning must not turn a queued deletion into an editable project.
      await home.evaluate("window.leaveHome()");
      await home.getByRole("heading", { name: "Projects" }).waitFor({ state: "hidden" });
      await home.evaluate("window.show({})");
      const cake = home.getByRole("button", { name: "Delete Cake" });
      await cake.waitFor();
      assert.equal(await home.getByRole("link", { name: "Open Tea" }).count(), 0);
      assert.equal(await home.getByRole("button", { name: "Delete Tea" }).count(), 0);
      await cake.click();
      await dialog.waitFor();
      if (result === "cleanup failure") await home.evaluate(key => {
        const remove = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function(item) {
          if (item === key) {
            Storage.prototype.removeItem = remove;
            throw new Error("private diagnostic");
          }
          remove.call(this, item);
        };
      }, key);
      // A late subscription and acknowledgement concern Tea alone.
      await home.evaluate(`window.show({delay:false,fail:${result === "failure"},
        projects:window.projects.filter(p => p._id === 'other' || ${result === "failure"})});
        window.finishDelete()`);
      if (result === "success") await home.waitForFunction(key => localStorage.getItem(key) === null, key);
      else await home.locator('[role="alert"]').waitFor({ state: "attached" });
      assert.match(await dialog.innerText(), /Cake/);
      assert.doesNotMatch(await dialog.innerText(), /Tea|failed|try again/i);
      await home.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      if (result !== "success") {
        const alert = home.getByRole("alert");
        assert.match(await alert.innerText(), /Tea/);
        assert.doesNotMatch(await alert.innerText(), /private|convex/i);
        assert.equal(await home.evaluate(key => localStorage.getItem(key), key), "unsent");
        if (result === "failure") {
          await home.evaluate("window.show({account:'different',projects:[]})");
          await alert.waitFor({ state: "hidden" });
          assert.doesNotMatch(await home.locator("body").innerText(), /Tea/);
        } else {
          await alert.getByRole("button", { name: /clear browser copies/i }).click();
          await dialog.getByRole("button", { name: "Try again" }).click();
          await dialog.waitFor({ state: "hidden" });
          assert.equal(await home.evaluate(key => localStorage.getItem(key), key), null);
        }
      } else {
        assert.doesNotMatch(await home.locator("body").innerText(), /Tea/);
      }
      assert.deepEqual(await home.evaluate("window.attempts"), ["cloud"]);
    });
  }
  await suite.test("a sign-out during confirmation leaves the local copy intact", async t => {
    const { home, ask, dialog } = await open();
    t.after(() => home.context().close());
    await home.evaluate(() => localStorage.setItem("studio-os:canvas-v3:cloud", "keep"));
    await ask();
    const confirm = await dialog.getByRole("button", { name: "Delete Project" }).elementHandle();
    await home.evaluate('window.show({fail:false, account:null})');
    await home.getByRole("button", { name: "Delete Tea" }).waitFor({ state: "hidden" });
    // Try even the old button from before the account changed. The new
    // dialog must not reveal the name or have a destructive control at all.
    await confirm!.evaluate(button => (button as HTMLButtonElement).click());
    assert.doesNotMatch(await dialog.innerText(), /Tea/);
    assert.equal(await dialog.getByRole("button", { name: "Delete Project" }).count(), 0);
    assert.deepEqual(await home.evaluate("window.attempts"), []);
    assert.deepEqual(await home.evaluate("window.removed"), []);
    assert.equal(await home.evaluate(() => localStorage.getItem("studio-os:canvas-v3:cloud")), "keep");
    assert.match(await dialog.getByRole("alert").innerText(), /sign in/i);
  });
  await suite.test("a cloud slug or ID matching another local project never erases it", async t => {
    const { home, ask, confirm, dialog } = await open();
    t.after(() => home.context().close());
    const local = [{ id: "studio", convexProjectId: "other" }, { id: "cloud" }];
    await home.evaluate(local => {
      localStorage.setItem("studio-os:projects", JSON.stringify(local));
      for (const id of ["studio", "other", "cloud"]) localStorage.setItem("studio-os:canvas-v3:" + id, "mine");
    }, local);
    await ask();
    await confirm();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await home.evaluate("window.removed"), ["cloud"]);
    assert.deepEqual(await home.evaluate(() => JSON.parse(localStorage.getItem("studio-os:projects")!)), local);
    for (const id of ["studio", "other", "cloud"]) {
      assert.equal(await home.evaluate(id => localStorage.getItem("studio-os:canvas-v3:" + id), id), "mine");
    }
  });
  await suite.test("a pagehide save cannot slip in between cache deletion and the removal marker", async t => {
    const { home, ask, confirm, dialog } = await open();
    t.after(() => home.context().close());
    await home.evaluate(() => {
      localStorage.setItem("studio-os:canvas-v3:cloud", "cached");
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function(key) {
        remove.call(this, key);
        if (key === "studio-os:canvas-v3:cloud" && !localStorage.getItem('studio:removed:["owner","cloud"]')) {
          localStorage.setItem(key, "old tab flush");
        }
      };
    });
    await ask();
    await confirm();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await home.evaluate(() => localStorage.getItem("studio-os:canvas-v3:cloud")), null);
  });
  await suite.test("after cloud deletion, retry just the failed browser cleanup", async t => {
    const { home, ask, confirm, dialog } = await open();
    t.after(() => home.context().close());
    const journal = 'studio:unsaved:["owner","cloud","one"]:closed';
    await home.evaluate(key => {
      localStorage.setItem(key, "draft");
      localStorage.setItem("studio-os:canvas-v3:cloud", "cached");
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function(item) {
        if (item === key) {
          Storage.prototype.removeItem = remove;
          throw new Error("storage unavailable");
        }
        remove.call(this, item);
      };
    }, journal);
    await ask();
    await confirm();
    assert.match(await dialog.getByRole("alert").innerText(), /browser.*try again/i);
    assert.equal(await home.evaluate(() => localStorage.getItem("studio-os:canvas-v3:cloud")), null);
    assert.equal(await home.evaluate(key => localStorage.getItem(key), journal), "draft");
    // The card is now gone from listMine. Keep a way to retry without
    // submitting another server request or dropping the ownership check.
    await home.evaluate("window.show({ projects: [] })");
    await home.locator('button[aria-label="Delete Tea"]').waitFor({ state: "detached" });
    assert.equal(await dialog.getByRole("button", { name: "Try again" }).count(), 1);
    await dialog.getByRole("button", { name: "Try again" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await home.evaluate("window.removed"), ["cloud"]);
    assert.equal(await home.evaluate(key => localStorage.getItem(key), journal), null);
  });
  for (const first of ["storage", "subscription", "subscription with a cached card"]) {
    await suite.test(`closing an old canvas cannot put deleted work back (${first} first)`, async t => {
      const { home, ask, confirm, dialog } = await open();
      t.after(() => home.context().close());
      const card = first === "subscription with a cached card";
      if (card) await home.evaluate(() => {
        localStorage.setItem("studio-os:projects", JSON.stringify([{ id: "studio", convexProjectId: "cloud" }]));
      });
      const canvas = await home.context().newPage();
      await canvas.goto(origin + "/canvas");
      await canvas.getByText("Canvas loaded").waitFor();
      const cached = () => home.evaluate(() => localStorage.getItem("studio-os:canvas-v3:studio"));
      assert(await cached(), "The signed-in canvas starts with a browser cache");
      await home.evaluate(() => {
        localStorage.setItem('studio:removed:["another","cloud"]', "1");
        localStorage.setItem('studio:removed:["owner","sibling"]', "1");
      });
      if (first !== "storage") {
        // The signed-in lookup can disappear before Home receives its reply.
        await canvas.evaluate("window.show({projects: []})");
      }
      await canvas.getByText(first === "storage" ? "Canvas loaded" : "Lookup empty").waitFor();
      await home.bringToFront();
      await ask();
      await confirm();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await cached(), null, "The confirmed deletion must remove the corresponding cache");
      if (card) assert.deepEqual(await home.evaluate(() => JSON.parse(localStorage.getItem("studio-os:projects")!)), []);
      await canvas.bringToFront();
      await canvas.getByRole("heading", { name: "This project was deleted" }).waitFor();
      await canvas.getByRole("link", { name: "View my projects" }).waitFor();
      await canvas.evaluate("window.unmount()");
      assert.equal(await cached(), null, "Unmount must not write a deleted canvas again");
    });
  }
  for (const lookup of ["missing", "another project with the same slug"]) {
    await suite.test(`a different account cannot relink a cached card when the lookup finds ${lookup}`, async t => {
      const { home } = await open();
      t.after(() => home.context().close());
      const card = [{ id: "studio", convexProjectId: "first" }];
      await home.evaluate(card => localStorage.setItem("studio-os:projects", JSON.stringify(card)), card);
      await home.goto(origin + "/canvas" + (lookup === "missing" ? "?missing" : ""));
      await home.getByText(lookup === "missing" ? "Lookup empty" : "Canvas loaded").waitFor();
      assert.deepEqual(await home.evaluate(() => JSON.parse(localStorage.getItem("studio-os:projects")!)), card);
    });
  }
  for (const sameTick of [false, true]) {
    await suite.test(`a stale local Delete confirmation leaves the recreated sample intact (${sameTick ? "same tick" : "later"})`, async t => {
      const { home, confirm, dialog } = await open();
      t.after(() => home.context().close());
      const other = await home.context().newPage();
      const now = Date.UTC(2026, 2, 1);
      await home.clock.setFixedTime(now);
      await home.goto(origin + "/home?guest");
      await home.getByRole("button", { name: "Open starter canvas", exact: true }).click();
      await home.getByRole("button", { name: "Delete Starter Canvas" }).click();
      await dialog.waitFor();
      const card = () => home.evaluate(() => JSON.parse(localStorage.getItem("studio-os:projects")!)[0]);
      const original = await card();
      // Both tabs use the same Playwright clock. Advance it only after the
      // first card exists so both creation-time cases are actually exercised.
      await other.clock.setFixedTime(now + (sameTick ? 0 : 1_000));
      await other.goto(origin + "/home?guest");
      await other.getByRole("button", { name: "Delete Starter Canvas" }).click();
      await other.getByRole("dialog").getByRole("button", { name: "Delete Project" }).click();
      await other.getByRole("dialog").waitFor({ state: "hidden" });
      await other.getByRole("button", { name: "Open starter canvas", exact: true }).click();
      await other.goto(origin + "/canvas?guest");
      await other.getByRole("button", { name: "Edit sample" }).click();
      const body = "studio-os:canvas-v3:starter-canvas";
      await other.waitForFunction(key => localStorage.getItem(key)?.includes("private-change"), body);
      const replacement = await card();
      assert.equal(original.createdAt === replacement.createdAt, sameTick);
      await home.bringToFront();
      await confirm();
      assert.deepEqual(await card(), replacement, "The old confirmation cannot remove the replacement card");
      assert(await home.evaluate(key => localStorage.getItem(key)?.includes("private-change"), body),
        "The old confirmation cannot remove the replacement canvas");
      assert.match(await dialog.getByRole("alert").innerText(), /changed|removed|replaced/i);
      await home.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await home.evaluate("window.removed"), []);
    });
  }
  for (const kind of ["import", "cloud"]) {
    await suite.test(`a stale local Delete confirmation cannot delete a new ${kind} under the same name`, async t => {
      const { home, ask, confirm, dialog } = await open();
      t.after(() => home.context().close());
      const original = { id: "studio", name: "Tea", color: "#222222", createdAt: "2026-03-01T00:00:00.000Z" };
      await home.evaluate(card => localStorage.setItem("studio-os:projects", JSON.stringify([card])), original);
      await home.goto(origin + "/home?guest");
      await ask();
      const replacement = { ...original, createdAt: "2026-03-02T00:00:00.000Z",
        linkedRepo: { source: "github", fullName: "studio/tea" }, ...(kind === "cloud" ? { convexProjectId: "new" } : {}) };
      const other = await home.context().newPage();
      await other.goto(origin + "/home?guest");
      await other.evaluate(card => {
        localStorage.setItem("studio-os:projects", JSON.stringify([card]));
        localStorage.setItem("studio-os:canvas-v3:studio", "new work");
        localStorage.setItem("studio-os-tasks", JSON.stringify([{ projectId: "studio", text: "keep me" }]));
      }, replacement);
      await home.bringToFront();
      await confirm();
      assert.deepEqual(await home.evaluate(() => JSON.parse(localStorage.getItem("studio-os:projects")!)), [replacement]);
      assert.equal(await home.evaluate(() => localStorage.getItem("studio-os:canvas-v3:studio")), "new work");
      assert.deepEqual(await home.evaluate(() => JSON.parse(localStorage.getItem("studio-os-tasks")!)), [{ projectId: "studio", text: "keep me" }]);
      assert.deepEqual(await home.evaluate("window.removed"), []);
      assert.match(await dialog.getByRole("alert").innerText(), /changed|removed|replaced/i);
    });
  }
  for (const order of ["close first", "reopen first", "direct link without a card"]) {
    await suite.test(`old local tabs respect deleting and recreating the sample (${order})`, async t => {
      const { home, confirm, dialog } = await open();
      t.after(() => home.context().close());
      await home.goto(origin + "/home?guest");
      const start = () => home.getByRole("button", { name: "Open starter canvas", exact: true }).click();
      const direct = order === "direct link without a card";
      if (!direct) await start();
      const canvas = await home.context().newPage();
      await canvas.goto(origin + "/canvas?guest");
      await canvas.getByRole("button", { name: "Edit sample" }).click();
      const body = "studio-os:canvas-v3:starter-canvas";
      await canvas.waitForFunction(body => localStorage.getItem(body)?.includes("private-change"), body);
      await home.bringToFront();
      if (!direct) {
        await home.getByRole("button", { name: "Delete Starter Canvas" }).click();
        await confirm();
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await home.evaluate(key => localStorage.getItem(key), body), null);
      }
      if (order === "reopen first") {
        await start();
        await canvas.getByRole("heading", { name: "This project was deleted" }).waitFor();
      }
      await canvas.evaluate("window.unmount()");
      if (order !== "reopen first") await start();
      const reopened = await home.evaluate(key => localStorage.getItem(key), body);
      assert(reopened);
      assert.equal(reopened.includes("private-change"), direct, "Only the never-deleted direct link keeps the edit");
    });
  }
  await suite.test("deleting also clears the signed-in owner's open and closed editor backups", async t => {
    const { home, ask, confirm, dialog } = await open();
    t.after(() => home.context().close());
    const editor = await home.context().newPage();
    await editor.goto(origin + "/cloud/editor?projectId=cloud");
    await editor.waitForFunction("!!window.backup");
    await home.bringToFront();
    await home.evaluate(() => {
      localStorage.setItem("studio-os:projects", JSON.stringify([{id:"studio", convexProjectId:"cloud"}]));
      localStorage.setItem("studio-os:canvas-v3:studio", "saved");
      localStorage.setItem("studio-os:canvas-guides:studio", "guides");
      localStorage.setItem("studio-os:canvas-v3:cloud", "saved");
      localStorage.setItem("studio-os:pictured:cloud", "pages");
      localStorage.setItem("studio-os:pictured:cloud-two", "pages");
      sessionStorage.setItem("studio-play:cloud:version", "1");
      for (const scope of [["owner","cloud"],["visitor","cloud"],["owner","cloud-two"]]) {
        const key = JSON.stringify([...scope, "second"]);
        sessionStorage.setItem("studio:pending:" + key, "offline");
        localStorage.setItem("studio:unsaved:" + key + ":closed", "offline");
        localStorage.setItem("studio:agreed:" + JSON.stringify(scope), "private files");
      }
    });
    const keys = () => home.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("studio:unsaved:")));
    assert.equal((await keys()).length, 4);
    await ask();
    const warning = await dialog.innerText();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await keys()).length, 4);
    await ask();
    await confirm();
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await keys()).length, 2, "Remove only the owner's journals");
    await editor.bringToFront();
    await editor.getByRole("heading", { name: "This project was deleted" }).waitFor();
    await editor.getByRole("link", { name: "View my projects" }).waitFor();
    await editor.evaluate('window.backup("late request")');
    const remaining = await home.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
    for (const scope of [["visitor", "cloud"], ["owner", "cloud-two"]]) {
      const id = JSON.stringify([...scope, "second"]);
      assert(remaining.includes("studio:pending:" + id));
      assert(remaining.includes("studio:unsaved:" + id + ":closed"));
      assert(remaining.includes("studio:agreed:" + JSON.stringify(scope)));
    }
    assert.equal((await keys()).length, 2);
    assert(!remaining.some(key => /^(studio:agreed:|studio:pending:)\["owner","cloud"[\],]|^studio-play:cloud:|^studio-os:canvas-|^studio-os:pictured:cloud$/.test(key)));
    assert(remaining.includes("studio-os:pictured:cloud-two"));
    assert.deepEqual(await editor.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("studio:"))), []);
    assert.match(warning, /unsaved.*tabs/i);
    assert.match(warning, /GitHub/i);
  });
});
