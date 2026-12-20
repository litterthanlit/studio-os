import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import type { Request } from "playwright";
import type { FakeConvex } from "./fake-convex";

// Run the actual Next POST handlers. Only external services and request identity are local.
// The proof process runs one drawer scenario at a time.
export function localComponentRoutes(
  db: FakeConvex,
  userId: string,
  projectId: string,
  serviceSecret: string,
  fixture: { key: string; root: string; sha: string; dir: string; output?: string },
) {
  const load = createRequire(path.join(process.cwd(), "package.json"));
  const decisions = load("./convex/componentDecisions.ts") as typeof import("../../convex/componentDecisions");
  const originals = new Map<string, NodeModule | undefined>();
  const replace = (name: string, exports: object) => {
    const id = load.resolve("./lib/" + name + ".ts");
    originals.set(id, load.cache[id]);
    load.cache[id] = { id, filename: id, exports, loaded: true } as NodeModule;
  };
  const auth = { ok: true, actingUserId: userId, projectId };
  const routes = new Map<string, (req: NextRequest) => Promise<Response>>();
  try {
    replace("agent/agent-api-auth", {
      authorizeAgentRequest: async () => auth,
      authorizeAgentProjectAccess: async () => auth,
      agentConvexAuthFromResult: () => auth,
    });
    replace("agent/agent-rate-limit", { agentRateLimitSubject: () => userId });
    replace("security/api-guard", {
      API_LIMITS: {},
      readGuardedJson: async (req: NextRequest) => ({ ok: true, body: await req.json() }),
    });
    replace("security/origin", {
      canonicalOriginFromRequest: () => "https://studio.example.com",
    });
    replace("agent/agent-repo-context", {
      resolveReadOnlyRepoTokenForProject: async () => null,
    });
    replace("agent/convex-agent-client", {
      agentLoadRepoSnapshot: async () => ({
        linkedRepo: {
          source: "github", fullName: fixture.key, rootPath: fixture.root, lastSyncedRef: fixture.sha,
        },
      }),
      agentOpenOrResumeComponentDecision: async (_: unknown, args: Record<string, unknown>) =>
        db.run(decisions.openOrResumeDecision, args),
      agentGetComponentDecision: async (_: unknown, args: Record<string, unknown>) => db.run(decisions.getDecision, args),
      agentRecordPreparedApproval: async (_: unknown, args: { descriptor?: unknown }) => {
        if (args.descriptor && fixture.output) {
          mkdirSync(fixture.output, { recursive: true });
          writeFileSync(path.join(fixture.output, "prepared.json"), JSON.stringify(args.descriptor, null, 2));
        }
        return db.run(decisions.recordPreparedApproval, { ...args, serviceSecret, actingUserId: userId });
      },
      agentGetWorkspacePreparation: async (_: unknown, args: Record<string, unknown>) =>
        db.run(decisions.getWorkspacePreparation, { ...args, serviceSecret, actingUserId: userId }),
      agentUpsertWorkspacePreparation: async (_: unknown, args: Record<string, unknown>) =>
        db.run(decisions.upsertWorkspacePreparation, { ...args, serviceSecret, actingUserId: userId }),
      agentUpdateWorkspacePreparationProgress: async (_: unknown, args: Record<string, unknown>) =>
        db.run(decisions.updateWorkspacePreparationProgress, { ...args, serviceSecret, actingUserId: userId }),
    });
    replace("repo/github-app", {
      fetchGitHubRepoFileContentsWithToken: async ({ paths, ref }: { paths: string[]; ref: string }) => ({
        ref,
        files: [...new Set(paths)].map((p) => ({
          path: p, content: readFileSync(path.join(fixture.dir, p), "utf8"),
        })),
      }),
    });
    for (const name of ["repo-file", "components", "components/preview"]) {
      const id = load.resolve("./app/api/agent/" + name + "/route.ts");
      originals.set(id, load.cache[id]);
      delete load.cache[id];
      routes.set("/api/agent/" + name, load(id).POST);
    }
  } finally {
    for (const [id, original] of originals) {
      if (original) load.cache[id] = original;
      else delete load.cache[id];
    }
  }

  return async (request: Request) => {
    const route = new URL(request.url()).pathname;
    const post = routes.get(route);
    if (!post) throw new Error("Unexpected route " + route);
    const preparing = request.postDataJSON().action === "prepare_approval";
    const saved = new Map<string, string | undefined>();
    try {
      if (preparing) {
        saved.set("STUDIO_OS_BASELINES_DIR", process.env.STUDIO_OS_BASELINES_DIR);
        if (fixture.output) process.env.STUDIO_OS_BASELINES_DIR = path.join(fixture.output, "baselines");
        if (process.env.STUDIO_DRAWER_PROOF === "blocked") {
          saved.set("STUDIO_OS_DISABLE_AUTO_PROVISION", process.env.STUDIO_OS_DISABLE_AUTO_PROVISION);
          process.env.STUDIO_OS_DISABLE_AUTO_PROVISION = "true";
          for (const key of Object.keys(process.env)) {
            if (key === "STUDIO_OS_CHECKOUT_DIRS" || /_(FIXTURE|REPO)_DIR$/.test(key)) {
              saved.set(key, process.env[key]);
              delete process.env[key];
            }
          }
        }
      }
      const result = await post(new NextRequest(request.url(), {
        method: "POST", headers: { "content-type": "application/json" }, body: request.postData(),
      }));
      const json = await result.json();
      console.log("  POST", route, result.status, json.status ?? "", json.error ?? json.blockers ?? "");
      return { status: result.status, json };
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
}
