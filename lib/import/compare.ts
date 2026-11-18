/**
 * How close an imported design is to the page it came from (plan 030, Step 4).
 *
 * Pure functions over two decoded images (the original page and the check render, both clipped
 * to the root, so a pixel's position is a root coordinate) and the loss list. `pixels`,
 * `channelDelta` and `diffShare` are ported from the plan 023 spike. The spike's region
 * explanation (a region touching any loss box is explained) and its sub-pixel shift test are
 * deliberately NOT ported: a difference is explained only pixel by pixel, by a loss box that
 * contains it.
 *
 * The thresholds below are fixed by plan 030. Do not tune them to make a fixture pass.
 */
import sharp from "sharp";
import type { DesignNode } from "@/lib/canvas/design-node";
import type { ImportLoss, LossBox, TrackedLoss } from "./html-to-design";

/** A node box within this many px of the original agrees. */
export const BOX_TOLERANCE_PX = 2;
/** A pixel differs when a channel differs by more than this (the reported `pixelShare`). */
export const PIXEL_TOLERANCE = 16;
/** `exact` needs 0 pixels differing by more than this: 16 alone hides a page-wide tint and #EFEFEC hairlines. */
export const EXACT_TOLERANCE = 4;
/** `with-losses` allows at most this share of pixels differing outside every loss box. */
export const MAX_UNEXPLAINED_SHARE = 0.002;
/** `with-losses` needs at least this box agreement. */
export const MIN_BOX_AGREEMENT = 0.95;
/** A loss box explains pixels up to this far outside it. */
export const LOSS_BOX_MARGIN_PX = 2;
/** Unexplained pixels are grouped into tiles of this size to report where a refusal differs. */
const REGION_TILE = 32;

export type Pixels = { data: Uint8Array; width: number; height: number };

/** An RGBA decode of a PNG (data URL or bytes). */
export async function pixels(image: string | Buffer): Promise<Pixels> {
  const bytes = typeof image === "string" ? Buffer.from(image.split(",")[1]!, "base64") : image;
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Largest difference over R, G and B at one position present in both images. */
export function channelDelta(pa: Pixels, pb: Pixels, x: number, y: number): number {
  const ia = (y * pa.width + x) * 4;
  const ib = (y * pb.width + x) * 4;
  return Math.max(
    Math.abs(pa.data[ia]! - pb.data[ib]!),
    Math.abs(pa.data[ia + 1]! - pb.data[ib + 1]!),
    Math.abs(pa.data[ia + 2]! - pb.data[ib + 2]!),
  );
}

/** Images that differ by at most 1 px per side are compared on their overlap (plan 023 cropping rule). */
const nearSameSize = (pa: Pixels, pb: Pixels) => Math.abs(pa.width - pb.width) <= 1 && Math.abs(pa.height - pb.height) <= 1;

/** Share of pixels differing by more than `tolerance`, as the spike measured it (the reported `pixelShare`). */
export function diffShare(pa: Pixels, pb: Pixels, tolerance: number): number {
  const width = Math.min(pa.width, pb.width);
  const height = Math.min(pa.height, pb.height);
  let differing = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (channelDelta(pa, pb, x, y) > tolerance) differing++;
  }
  if (nearSameSize(pa, pb)) return differing / (width * height);
  // Area outside the overlap counts as differing: a size mismatch is a failure.
  const union = Math.max(pa.width, pb.width) * Math.max(pa.height, pb.height);
  return (differing + union - width * height) / union;
}

/**
 * Pixels differing by more than `tolerance`, over the union of the two images. Pixels outside
 * the overlap count as differing, with no cropping allowance: `exact` means exactly 0.
 */
export function differingPixels(pa: Pixels, pb: Pixels, tolerance: number): number {
  const width = Math.min(pa.width, pb.width);
  const height = Math.min(pa.height, pb.height);
  let differing = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (channelDelta(pa, pb, x, y) > tolerance) differing++;
  }
  return differing + Math.max(pa.width, pb.width) * Math.max(pa.height, pb.height) - width * height;
}

export type UnexplainedPixels = {
  /** Pixels that differ and lie in no loss box. */
  count: number;
  /** Pixels compared: the union of the two images. */
  total: number;
  share: number;
  /** Union width; `mask[y * width + x]` is 1 for an unexplained differing pixel. */
  width: number;
  height: number;
  mask: Uint8Array;
};

/**
 * Pixels that differ by more than `tolerance` (16) on any channel AND lie in no loss's box grown
 * by 2 px. A loss with a null box explains nothing. Pixels outside the two images' overlap count
 * as differing. A loss explains only the pixels its own box covers: a region that touches a loss
 * box is not explained beyond it.
 */
export function unexplainedPixels(
  pa: Pixels,
  pb: Pixels,
  losses: Pick<ImportLoss, "box">[],
  tolerance = PIXEL_TOLERANCE,
  /** Pixels already explained some other way (`explainedByMoves`), over the same union. */
  explainedElsewhere?: Uint8Array,
): UnexplainedPixels {
  const width = Math.max(pa.width, pb.width);
  const height = Math.max(pa.height, pb.height);
  const explained = new Uint8Array(width * height);
  for (const loss of losses) {
    if (!loss.box) continue;
    const x0 = Math.max(0, Math.floor(loss.box.x - LOSS_BOX_MARGIN_PX));
    const y0 = Math.max(0, Math.floor(loss.box.y - LOSS_BOX_MARGIN_PX));
    const x1 = Math.min(width, Math.ceil(loss.box.x + loss.box.width + LOSS_BOX_MARGIN_PX));
    const y1 = Math.min(height, Math.ceil(loss.box.y + loss.box.height + LOSS_BOX_MARGIN_PX));
    for (let y = y0; y < y1; y++) explained.fill(1, y * width + x0, y * width + Math.max(x0, x1));
  }
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (explained[i] || explainedElsewhere?.[i]) continue;
      const inBoth = x < pa.width && x < pb.width && y < pa.height && y < pb.height;
      if (!inBoth || channelDelta(pa, pb, x, y) > tolerance) {
        mask[i] = 1;
        count++;
      }
    }
  }
  const total = width * height;
  return { count, total, share: total ? count / total : 0, width, height, mask };
}

/** Rectangles of 32 px tiles holding unexplained pixels, touching tiles merged, largest first. */
export function unexplainedRegionBoxes(unexplained: UnexplainedPixels, limit = 5): Array<LossBox & { pixels: number }> {
  const { width, height, mask } = unexplained;
  const cols = Math.ceil(width / REGION_TILE);
  const rows = Math.ceil(height / REGION_TILE);
  const count = new Array<number>(cols * rows).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (mask[y * width + x]) count[Math.floor(y / REGION_TILE) * cols + Math.floor(x / REGION_TILE)]!++;
  }
  const seen = new Array<boolean>(cols * rows).fill(false);
  const regions: Array<LossBox & { pixels: number }> = [];
  for (let start = 0; start < cols * rows; start++) {
    if (!count[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = true;
    let minC = cols, minR = rows, maxC = 0, maxR = 0, total = 0;
    while (stack.length) {
      const t = stack.pop()!;
      const c = t % cols;
      const r = Math.floor(t / cols);
      minC = Math.min(minC, c); maxC = Math.max(maxC, c); minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      total += count[t]!;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr, nc = c + dc;
          if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
          const n = nr * cols + nc;
          if (count[n] && !seen[n]) { seen[n] = true; stack.push(n); }
        }
      }
    }
    const x = minC * REGION_TILE, y = minR * REGION_TILE;
    regions.push({ x, y, width: Math.min(width, (maxC + 1) * REGION_TILE) - x, height: Math.min(height, (maxR + 1) * REGION_TILE) - y, pixels: total });
  }
  return regions.sort((a, b) => b.pixels - a.pixels).slice(0, limit);
}

export type BoxAgreement = { ok: number; counted: number; share: number; misses: string[] };

/**
 * Share of converted nodes whose box, relative to its own root, is within 2 px of the original
 * element's on x, y, width and height. Wrapper nodes (ids starting `wrap-`) and text nodes that
 * carry an `inline-style` loss are left out, as the spike did; a node missing from either side
 * counts as a miss.
 */
export function boxAgreement(
  tree: DesignNode,
  original: Record<string, LossBox>,
  rendered: Record<string, LossBox>,
  skipIds: Set<string>,
): BoxAgreement {
  const rootOriginal = original[tree.id];
  const rootRendered = rendered[tree.id];
  let ok = 0, counted = 0;
  const misses: string[] = [];
  const visit = (node: DesignNode) => {
    for (const child of node.children ?? []) visit(child);
    if (node.id.startsWith("wrap-") || skipIds.has(node.id)) return;
    counted++;
    const a = original[node.id];
    const b = rendered[node.id];
    if (!a || !b || !rootOriginal || !rootRendered) {
      misses.push(`${node.id}: missing ${a ? "in the check render" : "in the original"}`);
      return;
    }
    const deltas = [
      b.x - rootRendered.x - (a.x - rootOriginal.x),
      b.y - rootRendered.y - (a.y - rootOriginal.y),
      b.width - a.width,
      b.height - a.height,
    ];
    if (deltas.every((d) => Math.abs(d) <= BOX_TOLERANCE_PX)) ok++;
    else misses.push(`${node.id} dx ${deltas[0]!.toFixed(1)} dy ${deltas[1]!.toFixed(1)} dw ${deltas[2]!.toFixed(1)} dh ${deltas[3]!.toFixed(1)}`);
  };
  visit(tree);
  return { ok, counted, share: counted ? ok / counted : 1, misses };
}

/** Style keys whose rewrite on a container changes layout. Any other rewrite explains its own box. */
const LAYOUT_STYLE_KEYS = new Set([
  "display", "flexDirection", "flexWrap", "gridTemplate", "gridTemplateRows", "gap", "alignItems", "justifyContent",
  "width", "height", "minWidth", "minHeight", "maxWidth", "padding", "position", "x", "y",
]);

/** Layout losses whose element itself grows or moves: their own node is matched too. */
const SELF_MOVING_KINDS = new Set(["flex-grow", "auto-margin"]);

/** True for a loss that changes layout on a container: it explains only what actually moved. */
export function isLayoutLoss(loss: TrackedLoss, tree: DesignNode): boolean {
  if (!loss.node) return false;
  if (loss.kind === "flex-grow" || loss.kind === "auto-margin" || loss.kind === "list-marker") return true;
  if (loss.kind !== "validator-rewrite" || !loss.key || !LAYOUT_STYLE_KEYS.has(loss.key)) return false;
  let container = false;
  const visit = (node: DesignNode) => {
    if (node.id === loss.node) container = node.type === "frame";
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return container;
}

const findNode = (tree: DesignNode, id: string | undefined): DesignNode | undefined => {
  if (!id) return undefined;
  if (tree.id === id) return tree;
  for (const child of tree.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return undefined;
};

/**
 * The boxes the losses that are not layout losses explain: each loss's own box. Layout losses
 * explain nothing by area; `explainedByMoves` decides what they explain, pixel by pixel.
 */
export function explainingBoxes(losses: TrackedLoss[], tree: DesignNode): Array<Pick<ImportLoss, "box">> {
  return losses.filter((loss) => !(findNode(tree, loss.node) && isLayoutLoss(loss, tree))).map((loss) => ({ box: loss.box }));
}

/** One node under a layout loss whose box changed by more than the 2 px box tolerance. */
export type NodeMove = {
  id: string;
  /** Root coordinates on the page and in the check render. */
  page: LossBox;
  check: LossBox;
  /** The boxes of every descendant, on both sides: a size strip explains none of them. */
  descendants: LossBox[];
};

/**
 * The nodes the layout losses may explain: under each layout loss, every node whose box moved or
 * changed size by more than the 2 px box tolerance. flex-grow and auto-margin include their own
 * node (the one that grows or moves); list-marker and validator-rewrite only its descendants.
 */
export function layoutMoves(
  losses: TrackedLoss[],
  tree: DesignNode,
  original: Record<string, LossBox>,
  rendered: Record<string, LossBox>,
): NodeMove[] {
  const moved = (a: LossBox, b: LossBox) =>
    Math.abs(a.x - b.x) > BOX_TOLERANCE_PX || Math.abs(a.y - b.y) > BOX_TOLERANCE_PX || Math.abs(a.width - b.width) > BOX_TOLERANCE_PX || Math.abs(a.height - b.height) > BOX_TOLERANCE_PX;
  const moves = new Map<string, NodeMove>();
  const descendantsOf = (node: DesignNode): LossBox[] => {
    const out: LossBox[] = [];
    const visit = (child: DesignNode) => {
      for (const box of [original[child.id], rendered[child.id]]) if (box) out.push(box);
      for (const next of child.children ?? []) visit(next);
    };
    for (const child of node.children ?? []) visit(child);
    return out;
  };
  for (const loss of losses) {
    const owner = findNode(tree, loss.node);
    if (!owner || !isLayoutLoss(loss, tree)) continue;
    const visit = (node: DesignNode, self: boolean) => {
      const a = original[node.id];
      const b = rendered[node.id];
      if (a && b && moved(a, b) && (!self || SELF_MOVING_KINDS.has(loss.kind)) && !moves.has(node.id)) {
        moves.set(node.id, { id: node.id, page: a, check: b, descendants: descendantsOf(node) });
      }
      for (const child of node.children ?? []) visit(child, false);
    };
    visit(owner, true);
  }
  return [...moves.values()];
}

/**
 * Offset matching: what moved nodes explain, as a mask over the union of the two images
 * (1 = explained).
 *
 * 1. Shifted content. The page's pixels in a node's page box are compared with the check
 *    render's pixels in its check box, shifted by the move of the top-left corner, over the
 *    smaller of the two sizes and grown by 2 px. A pixel that matches within `tolerance` after
 *    the shift is explained at both locations. A pixel that still differs is not: content
 *    dropped inside a moved node stays unexplained.
 * 2. Size change. Where one box is larger, the strip beyond the smaller size is explained, but
 *    not where any descendant's box (on either side) lies: that area is covered by the
 *    descendant's own match, or by nothing.
 */
export function explainedByMoves(pa: Pixels, pb: Pixels, moves: NodeMove[], tolerance = PIXEL_TOLERANCE): Uint8Array {
  const width = Math.max(pa.width, pb.width);
  const height = Math.max(pa.height, pb.height);
  const mask = new Uint8Array(width * height);
  const m = LOSS_BOX_MARGIN_PX;
  const mark = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < width && y < height) mask[y * width + x] = 1;
  };
  for (const move of moves) {
    const ax = Math.round(move.page.x), ay = Math.round(move.page.y), aw = Math.round(move.page.width), ah = Math.round(move.page.height);
    const bx = Math.round(move.check.x), by = Math.round(move.check.y), bw = Math.round(move.check.width), bh = Math.round(move.check.height);
    const w = Math.min(aw, bw);
    const h = Math.min(ah, bh);
    // 1. Shifted content.
    for (let j = -m; j < h + m; j++) {
      const ya = ay + j, yb = by + j;
      if (ya < 0 || yb < 0 || ya >= pa.height || yb >= pb.height) continue;
      for (let i = -m; i < w + m; i++) {
        const xa = ax + i, xb = bx + i;
        if (xa < 0 || xb < 0 || xa >= pa.width || xb >= pb.width) continue;
        const ia = (ya * pa.width + xa) * 4;
        const ib = (yb * pb.width + xb) * 4;
        const delta = Math.max(
          Math.abs(pa.data[ia]! - pb.data[ib]!),
          Math.abs(pa.data[ia + 1]! - pb.data[ib + 1]!),
          Math.abs(pa.data[ia + 2]! - pb.data[ib + 2]!),
        );
        if (delta <= tolerance) {
          mark(xa, ya);
          mark(xb, yb);
        }
      }
    }
    // 2. Size change: the strip beyond the smaller size, outside every descendant's box.
    const inDescendant = (x: number, y: number) =>
      move.descendants.some((d) => x + 1 > d.x && x < d.x + d.width && y + 1 > d.y && y < d.y + d.height);
    for (const [x0, y0, bw0, bh0] of [[ax, ay, aw, ah], [bx, by, bw, bh]] as const) {
      if (bw0 <= w && bh0 <= h) continue;
      for (let y = y0 - m; y < y0 + bh0 + m; y++) {
        for (let x = x0 - m; x < x0 + bw0 + m; x++) {
          if (x >= x0 - m && y >= y0 - m && x < x0 + w && y < y0 + h) continue; // the matched part
          if (inDescendant(x, y)) continue;
          mark(x, y);
        }
      }
    }
  }
  return mask;
}

export type ImportVerdict = "exact" | "with-losses" | "refuse";

/**
 * The strict test is box agreement 1 and 0 pixels differing at tolerance 4; the loose test is
 * unexplained share at most 0.002 and box agreement at least 0.95.
 *
 * - `exact`: no losses of any kind, and the strict test.
 * - `with-losses` with only losses that have no box (a script, a resource hint, a body style, a
 *   font): they explain no pixel, so the page is held to the strict test.
 * - `with-losses` with at least one loss that has a box: the loose test.
 * - otherwise refuse, including no losses with any difference.
 */
export function importVerdict(input: {
  losses: number;
  boxedLosses: number;
  boxAgreement: number;
  unexplainedShare: number;
  differingAtExactTolerance: number;
}): ImportVerdict {
  const strict = input.boxAgreement === 1 && input.differingAtExactTolerance === 0;
  if (input.losses === 0) return strict ? "exact" : "refuse";
  if (input.boxedLosses === 0) return strict ? "with-losses" : "refuse";
  return input.unexplainedShare <= MAX_UNEXPLAINED_SHARE && input.boxAgreement >= MIN_BOX_AGREEMENT ? "with-losses" : "refuse";
}
