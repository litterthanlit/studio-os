/** Two tabs of one account. Delay only the response after the real mutation commits. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { createBlankProjectWithUniqueSlug } from "../../components/new-project/ExistingRepoView";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { withDecodedCanvasState } from "../../lib/canvas/canvas-state-codec";
import { createEmptyCanvas, loadSavedUnifiedCanvas, saveUnifiedCanvas } from "../../lib/canvas/unified-canvas-state";
import { getProjectById, saveProject } from "../../lib/project-store";
import { analyzeRepoFiles } from "../../lib/repo/analyze-repo";
import { createProjectFromAnalysis, extractExistingRepoProject } from "../../lib/repo/create-project-from-analysis";
import { setupErrorFrom } from "../../lib/repo/setup-requests";
import { stopClock } from "../cloud/test-store";

const slug = "travel";
const ownerInput = analyzeRepoFiles({
  source: "github", fullName: "owner/travel", ref: "a".repeat(40),
  githubRepoId: 7, installationId: 11, rootPath: "", defaultBranch: "main",
  files: [
    { path: "package.json", content: JSON.stringify({ name: slug, dependencies: { next: "16.0.0" } }) },
    { path: "app/page.tsx", content: "export default function Trips(){ return <h1>Trips</h1>; }" },
  ],
});

function storage() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; }, key: (n: number) => [...values.keys()][n] ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key) ?? null, removeItem: (key: string) => values.delete(key),
  };
}

async function setup(t: TestContext) {
  t.after(stopClock(t.mock.timers));
  const db = convexTest(schema, {
    "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "/convex/projects.ts": () => import("../../convex/projects"),
    "/convex/githubRepos.ts": () => import("../../convex/githubRepos"),
    "/convex/users.ts": () => import("../../convex/users"),
  });
  const user = await db.run(ctx => ctx.db.insert("users", { status: "active" }));
  const owner = db.withIdentity({ subject: user });
  const localStorage = storage();
  const window = Object.assign(new EventTarget(), { localStorage, sessionStorage: storage() });
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "localStorage");
  });
  const expire = () => db.finishAllScheduledFunctions(() => t.mock.timers.tick(30 * 60 * 1000));
  const run = (after: (name: string, id: Id<"projects">) => Promise<void>, signal?: AbortSignal, beforeSave?: () => void,
    options: { name?: string; failIfRepoExists?: boolean; onPublished?: (id: Id<"projects">) => void; onRecovered?: () => void;
      onConfirm?: () => void } = {}) => {
    const client = {
      async query(fn: FunctionReference<"query">, args: Record<string, unknown>) {
        const result = await owner.query(fn, args);
        if (getFunctionName(fn) === "projects:loadCanvas") beforeSave?.();
        if (getFunctionName(fn) === "projects:getBySlug") options.onConfirm?.();
        return result;
      },
      async mutation(fn: FunctionReference<"mutation">, args: Record<string, unknown>) {
        const name = getFunctionName(fn);
        const result = await owner.mutation(fn, args).catch(err => {
          if (err instanceof ConvexError && typeof err.data === "string") throw new ConvexError(JSON.parse(err.data));
          throw err;
        });
        if (name !== "users:storeCurrent") await after(name, name === "projects:upsertBySlug" ? result : args.projectId);
        return result;
      },
    };
    return createProjectFromAnalysis(ownerInput, {
      convex: client as never, name: "Travel", expectedOwnerId: user, signal, failIfRepoExists: true, ...options,
    });
  };
  return { db, owner, run, expire };
}

for (const length of [79, 80]) {
  test(`Start blank in a fresh browser keeps the suffix for names with ${length} letters`, async t => {
    const { owner } = await setup(t);
    const name = "a".repeat(length);
    const first = await owner.mutation(api.projects.upsertBySlug, { slug: name, name, brief: "Original" });
    const attempts: string[] = [];
    const second = await createBlankProjectWithUniqueSlug({
      name, baseSlug: name, takenSlugs: new Set(), color: "#222222",
      upsert(args) {
        attempts.push(args.slug);
        return owner.mutation(api.projects.upsertBySlug, args);
      },
    });
    const expected = "a".repeat(78) + "-2";
    assert.deepEqual(attempts, [name, expected]);
    assert.equal(second.slug, expected);
    assert.notEqual(second.convexProjectId, first);
    const saved = await owner.query(api.projects.getBySlug, { slug: second.slug });
    assert.equal(saved?.slug, second.slug);
    assert.equal(saved?._id, second.convexProjectId);
    assert.equal((await owner.query(api.projects.getBySlug, { slug: name }))?.brief, "Original");
  });
}

test("Start blank skips known names and offline drafts when a long suffix reaches two digits", async t => {
  const { owner } = await setup(t);
  const prefix = "b".repeat(77);
  const name = prefix + "-ab";
  const takenSlugs = new Set([name, ...Array.from({ length: 8 }, (_, i) => prefix + "-" + (i + 2))]);
  saveUnifiedCanvas(prefix + "-10", createEmptyCanvas());
  const attempts: string[] = [];
  const created = await createBlankProjectWithUniqueSlug({
    name, baseSlug: name, takenSlugs, color: "#222222",
    upsert(args) {
      attempts.push(args.slug);
      return owner.mutation(api.projects.upsertBySlug, args);
    },
  });
  assert.deepEqual(attempts, [prefix + "-11"]);
  assert.equal(created.slug, prefix + "-11");
  assert.equal((await owner.query(api.projects.getBySlug, { slug: created.slug }))?.slug, created.slug);
});

test("Repo import keeps the same suffix on a colliding 80-letter name across browser and cloud", async t => {
  const { owner, run, expire } = await setup(t);
  const name = "c".repeat(80);
  const first = await owner.mutation(api.projects.upsertBySlug, { slug: name, name });
  const { projectId } = await run(async () => {}, undefined, undefined, { name });
  await expire();
  assert.equal(projectId, "c".repeat(78) + "-2");
  const saved = await owner.query(api.projects.getBySlug, { slug: projectId });
  assert.equal(saved?.slug, projectId);
  assert.notEqual(saved?._id, first);
  assert.equal(getProjectById(projectId)?.convexProjectId, saved?._id);
});

for (const failure of ["Cancel", "dropped reply", "normal reply"]) {
  test("a second tab keeps its changes after the import commits · " + failure, async t => {
    const { owner, run, expire } = await setup(t);
    const controller = new AbortController();
    const note = "Do not replace the other tab’s work";
    let edited = false;
    const pending = run(async (name, projectId) => {
      if (name !== "projects:saveCanvas") return;
      const card = await owner.query(api.projects.getBySlug, { slug });
      assert.equal(card?._id, projectId, "A committed canvas can be opened in another tab");
      const current = await owner.query(api.projects.loadCanvas, { projectId });
      const canvas = createEmptyCanvas();
      canvas.prompt.value = note;
      await owner.mutation(api.projects.saveCanvas, {
        projectId, state: JSON.stringify(canvas), expectedRevision: current!.revision,
      });
      saveProject({ id: slug, name: "Travel", brief: "", color: "#222222", createdAt: new Date().toISOString(), convexProjectId: projectId });
      saveUnifiedCanvas(slug, canvas);
      edited = true;
      if (failure === "Cancel") controller.abort();
      if (failure === "dropped reply") throw Error("Reply lost");
    }, controller.signal);
    if (failure === "Cancel") await assert.rejects(pending, /aborted/);
    else assert.deepEqual(await pending, { projectId: slug }, "A committed save survives a lost reply");
    assert(edited);
    await expire();
    const row = await owner.query(api.projects.getBySlug, { slug });
    assert.ok(row, "The project was deleted after the second tab saved its work");
    const saved = withDecodedCanvasState(await owner.query(api.projects.loadCanvas, { projectId: row._id }));
    assert.equal((saved!.state as ReturnType<typeof createEmptyCanvas>).prompt.value, note);
    assert.equal(loadSavedUnifiedCanvas(slug)?.prompt.value, note);
  });
}

test("a rejected first canvas save leaves the reservation private", async t => {
  const { owner, run, expire } = await setup(t);
  let conflicted = false;
  await run(async (name, projectId) => {
    if (name !== "githubRepos:saveProjectRepoBootstrap") return;
    const stored = await owner.query(api.projects.loadCanvas, { projectId });
    assert(stored);
    await assert.rejects(owner.mutation(api.projects.saveCanvas, {
      projectId, state: JSON.stringify({ changed: true }), expectedRevision: stored.revision + 1,
    }), /CANVAS_REVISION_CONFLICT/);
    assert.deepEqual(await owner.query(api.projects.listMine, {}), []);
    assert.equal(await owner.query(api.projects.getBySlug, { slug }), null);
    conflicted = true;
  });
  assert(conflicted);
  await expire();
  assert.equal((await owner.query(api.projects.listMine, {})).length, 1);
});

test("unfinished projects stay private to setup until the first canvas is saved", async t => {
  const { owner, run, db } = await setup(t);
  const controller = new AbortController();
  const seen: string[] = [];
  await assert.rejects(run(async (name, projectId) => {
    if (name === "projects:deleteProject") return;
    if (name === "projects:saveCanvas") assert.fail("Cancelled before the canvas save");
    seen.push(name);
    assert.equal(await owner.query(api.projects.getBySlug, { slug }), null);
    assert.deepEqual(await owner.query(api.projects.listMine, {}), []);
    assert.deepEqual(await owner.query(api.projects.listMine, { projectId }), []);
    assert.deepEqual(await owner.query(api.projects.findByLinkedRepo, { repoKey: ownerInput.linkedRepo.repoKey! }), []);
    assert.equal(getProjectById(slug), null);
    if (name === "githubRepos:saveProjectRepoBootstrap") controller.abort();
  }, controller.signal), /aborted/);
  assert.deepEqual(seen, ["projects:upsertBySlug", "githubRepos:saveProjectRepoBootstrap"]);
  assert.deepEqual(await db.run(ctx => ctx.db.query("projects").collect()), []);
  assert.deepEqual(await db.run(ctx => ctx.db.query("repoSnapshots").collect()), []);
});

test("a duplicate import cannot open the pending project and a closed tab releases its reservation", async t => {
  const { owner, run, db, expire } = await setup(t);
  let interrupted = false;
  await assert.rejects(run(async (name) => {
    if (name !== "githubRepos:saveProjectRepoBootstrap") return;
    await assert.rejects(run(async () => {}), err => {
      const conflict = extractExistingRepoProject(err);
      assert.equal(conflict?.slug, slug);
      assert.equal(Reflect.get(conflict!, "preparing"), true, "A reserved project is not ready to open");
      return true;
    });
    await expire();
    assert.deepEqual(await db.run(ctx => ctx.db.query("projects").collect()), []);
    assert.deepEqual(await db.run(ctx => ctx.db.query("canvasDocuments").collect()), []);
    interrupted = true;
    throw Error("Tab closed");
  }), /Tab closed/);
  assert(interrupted);
  assert.deepEqual(await run(async () => {}), { projectId: slug });
  await expire();
  assert.equal((await owner.query(api.projects.listMine, {})).length, 1);
});

test("Cancel while reading the first canvas cannot publish the project", async t => {
  const { db, run } = await setup(t);
  const controller = new AbortController();
  const calls: string[] = [];
  await assert.rejects(run(async name => { calls.push(name); }, controller.signal, () => controller.abort()), /aborted/);
  assert(!calls.includes("projects:saveCanvas"), "A cancelled import must not submit another write");
  assert.deepEqual(await db.run(ctx => ctx.db.query("projects").collect()), []);
});

test("a local folder is not published during capture and cannot clean up another tab’s work", async t => {
  await setup(t);
  const controller = new AbortController();
  const note = "Local draft";
  let exposed: boolean | undefined;
  const pending = createProjectFromAnalysis(ownerInput, {
    name: "Travel", convex: null, signal: controller.signal,
    references: async () => {
      exposed = Boolean(getProjectById(slug));
      saveProject({ id: slug, name: "Other tab", brief: "", color: "#222222", createdAt: new Date().toISOString() });
      const canvas = createEmptyCanvas();
      canvas.prompt.value = note;
      saveUnifiedCanvas(slug, canvas);
      controller.abort();
      return [];
    },
  });
  await assert.rejects(pending, /aborted/);
  assert.equal(loadSavedUnifiedCanvas(slug)?.prompt.value, note);
  assert.equal(getProjectById(slug)?.name, "Other tab");
  assert.equal(exposed, false);
});

for (const loseCleanup of [false, true]) {
  test("a lost save reply recovers the exact copy, even with a missing cleanup reply · " + loseCleanup, async t => {
    const { owner, run, expire } = await setup(t);
    const opened: string[] = [];
    let recovered = 0, writes = 0, submissions = 0;
    const start = () => run(async name => {
      if (name === "projects:upsertBySlug") submissions++;
      if (name === "projects:saveCanvas" && ++writes === 1) throw Error("Reply lost");
      if (name === "projects:deleteProject" && loseCleanup) throw Error("Cleanup reply lost");
    }, undefined, undefined, {
      failIfRepoExists: false,
      onPublished: id => opened.push(id),
      onRecovered: () => { recovered++; },
    });
    // Model clicking Try again only when the first attempt reported failure.
    const result = await start().catch(() => start());
    await expire();
    const projects = await owner.query(api.projects.listMine, {});
    assert.equal(submissions, 1, "The original copy is already saved");
    assert.equal(writes, 1);
    assert.equal(projects.length, 1);
    assert.deepEqual(opened, [projects[0]._id]);
    assert.deepEqual(result, { projectId: slug });
    assert.equal(recovered, 1, "A recovered project waits for an explicit Open");
  });
}

test("a replacement under the old slug is never reported as a successful import", async t => {
  const { owner, run, expire } = await setup(t);
  const opened: string[] = [];
  let replacement;
  const result = run(async (name, projectId) => {
    if (name !== "projects:saveCanvas") return;
    await owner.mutation(api.projects.deleteProject, { projectId });
    replacement = await owner.mutation(api.projects.upsertBySlug, { name: "New project", slug });
    throw Error("Reply lost");
  }, undefined, undefined, { onPublished: id => opened.push(id) });
  await assert.rejects(result, /Reply lost/);
  await expire();
  assert(replacement);
  assert.deepEqual(opened, []);
  assert.equal((await owner.query(api.projects.getBySlug, { slug }))?._id, replacement);
});

test("losing the save, cleanup and confirmation replies directs the owner to Projects without a blind retry", async t => {
  const { owner, run, expire } = await setup(t);
  let submissions = 0;
  const opened: string[] = [];
  const result = run(async name => {
    if (name === "projects:upsertBySlug") submissions++;
    if (name === "projects:saveCanvas" || name === "projects:deleteProject") throw Error("Reply lost");
  }, undefined, undefined, {
    failIfRepoExists: false,
    onPublished: id => opened.push(id),
    onConfirm: () => { throw Error("Internal lookup failed"); },
  });
  await assert.rejects(result, err => {
    assert.deepEqual(setupErrorFrom(err), {
      action: null, message: "Studio couldn’t confirm the save. Check Projects before importing another copy.",
    });
    return true;
  });
  await expire();
  assert.equal(submissions, 1);
  assert.deepEqual(opened, []);
  assert.equal((await owner.query(api.projects.listMine, {})).length, 1);
});
