import assert from "node:assert/strict";
import { mock } from "node:test";
import { convexTest } from "convex-test";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import type { ReferenceItem } from "../../lib/canvas/unified-canvas-state";
import type { RenderInput } from "../../lib/cloud/types";
import { analyzeRepoFiles } from "../../lib/repo/analyze-repo";
import { createProjectFromAnalysis, saveRepoBootstrap } from "../../lib/repo/create-project-from-analysis";
import { filterAllowlistedPaths } from "../../lib/repo/repo-file-filter";
import { withTestExpiry } from "../cloud/test-store";
import type { ScreenCase } from "./journey-apps";

// convex-test starts transactions against a process-wide database. Keep it
// alive for earlier imports' expiry jobs, with a fresh owner and grant per app.
const db = convexTest(schema, {
  "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "/convex/editorDesigns.ts": () => import("../../convex/editorDesigns"),
  "/convex/githubRepos.ts": () => import("../../convex/githubRepos"),
  "/convex/projects.ts": () => import("../../convex/projects"),
  "/convex/users.ts": () => import("../../convex/users"),
});
const serviceSecret = (process.env.CONVEX_INTERNAL_API_SECRET = crypto.randomUUID());
let nextGithubId = 1;

/** Only identity and the GitHub App grant are fixtures. Import from the pinned
 * archive through the file selector, analyzer, project bootstrap and canvas save. */
export async function importProject(
  { repo, commit, root = "", route }: ScreenCase,
  files: RenderInput["files"],
  capture: () => Promise<ReferenceItem[]>,
) {
  const userId = await db.run(ctx => ctx.db.insert("users", { status: "active" }));
  const auth = db.withIdentity({ subject: userId });
  const installationId = nextGithubId++, githubRepoId = nextGithubId++;
  await auth.mutation(api.githubRepos.upsertInstallationForServer, {
    serviceSecret, userId, installationId, accountLogin: repo.split("/")[0], accountType: "User",
    ownAccount: true, repositorySelection: "selected", permissionsSnapshot: { contents: "read", metadata: "read" },
  });

  function analyze(snapshot: RenderInput["files"], ref: string) {
    const allPaths = Object.keys(snapshot);
    const { selected } = filterAllowlistedPaths(allPaths, root);
    return analyzeRepoFiles({
      source: "github", fullName: repo, defaultBranch: "main", rootPath: root, ref,
      githubRepoId, installationId, allPaths,
      files: selected.map(path => ({ path, content: Buffer.from(snapshot[path]).toString("utf8") })),
    });
  }
  const analysis = analyze(files, commit);
  let items: ReferenceItem[] = [];
  const { projectId: slug } = await withTestExpiry(() => createProjectFromAnalysis(analysis, {
    convex: auth as never, expectedOwnerId: userId, failIfRepoExists: true, references: async () => {
      items = await capture();
      return items;
    },
  }), 4 * 60_000);
  const row = await auth.query(api.projects.getBySlug, { slug });
  assert(row);
  const projectId = row._id;
  const snapshot = await auth.query(api.githubRepos.getProjectRepoSnapshot, { projectId });
  assert(snapshot);
  assert.equal(snapshot.linkedRepo?.lastSyncedRef, commit);
  assert.deepEqual(snapshot.routes, analysis.routes);
  if (route) assert(snapshot.routes.some(it => it.path === route), "Import did not discover " + route);
  console.log("Imported", repo, analysis.framework, analysis.tailwindVersion, route ?? "component");
  const resync = (updated: RenderInput["files"], tip: string) =>
    saveRepoBootstrap(auth as never, projectId, analyze(updated, tip));
  return { auth, resync, project: { projectId, serviceSecret }, projectId, items, slug };
}

/** Reproduce an earlier app's five-minute expiry during a later journey.
 * Advance only the local imports, before launching builds or the browser. */
export async function checkImportExpiry(app: ScreenCase, files: RenderInput["files"]) {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = await importProject(app, files, async () => []);
    const second = await importProject({ ...app, repo: app.repo + "-second" }, files, async () => []);
    await second.auth.finishAllScheduledFunctions(() => mock.timers.tick(5 * 60_000));
    const jobs = await second.auth.run(ctx => ctx.db.system.query("_scheduled_functions").collect());
    const expiries = jobs.filter(job => job.name === "projects:expireUnfinishedImport");
    assert.deepEqual(expiries.map(job => job.state.kind), ["success", "success"]);
    for (const { auth, projectId } of [first, second]) {
      const mine = await auth.query(api.projects.listMine, {});
      assert.deepEqual(mine.map(project => project._id), [projectId], "Each owner keeps only their own import");
    }
  } finally { mock.timers.reset(); }
}
