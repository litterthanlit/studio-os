import { cloudTarget } from "../../lib/cloud/approval-target";
import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import type { CloudStore } from "../../lib/cloud/store";

// convex-test implements capture and incomplete-import expiry with real Node timers.
// Keep the scheduled work but let a finished process exit. The rollback suite
// explicitly advances the clock and asserts what the expiry handler does.
export async function withTestExpiry<T>(save: () => Promise<T>, minimumDelay = 23 * 60 * 60 * 1000) {
  const nativeTimeout = globalThis.setTimeout;
  globalThis.setTimeout = new Proxy(nativeTimeout, {
    apply(timer, receiver, args) {
      const handle = Reflect.apply(timer, receiver, args);
      if (args[1] >= minimumDelay) handle.unref();
      return handle;
    },
  });
  try { return await save(); }
  finally { globalThis.setTimeout = nativeTimeout; }
}

export function testDatabase() {
  return convexTest(schema, {
    "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "/convex/captures.ts": () => import("../../convex/captures"),
    "/convex/approvals.ts": () => import("../../convex/approvals"),
    "/convex/editorDesigns.ts": () => import("../../convex/editorDesigns"),
    "/convex/editorInstalls.ts": () => import("../../convex/editorInstalls"),
    "/convex/projects.ts": () => import("../../convex/projects"),
    "/convex/cloudSessions.ts": () => import("../../convex/cloudSessions"),
  });
}

export async function testStore(baseSha: string, repo = "test/flora", rootPath = "", db = testDatabase()) {
  const serviceSecret = (process.env.CONVEX_INTERNAL_API_SECRET = crypto.randomUUID());

  const { ownerId, otherId, projectId, installId } = await db.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", { status: "active" });
    const otherId = await ctx.db.insert("users", { status: "active" });
    const projectId = await ctx.db.insert("projects", {
      ownerId,
      name: repo,
      slug: "flora",
      color: "#123",
      visibility: "private",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
      linkedRepo: {
        source: "github",
        installationId: 17,
        fullName: repo,
        rootPath,
        defaultBranch: "main",
        githubRepoId: 20,
        lastSyncedRef: baseSha,
      },
    });
    const installId = await ctx.db.insert("githubInstallations", {
      userId: ownerId,
      installationId: 17,
      accountLogin: repo.split("/")[0],
      accountType: "User",
      ownAccount: true,
      permissionsSnapshot: { contents: "read", metadata: "read" },
      repositorySelection: "selected",
      createdAt: 1,
      updatedAt: 1,
    });
    return { ownerId, otherId, projectId, installId };
  });
  const auth = db.withIdentity({ subject: ownerId });
  const project = { projectId, serviceSecret };
  function store(agent: boolean): CloudStore {
    const client = agent ? db : auth;
    const creds = agent ? { ...project, actingUserId: ownerId } : project;
    return {
      async recent() {
        return client.query(api.cloudSessions.recent, creds);
      },
      matching(args) {
        return client.query(api.cloudSessions.matching, { ...creds, ...args });
      },
      async read(key, byTask = false, includeFrame = false, includeChoices = false, captureId) {
        const { state, frame, choices, ...rest } = await client.query(api.cloudSessions.read, {
          ...creds,
          key,
          byTask, includeChoices, ...(captureId ? { captureId } : {}),
          includeFrame: !agent || includeFrame,
        });
        return {
          ...rest,
          ...(choices ? { choices: JSON.parse(choices) } : {}),
          ...(state ? { record: JSON.parse(state) } : {}),
          ...(frame ? { frame: JSON.parse(frame) } : {}),
        };
      },
      async write({ record, frame, ...args }) {
        const targetCaptureId = record.session.approval && frame
          ? await withTestExpiry(async () => client.action(api.captures.save, {
              projectId: creds.projectId, ...await cloudTarget(record.session.sessionId, frame),
            }))
          : undefined;
        await client.mutation(api.cloudSessions.commit, {
          ...(targetCaptureId ? {targetCaptureId} : {}),
          ...creds,
          ...args,
          state: JSON.stringify(record),
          ...(frame ? { frame: JSON.stringify(frame) } : {}),
        });
      },
    };
  }
  return { db, auth, projectId, project, ownerId, otherId, installId, store };
}
