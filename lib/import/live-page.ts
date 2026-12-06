// lib/import/live-page.ts
// Server-only: converts a live deployed page already open in the render browser into a validated,
// sanitized DesignNode tree so onboarding pages land on the canvas as editable artboards.

import type { Page } from "puppeteer-core";
import type { DesignNode } from "@/lib/canvas/design-node";
import { evaluateAtRootWithLimits, extractDesignTree, type ImportLoss } from "./html-to-design";
import { IMPORT_LIMITS, validateImportedTree } from "./import-html";

export const LIVE_PAGE_LIMITS = {
  maxElements: 6000,
  maxDepth: 60,
} as const;

/** Per-page serialized tree cap so multiple editable page artboards fit safely under Convex's 1 MB doc limit. */
export const LIVE_PAGE_MAX_TREE_JSON_BYTES = 180 * 1024;

export type LivePageResult =
  | { ok: true; tree: DesignNode; losses: ImportLoss[] }
  | { ok: false; reason: string };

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
    const extracted = await evaluateAtRootWithLimits(page, extractDesignTree, rootSelector, {
      ...LIVE_PAGE_LIMITS,
      convertLivePrimitives: true,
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
    if (jsonBytes > maxBytes) {
      return {
        ok: false,
        reason: `design tree too large (${Math.round(jsonBytes / 1024)} KB > ${Math.round(maxBytes / 1024)} KB)`,
      };
    }
    const losses: ImportLoss[] = extracted.losses.map((entry) => ({
      kind: entry.kind,
      element: entry.element,
      detail: entry.detail,
      box: entry.box,
      rule: entry.rule,
    }));
    return { ok: true, tree: validated.tree, losses };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Could not convert page into a design",
    };
  }
}
