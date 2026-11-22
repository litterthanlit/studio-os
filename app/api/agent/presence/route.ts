import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import {
  agentLoadCanvas,
  agentLoadCanvasPresence,
  agentSaveAgentSelection,
  describeCanvasSelectionTarget,
  validateCanvasSelectionTarget,
} from "@/lib/agent/convex-agent-client";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

type PresenceRequestBody = {
  action?: "get_selection" | "select_on_canvas";
  projectId?: string;
  activeItemId?: string | null;
  selectedNodeId?: string | null;
  selectedNodeIds?: string[];
  selectedItemIds?: string[];
  actorLabel?: string | null;
  note?: string | null;
};

/**
 * POST /api/agent/presence
 *
 * Two-way live presence & selection channel (Plan 017):
 * - `{ action: "get_selection", projectId }`: returns the designer's live canvas
 *   selection plus compact target context (item, node, tree path) and canvasUrl.
 * - `{ action: "select_on_canvas", projectId, activeItemId?, selectedNodeId?, selectedNodeIds?, selectedItemIds?, actorLabel? }`:
 *   validates the target (or clears when all null/empty) and persists the agent's
 *   selection to `canvasPresence` without touching `canvasDocuments` or revision.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<PresenceRequestBody>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-presence",
      limit: 240,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    action,
    projectId,
    activeItemId,
    selectedNodeId,
    selectedNodeIds,
    selectedItemIds,
    actorLabel,
    note,
  } = guarded.body;

  if (!projectId) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);
  const origin = originFromRequest(req);

  if (action === "get_selection") {
    try {
      const [presence, doc, projectSlug] = await Promise.all([
        agentLoadCanvasPresence(convexAuth, auth.projectId!),
        agentLoadCanvas(convexAuth, auth.projectId!),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);

      const designer = presence?.designer ?? null;
      const nowMs = Date.now();
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);

      const selection = designer
        ? {
            activeItemId: designer.activeItemId ?? null,
            selectedNodeId: designer.selectedNodeId ?? null,
            selectedNodeIds: designer.selectedNodeIds ?? [],
            selectedItemIds: designer.selectedItemIds ?? [],
            updatedAt: designer.updatedAt,
            stale: designer.expiresAt <= nowMs,
          }
        : null;

      const target = designer ? describeCanvasSelectionTarget(canvasState, designer) : null;
      const canvasUrl = buildCanvasUrl(origin, {
        projectId: projectSlug ?? projectId,
        itemId: selection?.activeItemId ?? null,
        nodeId: selection?.selectedNodeId ?? null,
      });

      return NextResponse.json({
        projectId,
        selection,
        target,
        canvasUrl,
      });
    } catch {
      return NextResponse.json({ error: "Presence is unavailable" }, { status: 502 });
    }
  }

  if (action === "select_on_canvas") {
    const hasSelectionTarget = Boolean(
      (typeof activeItemId === "string" && activeItemId.trim()) ||
        (typeof selectedNodeId === "string" && selectedNodeId.trim()) ||
        (Array.isArray(selectedNodeIds) && selectedNodeIds.some((id) => typeof id === "string" && id.trim())) ||
        (Array.isArray(selectedItemIds) && selectedItemIds.some((id) => typeof id === "string" && id.trim())),
    );

    try {
      const [doc, projectSlug] = await Promise.all([
        hasSelectionTarget ? agentLoadCanvas(convexAuth, auth.projectId!) : Promise.resolve(null),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);

      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);

      const validated = validateCanvasSelectionTarget(canvasState, {
        activeItemId,
        selectedNodeId,
        selectedNodeIds,
        selectedItemIds,
      });

      if (!validated.ok) {
        return NextResponse.json(
          {
            error: validated.error,
            ...(validated.missingItemIds ? { missingItemIds: validated.missingItemIds } : {}),
            ...(validated.missingNodeIds ? { missingNodeIds: validated.missingNodeIds } : {}),
          },
          { status: 404 },
        );
      }

      const resolvedLabel =
        typeof actorLabel === "string" && actorLabel.trim()
          ? actorLabel.trim()
          : typeof note === "string" && note.trim()
            ? note.trim()
            : null;

      const saved = await agentSaveAgentSelection(convexAuth, {
        projectId: auth.projectId!,
        actorLabel: validated.cleared ? null : resolvedLabel,
        activeItemId: validated.activeItemId,
        selectedNodeId: validated.selectedNodeId,
        selectedNodeIds: validated.selectedNodeIds,
        selectedItemIds: validated.selectedItemIds,
      });

      const canvasUrl = buildCanvasUrl(origin, {
        projectId: projectSlug ?? projectId,
        itemId: saved.activeItemId ?? null,
        nodeId: saved.selectedNodeId ?? null,
      });

      return NextResponse.json({
        projectId,
        selection: {
          persisted: true,
          activeItemId: saved.activeItemId ?? null,
          selectedNodeId: saved.selectedNodeId ?? null,
          selectedNodeIds: saved.selectedNodeIds ?? [],
          selectedItemIds: saved.selectedItemIds ?? [],
          ...(saved.actorLabel ? { actorLabel: saved.actorLabel } : {}),
          expiresAt: saved.expiresAt,
        },
        canvasUrl,
      });
    } catch {
      return NextResponse.json({ error: "Presence is unavailable" }, { status: 502 });
    }
  }

  return NextResponse.json(
    { error: "action must be get_selection or select_on_canvas" },
    { status: 400 },
  );
}
