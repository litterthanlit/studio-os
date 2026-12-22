import { NextRequest, NextResponse } from "next/server";
import { isCanvasWriteAborted, writeCanvasWithRebase } from "@/lib/agent/canvas-write-rebase";
import { resolveAgentDesignState } from "@/lib/agent/agent-design-state";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  MAX_BATCH_NODE_READS,
  buildCanvasSummary,
  extractWriteFocusTarget,
  getCanvasCode,
  getCanvasDirections,
  getCanvasNode,
  getCanvasNodes,
  getSavedBrainstormPick,
  listTopLevelNodeHints,
  resolveInsertedNodeIds,
  type CanvasAgentOperation,
  type PresentVisualOptionInput,
} from "@/lib/agent/canvas-agent-ops";
import {
  agentListApprovals,
  agentLoadCanvas,
  agentLoadCanvasSnapshot,
  agentRecordApprovalProgress,
  agentSaveAgentSelection,
  agentSaveCanvas,
  rememberRevision,
} from "@/lib/agent/convex-agent-client";
import {
  MAX_AGENT_DIRECTION_LABEL_CHARS,
  isValidAgentDirectionKind,
  isValidAgentDirectionStatus,
} from "@/lib/canvas/agent-direction";
import type { BrainstormOptionRef } from "@/lib/canvas/unified-canvas-state";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { describeDesignChanges, diffCanvasDesign } from "@/lib/canvas/design-changes";
import type { TasteProfile } from "@/types/taste-profile";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { withOpenFixes } from "@/lib/verify/approval-step";
import { openAppCommand } from "@/lib/verify/helper";
import { approvalProgressSchema, originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { getConvexErrorCode, isConvexErrorCode, isMissingConvexFunctionError } from "@/lib/convex/convex-error";
import { API_LIMITS, guardRequest, readGuardedJson } from "@/lib/security/api-guard";

const SURGICAL_WRITE_OPS = new Set([
  "patch_node",
  "insert_node",
  "delete_node",
  "move_node",
  "patch_code",
  "move_item",
]);

const READ_ACTIONS = new Set(["get", "get_node", "get_code", "get_directions", "changes"]);

const CANVAS_READ_RATE_LIMIT = {
  namespace: "agent-canvas-read",
  limit: 1200,
  windowMs: 60 * 60 * 1000,
} as const;

const CANVAS_WRITE_RATE_LIMIT = {
  namespace: "agent-canvas-write",
  limit: 360,
  windowMs: 60 * 60 * 1000,
} as const;

/**
 * POST /api/agent/canvas
 *
 * Read: { action: "get", projectId, includeState? }
 * Node: { action: "get_node", projectId, itemId, nodeId?, nodeIds?, maxDepth? }
 * Code: { action: "get_code", projectId, itemId }
 * Directions: { action: "get_directions", projectId, status?, kind? }
 * Approval: { action: "approval_progress", projectId, directionId, approval }
 * Present visual options: { action: "present_visual_options", projectId, directionId?, prompt?, title?, understanding?, summary?, questions?, actorLabel?, sketchItemIds?, referenceItemIds?, basedOn?, options, expectedRevision? }
 * Write: { action: "write", projectId, operations, expectedRevision?, includeSummary?, atomic? }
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
    action: "get" | "get_node" | "get_code" | "get_directions" | "approval_progress" | "present_visual_options" | "write" | "changes";
    projectId: string;
    itemId?: string;
    nodeId?: string;
    nodeIds?: unknown;
    maxDepth?: unknown;
    includeState?: boolean;
    atomic?: boolean;
    status?: unknown;
    kind?: unknown;
    operations?: CanvasAgentOperation[];
    expectedRevision?: number;
    includeSummary?: boolean;
    sinceRevision?: number;
    tasteProfile?: TasteProfile | null;
    designTokens?: DesignSystemTokens | null;
    directionId?: string;
    approval?: unknown;
    prompt?: string;
    title?: string;
    understanding?: string;
    summary?: string;
    questions?: string[];
    actorLabel?: string;
    sketchItemIds?: string[];
    referenceItemIds?: string[];
    basedOn?: BrainstormOptionRef;
    options?: PresentVisualOptionInput[];
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
  });
  if (!guarded.ok) {
    const blocked = await guardRequest(req, {
      requireAuth: false,
      rateLimit: { ...CANVAS_WRITE_RATE_LIMIT, subjectKey: agentRateLimitSubject(preAuth) },
    });
    if (!blocked.ok) return blocked.response;
    return guarded.response;
  }

  const isReadAction = typeof guarded.body?.action === "string" && READ_ACTIONS.has(guarded.body.action);
  const rateGuarded = await guardRequest(req, {
    requireAuth: false,
    rateLimit: {
      ...(isReadAction ? CANVAS_READ_RATE_LIMIT : CANVAS_WRITE_RATE_LIMIT),
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!rateGuarded.ok) return rateGuarded.response;

  const {
    action,
    projectId,
    itemId,
    nodeId,
    nodeIds,
    maxDepth,
    includeState,
    atomic,
    status,
    kind,
    operations,
    expectedRevision,
    includeSummary,
    sinceRevision,
    tasteProfile,
    designTokens,
    directionId,
    prompt,
    title,
    understanding,
    summary,
    questions,
    actorLabel,
    sketchItemIds,
    referenceItemIds,
    basedOn,
    options,
  } = guarded.body;

  if (typeof projectId !== "string" || !projectId.trim()) {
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

      await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc).catch(() => undefined);

      // Taste + tokens: request body, else the project's stored design state, else defaults.
      return NextResponse.json({
        projectId,
        revision: doc?.revision ?? null,
        ...(includeState === false ? {} : { canvasState }),
        summary: buildCanvasSummary(canvasState),
        tasteProfile: design.tasteProfile,
        designTokens: design.designTokens,
        designState: design.source,
        canvasUrl: buildCanvasUrl(origin, { projectId: projectSlug ?? projectId }),
      });
    } catch (error) {
      const message =
        getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load canvas");
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  if (action === "get_node") {
    const batchNodeIds = Array.isArray(nodeIds)
      ? nodeIds.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      : null;
    if (!itemId || (!nodeId && (!batchNodeIds || batchNodeIds.length === 0))) {
      return NextResponse.json({ error: "itemId and nodeId (or nodeIds) are required" }, { status: 400 });
    }
    if (batchNodeIds && batchNodeIds.length > MAX_BATCH_NODE_READS) {
      return NextResponse.json(
        { error: `nodeIds supports at most ${MAX_BATCH_NODE_READS} nodes per call` },
        { status: 400 },
      );
    }
    let resolvedMaxDepth: number | undefined;
    if (maxDepth !== undefined) {
      if (typeof maxDepth !== "number" || !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 10) {
        return NextResponse.json({ error: "maxDepth must be an integer between 0 and 10" }, { status: 400 });
      }
      resolvedMaxDepth = maxDepth;
    }

    try {
      const [doc, projectSlug] = await Promise.all([
        agentLoadCanvas(convexAuth, auth.projectId!),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);

      if (batchNodeIds && batchNodeIds.length > 0) {
        const batch = getCanvasNodes(canvasState, itemId, batchNodeIds, resolvedMaxDepth);
        if (!batch.ok) {
          return NextResponse.json(
            {
              error: batch.reason === "item_not_found" ? `Item "${itemId}" not found` : `Item "${itemId}" has no DesignNode tree`,
              availableItems: batch.availableItemIds,
            },
            { status: 404 },
          );
        }
        await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc).catch(() => undefined);
        return NextResponse.json({
          projectId,
          revision: doc?.revision ?? null,
          item: batch.item,
          nodes: batch.nodes,
          ...(batch.missingNodeIds.length > 0
            ? {
                missingNodeIds: batch.missingNodeIds,
                availableTopLevelNodes: listTopLevelNodeHints(canvasState, itemId),
              }
            : {}),
          canvasUrl: buildCanvasUrl(origin, {
            projectId: projectSlug ?? projectId,
            itemId,
            nodeId: batch.nodes[0]?.id,
          }),
        });
      }

      const result = getCanvasNode(canvasState, itemId, nodeId!, resolvedMaxDepth);
      if (!result) {
        const item = canvasState.items.find((entry) => entry.id === itemId);
        if (!item) {
          return NextResponse.json(
            {
              error: `Item "${itemId}" not found`,
              availableItems: canvasState.items
                .filter((entry) => entry.kind === "artboard" || entry.kind === "frame" || entry.kind === "text")
                .slice(0, 20)
                .map((entry) => ({ id: entry.id, kind: entry.kind, name: "name" in entry ? entry.name : null })),
            },
            { status: 404 },
          );
        }
        return NextResponse.json(
          {
            error: `Node "${nodeId}" not found in item "${itemId}"`,
            availableTopLevelNodes: listTopLevelNodeHints(canvasState, itemId),
          },
          { status: 404 },
        );
      }
      await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc).catch(() => undefined);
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
      const message =
        getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load node");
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
      await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc).catch(() => undefined);
      return NextResponse.json({
        projectId,
        revision: doc?.revision ?? null,
        item: {
          id: item.id,
          kind: item.kind,
          name: item.name,
          language: item.language,
          content: item.content,
          ...(item.viewMode ? { viewMode: item.viewMode } : {}),
          ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
        },
      });
    } catch (error) {
      const message =
        getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load code item");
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
          atomic: atomic === true,
          signal: req.signal,
        }),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);
      if (write.applied.length === 0 || !write.save) {
        const atomicAborted = atomic === true && write.errors.length > 0;
        return NextResponse.json(
          {
            error: atomicAborted ? "Atomic write aborted due to operation errors" : "No operations applied",
            ...(atomicAborted ? { atomicAborted: true, appliedBeforeAbort: write.applied.length } : {}),
            details: write.errors,
          },
          { status: 400 },
        );
      }

      if (write.save.unchanged) {
        await rememberRevision(convexAuth, auth.projectId!, write.save.revision).catch(() => undefined);
      }

      const savedPick = getSavedBrainstormPick(write.state, operations);
      const insertedNodeIds = resolveInsertedNodeIds(write, operations);
      const focus = extractWriteFocusTarget(operations, write.applied, insertedNodeIds);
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

      return NextResponse.json({
        ok: true,
        projectId,
        revision: write.save.revision,
        unchanged: write.save.unchanged,
        ...(savedPick ? { savedPick } : {}),
        appliedCount: write.applied.length,
        applied: write.applied,
        ...(write.errors.length > 0 || !isSurgicalOnly ? { errors: write.errors } : {}),
        warnings: write.warnings,
        rebased: write.rebased,
        // false when nothing in the saved canvas changed (e.g. a selection-only write).
        persisted: !write.save.unchanged,
        ...(insertedNodeIds.length === 1 ? { insertedNodeId: insertedNodeIds[0] } : {}),
        ...(insertedNodeIds.length > 0 ? { insertedNodeIds } : {}),
        ...(presenceSelection
          ? { selection: presenceSelection }
          : write.selection
            ? { selection: write.selection }
            : {}),
        canvasUrl: buildCanvasUrl(origin, {
          projectId: projectSlug ?? projectId,
          itemId: focus.itemId,
          nodeId: focus.nodeId,
          directionId: focus.directionId,
        }),
        ...(write.presentVisualOptionsResult
          ? { presentVisualOptions: write.presentVisualOptionsResult }
          : {}),
        ...(isSurgicalOnly ? {} : { summary: buildCanvasSummary(write.state) }),
      });
    } catch (error) {
      if (isCanvasWriteAborted(error)) {
        return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
      }
      const conflict = isConvexErrorCode(error, "CANVAS_REVISION_CONFLICT");
      const message =
        (conflict ? "CANVAS_REVISION_CONFLICT" : getConvexErrorCode(error)) ??
        (error instanceof Error ? error.message : "Failed to write canvas");
      return NextResponse.json({ error: message }, { status: conflict ? 409 : 502 });
    }
  }

  if (action === "present_visual_options") {
    if (!Array.isArray(options) || options.length === 0) {
      return NextResponse.json(
        { error: "options array (1 to 4 visual options) is required" },
        { status: 400 },
      );
    }

    const op: CanvasAgentOperation = {
      type: "present_visual_options",
      ...(directionId !== undefined ? { directionId } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(understanding !== undefined ? { understanding } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(questions !== undefined ? { questions } : {}),
      ...(actorLabel !== undefined ? { actorLabel } : {}),
      ...(sketchItemIds !== undefined ? { sketchItemIds } : {}),
      ...(referenceItemIds !== undefined ? { referenceItemIds } : {}),
      ...(basedOn !== undefined ? { basedOn } : {}),
      options,
    };

    try {
      const [write, projectSlug] = await Promise.all([
        writeCanvasWithRebase({
          load: () => agentLoadCanvas(convexAuth, auth.projectId!),
          save: (payload) => agentSaveCanvas(convexAuth, { projectId: auth.projectId!, ...payload }),
          buildOperations: () => [op],
          pinnedRevision: typeof expectedRevision === "number" ? expectedRevision : undefined,
          signal: req.signal,
        }),
        resolveProjectSlug(convexAuth, auth.projectId!),
      ]);

      if (write.applied.length === 0 || !write.save || !write.presentVisualOptionsResult) {
        return NextResponse.json(
          {
            error: write.errors[0] ?? "Failed to present visual options",
            details: write.errors,
          },
          { status: 400 },
        );
      }

      if (write.save.unchanged) {
        await rememberRevision(convexAuth, auth.projectId!, write.save.revision).catch(() => undefined);
      }

      const result = write.presentVisualOptionsResult;
      const canvasUrl = buildCanvasUrl(origin, {
        projectId: projectSlug ?? projectId,
        directionId: result.directionId,
      });

      return NextResponse.json({
        ok: true,
        projectId,
        revision: write.save.revision,
        unchanged: write.save.unchanged,
        rebased: write.rebased,
        warnings: write.warnings,
        directionId: result.directionId,
        status: result.status,
        optionMessageId: result.optionMessageId,
        optionItems: result.optionItems,
        canvasUrl,
      });
    } catch (error) {
      if (isCanvasWriteAborted(error)) {
        return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
      }
      const conflict = isConvexErrorCode(error, "CANVAS_REVISION_CONFLICT");
      const message =
        (conflict ? "CANVAS_REVISION_CONFLICT" : getConvexErrorCode(error)) ??
        (error instanceof Error ? error.message : "Failed to present visual options");
      return NextResponse.json({ error: message }, { status: conflict ? 409 : 502 });
    }
  }

  if (action === "changes") {
    if (typeof sinceRevision !== "number" || !Number.isInteger(sinceRevision) || sinceRevision < 0) {
      return NextResponse.json({ error: "sinceRevision must be a revision number" }, { status: 400 });
    }
    try {
      const doc = await agentLoadCanvas(convexAuth, auth.projectId!);
      const revision = doc?.revision ?? null;
      // The revision returned here is always a valid sinceRevision for the next call.
      await rememberRevision(convexAuth, auth.projectId!, revision, doc);
      if (revision === null || revision <= sinceRevision) {
        return NextResponse.json({
          projectId,
          revision,
          sinceRevision,
          baseRevision: sinceRevision,
          exact: true,
          changes: [],
          text: "No design changes.",
        });
      }
      const snapshot = await agentLoadCanvasSnapshot(convexAuth, auth.projectId!, sinceRevision);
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
      const message =
        getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load canvas changes");
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  // Approval progress is independent of the mutable direction thread. Never couple
  // a canvas write to this transition or accept an approval from the agent.
  if (action === "approval_progress") {
    const parsed = approvalProgressSchema.safeParse(guarded.body.approval);
    if (
      !parsed.success || typeof directionId !== "string" || !directionId.trim() ||
      directionId.trim().length > MAX_AGENT_DIRECTION_LABEL_CHARS ||
      Object.keys(guarded.body).some((key) => !["action", "projectId", "directionId", "approval"].includes(key))
    ) {
      return NextResponse.json({ error: "Invalid approval progress request" }, { status: 400 });
    }
    try {
      await agentRecordApprovalProgress(convexAuth, auth.projectId!, directionId.trim(), parsed.data);
      return NextResponse.json({ ok: true, projectId, directionId: directionId.trim(), approval: parsed.data });
    } catch (error) {
      const code = getConvexErrorCode(error);
      if (isConvexErrorCode(error, "FORBIDDEN", "PROJECT_FORBIDDEN", "UNAUTHORIZED", "UNAUTHENTICATED")) {
        return NextResponse.json({ error: "Approval access denied" }, { status: 403 });
      }
      return NextResponse.json(
        { error: code ?? "Could not record approval progress" },
        { status: code ? 409 : 502 },
      );
    }
  }

  if (action === "get_directions") {
    if (status !== undefined && status !== "open" && status !== "all" && !isValidAgentDirectionStatus(status)) {
      return NextResponse.json(
        {
          error:
            'status must be "open", "all", "pending", "in_progress", "options_ready", "picked", "done", or "dismissed"',
        },
        { status: 400 },
      );
    }
    if (kind !== undefined && !isValidAgentDirectionKind(kind)) {
      return NextResponse.json(
        { error: 'kind must be "direction" or "brainstorm"' },
        { status: 400 },
      );
    }
    try {
      const [doc, approvals] = await Promise.all([
        agentLoadCanvas(convexAuth, auth.projectId!),
        agentListApprovals(convexAuth, auth.projectId!).catch((error) => {
          // A shared canvas reader can see directions without access to private decisions.
          // During rollout distinguish unavailable metadata from a confirmed empty list.
          if (isConvexErrorCode(error, "PROJECT_FORBIDDEN") || isMissingConvexFunctionError(error)) return null;
          throw error;
        }),
      ]);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);
      const canvasSummary = buildCanvasSummary(canvasState);
      const directionsResult = getCanvasDirections(canvasState, { status, kind });
      await rememberRevision(convexAuth, auth.projectId!, doc?.revision, doc).catch(() => undefined);
      return NextResponse.json({
        projectId,
        revision: doc?.revision ?? null,
        ...directionsResult,
        approvals: withOpenFixes(approvals, canvasState.agentDirections),
        ...(approvals?.some(({ current }) => current) ? { openAppCommand: openAppCommand(origin, auth.projectId!) } : {}),
        ...(approvals === null
          ? { approvalWarning: "Approval metadata unavailable. Stop before implementing a picked option." }
          : {}),
        selection: canvasSummary.selection,
        openComments: canvasSummary.comments,
      });
    } catch (error) {
      const message =
        getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load canvas directions");
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  return NextResponse.json(
    {
      error:
        "action must be get, get_node, get_code, get_directions, approval_progress, present_visual_options, write, or changes",
    },
    { status: 400 },
  );
}
