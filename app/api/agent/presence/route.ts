import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import {
  agentListPresence,
  agentLoadCanvas,
  agentPublishPresence,
} from "@/lib/agent/convex-agent-client";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { describeSelection, livePresence } from "@/lib/canvas/live-presence";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

const USER_TOKEN_ERROR = "Presence needs a user token";
const USER_TOKEN_REASON = "Presence needs a personal access token";
const POLL_INTERVAL_MS = 500;
const POLL_MAX_WAIT_MS = 2_500;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * POST /api/agent/presence
 * Two-way live selection presence between coding agents and an open canvas editor.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    action?: "get_selection" | "select";
    projectId?: string;
    activeItemId?: string | null;
    selectedNodeId?: string | null;
    selectedNodeIds?: string[];
    note?: string;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-presence",
      limit: 600,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { action, projectId, activeItemId, selectedNodeId, selectedNodeIds, note } = guarded.body;
  if (!projectId) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (action !== "get_selection" && action !== "select") {
    return NextResponse.json({ error: "action must be get_selection or select" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    if (action === "get_selection") {
      await agentPublishPresence(convexAuth, auth.projectId!, {});

      let rows = await agentListPresence(convexAuth, auth.projectId!);
      let row = livePresence(rows, "designer", Date.now());
      const deadline = Date.now() + POLL_MAX_WAIT_MS;
      while (!row && Date.now() < deadline) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await sleep(Math.min(POLL_INTERVAL_MS, remaining));
        rows = await agentListPresence(convexAuth, auth.projectId!);
        row = livePresence(rows, "designer", Date.now());
      }

      if (!row) {
        return NextResponse.json({
          designerOnline: false,
          selection: null,
          reason: "No editor is open on this project",
        });
      }

      const doc = await agentLoadCanvas(convexAuth, auth.projectId!);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);
      const selected = row.selection ?? { activeItemId: null, itemIds: [], nodeIds: [] };
      return NextResponse.json({
        designerOnline: true,
        ageMs: Date.now() - row.updatedAt,
        revision: doc?.revision ?? null,
        selection: {
          activeItemId: selected.activeItemId,
          itemIds: selected.itemIds,
          nodeIds: selected.nodeIds,
          ...describeSelection(canvasState, selected),
        },
      });
    }

    const resolvedActiveItemId = typeof activeItemId === "string" ? activeItemId : null;
    const nodeIds = Array.isArray(selectedNodeIds)
      ? selectedNodeIds.filter((id): id is string => typeof id === "string")
      : typeof selectedNodeId === "string" && selectedNodeId
        ? [selectedNodeId]
        : [];
    const itemIds = resolvedActiveItemId ? [resolvedActiveItemId] : [];
    const resolvedNote = typeof note === "string" ? note : undefined;

    await agentPublishPresence(convexAuth, auth.projectId!, {
      selection: {
        activeItemId: resolvedActiveItemId,
        itemIds,
        nodeIds,
      },
      ...(resolvedNote !== undefined ? { note: resolvedNote } : {}),
    });

    return NextResponse.json({
      selection: {
        persisted: true,
        deliveredTo: "presence",
        activeItemId: resolvedActiveItemId,
        nodeIds,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === USER_TOKEN_ERROR) {
      if (action === "get_selection") {
        return NextResponse.json({
          designerOnline: false,
          selection: null,
          reason: USER_TOKEN_REASON,
        });
      }
      return NextResponse.json({
        selection: {
          persisted: false,
          reason: USER_TOKEN_REASON,
        },
      });
    }
    return NextResponse.json({ error: "Presence is unavailable" }, { status: 502 });
  }
}
