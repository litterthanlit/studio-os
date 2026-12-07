import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  executeAgentCritiqueDesign,
  MAX_CRITIQUE_WIDTH,
  MIN_CRITIQUE_WIDTH,
  resolveCritiqueViewport,
} from "@/lib/agent/agent-critique";
import { buildAgentDesignBrief } from "@/lib/agent/agent-design-brief";
import {
  agentRateLimitSubject,
  consumeAgentDailyCritiqueCaps,
} from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { agentLoadCanvas, rememberRevision } from "@/lib/agent/convex-agent-client";
import { loadEffectiveAgentDesignState } from "@/lib/agent/effective-design-state";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { screenIdForArtboard } from "@/lib/taste/preferences";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * At most one critique render in flight per caller on this server instance.
 * Callers without a rate-limit subject share the "anonymous" slot.
 */
const inFlight = new Map<string, boolean>();

class DailyCritiqueLimitError extends Error {
  constructor(scope: "user" | "global", readonly retryAfterSeconds: number) {
    super(scope === "user"
      ? "Daily visual critique limit reached for this account"
      : "Studio OS is at its daily visual critique capacity");
  }
}

function isBrowserUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("No Chromium executable found") ||
    message.includes("Failed to launch") ||
    message.includes("ENOENT")
  );
}

function resolveTargetItem(
  items: CanvasItem[],
  requestedId: string | undefined,
): { item: CanvasItem; tree: NonNullable<ReturnType<typeof getNodeTree>> } | null {
  if (requestedId) {
    const item = items.find((entry) => entry.id === requestedId);
    if (!item) return null;
    const tree = getNodeTree(item);
    return tree ? { item, tree } : null;
  }

  for (const item of items) {
    if (item.kind !== "artboard") continue;
    const tree = getNodeTree(item);
    if (tree) return { item, tree };
  }

  for (const item of items) {
    if (item.kind !== "frame") continue;
    const tree = getNodeTree(item);
    if (tree) return { item, tree };
  }

  return null;
}

function formatDirectivesText(brief: ReturnType<typeof buildAgentDesignBrief>): string {
  const lines: string[] = [];
  if (brief.tasteSummary.summary) {
    lines.push(`Taste: ${brief.tasteSummary.summary}`);
  }
  if (brief.directives.hard.length > 0) {
    lines.push("HARD:");
    for (const d of brief.directives.hard.slice(0, 12)) {
      lines.push(`- ${d.dimension}: ${d.rule}`);
    }
  }
  if (brief.directives.avoid.length > 0) {
    lines.push("AVOID:");
    for (const d of brief.directives.avoid.slice(0, 8)) {
      lines.push(`- ${d.dimension}: ${d.rule}`);
    }
  }
  return lines.join("\n").slice(0, 2400);
}

function stripDataUrlPrefix(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

/**
 * POST /api/agent/critique-design
 * Body: { projectId, artboardId?, itemId?, prompt?, authorModel?, width?, fidelityMode?, includeImage? }
 *
 * Renders the design and runs layout, accessibility and taste checks. With a known author model,
 * a judge from a different family reviews the render against the project's references and directives.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    artboardId?: unknown;
    itemId?: unknown;
    prompt?: unknown;
    authorModel?: unknown;
    width?: unknown;
    fidelityMode?: unknown;
    includeImage?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-critique-design",
      limit: 30,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const {
    projectId,
    artboardId,
    itemId,
    prompt,
    authorModel,
    width,
    fidelityMode,
    includeImage,
  } = guarded.body ?? {};

  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (artboardId !== undefined && typeof artboardId !== "string") {
    return NextResponse.json({ error: "artboardId must be a string" }, { status: 400 });
  }
  if (itemId !== undefined && typeof itemId !== "string") {
    return NextResponse.json({ error: "itemId must be a string" }, { status: 400 });
  }
  if (prompt !== undefined && typeof prompt !== "string") {
    return NextResponse.json({ error: "prompt must be a string" }, { status: 400 });
  }
  if (authorModel !== undefined && typeof authorModel !== "string") {
    return NextResponse.json({ error: "authorModel must be a string" }, { status: 400 });
  }
  if (includeImage !== undefined && typeof includeImage !== "boolean") {
    return NextResponse.json({ error: "includeImage must be a boolean" }, { status: 400 });
  }
  if (
    width !== undefined &&
    (typeof width !== "number" ||
      !Number.isFinite(width) ||
      width < MIN_CRITIQUE_WIDTH ||
      width > MAX_CRITIQUE_WIDTH)
  ) {
    return NextResponse.json(
      { error: `width must be a number between ${MIN_CRITIQUE_WIDTH} and ${MAX_CRITIQUE_WIDTH}` },
      { status: 400 },
    );
  }

  let resolvedFidelityMode: FidelityMode = "balanced";
  if (fidelityMode !== undefined) {
    if (fidelityMode !== "close" && fidelityMode !== "balanced" && fidelityMode !== "push") {
      return NextResponse.json(
        { error: 'fidelityMode must be "close", "balanced", or "push"' },
        { status: 400 },
      );
    }
    resolvedFidelityMode = fidelityMode;
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") {
    return NextResponse.json(
      { error: "Rendering is unavailable on this deployment" },
      { status: 503 },
    );
  }

  const dailySubject = agentRateLimitSubject(preAuth);
  const slot = dailySubject ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "A design critique is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);

  const requestedItemId =
    (typeof artboardId === "string" && artboardId.trim()) ||
    (typeof itemId === "string" && itemId.trim()) ||
    undefined;

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const [doc, projectSlug] = await Promise.all([
      agentLoadCanvas(convexAuth, auth.projectId!),
      resolveProjectSlug(convexAuth, auth.projectId!),
    ]);

    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);

    const target = resolveTargetItem(canvasState.items, requestedItemId);
    if (!target) {
      return NextResponse.json(
        {
          error: requestedItemId
            ? "Artboard or frame not found or not a DesignNode tree"
            : "No renderable artboard or frame found on canvas",
        },
        { status: 404 },
      );
    }

    const screenId =
      target.item.kind === "artboard"
        ? screenIdForArtboard(target.item, canvasState.items)
        : undefined;
    const canvasRefs = canvasState.items
      .filter((entry): entry is Extract<CanvasItem, { kind: "reference" }> => entry.kind === "reference")
      .map((entry) => ({ id: entry.id, imageUrl: entry.imageUrl, contentHash: entry.contentHash }));
    const effectiveState = await loadEffectiveAgentDesignState({
      auth: convexAuth,
      projectId: auth.projectId!,
      screenId,
      fidelityMode: resolvedFidelityMode,
      references: canvasRefs,
    });

    const viewport = resolveCritiqueViewport(target.item, width, canvasState.activeBreakpoint);

    const brief = buildAgentDesignBrief({
      tasteProfile: effectiveState.effectiveTaste,
      designTokens: effectiveState.effectiveTokens,
      tokensAlreadyLayered: true,
      layeredTaste: effectiveState.layeredTaste,
      fidelityMode: resolvedFidelityMode,
    });

    const defaultPromptParts = [
      target.item.kind === "artboard" || target.item.kind === "frame" ? target.item.name : "Design",
      target.item.kind === "artboard" && target.item.screenPurpose
        ? target.item.screenPurpose
        : null,
    ].filter((part): part is string => Boolean(part && part.trim()));

    const resolvedPrompt =
      typeof prompt === "string" && prompt.trim()
        ? prompt.trim().slice(0, 1200)
        : defaultPromptParts.join(" — ") || "Critique this screen against the project taste and references.";

    const critiqueResult = await executeAgentCritiqueDesign(
      {
        itemId: target.item.id,
        tree: target.tree,
        ...viewport,
        prompt: resolvedPrompt,
        briefText: formatDirectivesText(brief),
        tasteProfile: effectiveState.effectiveTaste,
        layeredTaste: effectiveState.layeredTaste,
        designTokens: brief.tokens,
        canvasItems: canvasState.items,
        components: canvasState.components,
        variableStore: canvasState.variables,
        authorModel: typeof authorModel === "string" ? authorModel : null,
        includeImage: includeImage === true,
      },
      {
        consumeJudgeBudget: async () => {
          if (dailySubject) {
            const daily = await consumeAgentDailyCritiqueCaps(dailySubject);
            if (!daily.allowed) throw new DailyCritiqueLimitError(daily.scope, daily.retryAfterSeconds);
          }
          return { allowed: true };
        },
      },
    );

    const canvasUrl = buildCanvasUrl(originFromRequest(req), {
      projectId: projectSlug ?? projectId,
      itemId: target.item.id,
    });

    const { renderedPngDataUrl, ...rest } = critiqueResult;

    await rememberRevision(convexAuth, auth.projectId!, doc?.revision).catch(() => undefined);

    return NextResponse.json({
      projectId,
      itemId: target.item.id,
      artboardId: target.item.id,
      revision: doc?.revision ?? null,
      canvasUrl,
      ...rest,
      ...(renderedPngDataUrl
        ? { imageBase64: stripDataUrlPrefix(renderedPngDataUrl), mimeType: "image/png" as const }
        : {}),
    });
  } catch (error) {
    if (error instanceof DailyCritiqueLimitError) {
      return NextResponse.json(
        { error: error.message },
        { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } },
      );
    }
    if (isBrowserUnavailableError(error)) {
      return NextResponse.json(
        { error: "Rendering is unavailable on this deployment" },
        { status: 503 },
      );
    }
    const message = error instanceof Error ? error.message : "Critique failed";
    return NextResponse.json({ error: message }, { status: 502 });
  } finally {
    inFlight.delete(slot);
  }
}
