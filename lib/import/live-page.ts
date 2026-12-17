// lib/import/live-page.ts
// Server-only: converts a live deployed page already open in the render browser into a validated,
// sanitized DesignNode tree so onboarding pages land on the canvas as editable artboards.

import type { Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";
import { evaluateAtRootWithLimits, extractDesignTree, type ImportLoss, type PageBox } from "./html-to-design";
import { IMPORT_LIMITS, validateImportedTree } from "./import-html";

export const LIVE_PAGE_LIMITS = {
  maxElements: 6000,
  maxDepth: 60,
} as const;

/** Per-page serialized tree cap so multiple editable page artboards fit safely under Convex's 1 MB doc limit. */
export const LIVE_PAGE_MAX_TREE_JSON_BYTES = 180 * 1024;

export type LivePageResult =
  | { ok: true; tree: DesignNode; losses: ImportLoss[]; viewportOnly?: boolean }
  | { ok: false; reason: string };

// Read just the foreground canvas when it fills the screen. WebGL normally
// clears its drawing buffer after compositing, so sample inside a frame.
async function snapshotViewportCanvas(maxChars: number): Promise<string | null> {
  const canvas = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  if (!(canvas instanceof HTMLCanvasElement) ||
      !canvas.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < innerWidth * 0.9 || rect.height < innerHeight * 0.9 ||
      rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) return null;
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const still = document.createElement("canvas");
  const context = still.getContext("2d");
  if (!context) return null;
  for (const limit of [960, 480]) {
    const scale = Math.min(1, limit / Math.max(rect.width, rect.height));
    still.width = Math.round(rect.width * scale);
    still.height = Math.round(rect.height * scale);
    context.drawImage(canvas, 0, 0, still.width, still.height);
    const src = still.toDataURL("image/webp", 0.84);
    if (src.length <= maxChars && src.startsWith("data:image/webp;base64,")) return src;
  }
  return null;
}

function stripOversizedDataUrls(node: DesignNode): void {
  if (
    node.type === "image" &&
    typeof node.content?.src === "string" &&
    node.content.src.startsWith("data:") &&
    node.content.src.length > IMPORT_LIMITS.maxDataImageBytes
  ) {
    node.content = { ...node.content, src: "" };
  }
  if (
    typeof node.style?.coverImage === "string" &&
    node.style.coverImage.startsWith("data:") &&
    node.style.coverImage.length > IMPORT_LIMITS.maxDataImageBytes
  ) {
    delete node.style.coverImage;
    delete node.style.coverSize;
    delete node.style.coverPosition;
  }
  for (const child of node.children ?? []) {
    stripOversizedDataUrls(child);
  }
}

/**
 * Dense, scrollable pages can blow the page budget just on offscreen navigation.
 * Preserve the browser's measured first viewport as editable layers. Synthetic
 * layout wrappers have no box, so lift their children to the nearest measured parent.
 */
function measuredViewport(
  tree: DesignNode,
  boxes: Record<string, PageBox>,
  viewport: { width: number; height: number },
): DesignNode {
  const { width, height } = viewport;
  function place(node: DesignNode, parent: PageBox, border: number): DesignNode[] {
    const box = boxes[node.id];
    if (!box) return (node.children ?? []).flatMap((child) => place(child, parent, border));
    const visible = box.w > 0 && box.h > 0 && box.x < width && box.y < height &&
      box.x + box.w > 0 && box.y + box.h > 0;
    if (!visible && node.style.overflow === "hidden") return [];
    const children = node.children?.flatMap((child) => place(child, box, node.style.borderWidth ?? 0));
    if (!visible && !children?.length) return [];

    const style = { ...node.style };
    // These rules already contributed to the measured rectangles.
    for (const key of ["flexGrow", "flexShrink", "aspectRatio", "transform", "minHeight", "minWidth", "maxWidth"] as const) {
      delete style[key];
    }
    if (node.type === "frame") {
      for (const key of ["display", "gap", "gridTemplate", "gridTemplateRows", "padding", "flexDirection", "flexWrap", "alignItems", "justifyContent"] as const) {
        delete style[key];
      }
    }
    style.position = "absolute";
    style.x = Math.round(box.x - parent.x - border);
    style.y = Math.round(box.y - parent.y - border);
    style.width = Math.max(1, Math.ceil(box.w));
    style.height = Math.max(1, Math.ceil(box.h));
    return [{ ...node, style, ...(children ? { children } : {}) }];
  }

  const root = { x: 0, y: 0, w: width, h: height };
  return {
    ...tree,
    style: { background: tree.style.background, width, height, overflow: "hidden" },
    children: (tree.children ?? []).flatMap((child) => place(child, root, 0)),
  };
}

/**
 * Extracts and validates a live page into an editable DesignNode tree using computed styles
 * from the browser. Never throws; returns `{ ok: false, reason }` on any failure so callers
 * can keep the screenshot reference even when a page cannot be converted.
 */
export async function capturePageAsDesign(
  page: Page,
  opts: { rootSelector?: string; maxTreeJsonBytes?: number } = {},
): Promise<LivePageResult> {
  const rootSelector = opts.rootSelector?.trim() || "body";
  const maxBytes = opts.maxTreeJsonBytes ?? LIVE_PAGE_MAX_TREE_JSON_BYTES;
  try {
    // Cross-origin artwork can prevent readback. The JPEG remains available.
    const canvasSnapshot = await page.evaluate(snapshotViewportCanvas, IMPORT_LIMITS.maxDataImageBytes).catch(() => null);
    const extracted = await evaluateAtRootWithLimits(page, extractDesignTree, rootSelector, {
      ...LIVE_PAGE_LIMITS,
      convertLivePrimitives: true,
      canvasSnapshot,
    });
    if ("error" in extracted) {
      return { ok: false, reason: extracted.error };
    }
    stripOversizedDataUrls(extracted.tree);
    const validated = validateImportedTree(extracted.tree);
    if (!validated.ok) {
      return { ok: false, reason: validated.reason };
    }
    const jsonBytes = Buffer.byteLength(JSON.stringify(validated.tree), "utf8");
    const losses: ImportLoss[] = extracted.losses.map((entry) => ({
      kind: entry.kind,
      element: entry.element,
      detail: entry.detail,
      box: entry.box,
      rule: entry.rule,
    }));
    // Six routes share 600 KB. A large grid with unsupported placement and
    // missing no-wrap rules can fit individually yet collapse in the editor.
    const reflowRisk = jsonBytes > 100_000 && losses.some((loss) => loss.kind === "grid-placement")
      && losses.some((loss) => loss.kind === "white-space");
    const viewport = page.viewport();
    if (rootSelector === "body" && viewport && (jsonBytes > maxBytes || reflowRisk)) {
      const measured = validateImportedTree(measuredViewport(validated.tree, extracted.boxes, viewport));
      if (measured.ok && Buffer.byteLength(JSON.stringify(measured.tree), "utf8") <= maxBytes) {
        return { ok: true, tree: measured.tree, losses, viewportOnly: true };
      }
    }
    if (jsonBytes > maxBytes) {
      return {
        ok: false,
        reason: `design tree too large (${Math.round(jsonBytes / 1024)} KB > ${Math.round(maxBytes / 1024)} KB)`,
      };
    }
    return { ok: true, tree: validated.tree, losses };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Could not convert page into a design",
    };
  }
}
