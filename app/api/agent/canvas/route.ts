import { NextRequest, NextResponse } from "next/server";
import { writeCanvasWithRebase } from "@/lib/agent/canvas-write-rebase";
import { resolveAgentDesignState } from "@/lib/agent/agent-design-state";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  buildCanvasSummary,
  getCanvasCode,
  getCanvasNode,
  type CanvasAgentOperation,
} from "@/lib/agent/canvas-agent-ops";
import {
  agentLoadCanvas,
  agentLoadCanvasSnapshot,
  agentSaveAgentSelection,
  agentSaveCanvas,
  rememberRevision,
} from "@/lib/agent/convex-agent-client";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { describeDesignChanges, diffCanvasDesign } from "@/lib/canvas/design-changes";
import type { TasteProfile } from "@/types/taste-profile";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

const SURGICAL_WRITE_OPS = new Set([
  "patch_node",
  "insert_node",
  "delete_node",
  "move_node",
  "patch_code",
  "move_item",
]);

function extractWriteFocusTarget(
  operations: CanvasAgentOperation[],
  applied: string[],
): { itemId?: string | null; nodeId?: string | null } {
  if (operations.length !== 1 || applied.length !== 1) return {};
  const op = operations[0];
  if (op.type === "patch_node" || op.type === "move_node") {
    return { itemId: op.itemId, nodeId: op.nodeId };
  }
  if (op.type === "delete_node") {
    return { itemId: op.itemId };
  }
  if (op.type === "set_selection") {
    return { itemId: op.activeItemId ?? null, nodeId: op.selectedNodeId ?? null };
  }
  if (op.type === "replace_artboard_tree") {
    return { itemId: op.artboardId };
  }
  if (op.type === "move_item" || op.type === "rename_item" || op.type === "patch_code") {
    return { itemId: op.itemId };
  }
  const appliedEntry = applied[0] ?? "";
  if (op.type === "insert_node" && appliedEntry.startsWith("insert_node:")) {
    const insertedNodeId = appliedEntry.split(":")[2];
    return { itemId: op.itemId, ...(insertedNodeId ? { nodeId: insertedNodeId } : {}) };
  }
  if (op.type === "add_artboard" && appliedEntry.startsWith("add_artboard:")) {
    return { itemId: appliedEntry.slice("add_artboard:".length) };
  }
  if (op.type === "add_code_item" && appliedEntry.startsWith("add_code_item:")) {
    return { itemId: appliedEntry.slice("add_code_item:".length) };
  }
  return {};
}

/**
 * POST /api/agent/canvas
 *
 * Read: { action: "get", projectId }
 * Node: { action: "get_node", projectId, itemId, nodeId }
 * Code: { action: "get_code", projectId, itemId }
 * Write: { action: "write", projectId, operations, expectedRevision?, includeSummary? }
 * Changes: { action: "changes", projectId, sinceRevision }
 *
 * Writes apply via `applyCanvasDocumentWrite` then `agentSaveCanvas`, which
 * hits the same Convex `persistCanvasState` / revision counter as the editor.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    action: "get" | "get_node" | "get_code" | "write" | "changes";
    projectId: string;
    itemId?: string;
    nodeId?: string;
    operations?: CanvasAgentOperation[];
    expectedRevision?: number;
    includeSummary?: boolean;
    sinceRevision?: number;
    tasteProfile?: TasteProfile | null;
    designTokens?: DesignSystemTokens | null;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-canvas",
      limit: 120,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    action,
    projectId,
    itemId,
    nodeId,
    operations,
    expectedRevision,
    includeSummary,
    sinceRevision,
    tasteProfile,
    designTokens,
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

  if (action === "get") {
    try {
      const [doc, design, projectSlug] = await Promise.all([
        agentLoadCanvas(convexAuth, auth.projectId!),
        resolveAgentDesignState({
          auth: convexAuth,
          projectId: auth.projectId!,
          tasteProfile,
          designTokens,
        }),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);

      await rememberRevision(convexAuth, auth.projectId!, doc?.revision).catch(() => undefined);

      // Taste + tokens: request body, else the project's stored design state, else defaults.
      return NextResponse.json({
        projectId,
        revision: doc?.revision ?? null,
        canvasState,
        summary: buildCanvasSummary(canvasState),
        tasteProfile: design.tasteProfile,
        designTokens: design.designTokens,
        designState: design.source,
        canvasUrl: buildCanvasUrl(origin, { projectId: projectSlug ?? projectId }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load canvas";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  if (action === "get_node") {
    if (!itemId || !nodeId) {
      return NextResponse.json({ error: "itemId and nodeId are required" }, { status: 400 });
    }
    try {
      const [doc, projectSlug] = await Promise.all([
        agentLoadCanvas(convexAuth, auth.projectId!),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);
      const result = getCanvasNode(canvasState, itemId, nodeId);
      if (!result) {
        return NextResponse.json({ error: "Node not found" }, { status: 404 });
      }
      await rememberRevision(convexAuth, auth.projectId!, doc?.revision).catch(() => undefined);
      return NextResponse.json({
        projectId,
        revision: doc?.revision ?? null,
        ...result,
        canvasUrl: buildCanvasUrl(origin, {
          projectId: projectSlug ?? projectId,
          itemId,
          nodeId,
        }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load node";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  if (action === "get_code") {
    if (!itemId) {
      return NextResponse.json({ error: "itemId is required" }, { status: 400 });
    }
    try {
      const doc = await agentLoadCanvas(convexAuth, auth.projectId!);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);
      const item = getCanvasCode(canvasState, itemId);
      if (!item) {
        return NextResponse.json({ error: "Code item not found" }, { status: 404 });
      }
      await rememberRevision(convexAuth, auth.projectId!, doc?.revision).catch(() => undefined);
      return NextResponse.json({
        projectId,
        revision: doc?.revision ?? null,
        item: {
          id: item.id,
          kind: item.kind,
          name: item.name,
          language: item.language,
          content: item.content,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load code item";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  if (action === "write") {
    if (!Array.isArray(operations) || operations.length === 0) {
      return NextResponse.json({ error: "operations array is required" }, { status: 400 });
    }

    try {
      // Without a caller-pinned expectedRevision, a designer save between load and
      // save is rebased: reload, re-apply the same operations, retry (up to 3).
      const [write, projectSlug] = await Promise.all([
        writeCanvasWithRebase({
          load: () => agentLoadCanvas(convexAuth, auth.projectId!),
          save: (payload) => agentSaveCanvas(convexAuth, { projectId: auth.projectId!, ...payload }),
          buildOperations: () => operations,
          pinnedRevision: typeof expectedRevision === "number" ? expectedRevision : undefined,
        }),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);
      if (write.applied.length === 0 || !write.save) {
        return NextResponse.json(
          { error: "No operations applied", details: write.errors },
          { status: 400 },
        );
      }

      if (write.save.unchanged) {
        await rememberRevision(convexAuth, auth.projectId!, write.save.revision).catch(() => undefined);
      }

      const focus = extractWriteFocusTarget(operations, write.applied);
      const hasSelectionOp = operations.some((op) => op.type === "set_selection");
      let presenceSelection: Record<string, unknown> | undefined;
      if (hasSelectionOp) {
        try {
          const savedPresence = await agentSaveAgentSelection(convexAuth, {
            projectId: auth.projectId!,
            activeItemId: write.state.selection.activeItemId,
            selectedNodeId: write.state.selection.selectedNodeId,
            selectedNodeIds: write.state.selection.selectedNodeIds,
            selectedItemIds: write.state.selection.selectedItemIds,
          });
          presenceSelection = {
            persisted: true,
            activeItemId: savedPresence.activeItemId ?? null,
            selectedNodeId: savedPresence.selectedNodeId ?? null,
            selectedNodeIds: savedPresence.selectedNodeIds ?? [],
            selectedItemIds: savedPresence.selectedItemIds ?? [],
            expiresAt: savedPresence.expiresAt,
          };
        } catch {
          // Best-effort: fall back to write.selection ({ persisted: false, reason }) if presence is unavailable.
        }
      }

      const isSurgicalOnly =
        includeSummary !== true &&
        operations.every((op) => SURGICAL_WRITE_OPS.has(op.type));
      const insertedNodeIds = write.applied
        .filter((entry) => entry.startsWith("insert_node:"))
        .map((entry) => entry.split(":")[2] ?? "")
        .filter(Boolean);

      return NextResponse.json({
        ok: true,
        projectId,
        revision: write.save.revision,
        unchanged: write.save.unchanged,
        appliedCount: write.applied.length,
        applied: write.applied,
        ...(write.errors.length > 0 || !isSurgicalOnly ? { errors: write.errors } : {}),
        warnings: write.warnings,
        rebased: write.rebased,
        // false when nothing in the saved canvas changed (e.g. a selection-only write).
        persisted: !write.save.unchanged,
        ...(insertedNodeIds.length === 1 ? { insertedNodeId: insertedNodeIds[0] } : {}),
        ...(insertedNodeIds.length > 1 ? { insertedNodeIds } : {}),
        ...(presenceSelection
          ? { selection: presenceSelection }
          : write.selection
            ? { selection: write.selection }
            : {}),
        canvasUrl: buildCanvasUrl(origin, {
          projectId: projectSlug ?? projectId,
          itemId: focus.itemId,
          nodeId: focus.nodeId,
        }),
        ...(isSurgicalOnly ? {} : { summary: buildCanvasSummary(write.state) }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to write canvas";
      const status = message.includes("CANVAS_REVISION_CONFLICT") ? 409 : 502;
      return NextResponse.json({ error: message }, { status });
    }
  }

  if (action === "changes") {
    if (typeof sinceRevision !== "number" || !Number.isInteger(sinceRevision) || sinceRevision < 0) {
      return NextResponse.json({ error: "sinceRevision must be a revision number" }, { status: 400 });
    }
    try {
      const [doc, snapshot] = await Promise.all([
        agentLoadCanvas(convexAuth, auth.projectId!),
        agentLoadCanvasSnapshot(convexAuth, auth.projectId!, sinceRevision),
      ]);
      const revision = doc?.revision ?? null;
      // The revision returned here is always a valid sinceRevision for the next call.
      await rememberRevision(convexAuth, auth.projectId!, revision);
      if (revision === null || revision <= sinceRevision) {
        return NextResponse.json({ projectId, revision, sinceRevision, baseRevision: sinceRevision, exact: true, changes: [], text: "No design changes." });
      }
      if (!snapshot) {
        return NextResponse.json({
          projectId, revision, sinceRevision, baseRevision: null, exact: false, changes: null,
          text: "The canvas as it stood at that revision is no longer stored. Read the current design with get_screen_design.",
        });
      }
      const changes = diffCanvasDesign(
        normalizeRemoteCanvasState(snapshot.state),
        normalizeRemoteCanvasState(doc!.state),
      );
      const exact = snapshot.revision === sinceRevision;
      return NextResponse.json({
        projectId,
        revision,
        sinceRevision,
        baseRevision: snapshot.revision,
        exact,
        lastWriter: doc!.lastWriter ?? null,
        changes,
        text:
          (exact ? "" : `Compared with revision ${snapshot.revision}, the nearest stored state before ${sinceRevision}; it may include changes you already have.\n`) +
          describeDesignChanges(changes),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load canvas changes";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  return NextResponse.json({ error: "action must be get, get_node, get_code, write, or changes" }, { status: 400 });
}
