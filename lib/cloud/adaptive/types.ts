import type { Cell, Sheet } from "../../../packages/instrument/src/types";

export type AdaptiveRecipe = {
  sheet: Sheet;
  cells: Cell[];
  spans: { start: number; count: number; baseDigest: string }[];
};

/** This bundle only accompanies a single authenticated Play response. */
export type AdaptiveBuild = { html: string; key: string; sheet: Sheet; cells: Cell[] };
