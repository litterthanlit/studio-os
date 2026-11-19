export type AppPlatform = "web" | "ios" | "android" | "responsive";

export type AppStateKind =
  | "populated"
  | "empty"
  | "loading"
  | "error"
  | "forbidden"
  | "success"
  | "custom";

export type AppSurface = {
  id: string;
  name: string;
  route?: string;
  purpose?: string;
  platform?: AppPlatform;
  viewports?: string[];
};

export type AppState = {
  id: string;
  surfaceId: string;
  name: string;
  kind?: AppStateKind;
  artboardId?: string;
  viewport?: string;
  /** Optional per-viewport artboard mapping when one logical state spans multiple breakpoints. */
  artboardsByViewport?: Record<string, string>;
  fixtureId?: string;
  description?: string;
};

export type AppTransition = {
  id: string;
  from: string;
  to: string;
  trigger: string;
  condition?: string;
};

export type AppFixture = {
  id: string;
  name: string;
  seed?: number;
  data: Record<string, unknown>;
  rows?: Array<Record<string, string>>;
};

export type AppAcceptance = {
  id: string;
  stateId: string;
  criterion: string;
  status?: "pending" | "pass" | "fail";
};

export type AppModel = {
  id: string;
  name: string;
  platform: AppPlatform;
  defaultViewports?: string[];
  surfaces: AppSurface[];
  states: AppState[];
  transitions: AppTransition[];
  fixtures: AppFixture[];
  acceptance: AppAcceptance[];
};

export type CoverageStatus = "designed" | "implemented" | "verified" | "missing";

export type CoverageCell = {
  surfaceId: string;
  stateId: string;
  stateName: string;
  viewport: string;
  status: CoverageStatus;
  artboardId?: string;
};

export type CoverageSummary = {
  total: number;
  designed: number;
  implemented: number;
  verified: number;
  missing: number;
  /** Percentage of cells with status !== "missing", rounded to the nearest integer (0–100). */
  coveragePct: number;
};

export type CoverageMatrix = {
  viewports: string[];
  cells: CoverageCell[];
  summary: CoverageSummary;
};

export type AppModelValidationIssueCode =
  | "duplicate-surface-id"
  | "duplicate-state-id"
  | "duplicate-fixture-id"
  | "duplicate-transition-id"
  | "duplicate-acceptance-id"
  | "missing-surface"
  | "missing-fixture"
  | "missing-transition-from"
  | "missing-transition-to"
  | "missing-acceptance-state";

export type AppModelValidationIssue = {
  code: AppModelValidationIssueCode;
  entityId: string;
  message: string;
};

export type AppModelValidationResult = {
  ok: boolean;
  errors: AppModelValidationIssue[];
};
