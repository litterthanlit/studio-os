import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import type { CloudStore } from "../../lib/cloud/store";

export async function testStore(baseSha: string, repo = "test/flora", rootPath = "") {
  const db = convexTest(schema, {
    "/convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "/convex/cloudSessions.ts": () => import("../../convex/cloudSessions"),
  });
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
      async read(key, byTask = false, includeFrame = false) {
        const { state, frame, ...rest } = await client.query(api.cloudSessions.read, {
          ...creds,
          key,
          byTask,
          includeFrame: !agent || includeFrame,
        });
        return {
          ...rest,
          ...(state ? { record: JSON.parse(state) } : {}),
          ...(frame ? { frame: JSON.parse(frame) } : {}),
        };
      },
      async write({ record, frame, ...args }) {
        await client.mutation(api.cloudSessions.commit, {
          ...creds,
          ...args,
          state: JSON.stringify(record),
          ...(frame ? { frame: JSON.stringify(frame) } : {}),
        });
      },
    };
  }
  return { db, projectId, project, otherId, installId, store };
}
