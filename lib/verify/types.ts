import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { RenderMetrics } from "@/lib/render/measure";

export type CheckId =
  | "contrast"
  | "tokens"
  | "spacing"
  | "overflow"
  | "touch"
  | "alignment"
  | "headings"
  | "alt"
  | "consistency"
  | "empty-body";

export type IssueSeverity = "error" | "warning";

/** One style edit on one node. Fixes are only these, so applying one is an ordinary, undoable edit. */
export type StylePatch = { nodeId: string; style: Partial<DesignNodeStyle> };
export type ContentPatch = { nodeId: string; content: Partial<NonNullable<DesignNode["content"]>> };

export type IssueFix = {
  /** Button text, e.g. "Darken text to #5C5C5C". */
  label: string;
  patches: Array<StylePatch | ContentPatch>;
};

export type ScanIssue = {
  /** Stable across scans of the same tree: `${check}:${nodeId}[:${detail}]`. */
  id: string;
  check: CheckId;
  severity: IssueSeverity;
  nodeId: string;
  /** One plain sentence for the verification strip. */
  message: string;
  measured?: Record<string, number | string>;
  fix?: IssueFix;
};

export type Breakpoint = "desktop" | "mobile";

export type CheckContext = {
  tree: DesignNode;
  breakpoint: Breakpoint;
  /** Boxes and computed styles from `lib/render`; checks that need them skip without. */
  render?: RenderMetrics | null;
  tokens?: DesignSystemTokens | null;
};

export type DesignCheck = {
  id: CheckId;
  /** "tree": runs on the DesignNode tree alone. "render": needs `CheckContext.render`. */
  needs: "tree" | "render";
  /** Why the check cannot run in this context (e.g. no token set), or null. */
  unavailable?: (ctx: CheckContext) => string | null;
  run: (ctx: CheckContext) => ScanIssue[];
};

export type ScanReport = {
  issues: ScanIssue[];
  ran: CheckId[];
  skipped: Array<{ id: CheckId; reason: string }>;
  counts: Record<IssueSeverity, number>;
};
