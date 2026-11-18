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
export function unexplainedPixels(pa: Pixels, pb: Pixels, losses: Pick<ImportLoss, "box">[], tolerance = PIXEL_TOLERANCE): UnexplainedPixels {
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
      if (explained[i]) continue;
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

/** Node types with no children: a moved leaf explains its whole box on both sides. */
const LEAF_TYPES = new Set(["text", "image", "button", "divider"]);
/** Style keys whose rewrite on a container changes layout. Any other rewrite explains its own box. */
const LAYOUT_STYLE_KEYS = new Set([
  "display", "flexDirection", "flexWrap", "gridTemplate", "gridTemplateRows", "gap", "alignItems", "justifyContent",
  "width", "height", "minWidth", "minHeight", "maxWidth", "padding", "position", "x", "y",
]);
/** The parts of `a` outside `b`: up to four rectangles. */
function subtractBox(a: LossBox, b: LossBox): LossBox[] {
  const ax2 = a.x + a.width, ay2 = a.y + a.height, bx2 = b.x + b.width, by2 = b.y + b.height;
  const ix1 = Math.max(a.x, b.x), iy1 = Math.max(a.y, b.y), ix2 = Math.min(ax2, bx2), iy2 = Math.min(ay2, by2);
  if (ix1 >= ix2 || iy1 >= iy2) return [a];
  const parts: LossBox[] = [
    { x: a.x, y: a.y, width: a.width, height: iy1 - a.y },
    { x: a.x, y: iy2, width: a.width, height: ay2 - iy2 },
    { x: a.x, y: iy1, width: ix1 - a.x, height: iy2 - iy1 },
    { x: ix2, y: iy1, width: ax2 - ix2, height: iy2 - iy1 },
  ];
  return parts.filter((part) => part.width > 0 && part.height > 0);
}

/** Layout losses whose element itself grows or moves: they may explain where their own node changed. */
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

/**
 * The boxes each loss may explain pixels in, root coordinates. A loss with a box explains that
 * box. A layout loss (flex-grow, auto-margin, list-marker, a validator-rewrite of a layout key on
 * a container) explains only nodes under it that moved: a box differing by more than the 2 px box
 * tolerance between the page and the check render. A moved leaf (text, image, button, divider)
 * explains its box on both sides. A moved container explains only its non-overlap strips (the
 * parts of each side's box the other side does not cover), never its contents. flex-grow and
 * auto-margin apply the same rule to their own node, the one that grows or moves; list-marker and
 * validator-rewrite only to its descendants. Nodes absent from either side explain nothing.
 */
export function explainingBoxes(
  losses: TrackedLoss[],
  tree: DesignNode,
  original: Record<string, LossBox>,
  rendered: Record<string, LossBox>,
): Array<Pick<ImportLoss, "box">> {
  const byId = new Map<string, DesignNode>();
  const index = (node: DesignNode) => {
    byId.set(node.id, node);
    for (const child of node.children ?? []) index(child);
  };
  index(tree);
  const moved = (a: LossBox, b: LossBox) =>
    Math.abs(a.x - b.x) > BOX_TOLERANCE_PX || Math.abs(a.y - b.y) > BOX_TOLERANCE_PX || Math.abs(a.width - b.width) > BOX_TOLERANCE_PX || Math.abs(a.height - b.height) > BOX_TOLERANCE_PX;
  const out: Array<Pick<ImportLoss, "box">> = [];
  for (const loss of losses) {
    const owner = loss.node ? byId.get(loss.node) : undefined;
    if (!owner || !isLayoutLoss(loss, tree)) {
      out.push({ box: loss.box });
      continue;
    }
    const visit = (node: DesignNode, self: boolean) => {
      const a = original[node.id];
      const b = rendered[node.id];
      if (a && b && moved(a, b) && (!self || SELF_MOVING_KINDS.has(loss.kind))) {
        if (LEAF_TYPES.has(node.type)) out.push({ box: a }, { box: b });
        else for (const part of [...subtractBox(a, b), ...subtractBox(b, a)]) out.push({ box: part });
      }
      for (const child of node.children ?? []) visit(child, false);
    };
    visit(owner, true);
  }
  return out;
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
