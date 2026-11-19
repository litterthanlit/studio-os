import type { Breakpoint, DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import type { CheckId, IssueSeverity, ScanIssue } from "@/lib/verify/types";

export const STRESS_RECIPE_IDS = [
  "empty",
  "loading",
  "error",
  "forbidden",
  "success",
  "many",
  "long-text",
  "pseudo-loc",
  "rtl",
  "dark",
  "text-200",
  "viewport-320",
  "viewport-375",
  "viewport-tablet",
] as const;

export type StressRecipeId = (typeof STRESS_RECIPE_IDS)[number];

export type StressRecipeCategory =
  | "data-state"
  | "cardinality"
  | "copy"
  | "i18n"
  | "theme"
  | "a11y"
  | "viewport";

export type StressRecipeSpec = {
  id: StressRecipeId;
  label: string;
  category: StressRecipeCategory;
  viewport: { width: number; height: number };
  breakpoint: Breakpoint;
  description: string;
};

export type StressCellStatus = "pass" | "warn" | "fail";

/** `patch_node`-compatible fix aggregated across one or more stress recipes. */
export type StressFix = {
  id: string;
  nodeId: string;
  style?: Partial<DesignNodeStyle>;
  content?: Partial<NonNullable<DesignNode["content"]>>;
  label: string;
  issueIds: string[];
  recipes: StressRecipeId[];
  severity: IssueSeverity;
  /** False when applying to the base light tree would regress base contrast (e.g. dark-only surface override). */
  baseSafe?: boolean;
};

export type StressCellResult = {
  recipe: StressRecipeId;
  label: string;
  category: StressRecipeCategory;
  viewport: { width: number; height: number };
  breakpoint: Breakpoint;
  status: StressCellStatus;
  rendered: boolean;
  renderMs: number | null;
  skippedByDeadline?: boolean;
  issues: ScanIssue[];
  counts: { error: number; warning: number };
  ranChecks: CheckId[];
  skippedChecks: Array<{ id: CheckId; reason: string }>;
};

export type StressMatrixSummary = {
  totalRecipes: number;
  completedRecipes: number;
  renderedRecipes: number;
  passCount: number;
  warnCount: number;
  failCount: number;
  totalErrors: number;
  totalWarnings: number;
  uniqueIssueCount: number;
  fixableCount: number;
  durationMs: number;
};

export type StressMatrixResult = {
  cells: StressCellResult[];
  fixes: StressFix[];
  summary: StressMatrixSummary;
};

const RECIPE_SET = new Set<string>(STRESS_RECIPE_IDS);

export function isStressRecipeId(value: unknown): value is StressRecipeId {
  return typeof value === "string" && RECIPE_SET.has(value);
}
