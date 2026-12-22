import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { assertOwnerProjectAccessWithFallback } from "@/lib/agent/agent-api-auth";
import type { ApprovalProgress } from "@/lib/agent/mcp-tool-registry";
import { getConvexClient } from "@/lib/convex/server";
import { encodeStoredCanvasState, withDecodedCanvasState } from "@/lib/canvas/canvas-state-codec";
import type { DesignNode } from "@/lib/canvas/design-node";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import type { CanvasItem, UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import {
  normalizeRepoKey,
  normalizeRootPath,
  type LinkedRepoInfo,
  type RepoComponentSummary,
  type RepoFontSummary,
  type RepoRouteSummary,
  type TailwindVersion,
} from "@/lib/repo/repo-types";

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

export async function agentCreateProject(
  auth: AgentConvexAuth,
  input: { name: string; requestId: string },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    if (!usesOwnerScopedAgentAuth(auth) && !auth.bearerToken) throw new Error("User token required");
    return await client.mutation(api.projects.createForAgent, {
      name: input.name,
      requestId: input.requestId,
      ...(usesOwnerScopedAgentAuth(auth)
        ? { actingUserId: auth.actingUserId as Id<"users">, serviceSecret: auth.serviceSecret! }
        : {}),
    });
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
    let doc;
    if (usesOwnerScopedAgentAuth(auth)) {
      doc = withDecodedCanvasState(await client.query(api.projects.loadCanvasForUserAgent, {
        projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      }));
    } else if (auth.serviceSecret) {
      doc = withDecodedCanvasState(await client.query(api.projects.loadCanvasForAgent, {
        projectId,
        serviceSecret: auth.serviceSecret,
      }));
    } else if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    } else {
      doc = withDecodedCanvasState(await client.query(api.projects.loadCanvas, { projectId }));
    }
    if (doc && typeof doc.revision === "number" && hasCanvasRevisionSnapshot(doc, doc.revision)) {
      markRevisionRecorded(projectId, doc.revision);
    }
    return doc;
  } finally {
    client.clearAuth();
  }
}

// PAT/OAuth calls run as the resolved owner. JWT calls use the client identity.
// Never let request fields choose the actor or supply a Convex service secret.
function approvalAccess(auth: AgentConvexAuth, projectId: Id<"projects">) {
  if (auth.serviceSecret) {
    return {
      projectId,
      serviceSecret: auth.serviceSecret,
      ...(auth.actingUserId ? { actingUserId: auth.actingUserId as Id<"users"> } : {}),
    };
  }
  if (!auth.bearerToken) throw new Error("Bearer token or service secret required");
  return { projectId };
}

export async function agentListApprovals(auth: AgentConvexAuth, projectId: Id<"projects">) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    return await client.query(api.approvals.list, approvalAccess(auth, projectId));
  } finally {
    client.clearAuth();
  }
}

export async function agentRecordApprovalProgress(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
  directionId: string,
  approval: ApprovalProgress,
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    return await client.mutation(api.approvals.progress, {
      ...approvalAccess(auth, projectId),
      directionId,
      approvalId: approval.approvalId as Id<"approvals">,
      approvalHash: approval.approvalHash,
      event: approval.event,
      ...(approval.event === "implemented" ? {
        codeRevision: approval.codeRevision,
        implementationCaptureId: approval.implementationCaptureId as Id<"captures">,
      } : {}),
    });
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

export type CanvasSnapshotMetadata = {
  revision?: number | null;
  lastSnapshotRevision?: number | null;
  snapshotRevisions?: number[] | null;
};

const MAX_RECORDED_REVISIONS = 2000;
const recordedRevisions = new Map<string, true>();
const inFlightRememberRevisions = new Map<string, Promise<boolean>>();

function revisionCacheKey(projectId: Id<"projects"> | string, revision: number): string {
  return `${String(projectId)}:${revision}`;
}

function markRevisionRecorded(projectId: Id<"projects"> | string, revision: number): void {
  const key = revisionCacheKey(projectId, revision);
  if (recordedRevisions.has(key)) return;
  if (recordedRevisions.size >= MAX_RECORDED_REVISIONS) {
    const oldestKey = recordedRevisions.keys().next().value;
    if (oldestKey !== undefined) {
      recordedRevisions.delete(oldestKey);
    }
  }
  recordedRevisions.set(key, true);
}

/**
 * Returns true when `canvasDocuments` metadata already proves a snapshot exists
 * for `revision` (e.g. revision 1, every agent write, or every periodic user snapshot).
 */
export function hasCanvasRevisionSnapshot(
  doc: CanvasSnapshotMetadata | null | undefined,
  revision: number,
): boolean {
  if (!doc || typeof revision !== "number") return false;
  if (doc.lastSnapshotRevision === revision) return true;
  if (Array.isArray(doc.snapshotRevisions) && doc.snapshotRevisions.includes(revision)) {
    return true;
  }
  return false;
}

/** Clears the in-process remembered-revision cache (for unit proofs). */
export function resetRememberedRevisionsForTesting(): void {
  recordedRevisions.clear();
  inFlightRememberRevisions.clear();
}

export async function rememberRevision(
  convexAuth: AgentConvexAuth,
  projectId: Id<"projects">,
  revision: number | null | undefined,
  knownDoc?: CanvasSnapshotMetadata | null,
  ensureSnapshot: typeof agentEnsureCanvasSnapshot = agentEnsureCanvasSnapshot,
): Promise<void> {
  if (typeof revision !== "number") return;

  if (hasCanvasRevisionSnapshot(knownDoc, revision)) {
    markRevisionRecorded(projectId, revision);
    return;
  }

  const key = revisionCacheKey(projectId, revision);
  if (recordedRevisions.has(key)) return;

  const existingInFlight = inFlightRememberRevisions.get(key);
  if (existingInFlight) {
    const succeeded = await existingInFlight;
    if (succeeded || recordedRevisions.has(key)) {
      return;
    }
    const retryInFlight = inFlightRememberRevisions.get(key);
    if (retryInFlight) {
      const retrySucceeded = await retryInFlight;
      if (retrySucceeded || recordedRevisions.has(key)) {
        return;
      }
    }
  }

  const run = (async (): Promise<boolean> => {
    try {
      const result = await ensureSnapshot(convexAuth, projectId, revision);
      if (result.revision === revision) {
        markRevisionRecorded(projectId, revision);
      }
      return true;
    } catch (error) {
      console.warn("[agent-canvas] could not store a snapshot for the served revision", error);
      return false;
    }
  })();

  inFlightRememberRevisions.set(key, run);
  try {
    await run;
  } finally {
    if (inFlightRememberRevisions.get(key) === run) {
      inFlightRememberRevisions.delete(key);
    }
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
    let saved;
    if (usesOwnerScopedAgentAuth(auth)) {
      saved = await client.mutation(api.projects.saveCanvasForUserAgent, {
        projectId: args.projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        state: encodeStoredCanvasState(args.state),
        expectedRevision: args.expectedRevision,
        schemaVersion: args.schemaVersion,
        serviceSecret: auth.serviceSecret!,
      });
    } else if (auth.serviceSecret) {
      saved = await client.mutation(api.projects.saveCanvasForAgent, {
        projectId: args.projectId,
        state: encodeStoredCanvasState(args.state),
        expectedRevision: args.expectedRevision,
        schemaVersion: args.schemaVersion,
        serviceSecret: auth.serviceSecret,
      });
    } else if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    } else {
      saved = await client.mutation(api.projects.saveCanvas, {
        projectId: args.projectId,
        state: encodeStoredCanvasState(args.state),
        expectedRevision: args.expectedRevision,
        schemaVersion: args.schemaVersion,
        writer: "agent",
      });
    }
    // Agent writes always insert a snapshot in persistCanvasState when !unchanged.
    if (!saved.unchanged && typeof saved.revision === "number") {
      markRevisionRecorded(args.projectId, saved.revision);
    }
    return saved;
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
    await assertOwnerProjectAccessWithFallback(client, projectId);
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

// ─── Two-Way Canvas Presence & Selection (Plan 017) ──────────────────────────

export type AgentCanvasPresenceRow = {
  projectId: Id<"projects">;
  actor: "designer" | "agent";
  actorLabel?: string;
  activeItemId?: string;
  selectedNodeId?: string;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
  updatedAt: number;
  expiresAt: number;
};

export type AgentCanvasPresenceSnapshot = {
  designer: AgentCanvasPresenceRow | null;
  agent: AgentCanvasPresenceRow | null;
};

export type AgentSelectionSaveArgs = {
  projectId: Id<"projects">;
  actorLabel?: string | null;
  activeItemId?: string | null;
  selectedNodeId?: string | null;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
};

export type CanvasSelectionInput = {
  activeItemId?: string | null;
  selectedNodeId?: string | null;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
};

export type CompactSelectedNode = {
  id: string;
  type: DesignNode["type"];
  name: string | null;
  text?: string;
  childCount: number;
};

export type CompactSelectedItem = {
  id: string;
  kind: CanvasItem["kind"];
  name: string | null;
  breakpoint?: string;
  screenRole?: string | null;
};

export type SelectionTargetContext = {
  item?: CompactSelectedItem;
  node?: CompactSelectedNode;
  path?: string[];
  nodes?: Array<
    | ({ found: true } & CompactSelectedNode)
    | { id: string; found: false }
  >;
};

function selectionItemName(item: CanvasItem): string | null {
  if (
    item.kind === "artboard" ||
    item.kind === "frame" ||
    item.kind === "text" ||
    item.kind === "code"
  ) {
    return item.name;
  }
  if (item.kind === "note") return item.text.slice(0, 40) || null;
  if (item.kind === "reference") return item.title ?? null;
  return null;
}

function compactItem(item: CanvasItem): CompactSelectedItem {
  return {
    id: item.id,
    kind: item.kind,
    name: selectionItemName(item),
    ...(item.kind === "artboard"
      ? {
          breakpoint: item.breakpoint,
          screenRole: item.screenRole ?? null,
        }
      : {}),
  };
}

function extractCompactNodeText(node: DesignNode): string | undefined {
  const raw =
    typeof node.content?.text === "string"
      ? node.content.text
      : typeof node.content?.label === "string"
        ? node.content.label
        : undefined;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 120) : undefined;
}

function compactNode(node: DesignNode): CompactSelectedNode {
  const text = extractCompactNodeText(node);
  return {
    id: node.id,
    type: node.type,
    name: node.name ?? null,
    ...(text !== undefined ? { text } : {}),
    childCount: node.children?.length ?? 0,
  };
}

/**
 * Pure helper: depth-first path from `tree` root down to `targetNodeId`.
 * Returns null if `targetNodeId` does not exist in `tree`.
 */
export function findDesignNodePath(
  tree: DesignNode,
  targetNodeId: string,
): DesignNode[] | null {
  if (tree.id === targetNodeId) return [tree];
  if (!tree.children?.length) return null;
  for (const child of tree.children) {
    const sub = findDesignNodePath(child, targetNodeId);
    if (sub) return [tree, ...sub];
  }
  return null;
}

function findNodeInItem(
  item: CanvasItem,
  nodeId: string,
): { node: DesignNode; path: DesignNode[] } | null {
  const tree = getNodeTree(item);
  if (!tree) return null;
  if (nodeId === item.id) {
    return { node: tree, path: [tree] };
  }
  const path = findDesignNodePath(tree, nodeId);
  if (!path || path.length === 0) return null;
  return { node: path[path.length - 1]!, path };
}

function normalizeIdList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 50) break;
  }
  return out;
}

/**
 * Pure helper: build compact item + node + tree path context for `get_selection`.
 */
export function describeCanvasSelectionTarget(
  state: UnifiedCanvasState,
  selection: CanvasSelectionInput,
): SelectionTargetContext | null {
  const selectedItemIds = normalizeIdList(selection.selectedItemIds);
  const activeItemId =
    (typeof selection.activeItemId === "string" && selection.activeItemId.trim()) ||
    selectedItemIds[0] ||
    null;

  const selectedNodeIds = normalizeIdList(selection.selectedNodeIds);
  const primaryNodeId =
    (typeof selection.selectedNodeId === "string" && selection.selectedNodeId.trim()) ||
    selectedNodeIds[0] ||
    null;
  const allNodeIds =
    primaryNodeId && !selectedNodeIds.includes(primaryNodeId)
      ? [primaryNodeId, ...selectedNodeIds]
      : selectedNodeIds;

  let item: CanvasItem | undefined = activeItemId
    ? state.items.find((entry) => entry.id === activeItemId)
    : undefined;

  // If only nodeId was provided, find the containing item.
  if (!item && primaryNodeId) {
    item = state.items.find((entry) => findNodeInItem(entry, primaryNodeId) !== null);
  }

  if (!item) return null;

  const result: SelectionTargetContext = {
    item: compactItem(item),
  };

  if (primaryNodeId) {
    const found = findNodeInItem(item, primaryNodeId);
    if (found) {
      result.node = compactNode(found.node);
      result.path = found.path.map((segment) => segment.name?.trim() || segment.id);
    }
  }

  if (allNodeIds.length > 1) {
    result.nodes = allNodeIds.slice(0, 20).map((nodeId) => {
      const found = findNodeInItem(item, nodeId);
      if (!found) return { id: nodeId, found: false as const };
      return { found: true as const, ...compactNode(found.node) };
    });
  }

  return result;
}

export type ValidateSelectionTargetResult =
  | {
      ok: true;
      cleared: boolean;
      activeItemId: string | null;
      selectedNodeId: string | null;
      selectedNodeIds: string[];
      selectedItemIds: string[];
    }
  | {
      ok: false;
      error: string;
      missingItemIds?: string[];
      missingNodeIds?: string[];
    };

/**
 * Pure helper: validate that `select_on_canvas` references existing canvas items/nodes,
 * or recognize an explicit clear when all fields are null/empty.
 */
export function validateCanvasSelectionTarget(
  state: UnifiedCanvasState,
  selection: CanvasSelectionInput,
): ValidateSelectionTargetResult {
  const rawActiveItemId =
    typeof selection.activeItemId === "string" && selection.activeItemId.trim()
      ? selection.activeItemId.trim()
      : null;
  const rawSelectedNodeId =
    typeof selection.selectedNodeId === "string" && selection.selectedNodeId.trim()
      ? selection.selectedNodeId.trim()
      : null;

  const selectedItemIds = normalizeIdList(selection.selectedItemIds);
  if (rawActiveItemId && !selectedItemIds.includes(rawActiveItemId)) {
    selectedItemIds.unshift(rawActiveItemId);
  }
  let activeItemId = rawActiveItemId ?? selectedItemIds[0] ?? null;

  const selectedNodeIds = normalizeIdList(selection.selectedNodeIds);
  if (rawSelectedNodeId && !selectedNodeIds.includes(rawSelectedNodeId)) {
    selectedNodeIds.unshift(rawSelectedNodeId);
  }
  const selectedNodeId = rawSelectedNodeId ?? selectedNodeIds[0] ?? null;

  if (!activeItemId && !selectedNodeId && selectedNodeIds.length === 0 && selectedItemIds.length === 0) {
    return {
      ok: true,
      cleared: true,
      activeItemId: null,
      selectedNodeId: null,
      selectedNodeIds: [],
      selectedItemIds: [],
    };
  }

  const itemMap = new Map(state.items.map((entry) => [entry.id, entry]));
  const missingItemIds = selectedItemIds.filter((id) => !itemMap.has(id));
  if (missingItemIds.length > 0) {
    return {
      ok: false,
      error: `Target canvas item not found: ${missingItemIds.join(", ")}`,
      missingItemIds,
    };
  }

  if (selectedNodeIds.length > 0) {
    let targetItem = activeItemId ? itemMap.get(activeItemId) : undefined;
    if (!targetItem) {
      targetItem = state.items.find((entry) => findNodeInItem(entry, selectedNodeIds[0]!) !== null);
      if (targetItem) {
        activeItemId = targetItem.id;
        if (!selectedItemIds.includes(targetItem.id)) {
          selectedItemIds.unshift(targetItem.id);
        }
      }
    }
    if (!targetItem) {
      return {
        ok: false,
        error: `Target node not found: ${selectedNodeIds.join(", ")}`,
        missingNodeIds: selectedNodeIds,
      };
    }

    const missingNodeIds = selectedNodeIds.filter(
      (nodeId) => findNodeInItem(targetItem!, nodeId) === null,
    );
    if (missingNodeIds.length > 0) {
      return {
        ok: false,
        error: `Target node not found in item ${targetItem.id}: ${missingNodeIds.join(", ")}`,
        missingNodeIds,
      };
    }
  }

  return {
    ok: true,
    cleared: false,
    activeItemId,
    selectedNodeId,
    selectedNodeIds,
    selectedItemIds,
  };
}

/** Load active non-expired designer and agent selection presence rows for a project. */
export async function agentLoadCanvasPresence(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
): Promise<AgentCanvasPresenceSnapshot> {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return await client.query(api.canvasPresence.getForUserAgent, {
        projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      });
    }
    if (auth.serviceSecret) {
      return await client.query(api.canvasPresence.getForAgent, {
        projectId,
        serviceSecret: auth.serviceSecret,
      });
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return await client.query(api.canvasPresence.getForProject, { projectId });
  } finally {
    client.clearAuth();
  }
}

/** Persist the agent's live canvas selection in `canvasPresence` (never bumps canvas revision). */
export async function agentSaveAgentSelection(
  auth: AgentConvexAuth,
  args: AgentSelectionSaveArgs,
): Promise<AgentCanvasPresenceRow> {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return await client.mutation(api.canvasPresence.upsertAgentSelectionForUserAgent, {
        projectId: args.projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
        actorLabel: args.actorLabel,
        activeItemId: args.activeItemId,
        selectedNodeId: args.selectedNodeId,
        selectedNodeIds: args.selectedNodeIds,
        selectedItemIds: args.selectedItemIds,
      });
    }
    if (auth.serviceSecret) {
      return await client.mutation(api.canvasPresence.upsertAgentSelectionForAgent, {
        projectId: args.projectId,
        serviceSecret: auth.serviceSecret,
        actorLabel: args.actorLabel,
        activeItemId: args.activeItemId,
        selectedNodeId: args.selectedNodeId,
        selectedNodeIds: args.selectedNodeIds,
        selectedItemIds: args.selectedItemIds,
      });
    }
    if (!auth.bearerToken) {
      throw new Error("Bearer token or service secret required");
    }
    return await client.mutation(api.canvasPresence.upsertAgentSelection, {
      projectId: args.projectId,
      actorLabel: args.actorLabel,
      activeItemId: args.activeItemId,
      selectedNodeId: args.selectedNodeId,
      selectedNodeIds: args.selectedNodeIds,
      selectedItemIds: args.selectedItemIds,
    });
  } finally {
    client.clearAuth();
  }
}

// ─── Repo Auto-Bind & Repo Snapshot Helpers ──────────────────────────────────

export type AgentRepoSnapshotRow = {
  _id?: string;
  ownerId?: string;
  projectId?: string;
  analyzerVersion?: string;
  ref?: string;
  framework?: string;
  tailwindVersion?: TailwindVersion | string;
  fonts?: RepoFontSummary[];
  routes?: RepoRouteSummary[];
  components?: RepoComponentSummary[];
  extractedCssVars?: unknown;
  summary?: Record<string, unknown> | null;
  createdAt?: number;
  fullName?: string | null;
  linkedRepo?: LinkedRepoInfo | null;
} | null;

/**
 * Best-effort load of the latest repository snapshot for a project.
 * Gracefully returns `null` when Convex is unconfigured, no snapshot exists,
 * or the query fails (so projects without linked repos never break).
 */
export async function agentLoadRepoSnapshot(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
): Promise<AgentRepoSnapshotRow> {
  const client = createAgentConvexClient(auth);
  if (!client) return null;

  try {
    if (usesOwnerScopedAgentAuth(auth)) {
      return (await client.query(api.githubRepos.getProjectRepoSnapshotForUserAgent, {
        projectId,
        actingUserId: auth.actingUserId as Id<"users">,
        serviceSecret: auth.serviceSecret!,
      })) as AgentRepoSnapshotRow;
    }
    if (auth.serviceSecret) {
      return (await client.query(api.githubRepos.getProjectRepoSnapshotForAgent, {
        projectId,
        serviceSecret: auth.serviceSecret,
      })) as AgentRepoSnapshotRow;
    }
    if (!auth.bearerToken) {
      return null;
    }
    return (await client.query(api.githubRepos.getProjectRepoSnapshot, {
      projectId,
    })) as AgentRepoSnapshotRow;
  } catch {
    return null;
  } finally {
    client.clearAuth();
  }
}

/**
 * Best-effort lookup of a project's `linkedRepo` metadata when no `repoSnapshots` row exists yet.
 * Only calls `agentListProjects` when the auth mode supports listing projects (user bearer token
 * or owner-scoped PAT/OAuth agent auth); service-secret-only or dev-bypass callers gracefully
 * receive `null` instead of throwing.
 */
export async function agentLoadLinkedRepoFallback(
  auth: AgentConvexAuth,
  projectId: Id<"projects">,
  slugOrId?: string,
): Promise<LinkedRepoInfo | null> {
  if (!usesOwnerScopedAgentAuth(auth) && !auth.bearerToken) {
    return null;
  }
  try {
    const projects = await agentListProjects(auth);
    const match = projects.find(
      (p) => p._id === projectId || (slugOrId !== undefined && p.slug === slugOrId),
    );
    return (match?.linkedRepo as LinkedRepoInfo | undefined) ?? null;
  } catch {
    return null;
  }
}

export type RepoMatchCandidate = {
  id: string;
  linkedRepo?: {
    fullName?: string | null;
    repoKey?: string | null;
    rootPath?: string | null;
  } | null;
  linkedRepoKey?: string | null;
  updatedAt?: number;
};

/**
 * Pure helper: resolves the best matching project ID for a normalized repository key
 * and optional monorepo `rootPath` tie-breaker.
 */
export function resolveRepoMatchedProjectId(
  projects: readonly RepoMatchCandidate[],
  repoInput?: string | null,
  rootPathInput?: string | null,
): { matchedProjectId: string | null; matchedRepoKey: string | null } {
  const matchedRepoKey = typeof repoInput === "string" ? normalizeRepoKey(repoInput) : null;
  if (!matchedRepoKey) {
    return { matchedProjectId: null, matchedRepoKey: null };
  }

  const normalizedTargetRoot = normalizeRootPath(rootPathInput);

  const repoMatches = projects.filter((project) => {
    const candidateKey =
      (typeof project.linkedRepoKey === "string" && normalizeRepoKey(project.linkedRepoKey)) ||
      (typeof project.linkedRepo?.repoKey === "string" &&
        normalizeRepoKey(project.linkedRepo.repoKey)) ||
      (typeof project.linkedRepo?.fullName === "string" &&
        normalizeRepoKey(project.linkedRepo.fullName)) ||
      null;
    return candidateKey === matchedRepoKey;
  });

  if (repoMatches.length === 0) {
    return { matchedProjectId: null, matchedRepoKey };
  }

  if (repoMatches.length === 1) {
    return { matchedProjectId: repoMatches[0]!.id, matchedRepoKey };
  }

  const scored = repoMatches.map((project) => {
    const projectRoot = normalizeRootPath(project.linkedRepo?.rootPath);
    let tier = 0;
    if (normalizedTargetRoot) {
      if (projectRoot === normalizedTargetRoot) {
        tier = 3;
      } else if (!projectRoot) {
        tier = 2;
      } else if (
        normalizedTargetRoot.startsWith(`${projectRoot}/`) ||
        projectRoot.startsWith(`${normalizedTargetRoot}/`)
      ) {
        tier = 1;
      }
    } else {
      tier = projectRoot ? 1 : 2;
    }
    return {
      id: project.id,
      tier,
      rootLength: projectRoot.length,
      updatedAt: typeof project.updatedAt === "number" ? project.updatedAt : 0,
    };
  });

  scored.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (a.rootLength !== b.rootLength) return a.rootLength - b.rootLength;
    return b.updatedAt - a.updatedAt;
  });

  return { matchedProjectId: scored[0]!.id, matchedRepoKey };
}

export async function agentOpenOrResumeComponentDecision(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    decisionId?: Id<"componentDecisions">;
    componentId?: string;
    exampleId?: string;
    repoKey?: string;
    baseSha?: string;
    packageRoot?: string;
    modulePath?: string;
    exportName?: string;
    stack?: "react-storybook" | "react-vite" | "react-next" | "react-generic" | "unsupported";
    adapterStatus?: "indexed" | "live_preview" | "needs_setup" | "source_confirmed" | "unsupported";
    inventoryHash?: string;
    inventory?: unknown;
    intent?: string;
    suggested?: unknown;
    host?: string;
  },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    const authPayload = usesOwnerScopedAgentAuth(auth)
      ? { actingUserId: auth.actingUserId as Id<"users">, serviceSecret: auth.serviceSecret! }
      : auth.serviceSecret
        ? { serviceSecret: auth.serviceSecret }
        : {};
    return await client.mutation(api.componentDecisions.openOrResumeDecision, {
      ...input,
      ...authPayload,
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentGetComponentDecision(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    decisionId: Id<"componentDecisions">;
  },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    const authPayload = usesOwnerScopedAgentAuth(auth)
      ? { actingUserId: auth.actingUserId as Id<"users">, serviceSecret: auth.serviceSecret! }
      : auth.serviceSecret
        ? { serviceSecret: auth.serviceSecret }
        : {};
    return await client.query(api.componentDecisions.getDecision, {
      ...input,
      ...authPayload,
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentSaveComponentExperiment(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    decisionId: Id<"componentDecisions">;
    expectedRevision: number;
    inventoryHash: string;
    values: Record<string, number | string | boolean>;
    scope: "this-use" | "this-context" | "shared-token" | "all-uses";
    alternativeId?: string;
    alternativeLabel?: string;
    annotation?: { text: string; state?: string };
    requestId?: string;
    host?: string;
  },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    const authPayload = usesOwnerScopedAgentAuth(auth)
      ? { actingUserId: auth.actingUserId as Id<"users">, serviceSecret: auth.serviceSecret! }
      : auth.serviceSecret
        ? { serviceSecret: auth.serviceSecret }
        : {};
    return await client.mutation(api.componentDecisions.saveExperiment, {
      ...input,
      ...authPayload,
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentRecordPreparedApproval(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    decisionId: Id<"componentDecisions">;
    expectedRevision: number;
    inventoryHash: string;
    alternativeId?: string;
    scope: "this-use" | "this-context" | "shared-token" | "all-uses";
    callSiteMatcher?: string;
    targetFiles: string[];
    status: "ready" | "blocked";
    blockers?: Array<{ code: string; message: string }>;
    descriptor?: unknown;
  },
): Promise<{
  preparationId: Id<"componentApprovalPreparations">;
  status: "ready" | "blocked";
  descriptorDigest: string | null;
  blockers: Array<{ code: string; message: string }>;
}> {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  const serviceSecret = auth.serviceSecret || process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!serviceSecret) {
    throw new Error("Server-side approval preparation requires CONVEX_INTERNAL_API_SECRET.");
  }
  try {
    return await client.mutation(api.componentDecisions.recordPreparedApproval, {
      ...input,
      serviceSecret,
      ...(auth.actingUserId ? { actingUserId: auth.actingUserId as Id<"users"> } : {}),
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentGetWorkspacePreparation(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    repoKey?: string;
    baseSha?: string;
    packageRoot?: string;
  },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    const authPayload = usesOwnerScopedAgentAuth(auth)
      ? { actingUserId: auth.actingUserId as Id<"users">, serviceSecret: auth.serviceSecret! }
      : auth.serviceSecret
        ? { serviceSecret: auth.serviceSecret }
        : {};
    return await client.query(api.componentDecisions.getWorkspacePreparation, {
      ...input,
      ...authPayload,
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentUpsertWorkspacePreparation(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    repoKey: string;
    baseSha: string;
    packageRoot: string;
    forceRetry?: boolean;
  },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  try {
    const authPayload = usesOwnerScopedAgentAuth(auth)
      ? { actingUserId: auth.actingUserId as Id<"users">, serviceSecret: auth.serviceSecret! }
      : auth.serviceSecret
        ? { serviceSecret: auth.serviceSecret }
        : {};
    return await client.mutation(api.componentDecisions.upsertWorkspacePreparation, {
      ...input,
      ...authPayload,
    });
  } finally {
    client.clearAuth();
  }
}

export async function agentUpdateWorkspacePreparationProgress(
  auth: AgentConvexAuth,
  input: {
    projectId: Id<"projects">;
    preparationId: Id<"repoWorkspacePreparations">;
    state: "queued" | "fetching_source" | "installing_dependencies" | "discovering_components" | "ready" | "failed";
    progressPct: number;
    stepMessage: string;
    steps: Array<{
      id: string;
      label: string;
      status: "pending" | "running" | "done" | "failed";
      detail?: string;
      startedAt?: number;
      completedAt?: number;
    }>;
    depsFingerprint?: string;
    stack?: string;
    componentCount?: number;
    stylePaths?: string[];
    discoveredProviders?: string[];
    lastErrorCode?: string;
    lastErrorMessage?: string;
    retryable?: boolean;
  },
) {
  const client = createAgentConvexClient(auth);
  if (!client) throw new Error("Convex is not configured");
  const serviceSecret = auth.serviceSecret || process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!serviceSecret) {
    throw new Error("Server-side workspace preparation requires CONVEX_INTERNAL_API_SECRET.");
  }
  try {
    return await client.mutation(api.componentDecisions.updateWorkspacePreparationProgress, {
      ...input,
      serviceSecret,
      ...(auth.actingUserId ? { actingUserId: auth.actingUserId as Id<"users"> } : {}),
    });
  } finally {
    client.clearAuth();
  }
}




