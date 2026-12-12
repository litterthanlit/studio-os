import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { buildCanvasSummary, type CanvasAgentOperation } from "@/lib/agent/canvas-agent-ops";
import { isCanvasWriteAborted, writeCanvasWithRebase } from "@/lib/agent/canvas-write-rebase";
import {
  agentLoadCanvas,
  agentSaveCanvas,
  rememberRevision,
} from "@/lib/agent/convex-agent-client";
import {
  extractEffectiveReferenceHints,
  loadEffectiveAgentDesignState,
} from "@/lib/agent/effective-design-state";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import { resolveDesignMediaUrls } from "@/lib/canvas/design-media-resolver";
import { walkDesignTree, type DesignNode } from "@/lib/canvas/design-node";
import {
  sanitizeTreeStyles,
  validateAndNormalizeDesignTree,
} from "@/lib/canvas/design-tree-validator";
import { exceedsMaxTreeDepth, MAX_TREE_DEPTH } from "@/lib/canvas/tree-depth";
import type { ArtboardItem, Breakpoint } from "@/lib/canvas/unified-canvas-state";
import { getConvexErrorCode, isConvexErrorCode } from "@/lib/convex/convex-error";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { checkTaste } from "@/lib/taste-check/check-taste";
import type { TasteCheckResult } from "@/lib/taste-check/types";
import { screenIdForArtboard } from "@/lib/taste/preferences";
import type { TasteProfile } from "@/types/taste-profile";

export const maxDuration = 120;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidTasteProfile(value: unknown): value is TasteProfile {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { summary?: unknown }).summary === "string"
  );
}

function hasPhotoIntents(tree: DesignNode): boolean {
  let found = false;
  walkDesignTree(tree, (node) => {
    if (found) return;
    if (node.content?.src?.trim().startsWith("photo:")) {
      found = true;
      return;
    }
    if (node.style?.coverImage?.trim().startsWith("photo:")) {
      found = true;
    }
  });
  return found;
}

/**
 * POST /api/agent/submit-design
 * Body: {
 *   projectId, name?, breakpoint?: "desktop" | "mobile", tree,
 *   artboardId?, resolveMedia?: boolean, runTasteCheck?: boolean,
 *   x?, y?, siteId?, screenRole?, screenPurpose?
 * }
 *
 * Validates, sanitizes, optionally resolves `photo:` media intents, and writes an
 * agent-authored IR v7 DesignNode tree to the project canvas (creating a new artboard
 * or replacing an existing artboard's tree). Optionally runs deterministic `checkTaste`.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    name?: unknown;
    breakpoint?: unknown;
    tree?: unknown;
    artboardId?: unknown;
    resolveMedia?: unknown;
    runTasteCheck?: unknown;
    x?: unknown;
    y?: unknown;
    siteId?: unknown;
    screenRole?: unknown;
    screenPurpose?: unknown;
    includeSummary?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-submit-design",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    projectId,
    name,
    breakpoint,
    tree,
    artboardId,
    resolveMedia,
    runTasteCheck,
    x,
    y,
    siteId,
    screenRole,
    screenPurpose,
    includeSummary,
  } = guarded.body ?? {};

  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (!isPlainObject(tree)) {
    return NextResponse.json({ error: "tree must be a DesignNode object" }, { status: 400 });
  }
  if (exceedsMaxTreeDepth(tree)) {
    return NextResponse.json(
      { error: `tree exceeds maximum nesting depth (${MAX_TREE_DEPTH} levels)` },
      { status: 400 },
    );
  }

  let resolvedBreakpoint: Breakpoint = "desktop";
  if (breakpoint !== undefined) {
    if (breakpoint !== "desktop" && breakpoint !== "mobile") {
      return NextResponse.json(
        { error: 'breakpoint must be "desktop" or "mobile"' },
        { status: 400 },
      );
    }
    resolvedBreakpoint = breakpoint;
  }

  const resolvedArtboardIdInput =
    typeof artboardId === "string" && artboardId.trim() ? artboardId.trim() : undefined;
  if (artboardId !== undefined && !resolvedArtboardIdInput) {
    return NextResponse.json({ error: "artboardId must be a non-empty string" }, { status: 400 });
  }
  if (name !== undefined && typeof name !== "string") {
    return NextResponse.json({ error: "name must be a string" }, { status: 400 });
  }
  if (resolveMedia !== undefined && typeof resolveMedia !== "boolean") {
    return NextResponse.json({ error: "resolveMedia must be a boolean" }, { status: 400 });
  }
  if (runTasteCheck !== undefined && typeof runTasteCheck !== "boolean") {
    return NextResponse.json({ error: "runTasteCheck must be a boolean" }, { status: 400 });
  }
  if (x !== undefined && (typeof x !== "number" || !Number.isFinite(x))) {
    return NextResponse.json({ error: "x must be a finite number" }, { status: 400 });
  }
  if (y !== undefined && (typeof y !== "number" || !Number.isFinite(y))) {
    return NextResponse.json({ error: "y must be a finite number" }, { status: 400 });
  }
  if (siteId !== undefined && typeof siteId !== "string") {
    return NextResponse.json({ error: "siteId must be a string" }, { status: 400 });
  }
  if (screenRole !== undefined && typeof screenRole !== "string") {
    return NextResponse.json({ error: "screenRole must be a string" }, { status: 400 });
  }
  if (screenPurpose !== undefined && typeof screenPurpose !== "string") {
    return NextResponse.json({ error: "screenPurpose must be a string" }, { status: 400 });
  }
  if (includeSummary !== undefined && typeof includeSummary !== "boolean") {
    return NextResponse.json({ error: "includeSummary must be a boolean" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  // Validate structure & deduplicate IDs first, then strip unsafe style values.
  const validated = validateAndNormalizeDesignTree(structuredClone(tree));
  if (!validated.ok) {
    return NextResponse.json(
      { error: "Invalid DesignNode tree", reason: validated.reason },
      { status: 400 },
    );
  }

  const warnings: string[] = [...validated.warnings];
  let finalTree: DesignNode = sanitizeTreeStyles(validated.tree);

  if (resolveMedia !== false && hasPhotoIntents(finalTree)) {
    try {
      finalTree = await resolveDesignMediaUrls(finalTree);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown error";
      warnings.push(`Media resolution skipped: ${reason}`);
    }
  }

  const resolvedName =
    typeof name === "string" && name.trim()
      ? name.trim().slice(0, 120)
      : finalTree.name?.trim().slice(0, 120) || "Agent Design";

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const operation: CanvasAgentOperation = resolvedArtboardIdInput
      ? {
          type: "replace_artboard_tree",
          artboardId: resolvedArtboardIdInput,
          tree: finalTree,
        }
      : {
          type: "add_artboard",
          name: resolvedName,
          breakpoint: resolvedBreakpoint,
          tree: finalTree,
          ...(typeof x === "number" ? { x } : {}),
          ...(typeof y === "number" ? { y } : {}),
          ...(typeof siteId === "string" && siteId.trim() ? { siteId: siteId.trim() } : {}),
          ...(typeof screenRole === "string" && screenRole.trim()
            ? { screenRole: screenRole.trim() }
            : {}),
          ...(typeof screenPurpose === "string" && screenPurpose.trim()
            ? { screenPurpose: screenPurpose.trim() }
            : {}),
        };

    const [written, projectSlug] = await Promise.all([
      writeCanvasWithRebase({
        load: () => agentLoadCanvas(convexAuth, auth.projectId!),
        save: (payload) => agentSaveCanvas(convexAuth, { projectId: auth.projectId!, ...payload }),
        buildOperations: () => [operation],
        signal: req.signal,
      }),
      resolveProjectSlug(convexAuth, auth.projectId!),
    ]);

    if (written.applied.length === 0 || !written.save) {
      const notFound = written.errors.some((e) => e.includes("not found"));
      return NextResponse.json(
        { error: "Failed to persist submitted design", details: written.errors },
        { status: notFound ? 404 : 400 },
      );
    }

    for (const warning of written.warnings) {
      if (!warnings.includes(warning)) warnings.push(warning);
    }

    const appliedEntry = written.applied[0] ?? "";
    const artboardIdResult =
      resolvedArtboardIdInput ??
      (appliedEntry.startsWith("add_artboard:")
        ? appliedEntry.slice("add_artboard:".length)
        : "");

    await rememberRevision(convexAuth, auth.projectId!, written.save.revision);

    const savedArtboard = written.state.items.find(
      (item): item is ArtboardItem =>
        item.kind === "artboard" && item.id === artboardIdResult,
    );

    let tasteCheck: TasteCheckResult | undefined;
    if (runTasteCheck === true) {
      try {
        const screenId = savedArtboard
          ? screenIdForArtboard(savedArtboard, written.state.items)
          : undefined;
        const canvasRefs = extractEffectiveReferenceHints(written.state.items);
        const effectiveState = await loadEffectiveAgentDesignState({
          auth: convexAuth,
          projectId: auth.projectId!,
          screenId,
          references: canvasRefs,
        });
        if (!isValidTasteProfile(effectiveState.effectiveTaste)) {
          warnings.push("Taste check skipped: project has no taste profile yet");
        } else {
          const bp = savedArtboard?.breakpoint ?? resolvedBreakpoint;
          const width = BREAKPOINT_WIDTHS[bp] ?? BREAKPOINT_WIDTHS.desktop;
          const resolvedCheckTree = resolveTree(finalTree, written.state.components ?? []);
          tasteCheck = await checkTaste({
            taste: effectiveState.effectiveTaste,
            layered: effectiveState.layeredTaste,
            source: { kind: "artboard", tree: resolvedCheckTree, width },
          });
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown error";
        warnings.push(`Taste check skipped: ${reason}`);
      }
    }

    const canvasUrl = buildCanvasUrl(originFromRequest(req), {
      projectId: projectSlug ?? projectId,
      itemId: artboardIdResult || null,
    });

    const summary =
      includeSummary === true
        ? buildCanvasSummary(written.state)
        : {
            artboardCount: written.state.items.filter((item) => item.kind === "artboard").length,
            itemCount: written.state.items.length,
            artboard: savedArtboard
              ? {
                  id: savedArtboard.id,
                  name: savedArtboard.name,
                  breakpoint: savedArtboard.breakpoint,
                  siteId: savedArtboard.siteId,
                  screenRole: savedArtboard.screenRole ?? null,
                  screenPurpose: savedArtboard.screenPurpose ?? null,
                  sectionNames: (finalTree.children ?? []).map((child) => child.name || child.id),
                }
              : null,
          };

    return NextResponse.json({
      projectId,
      artboardId: artboardIdResult,
      revision: written.save.revision,
      warnings,
      rebased: written.rebased,
      persisted: !written.save.unchanged,
      ...(tasteCheck ? { tasteCheck } : {}),
      canvasUrl,
      summary,
    });
  } catch (error) {
    if (isCanvasWriteAborted(error)) {
      return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    }
    const conflict = isConvexErrorCode(error, "CANVAS_REVISION_CONFLICT");
    const tooLarge = !conflict && isConvexErrorCode(error, "CANVAS_TOO_LARGE");
    const message =
      (conflict
        ? "CANVAS_REVISION_CONFLICT"
        : tooLarge
          ? "CANVAS_TOO_LARGE"
          : getConvexErrorCode(error)) ??
      (error instanceof Error ? error.message : "Failed to submit design");
    return NextResponse.json(
      { error: message },
      { status: conflict ? 409 : tooLarge ? 413 : 502 },
    );
  }
}
