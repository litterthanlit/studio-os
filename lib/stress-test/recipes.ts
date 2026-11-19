import {
  createFixtureGenerator,
  expandFixtureRepeats,
  pseudoLocalize,
  toRtlText,
  type BillingRowFixture,
  type FixtureGenerator,
} from "@/lib/app-model/fixtures";
import type { DesignNode, DesignNodeContent, DesignNodeStyle } from "@/lib/canvas/design-node";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import { parseColor, relativeLuminance } from "@/lib/verify/color";
import type { StressRecipeId, StressRecipeSpec } from "./types";

export const STRESS_RECIPES: Record<StressRecipeId, StressRecipeSpec> = {
  empty: {
    id: "empty",
    label: "Empty state",
    category: "data-state",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Replaces list/data content with an empty-state shell; verifies layout stays structured and readable.",
  },
  loading: {
    id: "loading",
    label: "Loading skeleton",
    category: "data-state",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Replaces data content blocks with muted skeleton placeholders.",
  },
  error: {
    id: "error",
    label: "Error state",
    category: "data-state",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Injects a high-contrast error banner and retry action into the screen shell.",
  },
  forbidden: {
    id: "forbidden",
    label: "Forbidden (403)",
    category: "data-state",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Renders a 403 permission-denied surface inside the screen shell.",
  },
  success: {
    id: "success",
    label: "Success state",
    category: "data-state",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Injects a confirmation banner and verified state badges.",
  },
  many: {
    id: "many",
    label: "Many items (12×)",
    category: "cardinality",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Expands repeated rows/cards to 12 items to test vertical rhythm and grid/flex stability.",
  },
  "long-text": {
    id: "long-text",
    label: "Long text",
    category: "copy",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Substitutes seeded long names, long emails, wide currency amounts, and long headings.",
  },
  "pseudo-loc": {
    id: "pseudo-loc",
    label: "Pseudo-localization (+35%)",
    category: "i18n",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Applies deterministic accented pseudo-localization (~35–40% longer strings wrapped in [... ]).",
  },
  rtl: {
    id: "rtl",
    label: "RTL (Arabic)",
    category: "i18n",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Mirrors horizontal row alignment/text alignment and substitutes realistic Arabic copy.",
  },
  dark: {
    id: "dark",
    label: "Dark surface",
    category: "theme",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Remaps light canvas/card surfaces to dark surfaces (#0F1115 / #181B22) to catch unadapted dark text contrast failures.",
  },
  "text-200": {
    id: "text-200",
    label: "200% text scale",
    category: "a11y",
    viewport: { width: 1440, height: 900 },
    breakpoint: "desktop",
    description: "Scales typography to 200% (fontSize * 2) to catch clipped/squeezed/overflowing text.",
  },
  "viewport-320": {
    id: "viewport-320",
    label: "Viewport 320px",
    category: "viewport",
    viewport: { width: 320, height: 640 },
    breakpoint: "mobile",
    description: "Resolves mobile overrides and renders at 320px width (WCAG 1.4.10 Reflow).",
  },
  "viewport-375": {
    id: "viewport-375",
    label: "Viewport 375px",
    category: "viewport",
    viewport: { width: 375, height: 812 },
    breakpoint: "mobile",
    description: "Resolves mobile overrides and renders at 375px width (standard phone + 44×44 touch targets).",
  },
  "viewport-tablet": {
    id: "viewport-tablet",
    label: "Viewport 768px (tablet)",
    category: "viewport",
    viewport: { width: 768, height: 1024 },
    breakpoint: "desktop",
    description: "Renders desktop layout at 768px tablet width to catch rigid pixel-width overflow.",
  },
};

const CHROME_NAME_RE = /\b(header|nav|navbar|navigation|top ?bar|app ?bar|tab ?bar|bottom ?bar|footer|sidebar|toolbar)\b/i;
const LIST_NAME_RE = /\b(list|rows|invoices|table|items|feed|records|cards|entries|grid|history)\b/i;
const PLACEHOLDER_RE = /\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/;

function cloneStyle(style: DesignNodeStyle): DesignNodeStyle {
  return {
    ...style,
    ...(style.padding ? { padding: { ...style.padding } } : {}),
    ...(style.transform
      ? {
          transform: {
            ...style.transform,
            ...(style.transform.scale ? { scale: { ...style.transform.scale } } : {}),
          },
        }
      : {}),
    ...(style.transformOrigin ? { transformOrigin: { ...style.transformOrigin } } : {}),
  };
}

function cloneNode(node: DesignNode): DesignNode {
  return {
    ...node,
    style: cloneStyle(node.style),
    ...(node.content ? { content: { ...node.content } } : {}),
    ...(node.children ? { children: node.children.map(cloneNode) } : {}),
    ...(node.responsiveOverrides
      ? {
          responsiveOverrides: Object.fromEntries(
            Object.entries(node.responsiveOverrides).map(([bp, st]) => [bp, { ...st }]),
          ) as DesignNode["responsiveOverrides"],
        }
      : {}),
    ...(node.hidden ? { hidden: { ...node.hidden } } : {}),
  };
}

function mapTree(node: DesignNode, fn: (n: DesignNode, depth: number) => DesignNode, depth = 0): DesignNode {
  const mappedChildren = node.children?.map((child) => mapTree(child, fn, depth + 1));
  const withChildren: DesignNode = {
    ...node,
    style: cloneStyle(node.style),
    ...(node.content ? { content: { ...node.content } } : {}),
    ...(mappedChildren ? { children: mappedChildren } : {}),
  };
  return fn(withChildren, depth);
}

function treeHasPlaceholders(node: DesignNode): boolean {
  if (node.content) {
    for (const val of Object.values(node.content)) {
      if (typeof val === "string" && PLACEHOLDER_RE.test(val)) return true;
    }
  }
  return Boolean(node.children?.some(treeHasPlaceholders));
}

function isChromeNode(node: DesignNode): boolean {
  return CHROME_NAME_RE.test(node.name.replace(/[-_]/g, " "));
}

/**
 * Find the primary repeatable/list container ID in a screen tree, preferring named list/row/invoice
 * containers or frames with >= 2 sibling frame items.
 */
function findListContainerId(root: DesignNode): string | null {
  let namedWithFrames: string | null = null;
  let repeatedFrameCandidate: string | null = null;
  let namedFallback: string | null = null;

  const visit = (node: DesignNode, depth: number) => {
    const children = node.children ?? [];
    if (depth > 0 && node.type === "frame" && !isChromeNode(node)) {
      const frameChildren = children.filter((c) => c.type === "frame" && !isChromeNode(c));
      if (LIST_NAME_RE.test(node.name) && children.length >= 1) {
        if (!namedWithFrames && frameChildren.length >= 1) {
          namedWithFrames = node.id;
        }
        if (!namedFallback) {
          namedFallback = node.id;
        }
      }
      if (!repeatedFrameCandidate && frameChildren.length >= 2) {
        repeatedFrameCandidate = node.id;
      }
    }
    for (const child of children) {
      visit(child, depth + 1);
    }
  };
  visit(root, 0);

  return namedWithFrames ?? repeatedFrameCandidate ?? namedFallback;
}

function replaceChildrenOf(root: DesignNode, targetId: string, nextChildren: DesignNode[]): DesignNode {
  const visit = (node: DesignNode): DesignNode => {
    if (node.id === targetId) {
      return {
        ...node,
        style: cloneStyle(node.style),
        ...(node.content ? { content: { ...node.content } } : {}),
        children: nextChildren,
      };
    }
    return {
      ...node,
      style: cloneStyle(node.style),
      ...(node.content ? { content: { ...node.content } } : {}),
      ...(node.children ? { children: node.children.map(visit) } : {}),
    };
  };
  return visit(root);
}

function insertIntoShell(root: DesignNode, injected: DesignNode): DesignNode {
  const cloned = cloneNode(root);
  const children = cloned.children ?? [];
  const firstIsChrome = children.length > 0 && isChromeNode(children[0]!);
  const insertIndex = firstIsChrome ? 1 : 0;
  const nextChildren = [...children.slice(0, insertIndex), injected, ...children.slice(insertIndex)];
  return { ...cloned, children: nextChildren };
}

function applyViewportReflow(tree: DesignNode, viewportWidth: number, breakpoint: "desktop" | "mobile"): DesignNode {
  const resolved = breakpoint === "mobile" ? resolveBreakpointTree(tree, "mobile") : cloneNode(tree);
  const rootWidth = resolved.style.width;
  if (typeof rootWidth === "number" && rootWidth > viewportWidth) {
    return {
      ...resolved,
      style: {
        ...cloneStyle(resolved.style),
        width: "fill",
      },
    };
  }
  return resolved;
}

function applyDarkTheme(tree: DesignNode): DesignNode {
  return mapTree(tree, (node, depth) => {
    if (node.type !== "frame") return node;
    const style = cloneStyle(node.style);
    const bg = parseColor(style.background);
    if (depth === 0) {
      if (!bg || (bg.a > 0 && relativeLuminance(bg) > 0.5)) {
        style.background = "#0F1115";
      }
    } else if (bg && bg.a > 0 && relativeLuminance(bg) > 0.5) {
      style.background = depth === 1 ? "#181B22" : "#1E222B";
    }
    const border = parseColor(style.borderColor);
    if (border && border.a > 0 && relativeLuminance(border) > 0.5) {
      style.borderColor = "#2A2F3A";
    }
    return { ...node, style };
  });
}

function applyText200(tree: DesignNode): DesignNode {
  return mapTree(tree, (node) => {
    if (node.type !== "text" && node.type !== "button" && node.type !== "input") {
      return node;
    }
    const baseSize = typeof node.style.fontSize === "number" ? node.style.fontSize : 16;
    return {
      ...node,
      style: {
        ...cloneStyle(node.style),
        fontSize: Math.round(baseSize * 2),
      },
    };
  });
}

function stretchCopy(value: string, node: DesignNode, gen: FixtureGenerator): string {
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return `billing-operations.${gen.email()}`;
  }
  if (/^\$[\d,.]+/.test(trimmed)) {
    return "$1,482,950.00 USD";
  }
  if (/^INV-\d+/i.test(trimmed)) {
    return `${trimmed}-ENTERPRISE-Q4-CONSOLIDATED`;
  }
  if (node.type === "button") {
    return `${trimmed} — Enterprise Workspace Account`;
  }
  const fontSize = typeof node.style.fontSize === "number" ? node.style.fontSize : 16;
  if (fontSize >= 24) {
    return `${trimmed}: International Enterprise Subscription & Consolidated Billing Management`;
  }
  if (trimmed.length <= 28) {
    return gen.longName();
  }
  return `${trimmed} — ${gen.longName()} (${gen.email()})`;
}

function applyLongText(tree: DesignNode): DesignNode {
  const gen = createFixtureGenerator(42);
  const transformContent = (node: DesignNode): DesignNodeContent | undefined => {
    if (!node.content) return undefined;
    const next: DesignNodeContent = { ...node.content };
    if (typeof next.text === "string") next.text = stretchCopy(next.text, node, gen);
    if (typeof next.label === "string") next.label = stretchCopy(next.label, node, gen);
    if (typeof next.subtext === "string") next.subtext = stretchCopy(next.subtext, node, gen);
    if (typeof next.kicker === "string") next.kicker = stretchCopy(next.kicker, node, gen);
    if (typeof next.placeholder === "string") next.placeholder = stretchCopy(next.placeholder, node, gen);
    if (typeof next.value === "string") next.value = stretchCopy(next.value, node, gen);
    return next;
  };

  return mapTree(tree, (node) => {
    if (node.type !== "text" && node.type !== "button" && node.type !== "input") return node;
    const content = transformContent(node);
    return content ? { ...node, content } : node;
  });
}

function applyPseudoLoc(tree: DesignNode): DesignNode {
  return mapTree(tree, (node) => {
    if (!node.content) return node;
    const next: DesignNodeContent = { ...node.content };
    let touched = false;
    for (const key of ["text", "subtext", "kicker", "label", "placeholder", "value"] as const) {
      const val = next[key];
      if (typeof val === "string" && val.trim().length > 0) {
        next[key] = pseudoLocalize(val);
        touched = true;
      }
    }
    return touched ? { ...node, content: next } : node;
  });
}

function applyRtl(tree: DesignNode): DesignNode {
  return mapTree(tree, (node) => {
    const style = cloneStyle(node.style);
    const content = node.content ? { ...node.content } : undefined;
    let children = node.children;

    if (content) {
      for (const key of ["text", "subtext", "kicker", "label", "placeholder", "value"] as const) {
        const val = content[key];
        if (typeof val === "string" && val.trim().length > 0) {
          content[key] = toRtlText(val);
        }
      }
    }

    if (node.type === "text" || node.type === "input") {
      if (style.textAlign !== "center") {
        style.textAlign = "right";
      }
    }

    if (style.padding && style.padding.left !== style.padding.right) {
      const left = style.padding.left;
      const right = style.padding.right;
      style.padding = { ...style.padding, left: right, right: left };
    }

    if (node.type === "frame" && style.flexDirection === "row") {
      if (children && children.length > 1) {
        children = [...children].reverse();
      }
      if (style.justifyContent === "flex-start") style.justifyContent = "flex-end";
      else if (style.justifyContent === "flex-end") style.justifyContent = "flex-start";
    }

    return {
      ...node,
      style,
      ...(content ? { content } : {}),
      ...(children ? { children } : {}),
    };
  });
}

function cloneRowWithBillingData(
  template: DesignNode,
  index: number,
  row: BillingRowFixture,
): DesignNode {
  const fields = [row.invoiceId, row.customer, row.date, row.amount, row.status, row.plan];
  let textCursor = 0;

  const visit = (node: DesignNode): DesignNode => {
    const nextContent = node.content ? { ...node.content } : undefined;
    if (node.type === "text" && nextContent?.text) {
      const orig = nextContent.text.trim();
      if (/^INV-/i.test(orig)) nextContent.text = row.invoiceId;
      else if (/^\$/.test(orig)) nextContent.text = row.amount;
      else if (/^(paid|pending|scheduled|overdue)$/i.test(orig)) nextContent.text = row.status;
      else if (/^[A-Z][a-z]{2}\s+\d{1,2},\s+\d{4}$/.test(orig)) nextContent.text = row.date;
      else {
        nextContent.text = fields[textCursor % fields.length]!;
        textCursor += 1;
      }
    }
    return {
      ...node,
      id: `${node.id}__many_${index}`,
      style: cloneStyle(node.style),
      ...(nextContent ? { content: nextContent } : {}),
      ...(node.children ? { children: node.children.map(visit) } : {}),
    };
  };

  return visit(template);
}

function applyManyItems(tree: DesignNode): DesignNode {
  const gen = createFixtureGenerator(42);
  const rows = Array.from({ length: 12 }, (_, i) => gen.billingRow(i));

  if (treeHasPlaceholders(tree)) {
    return expandFixtureRepeats(tree, rows);
  }

  const targetId = findListContainerId(tree);
  if (targetId) {
    const expandIn = (node: DesignNode): DesignNode => {
      if (node.id === targetId) {
        const existing = (node.children ?? []).map(cloneNode);
        const template = existing[existing.length - 1] ?? existing[0];
        if (!template) return { ...node, style: cloneStyle(node.style) };
        const nextChildren: DesignNode[] = [...existing];
        for (let i = existing.length; i < 12; i++) {
          nextChildren.push(cloneRowWithBillingData(template, i, rows[i]!));
        }
        return {
          ...node,
          style: cloneStyle(node.style),
          children: nextChildren,
        };
      }
      return {
        ...node,
        style: cloneStyle(node.style),
        ...(node.content ? { content: { ...node.content } } : {}),
        ...(node.children ? { children: node.children.map(expandIn) } : {}),
      };
    };
    return expandIn(tree);
  }

  const fallbackList: DesignNode = {
    id: `${tree.id}__stress_many_list`,
    type: "frame",
    name: "Stress Many Items",
    style: { display: "flex", flexDirection: "column", gap: 8, width: "fill" },
    children: rows.map((row, idx) => ({
      id: `${tree.id}__stress_many_${idx}`,
      type: "frame",
      name: `Item ${idx + 1}`,
      style: {
        display: "flex",
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        padding: { top: 12, right: 16, bottom: 12, left: 16 },
        background: "#FFFFFF",
        borderColor: "#E5E7EB",
        borderWidth: 1,
        borderRadius: 8,
        width: "fill",
      },
      children: [
        {
          id: `${tree.id}__stress_many_${idx}_label`,
          type: "text",
          name: "Row Label",
          style: { fontSize: 14, fontWeight: 500, foreground: "#1A1A1A" },
          content: { text: `${row.invoiceId} — ${row.customer}` },
        },
        {
          id: `${tree.id}__stress_many_${idx}_amount`,
          type: "text",
          name: "Row Amount",
          style: { fontSize: 14, fontWeight: 600, foreground: "#1A1A1A" },
          content: { text: row.amount },
        },
      ],
    })),
  };

  const cloned = cloneNode(tree);
  return { ...cloned, children: [...(cloned.children ?? []), fallbackList] };
}

function buildEmptyStateCard(prefix: string): DesignNode {
  return {
    id: `${prefix}__stress_empty`,
    type: "frame",
    name: "Empty State",
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "flex-start",
      gap: 12,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      background: "#FFFFFF",
      borderColor: "#E5E7EB",
      borderWidth: 1,
      borderRadius: 8,
      width: "fill",
    },
    children: [
      {
        id: `${prefix}__stress_empty_title`,
        type: "text",
        name: "Empty Title",
        style: { fontSize: 18, fontWeight: 600, foreground: "#1A1A1A" },
        content: { text: "No invoices yet" },
      },
      {
        id: `${prefix}__stress_empty_desc`,
        type: "text",
        name: "Empty Description",
        style: { fontSize: 14, foreground: "#4B5563" },
        content: { text: "When billing activity starts, statements and receipts will appear here." },
      },
      {
        id: `${prefix}__stress_empty_cta`,
        type: "button",
        name: "Empty Action",
        style: {
          background: "#111827",
          foreground: "#FFFFFF",
          fontSize: 14,
          fontWeight: 500,
          borderRadius: 8,
          minHeight: 44,
          padding: { top: 12, right: 20, bottom: 12, left: 20 },
        },
        content: { text: "Add payment method" },
      },
    ],
  };
}

function buildLoadingSkeletonNodes(prefix: string): DesignNode[] {
  const status: DesignNode = {
    id: `${prefix}__stress_loading_status`,
    type: "text",
    name: "Loading Status",
    style: { fontSize: 14, fontWeight: 500, foreground: "#4B5563" },
    content: { text: "Loading billing records…" },
  };
  const bars: DesignNode[] = Array.from({ length: 4 }, (_, idx) => ({
    id: `${prefix}__stress_skel_${idx}`,
    type: "frame",
    name: `Skeleton Row ${idx + 1}`,
    style: {
      display: "flex",
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 12,
      padding: { top: 12, right: 16, bottom: 12, left: 16 },
      background: "#F3F4F6",
      borderRadius: 8,
      width: "fill",
    },
    children: [
      {
        id: `${prefix}__stress_skel_${idx}_a`,
        type: "frame",
        name: "Skeleton Bar Primary",
        style: { height: 16, width: 180, background: "#D1D5DB", borderRadius: 4 },
      },
      {
        id: `${prefix}__stress_skel_${idx}_b`,
        type: "frame",
        name: "Skeleton Bar Amount",
        style: { height: 16, width: 80, background: "#D1D5DB", borderRadius: 4 },
      },
    ],
  }));
  return [status, ...bars];
}

function buildErrorBanner(prefix: string): DesignNode {
  return {
    id: `${prefix}__stress_error`,
    type: "frame",
    name: "Error Banner",
    style: {
      display: "flex",
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 16,
      padding: { top: 16, right: 20, bottom: 16, left: 20 },
      background: "#FEF2F2",
      borderColor: "#FECACA",
      borderWidth: 1,
      borderRadius: 8,
      width: "fill",
    },
    children: [
      {
        id: `${prefix}__stress_error_copy`,
        type: "frame",
        name: "Error Copy",
        style: { display: "flex", flexDirection: "column", gap: 4 },
        children: [
          {
            id: `${prefix}__stress_error_title`,
            type: "text",
            name: "Error Title",
            style: { fontSize: 15, fontWeight: 600, foreground: "#991B1B" },
            content: { text: "Unable to load billing data" },
          },
          {
            id: `${prefix}__stress_error_detail`,
            type: "text",
            name: "Error Detail",
            style: { fontSize: 14, foreground: "#7F1D1D" },
            content: { text: "The server returned 503 Service Unavailable. Check your connection and retry." },
          },
        ],
      },
      {
        id: `${prefix}__stress_error_retry`,
        type: "button",
        name: "Retry Button",
        style: {
          background: "#991B1B",
          foreground: "#FFFFFF",
          fontSize: 14,
          fontWeight: 500,
          borderRadius: 8,
          minHeight: 44,
          padding: { top: 12, right: 16, bottom: 12, left: 16 },
        },
        content: { text: "Retry" },
      },
    ],
  };
}

function buildForbiddenCard(prefix: string): DesignNode {
  return {
    id: `${prefix}__stress_forbidden`,
    type: "frame",
    name: "Forbidden Surface",
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "flex-start",
      gap: 12,
      padding: { top: 24, right: 24, bottom: 24, left: 24 },
      background: "#FFFFFF",
      borderColor: "#E5E7EB",
      borderWidth: 1,
      borderRadius: 8,
      width: "fill",
    },
    children: [
      {
        id: `${prefix}__stress_forbidden_title`,
        type: "text",
        name: "Forbidden Title",
        style: { fontSize: 18, fontWeight: 600, foreground: "#1A1A1A" },
        content: { text: "403 — Access restricted" },
      },
      {
        id: `${prefix}__stress_forbidden_desc`,
        type: "text",
        name: "Forbidden Description",
        style: { fontSize: 14, foreground: "#4B5563" },
        content: { text: "Only workspace owners and billing admins can view invoices or modify subscriptions." },
      },
      {
        id: `${prefix}__stress_forbidden_cta`,
        type: "button",
        name: "Request Access Button",
        style: {
          background: "#111827",
          foreground: "#FFFFFF",
          fontSize: 14,
          fontWeight: 500,
          borderRadius: 8,
          minHeight: 44,
          padding: { top: 12, right: 20, bottom: 12, left: 20 },
        },
        content: { text: "Request access" },
      },
    ],
  };
}

function buildSuccessBanner(prefix: string): DesignNode {
  return {
    id: `${prefix}__stress_success`,
    type: "frame",
    name: "Success Banner",
    style: {
      display: "flex",
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 16,
      padding: { top: 16, right: 20, bottom: 16, left: 20 },
      background: "#ECFDF5",
      borderColor: "#A7F3D0",
      borderWidth: 1,
      borderRadius: 8,
      width: "fill",
    },
    children: [
      {
        id: `${prefix}__stress_success_copy`,
        type: "frame",
        name: "Success Copy",
        style: { display: "flex", flexDirection: "column", gap: 4 },
        children: [
          {
            id: `${prefix}__stress_success_title`,
            type: "text",
            name: "Success Title",
            style: { fontSize: 15, fontWeight: 600, foreground: "#065F46" },
            content: { text: "Billing details updated" },
          },
          {
            id: `${prefix}__stress_success_detail`,
            type: "text",
            name: "Success Detail",
            style: { fontSize: 14, foreground: "#064E3B" },
            content: { text: "Your subscription and payment method have been verified." },
          },
        ],
      },
      {
        id: `${prefix}__stress_success_badge`,
        type: "text",
        name: "Verified Badge",
        style: {
          fontSize: 12,
          fontWeight: 600,
          foreground: "#065F46",
          background: "#D1FAE5",
          borderRadius: 8,
          padding: { top: 4, right: 12, bottom: 4, left: 12 },
        },
        content: { text: "Verified" },
      },
    ],
  };
}

/**
 * Pure, immutable, deterministic transformer for all 14 Atlas M3 stress-test recipes.
 */
export function applyStressRecipe(tree: DesignNode, recipeId: StressRecipeId): DesignNode {
  switch (recipeId) {
    case "viewport-320":
      return applyViewportReflow(tree, STRESS_RECIPES["viewport-320"].viewport.width, "mobile");
    case "viewport-375":
      return applyViewportReflow(tree, STRESS_RECIPES["viewport-375"].viewport.width, "mobile");
    case "viewport-tablet":
      return applyViewportReflow(tree, STRESS_RECIPES["viewport-tablet"].viewport.width, "desktop");
    case "dark":
      return applyDarkTheme(tree);
    case "text-200":
      return applyText200(tree);
    case "long-text":
      return applyLongText(tree);
    case "pseudo-loc":
      return applyPseudoLoc(tree);
    case "rtl":
      return applyRtl(tree);
    case "many":
      return applyManyItems(tree);
    case "empty": {
      const targetId = findListContainerId(tree);
      if (targetId) {
        return replaceChildrenOf(tree, targetId, [buildEmptyStateCard(targetId)]);
      }
      return insertIntoShell(tree, buildEmptyStateCard(tree.id));
    }
    case "loading": {
      const targetId = findListContainerId(tree);
      if (targetId) {
        return replaceChildrenOf(tree, targetId, buildLoadingSkeletonNodes(targetId));
      }
      return insertIntoShell(tree, {
        id: `${tree.id}__stress_loading`,
        type: "frame",
        name: "Loading Container",
        style: { display: "flex", flexDirection: "column", gap: 12, width: "fill" },
        children: buildLoadingSkeletonNodes(tree.id),
      });
    }
    case "error":
      return insertIntoShell(tree, buildErrorBanner(tree.id));
    case "forbidden": {
      const targetId = findListContainerId(tree);
      if (targetId) {
        return replaceChildrenOf(tree, targetId, [buildForbiddenCard(targetId)]);
      }
      return insertIntoShell(tree, buildForbiddenCard(tree.id));
    }
    case "success":
      return insertIntoShell(tree, buildSuccessBanner(tree.id));
  }
}
