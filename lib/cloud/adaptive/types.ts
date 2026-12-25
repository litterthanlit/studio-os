import type { Cell, Sheet } from "../../../packages/instrument/src/types";

/** A coarse grid of observed changes per control, never source or pixel colors. */
export type HitMap = Record<string, string>;

export type AdaptiveRecipe = {
  sheet: Sheet;
  cells: Cell[];
  spans: { start: number; count: number; baseDigest: string }[];
  hits?: { context: string; hitMap: HitMap };
};

/** This bundle only accompanies a single authenticated Play response. */
export type AdaptiveBuild = { html: string; key: string; sheet: Sheet; cells: Cell[]; hitMap?: HitMap };
