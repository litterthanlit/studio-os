import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { agentLoadCanvas } from "@/lib/agent/convex-agent-client";
import {
  extractEffectiveReferenceHints,
  loadEffectiveAgentDesignState,
} from "@/lib/agent/effective-design-state";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { BREAKPOINT_WIDTHS, isDesignNodeTree } from "@/lib/canvas/compose";
import type { DesignNode } from "@/lib/canvas/design-node";
import { readGuardedJson } from "@/lib/security/api-guard";
import { checkTaste } from "@/lib/taste-check/check-taste";
import { tasteTargets } from "@/lib/taste-check/targets";
import { TasteCheckRefusal } from "@/lib/taste-check/types";
import { screenIdForArtboard } from "@/lib/taste/preferences";
import type { TasteProfile } from "@/types/taste-profile";

export const maxDuration = 60;

/** JSON escaping inflates a 1 MB HTML document past 1.2 MB; keep a 2.5 MB body cap. */
const MAX_BODY_BYTES = 2.5 * 1024 * 1024;

/**
 * At most one taste check in flight per caller. This is a module-level map, so it holds per
 * server instance only, and callers without a rate-limit subject share the one "anonymous" slot.
 */
const inFlight = new Map<string, boolean>();

function isValidTasteProfile(value: unknown): value is TasteProfile {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { summary?: unknown }).summary === "string"
  );
}

/**
 * POST /api/agent/check-taste
 * Body: { projectId, html?, artboardId?, rootSelector?, widths?, previousIssueIds?, targetsOnly? }
 *
 * Deterministic taste verification for an HTML page or a canvas artboard against the project's
 * stored taste profile. This route makes no model call, so it does not consume the daily
 * generation caps. Never echoes or logs submitted HTML, element text, font families, or selectors.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    html?: unknown;
    artboardId?: unknown;
    rootSelector?: unknown;
    widths?: unknown;
    previousIssueIds?: unknown;
    targetsOnly?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: MAX_BODY_BYTES,
    rateLimit: {
      namespace: "agent-check-taste",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    projectId,
    html,
    artboardId,
    rootSelector,
    widths,
    previousIssueIds,
    targetsOnly,
  } = guarded.body ?? {};

  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  if (targetsOnly !== undefined && typeof targetsOnly !== "boolean") {
    return NextResponse.json({ error: "targetsOnly must be a boolean" }, { status: 400 });
  }

  const hasHtml = html !== undefined;
  const hasArtboard = artboardId !== undefined;
  const hasTargetsOnly = targetsOnly === true;
  const modeCount = (hasHtml ? 1 : 0) + (hasArtboard ? 1 : 0) + (hasTargetsOnly ? 1 : 0);
  if (modeCount !== 1) {
    return NextResponse.json(
      { error: "Provide exactly one of html, artboardId, or targetsOnly: true" },
      { status: 400 },
    );
  }

  if (hasHtml && typeof html !== "string") {
    return NextResponse.json({ error: "html must be a string" }, { status: 400 });
  }
  if (hasArtboard && (typeof artboardId !== "string" || !artboardId.trim())) {
    return NextResponse.json({ error: "artboardId must be a non-empty string" }, { status: 400 });
  }
  if (rootSelector !== undefined && typeof rootSelector !== "string") {
    return NextResponse.json({ error: "rootSelector must be a string" }, { status: 400 });
  }
  if (widths !== undefined && !Array.isArray(widths)) {
    return NextResponse.json({ error: "widths must be an array of integers" }, { status: 400 });
  }
  if (previousIssueIds !== undefined && !Array.isArray(previousIssueIds)) {
    return NextResponse.json({ error: "previousIssueIds must be an array of strings" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const slot = agentRateLimitSubject(preAuth) ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "A taste check is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);

  try {
    const convexAuth = agentConvexAuthFromResult(auth);
    const prevIds = previousIssueIds as string[] | undefined;

    if (hasArtboard) {
      const doc = await agentLoadCanvas(convexAuth, auth.projectId!);
      const canvasState = doc?.state
        ? normalizeRemoteCanvasState(doc.state)
        : normalizeRemoteCanvasState(null);
      const targetItem = canvasState.items.find(
        (item) =>
          item.id === (artboardId as string) &&
          (item.kind === "artboard" || item.kind === "frame"),
      );
      const rawTree = targetItem ? getNodeTree(targetItem) : null;
      if (!targetItem || !rawTree || !isDesignNodeTree(rawTree)) {
        return NextResponse.json(
          { error: "Artboard not found or not a DesignNode artboard" },
          { status: 404 },
        );
      }

      const screenId =
        targetItem.kind === "artboard"
          ? screenIdForArtboard(targetItem, canvasState.items)
          : undefined;
      const canvasRefs = extractEffectiveReferenceHints(canvasState.items);
      const effectiveState = await loadEffectiveAgentDesignState({
        auth: convexAuth,
        projectId: auth.projectId!,
        screenId,
        references: canvasRefs,
      });
      if (!isValidTasteProfile(effectiveState.effectiveTaste)) {
        return NextResponse.json(
          {
            error:
              "This project has no taste profile yet. Add references and extract taste in Studio OS, then check again.",
          },
          { status: 400 },
        );
      }

      const resolvedTree = resolveTree(rawTree as DesignNode, canvasState.components ?? []);
      const width =
        targetItem.kind === "artboard"
          ? BREAKPOINT_WIDTHS[targetItem.breakpoint ?? "desktop"] ?? BREAKPOINT_WIDTHS.desktop
          : Math.max(320, Math.min(2560, Math.round(targetItem.width || BREAKPOINT_WIDTHS.desktop)));
      const result = await checkTaste({
        taste: effectiveState.effectiveTaste,
        layered: effectiveState.layeredTaste,
        source: { kind: "artboard", tree: resolvedTree, width },
        previousIssueIds: prevIds,
      });
      return NextResponse.json(result, { status: 200 });
    }

    const canvasRefsPromise = agentLoadCanvas(convexAuth, auth.projectId!)
      .then((doc) =>
        doc?.state
          ? extractEffectiveReferenceHints(normalizeRemoteCanvasState(doc.state).items)
          : [],
      )
      .catch(() => []);
    const effectiveState = await loadEffectiveAgentDesignState({
      auth: convexAuth,
      projectId: auth.projectId!,
      references: canvasRefsPromise,
    });
    if (!isValidTasteProfile(effectiveState.effectiveTaste)) {
      return NextResponse.json(
        {
          error:
            "This project has no taste profile yet. Add references and extract taste in Studio OS, then check again.",
        },
        { status: 400 },
      );
    }

    if (hasTargetsOnly) {
      return NextResponse.json(
        {
          targets: tasteTargets(effectiveState.effectiveTaste, {
            layered: effectiveState.layeredTaste,
          }).targets,
        },
        { status: 200 },
      );
    }

    const result = await checkTaste({
      taste: effectiveState.effectiveTaste,
      layered: effectiveState.layeredTaste,
      source: {
        kind: "html",
        html: html as string,
        rootSelector: rootSelector as string | undefined,
        widths: widths as number[] | undefined,
      },
      previousIssueIds: prevIds,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof TasteCheckRefusal) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Taste check failed" }, { status: 502 });
  } finally {
    inFlight.delete(slot);
  }
}
