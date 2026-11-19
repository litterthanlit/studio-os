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

export type StressCellStatus = "pass" | "warn" | "fail" | "incomplete";

export type StressIncompleteReason = "deadline" | "render-unavailable";

/** `patch_node`-compatible base-safe fix aggregated across one or more stress recipes. */
export type StressFix = {
  id: string;
  nodeId: string;
  style?: Partial<DesignNodeStyle>;
  responsiveOverrides?: Partial<Record<Breakpoint, Partial<DesignNodeStyle>>>;
  content?: Partial<NonNullable<DesignNode["content"]>>;
  label: string;
  issueIds: string[];
  recipes: StressRecipeId[];
  severity: IssueSeverity;
};

/** Recipe-specific, theme-specific, or non-auto-fixable finding that must not be applied blindly to the base desktop tree. */
export type StressAdvisory = {
  id: string;
  nodeId: string;
  check: CheckId;
  recipes: StressRecipeId[];
  severity: IssueSeverity;
  message: string;
  reason: string;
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
  incompleteReason?: StressIncompleteReason;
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
  incompleteCount: number;
  totalErrors: number;
  totalWarnings: number;
  uniqueIssueCount: number;
  fixableCount: number;
  advisoryCount: number;
  durationMs: number;
};

export type StressMatrixResult = {
  cells: StressCellResult[];
  fixes: StressFix[];
  advisories: StressAdvisory[];
  summary: StressMatrixSummary;
};

const RECIPE_SET = new Set<string>(STRESS_RECIPE_IDS);

export function isStressRecipeId(value: unknown): value is StressRecipeId {
  return typeof value === "string" && RECIPE_SET.has(value);
}
