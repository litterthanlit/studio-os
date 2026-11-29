import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { isIgnoredOrMutedReference } from "@/lib/agent/agent-references";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { buildCanvasUrl, resolveProjectSlug } from "@/lib/agent/canvas-url";
import { agentLoadCanvas, rememberRevision } from "@/lib/agent/convex-agent-client";
import { loadEffectiveAgentDesignState } from "@/lib/agent/effective-design-state";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { resolveTree } from "@/lib/canvas/component-resolver";
import { BREAKPOINT_WIDTHS, MOBILE_MEDIA_MAX_WIDTH } from "@/lib/canvas/compose";
import { sanitizeTreeStyles } from "@/lib/canvas/design-tree-validator";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import {
  getEffectiveReferenceWeight,
  type CanvasItem,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import {
  MAX_STAGE_HEIGHT,
  MIN_REGION_SIZE,
  buildCanvasComposite,
  buildSpatialEyesContext,
  computeRenderStageBounds,
  findVisibleSketchesForItem,
  resolveItemWorldRect,
  type CanvasRenderRegion,
} from "@/lib/render/canvas-snapshot";
import { renderDesignTree, renderDocument } from "@/lib/render/render";
import type { NodeBox } from "@/lib/render/types";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { fetchPublicImage } from "@/lib/security/fetch-public-image";

export const runtime = "nodejs";
export const maxDuration = 60;

const MIN_VIEWPORT_WIDTH = 320;
const MAX_VIEWPORT_WIDTH = 2560;
const MAX_REQUEST_REGION_SIZE = 4000;
const MOBILE_VIEWPORT_MAX = MOBILE_MEDIA_MAX_WIDTH;
const DEFAULT_MAX_OUTPUT_WIDTH = 1280;
const DEFAULT_MAX_OUTPUT_HEIGHT = 2400;
const MIN_MAX_OUTPUT_HEIGHT = 200;
const MAX_SOURCE_HEIGHT = 6000;
const NODE_CONTEXT_PAD = 16;
const MAX_STAGE_REFERENCE_IMAGES = 4;
const STAGE_REF_MAX_DIM = 1024;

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

function validateRegionParam(
  raw: unknown,
): { ok: true; region: CanvasRenderRegion } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "region must be an object with numeric x, y, width, height" };
  }
  const obj = raw as Record<string, unknown>;
  const { x, y, width, height } = obj;
  if (
    typeof x !== "number" ||
    !Number.isFinite(x) ||
    typeof y !== "number" ||
    !Number.isFinite(y) ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    typeof height !== "number" ||
    !Number.isFinite(height)
  ) {
    return { ok: false, error: "region x, y, width, and height must be finite numbers" };
  }
  if (
    width < MIN_REGION_SIZE ||
    width > MAX_REQUEST_REGION_SIZE ||
    height < MIN_REGION_SIZE ||
    height > MAX_REQUEST_REGION_SIZE
  ) {
    return {
      ok: false,
      error: `region width and height must be between ${MIN_REGION_SIZE} and ${MAX_REQUEST_REGION_SIZE}`,
    };
  }
  return { ok: true, region: { x, y, width, height } };
}

async function resolveReferenceImagesForStage(
  stageItems: readonly CanvasItem[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const candidates = stageItems
    .filter(
      (item): item is ReferenceItem =>
        item.kind === "reference" &&
        !isIgnoredOrMutedReference(item) &&
        Boolean(item.imageUrl?.trim()),
    )
    .sort((a, b) => {
      const rank = (ref: ReferenceItem) =>
        getEffectiveReferenceWeight(ref) === "primary" ? 0 : 1;
      return rank(a) - rank(b);
    })
    .slice(0, MAX_STAGE_REFERENCE_IMAGES);

  await Promise.all(
    candidates.map(async (ref) => {
      try {
        const fetched = await fetchPublicImage(ref.imageUrl);
        const encoded = await sharp(fetched.body, {
          limitInputPixels: 36_000_000,
          sequentialRead: true,
        })
          .rotate()
          .resize({
            width: STAGE_REF_MAX_DIM,
            height: STAGE_REF_MAX_DIM,
            fit: "inside",
            withoutEnlargement: true,
          })
          .jpeg({ quality: 82 })
          .toBuffer();
        result.set(ref.id, `data:image/jpeg;base64,${encoded.toString("base64")}`);
      } catch {
        // Silently skip broken or refused external reference images so render never fails.
      }
    }),
  );

  return result;
}

function referenceHintsFromItems(items: readonly CanvasItem[]) {
  return items
    .filter((item): item is ReferenceItem => item.kind === "reference")
    .map((ref) => ({
      id: ref.id,
      imageUrl: ref.imageUrl,
      contentHash: ref.contentHash,
    }));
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
 * Body: {
 *   projectId, itemId?, artboardId?, nodeId?, width?, maxHeight?,
 *   sketchId?, region?, includeSketches?, includeEyesContext?
 * }
 *
 * Renders an artboard/frame (automatically compositing visible redline sketches),
 * a specific sketch, or an arbitrary spatial canvas region using the locked-down
 * server Chromium renderer and returns a compact PNG + optional Eyes context + canvasUrl.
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
    sketchId?: unknown;
    region?: unknown;
    includeSketches?: unknown;
    includeEyesContext?: unknown;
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

  const {
    projectId,
    itemId,
    artboardId,
    nodeId,
    width,
    maxHeight,
    sketchId,
    region,
    includeSketches,
    includeEyesContext,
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
  if (nodeId !== undefined && typeof nodeId !== "string") {
    return NextResponse.json({ error: "nodeId must be a string" }, { status: 400 });
  }
  if (sketchId !== undefined && typeof sketchId !== "string") {
    return NextResponse.json({ error: "sketchId must be a string" }, { status: 400 });
  }
  if (includeSketches !== undefined && typeof includeSketches !== "boolean") {
    return NextResponse.json({ error: "includeSketches must be a boolean" }, { status: 400 });
  }
  if (includeEyesContext !== undefined && typeof includeEyesContext !== "boolean") {
    return NextResponse.json({ error: "includeEyesContext must be a boolean" }, { status: 400 });
  }

  let validatedRegion: CanvasRenderRegion | undefined;
  if (region !== undefined) {
    const check = validateRegionParam(region);
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: 400 });
    }
    validatedRegion = check.region;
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

  const resolvedSketchId =
    typeof sketchId === "string" && sketchId.trim() ? sketchId.trim() : undefined;
  const requestedItemId =
    (typeof artboardId === "string" && artboardId.trim()) ||
    (typeof itemId === "string" && itemId.trim()) ||
    undefined;
  const resolvedNodeId = typeof nodeId === "string" && nodeId.trim() ? nodeId.trim() : null;
  const effectiveMaxHeight =
    typeof maxHeight === "number" ? Math.round(maxHeight) : DEFAULT_MAX_OUTPUT_HEIGHT;
  const effectiveIncludeSketches = includeSketches !== false;

  const convexAuth = agentConvexAuthFromResult(auth);

  try {
    const [doc, projectSlug] = await Promise.all([
      agentLoadCanvas(convexAuth, auth.projectId!),
      resolveProjectSlug(convexAuth, auth.projectId!),
    ]);
    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);

    // 1. Spatial mode: sketchId or region
    if (resolvedSketchId || validatedRegion) {
      const stage = computeRenderStageBounds(canvasState.items, {
        sketchId: resolvedSketchId,
        region: validatedRegion,
      });
      if (!stage) {
        return NextResponse.json(
          { error: resolvedSketchId ? "Sketch not found on canvas" : "Invalid render region" },
          { status: resolvedSketchId ? 404 : 400 },
        );
      }

      const wantsEyes = includeEyesContext !== false;
      const [resolvedReferenceDataUrls, effectiveDesignState] = await Promise.all([
        resolveReferenceImagesForStage(stage.intersectingItems),
        wantsEyes
          ? loadEffectiveAgentDesignState({
              auth: convexAuth,
              projectId: auth.projectId!,
              references: referenceHintsFromItems(canvasState.items),
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const composite = buildCanvasComposite({
        items: canvasState.items,
        stageItems: stage.intersectingItems,
        components: canvasState.components ?? [],
        bounds: stage.bounds,
        resolvedReferenceDataUrls,
        annotateLabels: true,
      });

      const rendered = await renderDocument({
        html: composite.html,
        fontFamilies: composite.fontFamilies,
        viewport: {
          width: clamp(Math.round(stage.bounds.width), MIN_VIEWPORT_WIDTH, MAX_VIEWPORT_WIDTH),
          height: Math.max(200, Math.round(stage.bounds.height)),
          deviceScaleFactor: 1,
        },
      });

      const image = await prepareRenderedPng({
        pngDataUrl: rendered.png,
        nodeBox: null,
        maxHeight: effectiveMaxHeight,
      });

      const spatialContext = wantsEyes
        ? buildSpatialEyesContext({
            items: canvasState.items,
            bounds: stage.bounds,
            effectiveDesignState,
            includedItems: stage.intersectingItems,
          })
        : undefined;

      const canvasUrl = buildCanvasUrl(originFromRequest(req), {
        projectId: projectSlug ?? projectId,
        itemId: stage.anchorItemId ?? resolvedSketchId ?? undefined,
      });

      await rememberRevision(convexAuth, auth.projectId!, doc?.revision).catch(() => undefined);

      return NextResponse.json({
        projectId,
        mode: resolvedSketchId ? ("sketch" as const) : ("region" as const),
        ...(resolvedSketchId ? { sketchId: resolvedSketchId } : {}),
        itemId: stage.anchorItemId,
        revision: doc?.revision ?? null,
        width: image.width,
        height: image.height,
        mimeType: "image/png" as const,
        imageBase64: image.imageBase64,
        truncated: image.truncated,
        bounds: stage.bounds,
        ...(spatialContext ? { spatialContext } : {}),
        canvasUrl,
        fonts: rendered.fonts,
        ms: rendered.ms,
      });
    }

    // 2. Standard item mode (artboardId / itemId / default first artboard)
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
          : clamp(
              Math.round(target.item.width || BREAKPOINT_WIDTHS.desktop),
              MIN_VIEWPORT_WIDTH,
              MAX_VIEWPORT_WIDTH,
            );

    const effectiveBreakpoint =
      (target.item.kind === "artboard" && target.item.breakpoint === "mobile") ||
      renderWidth <= MOBILE_VIEWPORT_MAX
        ? "mobile"
        : "desktop";

    const overlappingSketches = effectiveIncludeSketches
      ? findVisibleSketchesForItem(canvasState.items, target.item.id)
      : [];

    let rendered: Awaited<ReturnType<typeof renderDocument>>;
    let itemStageBounds = resolveItemWorldRect(target.item, canvasState.items);

    if (overlappingSketches.length === 0) {
      // Exact existing renderDesignTree path (zero regression, preserves LRU cache).
      const resolvedTree = resolveBreakpointTree(
        resolveTree(target.tree, canvasState.components ?? []),
        effectiveBreakpoint,
      );
      const sanitizedTree = sanitizeTreeStyles(resolvedTree);
      rendered = await renderDesignTree(sanitizedTree, { width: renderWidth });
    } else {
      const stage = computeRenderStageBounds(canvasState.items, {
        itemId: target.item.id,
        pad: 0,
      });
      const baseBounds = stage?.bounds ?? itemStageBounds;
      const targetOffsetX = Math.max(0, target.item.x - baseBounds.x);
      const adjustedBounds: CanvasRenderRegion = {
        ...baseBounds,
        width: clamp(
          Math.max(baseBounds.width, Math.ceil(targetOffsetX + renderWidth)),
          MIN_REGION_SIZE,
          MAX_VIEWPORT_WIDTH,
        ),
      };
      itemStageBounds = adjustedBounds;

      const composite = buildCanvasComposite({
        items: canvasState.items,
        stageItems: [target.item, ...overlappingSketches],
        components: canvasState.components ?? [],
        bounds: adjustedBounds,
        annotateLabels: false,
        breakpoint: effectiveBreakpoint,
        itemWidthOverride: { itemId: target.item.id, width: renderWidth },
        allowNaturalStageHeight: true,
        naturalFlowItemId: target.item.id,
      });

      rendered = await renderDocument({
        html: composite.html,
        fontFamilies: composite.fontFamilies,
        viewport: {
          width: clamp(Math.round(adjustedBounds.width), MIN_VIEWPORT_WIDTH, MAX_VIEWPORT_WIDTH),
          height: clamp(Math.round(adjustedBounds.height), 200, MAX_STAGE_HEIGHT),
          deviceScaleFactor: 1,
        },
      });
    }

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

    const [image, effectiveDesignState] = await Promise.all([
      prepareRenderedPng({
        pngDataUrl: rendered.png,
        nodeBox,
        maxHeight: effectiveMaxHeight,
      }),
      includeEyesContext === true
        ? loadEffectiveAgentDesignState({
            auth: convexAuth,
            projectId: auth.projectId!,
            references: referenceHintsFromItems(canvasState.items),
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const spatialContext =
      includeEyesContext === true
        ? buildSpatialEyesContext({
            items: canvasState.items,
            bounds: itemStageBounds,
            effectiveDesignState,
          })
        : undefined;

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
      ...(overlappingSketches.length > 0
        ? { overlaySketchIds: overlappingSketches.map((s) => s.id) }
        : {}),
      ...(spatialContext ? { spatialContext } : {}),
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
