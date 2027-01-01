import { getFunctionName } from "convex/server";
import { decodeStoredCanvasState } from "../../lib/canvas/canvas-state-codec";
import { isValidRemoteCanvasState, type RemoteCanvasDocument } from "../../lib/canvas/canvas-convex-sync";
import type { UnifiedCanvasState } from "../../lib/canvas/unified-canvas-state";
// @ts-expect-error Convex keeps this out of its public types. It holds the real subscription rules.
import { useQueriesHelper } from "../../node_modules/convex/dist/esm/react/use_queries.js";

type Ref = Parameters<typeof getFunctionName>[0];
type Save = { projectId: string; state: UnifiedCanvasState; expectedRevision?: number };

type DocumentResult = RemoteCanvasDocument | null | undefined;

export const server = {
  signedIn: true,
  ownerId: "user",
  waitingForProject: false,
  /** Empty for a project that is only in this browser. */
  projectId: "project",
  // A mutation can finish before the reactive query delivers that revision.
  doc: undefined as DocumentResult,
  published: undefined as DocumentResult,
  /** What the next read of the canvas meets. That read keeps it until its last subscriber leaves. */
  readProblem: "" as "" | "error" | "no answer",
  writes: [] as (Save & { at: number })[],
  failure: "",
  hold: null as Promise<void> | null,
};

export function useQuery(query: Ref, args: unknown) {
  if (args === "skip") return undefined;
  switch (getFunctionName(query)) {
    case "canvasPresence:getForProject": return null;
    case "users:current": return server.signedIn ? { _id: server.ownerId } : null;
    case "projects:getBySlug": return server.waitingForProject ? undefined : server.projectId ? { _id: server.projectId } : null;
    case "projects:listMine": return [];
    case "projects:loadCanvas": return server.published;
    // The editor's own panels. No case here looks at them.
    case "agentTokens:listMine":
    case "designState:get":
    case "embedSessions:currentScope":
    case "githubRepos:getProjectRepoSnapshot":
    case "oauth:listMyGrants": return undefined;
    default: throw new Error(`Unexpected query ${getFunctionName(query)}`);
  }
}

async function save(input: { projectId: string; state: string; expectedRevision?: number }) {
  const state = decodeStoredCanvasState(input.state);
  if (!isValidRemoteCanvasState(state)) throw new Error("INVALID_CANVAS_STATE");
  server.writes.push({ projectId: input.projectId, state, expectedRevision: input.expectedRevision, at: Date.now() });
  const revision = server.doc?.revision ?? 0;
  if ((input.expectedRevision ?? 0) !== revision) {
    throw new Error("CANVAS_REVISION_CONFLICT");
  }
  // The subscription may publish the committed revision before the response.
  if (server.hold) await server.hold;
  if (server.failure) throw new Error(server.failure);
  if ((server.doc?.revision ?? 0) === revision) {
    server.doc = {
      state,
      revision: revision + 1,
      lastSavedAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
  return { revision: revision + 1 };
}

const publishSelection = async () => {};

export function useMutation(mutation: Ref) {
  const name = getFunctionName(mutation);
  if (name === "canvasPresence:upsertDesignerSelection") return publishSelection;
  if (name === "projects:saveCanvas") return save;
  // The editor prepares calls that no case here makes.
  return () => { throw new Error(`Unexpected mutation ${name}`); };
}

export const useAction = useMutation;

const reads = new Map<string, { problem: typeof server.readProblem; watchers: Set<() => void> }>();

function watch(query: Ref) {
  const name = getFunctionName(query);
  return {
    onUpdate(update: () => void) {
      const read = reads.get(name) ?? { problem: server.readProblem, watchers: new Set() };
      reads.set(name, read);
      read.watchers.add(update);
      return () => {
        read.watchers.delete(update);
        if (!read.watchers.size) reads.delete(name);
      };
    },
    localQueryResult() {
      const problem = reads.get(name)?.problem ?? server.readProblem;
      if (problem === "error") throw new Error("Server Error");
      return problem;
    },
  };
}

type Queries = Record<string, { query: Ref; args: unknown }>;

export function useQueries(queries: Queries): Record<string, unknown> {
  const problems = useQueriesHelper(queries, watch);
  return Object.fromEntries(Object.entries(queries).flatMap(([key, { query }]) => {
    if (getFunctionName(query) !== "projects:loadCanvas") return [];
    return [[key, problems[key] === "no answer" ? undefined : problems[key] || server.published]];
  }));
}

export const useConvex = () => ({});

export const session = { token: "first" as string | null };

export function useAuthToken() {
  return session.token;
}

export function useConvexAuth() {
  return { isLoading: false, isAuthenticated: server.signedIn };
}
