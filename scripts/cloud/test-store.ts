import type { mock, TestContext } from "node:test";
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

/** Stops the clock until the returned function runs. The test database declares these globals itself, so the clock's own
 * reset puts that declaration back and leaves the stopped timer in it. Every later wait in the process would then hang. */
export function stopClock(timers: typeof mock.timers, apis: ("setTimeout" | "Date")[] = ["setTimeout"]) {
  const running = Object.fromEntries(apis.map(api => [api, globalThis[api]]));
  timers.enable({ apis, now: Date.now() });
  return () => {
    timers.reset();
    Object.assign(globalThis, running);
  };
}

/** Answers `fetch` for one test. The test database wraps this global itself, so it can't be mocked as a method. */
export function answerFetch<F extends (...args: never[]) => unknown>(t: TestContext, answer: F) {
  const before = globalThis.fetch, mocked = t.mock.fn(answer);
  globalThis.fetch = mocked as never;
  t.after(() => { globalThis.fetch = before; });
  return mocked;
}

/** The test database gives a stored file an address nobody answers. This answers it the way the real one does. */
export function serveFiles(db: ReturnType<typeof testDatabase>) {
  const elsewhere = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const sha256 = /^https:\/\/some-deployment\.convex\.cloud\/api\/storage\/(.+)$/.exec(String(input))?.[1];
    if (!sha256) return elsewhere(input, init);
    const file = await db.run(async ctx => {
      const row = (await ctx.db.system.query("_storage").collect()).find(it => it.sha256 === sha256);
      return row && await (await ctx.storage.get(row._id))!.arrayBuffer();
    });
    if (!file) return new Response(null, { status: 404 });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get("range") ?? "") ?? [];
    return from ? new Response(file.slice(Number(from), Number(to) + 1), { status: 206 }) : new Response(file);
  };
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
