import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { agentLoadCanvas, rememberRevision } from "@/lib/agent/convex-agent-client";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { BREAKPOINT_WIDTHS, MOBILE_MEDIA_MAX_WIDTH } from "@/lib/canvas/compose";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";
import { renderDesignTree } from "@/lib/render/render";
import type { NodeBox } from "@/lib/render/types";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

export const runtime = "nodejs";
export const maxDuration = 60;

const MIN_VIEWPORT_WIDTH = 320;
const MAX_VIEWPORT_WIDTH = 2560;
const MOBILE_VIEWPORT_MAX = MOBILE_MEDIA_MAX_WIDTH;
const DEFAULT_MAX_OUTPUT_WIDTH = 1280;
const DEFAULT_MAX_OUTPUT_HEIGHT = 2400;
const MIN_MAX_OUTPUT_HEIGHT = 200;
const MAX_SOURCE_HEIGHT = 6000;
const NODE_CONTEXT_PAD = 16;

/**
 * At most one render in flight per caller on this server instance.
 * Callers without a rate-limit subject share the "anonymous" slot.
 */
const inFlight = new Map<string, boolean>();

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

function decodePngDataUrl(pngDataUrl: string): Buffer {
  const comma = pngDataUrl.indexOf(",");
  const base64 = comma >= 0 ? pngDataUrl.slice(comma + 1) : pngDataUrl;
  return Buffer.from(base64, "base64");
}

async function prepareRenderedPng(args: {
  pngDataUrl: string;
  nodeBox: NodeBox | null;
  maxHeight: number;
}): Promise<{
  imageBase64: string;
  width: number;
  height: number;
  truncated: boolean;
}> {
  const sourceBuffer = decodePngDataUrl(args.pngDataUrl);
  const metadata = await sharp(sourceBuffer).metadata();
  const srcWidth = metadata.width ?? 0;
  const srcHeight = metadata.height ?? 0;
  if (srcWidth < 1 || srcHeight < 1) {
    throw new Error("Rendered PNG has invalid dimensions");
  }

  let pipeline = sharp(sourceBuffer);
  let truncated = false;

  if (args.nodeBox) {
    const left = clamp(Math.floor(args.nodeBox.x) - NODE_CONTEXT_PAD, 0, srcWidth - 1);
    const top = clamp(Math.floor(args.nodeBox.y) - NODE_CONTEXT_PAD, 0, srcHeight - 1);
    const right = clamp(
      Math.ceil(args.nodeBox.x + args.nodeBox.width) + NODE_CONTEXT_PAD,
      left + 1,
      srcWidth,
    );
    const bottom = clamp(
      Math.ceil(args.nodeBox.y + args.nodeBox.height) + NODE_CONTEXT_PAD,
      top + 1,
      srcHeight,
    );
    const rawHeight = bottom - top;
    const extractHeight = Math.min(rawHeight, MAX_SOURCE_HEIGHT);
    truncated = rawHeight > MAX_SOURCE_HEIGHT;
    pipeline = pipeline.extract({
      left,
      top,
      width: right - left,
      height: extractHeight,
    });
  } else if (srcHeight > MAX_SOURCE_HEIGHT) {
    truncated = true;
    pipeline = pipeline.extract({
      left: 0,
      top: 0,
      width: srcWidth,
      height: MAX_SOURCE_HEIGHT,
    });
  }

  const { data, info } = await pipeline
    .resize({
      width: DEFAULT_MAX_OUTPUT_WIDTH,
      height: args.maxHeight,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png({ compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });

  return {
    imageBase64: data.toString("base64"),
    width: info.width,
    height: info.height,
    truncated,
  };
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

/**
 * POST /api/agent/render
 * Body: { projectId, itemId?, artboardId?, nodeId?, width?, maxHeight? }
 *
 * Renders an artboard or frame (or crops to a single node inside it) using the
 * locked-down server Chromium renderer and returns a compact PNG + canvas deep link.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    itemId?: unknown;
    artboardId?: unknown;
    nodeId?: unknown;
    width?: unknown;
    maxHeight?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-render",
      limit: 60,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, itemId, artboardId, nodeId, width, maxHeight } = guarded.body ?? {};

  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (artboardId !== undefined && typeof artboardId !== "string") {
    return NextResponse.json({ error: "artboardId must be a string" }, { status: 400 });
  }
  if (itemId !== undefined && typeof itemId !== "string") {
    return NextResponse.json({ error: "itemId must be a string" }, { status: 400 });
  }
  if (nodeId !== undefined && typeof nodeId !== "string") {
    return NextResponse.json({ error: "nodeId must be a string" }, { status: 400 });
  }
  if (
    width !== undefined &&
    (typeof width !== "number" || !Number.isFinite(width) || width < MIN_VIEWPORT_WIDTH || width > MAX_VIEWPORT_WIDTH)
  ) {
    return NextResponse.json(
      { error: `width must be a number between ${MIN_VIEWPORT_WIDTH} and ${MAX_VIEWPORT_WIDTH}` },
      { status: 400 },
    );
  }
  if (
    maxHeight !== undefined &&
    (typeof maxHeight !== "number" ||
      !Number.isFinite(maxHeight) ||
      maxHeight < MIN_MAX_OUTPUT_HEIGHT ||
      maxHeight > MAX_SOURCE_HEIGHT)
  ) {
    return NextResponse.json(
      { error: `maxHeight must be a number between ${MIN_MAX_OUTPUT_HEIGHT} and ${MAX_SOURCE_HEIGHT}` },
      { status: 400 },
    );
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

  const slot = agentRateLimitSubject(preAuth) ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "A render is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);

  const requestedItemId =
    (typeof artboardId === "string" && artboardId.trim()) ||
    (typeof itemId === "string" && itemId.trim()) ||
    undefined;
  const resolvedNodeId = typeof nodeId === "string" && nodeId.trim() ? nodeId.trim() : null;
  const effectiveMaxHeight =
    typeof maxHeight === "number" ? Math.round(maxHeight) : DEFAULT_MAX_OUTPUT_HEIGHT;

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

    const renderWidth =
      typeof width === "number"
        ? Math.round(width)
        : target.item.kind === "artboard"
          ? target.item.width > 0 &&
            (target.item.breakpoint === "desktop" || target.item.width !== BREAKPOINT_WIDTHS.desktop)
            ? Math.round(target.item.width)
            : target.item.breakpoint === "mobile"
              ? BREAKPOINT_WIDTHS.mobile
              : BREAKPOINT_WIDTHS.desktop
          : clamp(Math.round(target.item.width || BREAKPOINT_WIDTHS.desktop), MIN_VIEWPORT_WIDTH, MAX_VIEWPORT_WIDTH);

    const effectiveBreakpoint =
      (target.item.kind === "artboard" && target.item.breakpoint === "mobile") ||
      renderWidth <= MOBILE_VIEWPORT_MAX
        ? "mobile"
        : "desktop";
    const resolvedTree = resolveBreakpointTree(
      resolveTree(target.tree, canvasState.components ?? []),
      effectiveBreakpoint,
    );
    const sanitizedTree = sanitizeTreeStyles(resolvedTree);
    const rendered = await renderDesignTree(sanitizedTree, { width: renderWidth });

    let nodeBox: NodeBox | null = null;
    if (resolvedNodeId) {
      const renderedNode =
        rendered.nodes[resolvedNodeId] ??
        Object.entries(rendered.nodes).find(([id]) => id.startsWith(`${resolvedNodeId}::`))?.[1];
      if (!renderedNode) {
        return NextResponse.json(
          { error: "Node not found in the rendered artboard" },
          { status: 404 },
        );
      }
      nodeBox = renderedNode.box;
    }

    const image = await prepareRenderedPng({
      pngDataUrl: rendered.png,
      nodeBox,
      maxHeight: effectiveMaxHeight,
    });

    const canvasUrl = buildCanvasUrl(originFromRequest(req), {
      projectId: projectSlug ?? projectId,
      itemId: target.item.id,
      nodeId: resolvedNodeId,
    });

    await rememberRevision(convexAuth, auth.projectId!, doc?.revision).catch(() => undefined);

    return NextResponse.json({
      projectId,
      itemId: target.item.id,
      artboardId: target.item.id,
      nodeId: resolvedNodeId,
      revision: doc?.revision ?? null,
      width: image.width,
      height: image.height,
      mimeType: "image/png" as const,
      imageBase64: image.imageBase64,
      truncated: image.truncated,
      document: rendered.document,
      canvasUrl,
      fonts: rendered.fonts,
      ms: rendered.ms,
    });
  } catch (error) {
    if (isBrowserUnavailableError(error)) {
      return NextResponse.json(
        { error: "Rendering is unavailable on this deployment" },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: "Render failed" }, { status: 502 });
  } finally {
    inFlight.delete(slot);
  }
}
