import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  executeAgentCritiqueDesign,
  resolveIndependentCritiqueModel,
} from "@/lib/agent/agent-critique";
import { buildAgentDesignBrief } from "@/lib/agent/agent-design-brief";
import { resolveAgentDesignState } from "@/lib/agent/agent-design-state";
import {
  agentRateLimitSubject,
  consumeAgentDailyCritiqueCaps,
} from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { agentLoadCanvas } from "@/lib/agent/convex-agent-client";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { createDesignMemoryClient } from "@/lib/design-memory/client";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { compileLayeredTaste, type LayeredTaste, type LearnedRule } from "@/lib/taste/compile";

export const runtime = "nodejs";
export const maxDuration = 120;

const MIN_VIEWPORT_WIDTH = 320;
const MAX_VIEWPORT_WIDTH = 2560;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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
 * Unbiased server-side visual critique: renders the artboard, runs deterministic layout/a11y
 * checks (`runChecks`) and taste checks (`checkTaste`), and invokes a strictly cross-family
 * vision judge (`critique`) against the project's top references + directives, mapping every
 * visual region issue back to concrete DesignNode sectionIds and nodeIds.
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
      width < MIN_VIEWPORT_WIDTH ||
      width > MAX_VIEWPORT_WIDTH)
  ) {
    return NextResponse.json(
      { error: `width must be a number between ${MIN_VIEWPORT_WIDTH} and ${MAX_VIEWPORT_WIDTH}` },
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

  // Enforce separate daily critique cap only when a cross-family LLM judge will run.
  const dailySubject = agentRateLimitSubject(preAuth);
  const judgePlan = resolveIndependentCritiqueModel(
    typeof authorModel === "string" ? authorModel : null,
  );
  if (dailySubject && judgePlan.available) {
    const daily = await consumeAgentDailyCritiqueCaps(dailySubject);
    if (!daily.allowed) {
      return NextResponse.json(
        {
          error:
            daily.scope === "user"
              ? "Daily visual critique limit reached for this account"
              : "Studio OS is at its daily visual critique capacity",
        },
        { status: 429, headers: { "Retry-After": String(daily.retryAfterSeconds) } },
      );
    }
  }

  const requestedItemId =
    (typeof artboardId === "string" && artboardId.trim()) ||
    (typeof itemId === "string" && itemId.trim()) ||
    undefined;

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const [doc, design, learned, projectSlug] = await Promise.all([
      agentLoadCanvas(convexAuth, auth.projectId!),
      resolveAgentDesignState({
        auth: convexAuth,
        projectId: auth.projectId!,
      }),
      createDesignMemoryClient(convexAuth)
        .listPreferences(projectId, "accepted", { includeUserScope: true })
        .then((prefs): LearnedRule[] =>
          prefs.map((p) => ({
            id: p.id,
            dimension: p.dimension,
            rule: p.rule,
            value: p.value,
            scope: p.scope,
            confidence: p.confidence,
          })),
        )
        .catch(() => [] as LearnedRule[]),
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

    const breakpoint: "desktop" | "mobile" =
      target.item.kind === "artboard" && target.item.breakpoint === "mobile"
        ? "mobile"
        : typeof width === "number" && width <= 480
          ? "mobile"
          : "desktop";

    const renderWidth =
      typeof width === "number"
        ? Math.round(width)
        : target.item.kind === "artboard"
          ? target.item.breakpoint === "mobile"
            ? BREAKPOINT_WIDTHS.mobile
            : BREAKPOINT_WIDTHS.desktop
          : clamp(
              Math.round(target.item.width || BREAKPOINT_WIDTHS.desktop),
              MIN_VIEWPORT_WIDTH,
              MAX_VIEWPORT_WIDTH,
            );

    const layeredTaste: LayeredTaste | null =
      learned.length > 0
        ? compileLayeredTaste({
            derived: design.tasteProfile,
            learned,
            scope: { projectId },
          })
        : null;

    const brief = buildAgentDesignBrief({
      tasteProfile: design.tasteProfile,
      designTokens: design.designTokens,
      layeredTaste,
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

    const critiqueResult = await executeAgentCritiqueDesign({
      itemId: target.item.id,
      tree: target.tree,
      width: renderWidth,
      breakpoint,
      prompt: resolvedPrompt,
      briefText: formatDirectivesText(brief),
      tasteProfile: layeredTaste?.tasteProfile ?? design.tasteProfile,
      designTokens: brief.tokens,
      canvasItems: canvasState.items,
      authorModel: typeof authorModel === "string" ? authorModel : null,
      includeImage: includeImage === true,
    });

    const canvasUrl = buildCanvasUrl(originFromRequest(req), {
      projectId: projectSlug ?? projectId,
      itemId: target.item.id,
    });

    const { renderedPngDataUrl, ...rest } = critiqueResult;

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
    if (isBrowserUnavailableError(error)) {
      return NextResponse.json(
        { error: "Rendering is unavailable on this deployment" },
        { status: 503 },
      );
    }
    const message = error instanceof Error ? error.message : "Critique failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
