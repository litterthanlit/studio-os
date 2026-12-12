// Implementation review against the approved artboard (master plan 2.8): render the approved
// tree at the implementation's viewport, diff pixels overall and per approved control, ask the
// independent judge whether the implementation keeps the design's intent, and flag reviews
// made against an artboard that has changed since.
import sharp, { type Metadata } from "sharp";
import { resolveTree } from "@/lib/canvas/component-resolver";
import type { ComponentMaster, DesignNode } from "@/lib/canvas/design-node";
import { walkDesignTree } from "@/lib/canvas/design-node";
import { sanitizeDesignVariableStore, type DesignVariableStore } from "@/lib/canvas/design-variables";
import {
  designTreeHash,
  designVariablesHash,
  renderDesignTree,
  type RenderDesignTreeOptions,
  type RenderResult,
} from "@/lib/render/render";
import { compare, type JudgeVerdict } from "./judge";

export type ImplReviewIssue = { kind: "missing-control" | "drift" | "intent" | "stale"; message: string; nodeId?: string };

export type ImplReviewResult = {
  verdict: "pass" | "fail";
  /** Hash of the approved tree reviewed against; agents send it back as `expectedArtboardHash`. */
  approvedHash: string;
  stale: boolean;
  /** Share of pixels that differ between the approved render and the implementation. */
  diffShare: number;
  controls: Array<{ nodeId: string; label: string; diffShare: number; present: boolean }>;
  judge: Pick<JudgeVerdict, "winner" | "confidence" | "swapConsistent" | "rationale"> | null;
  issues: ImplReviewIssue[];
};

/** Per-channel difference that counts as a changed pixel (anti-aliasing stays under it). */
const CHANNEL_TOLERANCE = 48;
/** An approved control whose box differs on more than this share of pixels is missing or replaced. */
const CONTROL_MISSING_SHARE = 0.35;
/** Overall drift beyond this fails the review. */
const MAX_DRIFT_SHARE = 0.3;
/** The judge must prefer the approved design at least this confidently to fail on intent. */
const INTENT_FAIL_CONFIDENCE = 0.8;

/** Most pixels a screenshot may have, decoded and after scaling to the review width (~4 bytes each in memory). */
export const MAX_SCREENSHOT_PIXELS = 40_000_000;

type Raster = { data: Buffer; width: number; height: number };

function decodeDataUrl(image: string): Buffer {
  return Buffer.from(image.replace(/^data:image\/\w+;base64,/, ""), "base64");
}

const ALLOWED_SCREENSHOT_FORMATS = new Set(["png", "jpeg", "gif", "webp"]);

/**
 * Why a user-supplied screenshot cannot be reviewed at `width`, or null when it can. Reads only
 * the image header, so an oversized image is rejected before it is decoded.
 */
export async function screenshotSizeError(image: string, width: number): Promise<string | null> {
  let meta: Metadata;
  try {
    // Header only: lift sharp's own limit so an oversized image gets the message below.
    meta = await sharp(decodeDataUrl(image), { limitInputPixels: false }).metadata();
  } catch {
    return "screenshotDataUrl is not a decodable PNG, JPEG, GIF, or WebP image";
  }
  if (!meta.width || !meta.height || !meta.format || !ALLOWED_SCREENSHOT_FORMATS.has(meta.format)) {
    return "screenshotDataUrl is not a decodable PNG, JPEG, GIF, or WebP image";
  }
  const scaledHeight = Math.ceil((meta.height * width) / meta.width);
  const pixels = Math.max(meta.width * meta.height, width * scaledHeight);
  if (pixels > MAX_SCREENSHOT_PIXELS) {
    return `Screenshot is too large: ${meta.width}x${meta.height} (${width}x${scaledHeight} at the review width) exceeds ${MAX_SCREENSHOT_PIXELS.toLocaleString("en-US")} pixels`;
  }
  return null;
}

async function raster(image: string, width?: number): Promise<Raster> {
  const pipeline = sharp(decodeDataUrl(image), { limitInputPixels: MAX_SCREENSHOT_PIXELS }).ensureAlpha();
  const { data, info } = await (width ? pipeline.resize({ width }) : pipeline).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function regionDiff(a: Raster, b: Raster, box: { x: number; y: number; width: number; height: number }): number {
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(a.width, b.width, Math.ceil(box.x + box.width));
  const y1 = Math.min(a.height, b.height, Math.ceil(box.y + box.height));
  const area = Math.max(1, Math.ceil(box.width) * Math.ceil(box.height));
  let differing = 0;
  let compared = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      compared++;
      const ia = (y * a.width + x) * 4;
      const ib = (y * b.width + x) * 4;
      if (
        Math.abs(a.data[ia]! - b.data[ib]!) > CHANNEL_TOLERANCE ||
        Math.abs(a.data[ia + 1]! - b.data[ib + 1]!) > CHANNEL_TOLERANCE ||
        Math.abs(a.data[ia + 2]! - b.data[ib + 2]!) > CHANNEL_TOLERANCE
      ) differing++;
    }
  }
  // Area the implementation does not cover (shorter page) counts as different.
  return (differing + (area - compared)) / area;
}

/** Interactive nodes a user must be able to find: buttons and linked text. */
function approvedControls(tree: DesignNode): Array<{ nodeId: string; label: string }> {
  const controls: Array<{ nodeId: string; label: string }> = [];
  walkDesignTree(tree, (node) => {
    if (node.type === "button" || (node.type === "text" && node.content?.href)) {
      controls.push({ nodeId: node.id, label: node.content?.label || node.content?.text || node.name });
    }
  });
  return controls;
}

export async function reviewImplementation(args: {
  approvedTree: DesignNode;
  /** Optional canvas component masters used to resolve `componentRef` instances before rendering. */
  components?: ComponentMaster[];
  /** Optional design variable store for resolving `tokenBindings` and emitting CSS variables. */
  variableStore?: DesignVariableStore | null;
  /** PNG/JPEG data URL of the implementation at `viewportWidth`. */
  screenshot: string;
  viewportWidth: number;
  /** The artboard hash the implementation was built against, if the agent knows it. */
  expectedArtboardHash?: string;
  prompt?: string;
  references?: Array<{ url: string; label?: string }>;
  generatorModel: string;
  /** Seams for proofs. */
  render?: (
    tree: DesignNode,
    width: number,
    options?: RenderDesignTreeOptions,
  ) => Promise<Pick<RenderResult, "png" | "nodes">>;
  judge?: typeof compare | null;
}): Promise<ImplReviewResult> {
  const sizeError = await screenshotSizeError(args.screenshot, args.viewportWidth);
  if (sizeError) throw new Error(sizeError);
  const resolvedTree = resolveTree(args.approvedTree, args.components ?? []);
  const cleanVariables = args.variableStore
    ? sanitizeDesignVariableStore(args.variableStore)
    : undefined;
  const varsHash = designVariablesHash(cleanVariables);
  const baseHash = designTreeHash(resolvedTree);
  const approvedHash = varsHash ? `${baseHash}:v=${varsHash}` : baseHash;
  const render =
    args.render ??
    ((tree: DesignNode, width: number, options?: RenderDesignTreeOptions) =>
      renderDesignTree(tree, { width, height: 900 }, options));
  const approved = await render(
    resolvedTree,
    args.viewportWidth,
    cleanVariables ? { variableStore: cleanVariables } : undefined,
  );
  const [approvedRaster, implRaster] = await Promise.all([raster(approved.png), raster(args.screenshot, args.viewportWidth)]);

  const fullBox = { x: 0, y: 0, width: approvedRaster.width, height: approvedRaster.height };
  const diffShare = Number(regionDiff(approvedRaster, implRaster, fullBox).toFixed(3));
  const controls = approvedControls(resolvedTree).flatMap(({ nodeId, label }) => {
    const box = approved.nodes[nodeId]?.box;
    if (!box) return [];
    const share = Number(regionDiff(approvedRaster, implRaster, box).toFixed(3));
    return [{ nodeId, label, diffShare: share, present: share <= CONTROL_MISSING_SHARE }];
  });

  const issues: ImplReviewIssue[] = [];
  const stale = Boolean(args.expectedArtboardHash && args.expectedArtboardHash !== approvedHash);
  if (stale) issues.push({ kind: "stale", message: "The approved artboard changed after this implementation started; re-check against the current design." });
  for (const control of controls.filter((entry) => !entry.present)) {
    issues.push({ kind: "missing-control", nodeId: control.nodeId, message: `Approved control “${control.label}” is missing or replaced (${Math.round(control.diffShare * 100)}% of its area differs).` });
  }
  if (diffShare > MAX_DRIFT_SHARE) issues.push({ kind: "drift", message: `${Math.round(diffShare * 100)}% of the screen differs from the approved artboard.` });

  let judgeSummary: ImplReviewResult["judge"] = null;
  const judge = args.judge === undefined ? compare : args.judge;
  if (judge) {
    try {
      const verdict = await judge(
        { id: "approved", image: approved.png },
        { id: "implementation", image: args.screenshot },
        { prompt: args.prompt ?? "Implement the approved design faithfully", references: args.references, generatorModel: args.generatorModel },
      );
      judgeSummary = { winner: verdict.winner, confidence: verdict.confidence, swapConsistent: verdict.swapConsistent, rationale: verdict.rationale };
      if (verdict.winner === "approved" && verdict.confidence >= INTENT_FAIL_CONFIDENCE) {
        issues.push({ kind: "intent", message: `The judge prefers the approved design: ${verdict.rationale.slice(0, 200)}` });
      }
    } catch {
      judgeSummary = null;
    }
  }

  const failing = issues.some((issue) => issue.kind !== "stale");
  return { verdict: failing ? "fail" : "pass", approvedHash, stale, diffShare, controls, judge: judgeSummary, issues };
}
