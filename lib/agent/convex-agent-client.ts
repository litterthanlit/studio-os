import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getConvexClient } from "@/lib/convex/server";
import { encodeStoredCanvasState, withDecodedCanvasState } from "@/lib/canvas/canvas-state-codec";
import type { PresenceRow, PresenceSelection } from "@/lib/canvas/live-presence";

export type AgentConvexAuth = {
  bearerToken?: string | null;
  serviceSecret?: string | null;
  actingUserId?: string | null;
};

function usesOwnerScopedAgentAuth(auth: AgentConvexAuth): boolean {
  return Boolean(auth.actingUserId && auth.serviceSecret);
}

export function createAgentConvexClient(auth: AgentConvexAuth): ConvexHttpClient | null {
  const client = getConvexClient();
  if (!client) return null;
  if (auth.bearerToken && !usesOwnerScopedAgentAuth(auth)) {
    client.setAuth(auth.bearerToken);
  }
  return client;
}

export async function agentListProjects(auth: AgentConvexAuth) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return await client.query(api.projects.listMineForUserAgent, {
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      });
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token required to list projects");
    }
    return await client.query(api.projects.listMine, {});
  } finally {
    client.clearAuth();
  }
}

export async function agentLoadCanvas(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return withDecodedCanvasState(await client.query(api.projects.loadCanvasForUserAgent, {
        projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      }));
    }
    if (auth.serviceSecret) {
      return withDecodedCanvasState(await client.query(api.projects.loadCanvasForAgent, {
        projectId,
        serviceSecret: auth.serviceSecret,
      }));
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return withDecodedCanvasState(await client.query(api.projects.loadCanvas, { projectId }));
  } finally {
    client.clearAuth();
  }
}

export type AgentCanvasSnapshotRow = {
  revision: number;
  state: unknown;
  createdAt: number;
} | null;

export async function agentLoadCanvasSnapshot(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
  revision: number,
): Promise<AgentCanvasSnapshotRow> {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return withDecodedCanvasState(await client.query(api.projects.loadCanvasSnapshotForUserAgent, {
        projectId,
        revision,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      })) as AgentCanvasSnapshotRow;
    }
    if (auth.serviceSecret) {
      return withDecodedCanvasState(await client.query(api.projects.loadCanvasSnapshotForAgent, {
        projectId,
        revision,
        serviceSecret: auth.serviceSecret,
      })) as AgentCanvasSnapshotRow;
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return withDecodedCanvasState(await client.query(api.projects.loadCanvasSnapshot, {
      projectId,
      revision,
    })) as AgentCanvasSnapshotRow;
  } finally {
    client.clearAuth();
  }
}

export async function agentEnsureCanvasSnapshot(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
  revision: number,
): Promise<{ revision: number | null; created: boolean }> {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return await client.mutation(api.projects.ensureCanvasSnapshotForUserAgent, {
        projectId,
        revision,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      });
    }
    if (auth.serviceSecret) {
      return await client.mutation(api.projects.ensureCanvasSnapshotForAgent, {
        projectId,
        revision,
        serviceSecret: auth.serviceSecret,
      });
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return await client.mutation(api.projects.ensureCanvasSnapshot, {
      projectId,
      revision,
    });
  } finally {
    client.clearAuth();
  }
}

export async function rememberRevision(
  convexAuth: AgentConvexAuth,
  projectId: Id<"projects">,
  revision: number | null | undefined,
): Promise<void> {
  if (typeof revision !== "number") return;
  try {
    await agentEnsureCanvasSnapshot(convexAuth, projectId, revision);
  } catch (error) {
    console.warn("[agent-canvas] could not store a snapshot for the served revision", error);
  }
}

export async function agentSaveCanvas(
  auth: AgentConvexAuth,
  args: {
    projectId: Id<"projects">;
    state: unknown;
    expectedRevision?: number;
    schemaVersion?: number;
  },
) {
  // Same persist mutation family as the editor (`saveCanvas` → persistCanvasState).
  // expectedRevision is the shared canvasDocuments.revision agents and UI bump.
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return await client.mutation(api.projects.saveCanvasForUserAgent, {
        projectId: args.projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        state: encodeStoredCanvasState(args.state),
        expectedRevision: args.expectedRevision,
        schemaVersion: args.schemaVersion,
        serviceSecret: auth.serviceSecret!,
      });
    }
    if (auth.serviceSecret) {
      return await client.mutation(api.projects.saveCanvasForAgent, {
        projectId: args.projectId,
        state: encodeStoredCanvasState(args.state),
        expectedRevision: args.expectedRevision,
        schemaVersion: args.schemaVersion,
        serviceSecret: auth.serviceSecret,
      });
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return await client.mutation(api.projects.saveCanvas, {
      projectId: args.projectId,
      state: encodeStoredCanvasState(args.state),
      expectedRevision: args.expectedRevision,
      schemaVersion: args.schemaVersion,
      writer: "agent",
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentAssertProjectAccess(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      await client.query(api.projects.assertProjectAccessForUserAgent, {
        projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      });
      return;
    }
    if (auth.serviceSecret) {
      await client.query(api.projects.assertProjectAccessForAgent, {
        projectId,
        serviceSecret: auth.serviceSecret,
      });
      return;
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    await client.query(api.projects.loadCanvas, { projectId });
  } finally {
    client.clearAuth();
  }
}

export type AgentDesignStateRow = {
  tasteProfile: unknown | null;
  designTokens: unknown | null;
  tasteUpdatedAt: number | null;
  tokensUpdatedAt: number | null;
  updatedAt: number;
  tasteCacheKey?: string | null;
} | null;

/** Project taste profile + design tokens written by the signed-in editor. */
export async function agentLoadDesignState(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
): Promise<AgentDesignStateRow> {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return await client.query(api.designState.getForUserAgent, {
        projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      });
    }
    if (auth.serviceSecret) {
      return await client.query(api.designState.getForAgent, {
        projectId,
        serviceSecret: auth.serviceSecret,
      });
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return await client.query(api.designState.get, { projectId });
  } finally {
    client.clearAuth();
  }
}

export async function agentPublishPresence(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
  payload: { selection?: PresenceSelection; note?: string },
) {
  if (!usesOwnerScopedAgentAuth(auth)) {
    throw new Error("Presence needs a user token");
  }
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    return await client.mutation(api.presence.publishForUserAgent, {
      projectId,
      actingUserId: auth.actingUserId as Id<"users">,
      serviceSecret: auth.serviceSecret!,
      ...(payload.selection !== undefined ? { selection: payload.selection } : {}),
      ...(payload.note !== undefined ? { note: payload.note } : {}),
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentListPresence(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
): Promise<PresenceRow[]> {
  if (!usesOwnerScopedAgentAuth(auth)) {
    throw new Error("Presence needs a user token");
  }
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    return (await client.query(api.presence.listForUserAgent, {
      projectId,
      actingUserId: auth.actingUserId as Id<"users">,
      serviceSecret: auth.serviceSecret!,
    })) as PresenceRow[];
  } finally {
    client.clearAuth();
  }
}
