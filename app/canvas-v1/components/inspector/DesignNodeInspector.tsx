"use client";

/**
 * DesignNodeInspector — Framer-style property inspector.
 *
 * Two-column layout with 32px row height, embedded rule headers,
 * and visual box model for spacing.
 *
 * Supports both single-select and multi-select modes via the `nodes` prop.
 */

import { artboardBreakpoint } from "@/lib/canvas/responsive-tree";
import { buildPaddingStylePatch } from "@/lib/canvas/canvas-reducer";
import * as React from "react";
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  Plus,
  Minus,
  Maximize2,
  Link2,
  Unlink2,
  X,
  Square,
  BoxSelect,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  InspectorFieldRow,
  InspectorNumberInput,
  InspectorSelect,
  InspectorColorField,
  InspectorTextInput,
} from "./InspectorField";
import { LayoutInspectorFramer } from "./LayoutInspectorFramer";
import { InspectorSectionCluster } from "./InspectorSectionCluster";
import { InspectorDrawerSection } from "./InspectorDrawerSection";
import { GradientEditor } from "./GradientEditor";
import { InspectorSegmented, InspectorSegmentedSmall } from "./InspectorSegmented";
import { BreakpointBadge } from "./BreakpointBadge";
import { SpacingDiagram } from "./SpacingDiagram";
import { getFontsByCategory } from "@/lib/canvas/font-library";
import type { ArtboardItem } from "@/lib/canvas/unified-canvas-state";
import type { BlurEffect, DesignNode, DesignNodeStyle, Breakpoint, EffectEntry, EffectType, ShadowEffect, GradientValue, TransformValue, ClipPathValue } from "@/lib/canvas/design-node";
import { findDesignNodeParent, findDesignNodeById, ALLOWED_STYLE_FIELDS } from "@/lib/canvas/design-node";
import type { NodeOverride } from "@/lib/canvas/design-node";
import { findMaster, getInstanceBaseTree, splitCompositeId, filterAllowedOverrides } from "@/lib/canvas/component-resolver";
import {
  countOverriddenMasterNodes,
  isNonEmptyOverride,
  isResolvedInstanceSubtreeRoot,
} from "@/lib/canvas/component-override-utils";
import { isBuiltinMasterId } from "@/lib/canvas/component-builtins";
import { isDesignNodeTree, BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import { useBatchUpdate } from "@/app/canvas-v1/hooks/useBatchUpdate";
import { normalizeLegacyEffects } from "@/lib/canvas/design-effects";
import { listIconNames, resolveIconName } from "@/lib/canvas/icon-registry";
import { sanitizeSvgViewBox } from "@/lib/canvas/safe-svg";
import type { DesignInputState, DesignInputType } from "@/lib/canvas/design-node";
import {
  compareProperty,
  compareSizeProperties,
  compareSpacingProperties,
  compareTypographyProperties,
  compareVisualProperties,
} from "@/app/canvas-v1/lib/property-comparison";

/** Unique solid hex colors from selected nodes (Framer-style selection colors). */
function collectSelectionColors(nodes: DesignNode[]): { hex: string; key: string }[] {
  const seen = new Set<string>();
  const out: { hex: string; key: string }[] = [];
  function pushHex(raw: string | undefined, key: string) {
    if (!raw) return;
    const t = raw.trim();
    if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(t)) return;
    let hex = t;
    if (t.length === 4) {
      hex = `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`;
    }
    hex = hex.toUpperCase();
    if (seen.has(hex)) return;
    seen.add(hex);
    out.push({ hex, key });
  }
  for (const n of nodes) {
    const s = n.style;
    if (s.background && !s.gradient) pushHex(s.background, "fill");
    if (s.foreground) pushHex(s.foreground, "text");
    if (s.borderColor) pushHex(s.borderColor, "border");
  }
  return out;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function useDebouncedHistoryBurst(
  pushHistory: (description: string) => void,
  delay: number
) {
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const burstActiveRef = React.useRef(false);
  const callbackRef = React.useRef(pushHistory);

  React.useEffect(() => {
    callbackRef.current = pushHistory;
  }, [pushHistory]);

  const begin = React.useCallback(
    (description: string) => {
      if (!burstActiveRef.current) {
        callbackRef.current(description);
        burstActiveRef.current = true;
      }
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        burstActiveRef.current = false;
        timerRef.current = null;
      }, delay);
    },
    [delay]
  );

  const flush = React.useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    burstActiveRef.current = false;
  }, []);

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      burstActiveRef.current = false;
    };
  }, []);

  return { begin, flush };
}

/**
 * Text input that keeps a local draft while typing and commits a normalized
 * value on blur or Enter. `normalize` returns the stored value to revert a bad
 * draft. `commitsImmediately` gets the change's InputEvent.inputType so a
 * datalist pick (undefined / "insertReplacementText") can commit from onChange.
 */
function DraftCommitTextInput({
  value,
  normalize,
  onCommit,
  commitsImmediately,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur" | "onKeyDown"> & {
  value: string;
  normalize: (raw: string) => string;
  onCommit: (next: string) => void;
  commitsImmediately?: (raw: string, inputType: string | undefined) => boolean;
}) {
  const [draft, setDraft] = React.useState(value);
  const [syncedValue, setSyncedValue] = React.useState(value);
  if (syncedValue !== value) {
    setSyncedValue(value);
    setDraft(value);
  }

  function commit(raw: string) {
    const next = normalize(raw);
    setDraft(next);
    if (next !== value) onCommit(next);
  }

  return (
    <InspectorTextInput
      {...props}
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        const inputType = (e.nativeEvent as InputEvent).inputType as string | undefined;
        if (commitsImmediately?.(raw, inputType)) commit(raw);
        else setDraft(raw);
      }}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit(e.currentTarget.value);
      }}
    />
  );
}

const ICON_NAME_SET = new Set(listIconNames());

/** A datalist pick fires onChange without a typing inputType. */
function isDatalistPick(inputType: string | undefined): boolean {
  return inputType === undefined || inputType === "insertReplacementText";
}

// ── Inherited typography resolver ────────────────────────────────────────────

type ResolvedTypography = {
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  isInherited: { fontFamily: boolean; fontWeight: boolean; fontSize: boolean };
};

function resolveInheritedTypography(
  node: DesignNode,
  tree: DesignNode
): ResolvedTypography {
  const result: ResolvedTypography = {
    fontFamily: node.style.fontFamily || "",
    fontWeight: node.style.fontWeight ?? 0,
    fontSize: node.style.fontSize ?? 0,
    isInherited: {
      fontFamily: !node.style.fontFamily,
      fontWeight: node.style.fontWeight == null,
      fontSize: !node.style.fontSize,
    },
  };

  let current = node;
  while (result.fontFamily === "" || result.fontWeight === 0 || result.fontSize === 0) {
    const parent = findDesignNodeParent(tree, current.id);
    if (!parent) break;

    if (result.fontFamily === "" && parent.style.fontFamily) {
      result.fontFamily = parent.style.fontFamily;
    }
    if (result.fontWeight === 0 && parent.style.fontWeight != null) {
      result.fontWeight = parent.style.fontWeight;
    }
    if (result.fontSize === 0 && parent.style.fontSize != null) {
      result.fontSize = parent.style.fontSize;
    }
    current = parent;
  }

  if (result.fontWeight === 0) result.fontWeight = 400;
  if (result.fontSize === 0) result.fontSize = 16;

  return result;
}

// ── Node classification ─────────────────────────────────────────────────────

function classifyDesignNode(node: DesignNode) {
  switch (node.type) {
    case "frame":
      return { showSize: true, showLayout: true, showSpacing: true, showTypography: false, showFill: true, showAppearance: true };
    case "text":
      return { showSize: true, showLayout: false, showSpacing: true, showTypography: true, showFill: true, showAppearance: true };
    case "image":
      return { showSize: true, showLayout: false, showSpacing: false, showTypography: false, showFill: true, showAppearance: true };
    case "button":
      return { showSize: true, showLayout: false, showSpacing: false, showTypography: true, showFill: true, showAppearance: true };
    case "divider":
      return { showSize: false, showLayout: false, showSpacing: false, showTypography: false, showFill: false, showAppearance: true };
    case "icon":
      return { showSize: true, showLayout: false, showSpacing: false, showTypography: false, showFill: true, showAppearance: true };
    case "input":
      return { showSize: true, showLayout: false, showSpacing: true, showTypography: true, showFill: true, showAppearance: true };
    case "svg":
      return { showSize: true, showLayout: false, showSpacing: false, showTypography: false, showFill: true, showAppearance: true };
    default:
      return { showSize: false, showLayout: false, showSpacing: false, showTypography: false, showFill: false, showAppearance: true };
  }
}

// ── Sizing mode helper ───────────────────────────────────────────────────────

type SizingMode = "fixed" | "fill" | "hug";

function getSizingMode(value: number | "hug" | "fill" | undefined): SizingMode {
  if (value === "fill") return "fill";
  if (value === "hug") return "hug";
  if (typeof value === "number") return "fixed";
  return "hug";
}

// ── Polygon presets ─────────────────────────────────────────────────────────

const POLYGON_PRESETS: Record<string, Array<{ x: number; y: number }>> = {
  triangle: [{ x: 50, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
  diamond: [{ x: 50, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 50 }],
  pentagon: [{ x: 50, y: 0 }, { x: 100, y: 38 }, { x: 81, y: 100 }, { x: 19, y: 100 }, { x: 0, y: 38 }],
  hexagon: [{ x: 50, y: 0 }, { x: 100, y: 25 }, { x: 100, y: 75 }, { x: 50, y: 100 }, { x: 0, y: 75 }, { x: 0, y: 25 }],
  star: [{ x: 50, y: 0 }, { x: 61, y: 35 }, { x: 98, y: 35 }, { x: 68, y: 57 }, { x: 79, y: 91 }, { x: 50, y: 70 }, { x: 21, y: 91 }, { x: 32, y: 57 }, { x: 2, y: 35 }, { x: 39, y: 35 }],
  arrow: [{ x: 50, y: 0 }, { x: 100, y: 50 }, { x: 75, y: 50 }, { x: 75, y: 100 }, { x: 25, y: 100 }, { x: 25, y: 50 }, { x: 0, y: 50 }],
  chevron: [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }, { x: 100, y: 30 }, { x: 50, y: 80 }, { x: 0, y: 30 }],
};

function createDefaultEffect(type: EffectType): EffectEntry {
  const id = `fx-${Math.random().toString(36).slice(2, 8)}`;
  if (type === "dropShadow" || type === "innerShadow") {
    return {
      id,
      type,
      enabled: true,
      x: 0,
      y: 4,
      blur: 12,
      spread: 0,
      color: "rgba(0,0,0,0.15)",
    };
  }
  return {
    id,
    type,
    enabled: true,
    radius: 8,
  };
}

// ── Instance Banners ────────────────────────────────────────────────────────

function InstanceRootBanner({
  context,
  onEditMaster,
  onDetach,
  overriddenMasterNodeCount,
  onResetAllOverrides,
}: {
  context: { master: import("@/lib/canvas/design-node").ComponentMaster | null; isStale: boolean };
  onEditMaster: () => void;
  onDetach: () => void;
  overriddenMasterNodeCount: number;
  onResetAllOverrides: () => void;
}) {
  const [confirming, setConfirming] = React.useState(false);
  React.useEffect(() => {
    if (confirming) {
      const t = setTimeout(() => setConfirming(false), 3000);
      return () => clearTimeout(t);
    }
  }, [confirming]);
  return (
    <div className="px-4 py-3 border-b border-[var(--inspector-border)]">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium text-[var(--text-primary)]">{context.master?.name}</span>
        <span className="text-[11px] text-[var(--text-muted)]">Component Instance</span>
      </div>
      {overriddenMasterNodeCount > 0 ? (
        <div className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
          {overriddenMasterNodeCount} nested override{overriddenMasterNodeCount !== 1 ? "s" : ""}
        </div>
      ) : (
        <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">No local overrides</div>
      )}
      <div className="flex flex-wrap gap-1.5 mt-2">
        <button
          type="button"
          onClick={onEditMaster}
          className="h-[26px] text-[11px] text-[var(--text-secondary)] bg-[var(--inspector-control-bg)] border border-[var(--inspector-control-border)] rounded-[4px] px-2 hover:border-[var(--accent)] hover:text-[var(--accent-text)] transition-colors cursor-pointer"
        >
          Edit Master
        </button>
        {overriddenMasterNodeCount > 0 && (
          <button
            type="button"
            onClick={onResetAllOverrides}
            className="h-[26px] text-[11px] text-[var(--text-secondary)] bg-[var(--inspector-control-bg)] border border-[var(--inspector-control-border)] rounded-[4px] px-2 hover:border-[var(--accent)] hover:text-[var(--accent-text)] transition-colors cursor-pointer"
          >
            Reset all to master
          </button>
        )}
        <button
          type="button"
          onClick={() => confirming ? onDetach() : setConfirming(true)}
          className={cn(
            "h-[26px] text-[11px] bg-[var(--inspector-control-bg)] border rounded-[4px] px-2 transition-colors cursor-pointer",
            confirming
              ? "border-[var(--destructive)]/50 text-[var(--destructive)]"
              : "border-[var(--inspector-control-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          )}
        >
          {confirming ? "Confirm detach?" : "Detach"}
        </button>
      </div>
    </div>
  );
}

function InstanceChildBanner({
  context,
  nodeName,
  onResetOverrides,
}: {
  context: {
    master: import("@/lib/canvas/design-node").ComponentMaster | null;
    overrides?: import("@/lib/canvas/design-node").NodeOverride;
  };
  nodeName: string;
  onResetOverrides: () => void;
}) {
  const hasOverrides = isNonEmptyOverride(context.overrides);
  return (
    <div className="px-4 py-2 border-b border-[var(--inspector-border)]">
      <span className="text-[11px] font-medium text-[var(--text-primary)]">{nodeName}</span>
      <span className="text-[11px] text-[var(--text-muted)] ml-1">in {context.master?.name}</span>
      {hasOverrides && (
        <button
          type="button"
          onClick={onResetOverrides}
          className="text-[11px] text-[var(--accent-text)] ml-2 hover:underline cursor-pointer"
        >
          Reset Overrides
        </button>
      )}
    </div>
  );
}

// ── Multi-select section visibility helpers ────────────────────────────────

function classifyMultiSelect(nodes: DesignNode[]) {
  // For single-select, use the existing classification
  if (nodes.length === 1) {
    return classifyDesignNode(nodes[0]);
  }

  // For multi-select, compute shared section visibility
  const allTypes = new Set(nodes.map((n) => n.type));
  
  // Show typography only if ALL nodes support it (text or button)
  const showTypography = nodes.every((n) => n.type === "text" || n.type === "button");
  
  // Show layout if ANY node is a frame or group
  const showLayout = nodes.some((n) => n.type === "frame" || n.isGroup);
  
  // Show spacing if ANY node is a frame or text
  const showSpacing = nodes.some((n) => n.type === "frame" || n.type === "text");
  
  // Show size for any multi-select (all nodes have size properties)
  const showSize = true;
  
  // Show fill if ANY node supports fill (not divider)
  const showFill = nodes.some((n) => n.type !== "divider");
  
  // Show appearance for all
  const showAppearance = true;

  return { showSize, showLayout, showSpacing, showTypography, showFill, showAppearance };
}

// ── DesignNodeInspector ─────────────────────────────────────────────────────

type DesignNodeInspectorProps = {
  artboard: ArtboardItem;
  nodes: DesignNode[];  // Changed from node: DesignNode to support multi-select
  documentColors: string[];
};

export function DesignNodeInspector({
  artboard,
  nodes,
  documentColors,
}: DesignNodeInspectorProps) {
  const { dispatch, state: canvasState } = useCanvas();
  const zoom = canvasState.viewport.zoom || 1;
  
  // Multi-select detection
  const isMultiSelect = nodes.length > 1;
  const primaryNode = nodes[0];  // Use first node for shared property display
  const nodeIds = nodes.map((n) => n.id);
  
  // Use batch update hook for unified single/multi-select handling
  const batchUpdate = useBatchUpdate(artboard.id, nodeIds, dispatch);

  // Transform scale lock state
  const [scaleLocked, setScaleLocked] = React.useState(true);
  const [whLocked, setWhLocked] = React.useState(false);
  const whRatioRef = React.useRef<number | null>(null);

  // Inset clip mask uniform lock state
  const [insetLinked, setInsetLinked] = React.useState(true);

  // For single-select, use the node's style directly; for multi-select, use primary node style
  const style = primaryNode.style;

  // ── Radius: uniform vs individual — individual only when 4 numeric tokens are not all equal ──
  function borderRadiusLooksIndividual(br: unknown): boolean {
    if (br == null) return false;
    const parts = String(br).trim().split(/\s+/).filter(Boolean);
    if (parts.length !== 4) return false;
    const nums = parts.map((p) => parseFloat(p) || 0);
    return !nums.every((n) => n === nums[0]);
  }
  const [radiusIndividualMode, setRadiusIndividualMode] = React.useState(() =>
    borderRadiusLooksIndividual(primaryNode.style.borderRadius)
  );
  React.useEffect(() => {
    setRadiusIndividualMode(borderRadiusLooksIndividual(primaryNode.style.borderRadius));
  }, [nodeIds.join(","), primaryNode.id]);
  const sections = isMultiSelect ? classifyMultiSelect(nodes) : classifyDesignNode(primaryNode);
  const activeEffects = React.useMemo(
    () => normalizeLegacyEffects(style) ?? [],
    [style]
  );
  const selectionColorsList = React.useMemo(() => collectSelectionColors(nodes), [nodes]);

  /** Text (glyph) color vs layer fill — both editable like Framer; hide Text on image/divider-only. */
  const showStylesTextColorRow = React.useMemo(() => {
    const list = isMultiSelect ? nodes : [primaryNode];
    return list.some((n) => n.type !== "image" && n.type !== "divider");
  }, [isMultiSelect, nodes, primaryNode]);

  /** Label for background: Framer uses "Fill" on frames/images, "Frame" for text-box fill behind glyphs. */
  const layerFillLabel = React.useMemo(() => {
    if (isMultiSelect) {
      const onlyContainerLike = nodes.every((n) => n.type === "frame" || n.type === "image");
      return onlyContainerLike ? "Fill" : "Frame";
    }
    return primaryNode.type === "frame" || primaryNode.type === "image" ? "Fill" : "Frame";
  }, [isMultiSelect, nodes, primaryNode.type]);

  // ── Property comparisons for multi-select ──
  const comparisons = React.useMemo(() => {
    if (!isMultiSelect) return null;

    const sizeComparisons = compareSizeProperties(nodes);
    const spacingComparisons = compareSpacingProperties(nodes);
    const typographyComparisons = compareTypographyProperties(nodes);
    const visualComparisons = compareVisualProperties(nodes);

    return {
      // Size
      width: sizeComparisons.width,
      height: sizeComparisons.height,
      // Spacing
      gap: spacingComparisons.gap,
      padding: spacingComparisons.padding,
      // Typography
      fontFamily: typographyComparisons.fontFamily,
      fontSize: typographyComparisons.fontSize,
      fontWeight: typographyComparisons.fontWeight,
      lineHeight: typographyComparisons.lineHeight,
      letterSpacing: typographyComparisons.letterSpacing,
      fontStyle: typographyComparisons.fontStyle,
      textDecoration: typographyComparisons.textDecoration,
      textAlign: typographyComparisons.textAlign,
      // Visual/Fill
      background: visualComparisons.background,
      foreground: visualComparisons.foreground,
      borderColor: visualComparisons.borderColor,
      borderWidth: visualComparisons.borderWidth,
      borderRadius: visualComparisons.borderRadius,
      opacity: visualComparisons.opacity,
      shadow: visualComparisons.shadow,
      effects: visualComparisons.effects,
      // Layout
      flexDirection: compareProperty(nodes, (n) => n.style.flexDirection),
      alignItems: compareProperty(nodes, (n) => n.style.alignItems),
      justifyContent: compareProperty(nodes, (n) => n.style.justifyContent),
      display: compareProperty(nodes, (n) => n.style.display),
      gridTemplate: compareProperty(nodes, (n) => n.style.gridTemplate),
      // Position
      x: compareProperty(nodes, (n) => n.style.x),
      y: compareProperty(nodes, (n) => n.style.y),
      zIndex: compareProperty(nodes, (n) => n.style.zIndex),
    };
  }, [nodes, isMultiSelect]);

  // ── Instance context ──
  // For multi-select, instance banners are shown only if ALL selected nodes
  // are from the same instance (rare case) - for simplicity, we hide them in multi-select
  const instanceContext = React.useMemo(() => {
    // Skip instance context for multi-select
    if (isMultiSelect) return null;
    if (!primaryNode.id.includes("::")) return null;
    const [instanceId, masterNodeId] = splitCompositeId(primaryNode.id);
    const instanceNode = findDesignNodeById(artboard.pageTree as DesignNode, instanceId);
    if (!instanceNode?.componentRef) return null;
    const master = findMaster(canvasState.components, instanceNode.componentRef.masterId);
    // Resolved instance root row uses composite id — handled by instanceRootContext
    if (master && master.tree.id === masterNodeId) return null;
    return {
      instanceId,
      masterNodeId,
      instanceNode,
      master,
      overrides: instanceNode.componentRef.overrides[masterNodeId],
      isStale: instanceNode.componentRef.masterVersion < (master?.version ?? 0),
      isRoot: false as const,
    };
  }, [primaryNode.id, artboard.pageTree, canvasState.components, isMultiSelect]);

  const instanceRootContext = React.useMemo(() => {
    // Skip instance context for multi-select
    if (isMultiSelect) return null;
    const pageTree = artboard.pageTree as DesignNode;

    if (primaryNode.id.includes("::")) {
      if (!isResolvedInstanceSubtreeRoot(primaryNode.id, pageTree, canvasState.components)) {
        return null;
      }
      const [instanceId] = splitCompositeId(primaryNode.id);
      const instanceNode = findDesignNodeById(pageTree, instanceId);
      if (!instanceNode?.componentRef) return null;
      const master = findMaster(canvasState.components, instanceNode.componentRef.masterId);
      return {
        instanceNode,
        master,
        isStale: instanceNode.componentRef.masterVersion < (master?.version ?? 0),
      };
    }

    const sourceNode = findDesignNodeById(pageTree, primaryNode.id);
    if (!sourceNode?.componentRef) return null;
    const master = findMaster(canvasState.components, sourceNode.componentRef.masterId);
    return {
      instanceNode: sourceNode,
      master,
      isStale: sourceNode.componentRef.masterVersion < (master?.version ?? 0),
    };
  }, [primaryNode.id, artboard.pageTree, canvasState.components, isMultiSelect]);

  const isInstanceChild = instanceContext !== null;
  const isInstanceRoot = instanceRootContext !== null;
  const isInsideInstance = isInstanceChild || isInstanceRoot;

  const isForbiddenField = (field: string) =>
    isInsideInstance && !ALLOWED_STYLE_FIELDS.has(field);

  // ── Breakpoint override helpers ──
  const breakpoint: Breakpoint = artboardBreakpoint(artboard, canvasState.activeBreakpoint);
  const isNonDesktop = breakpoint !== "desktop";
  const overrides = primaryNode.responsiveOverrides?.[breakpoint];

  function hasOverride(property: keyof DesignNodeStyle): boolean {
    // No overrides shown in multi-select mode
    if (isMultiSelect) return false;
    // Component override check for instance children
    if (isInstanceChild && instanceContext?.overrides?.style) {
      return (instanceContext.overrides.style as Record<string, unknown>)[property] !== undefined;
    }
    if (!isNonDesktop || !overrides) return false;
    return (overrides as Record<string, unknown>)[property] !== undefined;
  }

  function resetOverride(property: keyof DesignNodeStyle) {
    // No override reset in multi-select mode
    if (isMultiSelect) return;
    if (isInstanceChild) {
      dispatch({
        type: "RESET_INSTANCE_OVERRIDE_FIELD",
        itemId: artboard.id,
        instanceId: instanceContext!.instanceId,
        masterNodeId: instanceContext!.masterNodeId,
        category: "style",
        field: property,
      });
      return;
    }
    dispatch({
      type: "RESET_NODE_STYLE_OVERRIDE",
      itemId: artboard.id,
      nodeId: primaryNode.id,
      breakpoint,
      property,
    });
  }

  // Resolve inherited typography from parent chain
  // Only for single-select; multi-select uses primary node style directly
  const tree = isDesignNodeTree(artboard.pageTree) ? artboard.pageTree : null;
  const resolved = React.useMemo(
    () => tree && !isMultiSelect ? resolveInheritedTypography(primaryNode, tree) : null,
    [primaryNode, tree, isMultiSelect]
  );

  // Debounced history
  const history = useDebouncedHistoryBurst(
    (desc) => dispatch({ type: "PUSH_HISTORY", description: desc }),
    400
  );

  function updateStyle(patch: Partial<DesignNodeStyle>) {
    if (isInstanceChild) {
      const filtered = filterAllowedOverrides({ style: patch } as NodeOverride);
      if (filtered.style && Object.keys(filtered.style).length > 0) {
        history.begin(`Styled instance override`);
        batchUpdate.updateInstanceOverride(
          instanceContext!.instanceId,
          instanceContext!.masterNodeId,
          filtered
        );
      }
      return;
    }
    // Use batch update for unified single/multi-select handling
    const description = isMultiSelect 
      ? `Styled ${nodes.length} nodes` 
      : `Styled ${primaryNode.type}`;
    history.begin(description);
    batchUpdate.updateStyle(patch);
  }

  function applyImmediate(patch: Partial<DesignNodeStyle>, description: string) {
    if (isInstanceChild) {
      const filtered = filterAllowedOverrides({ style: patch } as NodeOverride);
      if (filtered.style && Object.keys(filtered.style).length > 0) {
        history.flush();
        dispatch({ type: "PUSH_HISTORY", description });
        batchUpdate.updateInstanceOverride(
          instanceContext!.instanceId,
          instanceContext!.masterNodeId,
          filtered
        );
      }
      return;
    }
    history.flush();
    dispatch({ type: "PUSH_HISTORY", description });
    batchUpdate.updateStyle(patch);
  }

  /**
   * Content edits for icon/input/svg nodes. Only the edited fields mirror to same-site artboards.
   * `burst` groups a typing/stepping run into one undo step (flush on blur).
   */
  function updateContent(
    patch: NonNullable<DesignNode["content"]>,
    description: string,
    burst = false
  ) {
    if (burst) {
      history.begin(description);
    } else {
      history.flush();
      dispatch({ type: "PUSH_HISTORY", description });
    }
    dispatch({
      type: "UPDATE_NODE",
      itemId: artboard.id,
      nodeId: primaryNode.id,
      changes: { content: { ...primaryNode.content, ...patch } },
      siteContentPatch: patch,
    });
  }

  function updatePaddingPatch(patch: Partial<NonNullable<DesignNodeStyle["padding"]>>) {
    const description = isMultiSelect
      ? `Styled ${nodes.length} nodes padding`
      : `Styled ${primaryNode.type} padding`;
    history.begin(description);

    batchUpdate.updateStyle(buildPaddingStylePatch(patch));
  }

  function updatePadding(side: "top" | "right" | "bottom" | "left", value: number | undefined) {
    updatePaddingPatch({ [side]: value });
  }

  // ── Border addable state ──
  const hasBorder = Boolean(style.borderColor);

  function addBorder() {
    applyImmediate({ borderColor: "#E5E5E0", borderWidth: 1 }, "Added border");
  }
  function removeBorder() {
    applyImmediate({ borderColor: undefined, borderWidth: undefined }, "Removed border");
  }

  function setEffects(nextEffects: EffectEntry[], description: string) {
    applyImmediate(
      { effects: nextEffects, shadow: undefined, blur: undefined },
      description
    );
  }

  function addEffect(type: EffectType) {
    setEffects([...activeEffects, createDefaultEffect(type)], "Added effect");
  }

  function updateEffect(effectId: string, patch: Partial<EffectEntry>) {
    const nextEffects = activeEffects.map((effect) =>
      effect.id === effectId ? { ...effect, ...patch } as EffectEntry : effect
    );
    updateStyle({ effects: nextEffects, shadow: undefined, blur: undefined });
  }

  function removeEffect(effectId: string) {
    setEffects(activeEffects.filter((effect) => effect.id !== effectId), "Removed effect");
  }

  function moveEffect(effectId: string, direction: "up" | "down") {
    const index = activeEffects.findIndex((effect) => effect.id === effectId);
    if (index === -1) return;
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= activeEffects.length) return;
    const next = [...activeEffects];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setEffects(next, "Reordered effects");
  }

  // ── Instance handlers ──
  function handleEditMaster() {
    if (!instanceRootContext?.master) return;
    const masterId = instanceRootContext.master.id;
    if (isBuiltinMasterId(masterId)) {
      // Promote built-in to user master, then enter edit mode
      dispatch({
        type: "PROMOTE_BUILTIN_TO_USER",
        itemId: artboard.id,
        instanceNodeId: instanceRootContext.instanceNode.id,
      });
    } else {
      dispatch({
        type: "ENTER_MASTER_EDIT",
        masterId,
        returnTo: {
          itemId: artboard.id,
          instanceRootSourceId: instanceRootContext.instanceNode.id,
          preferredNodeId: canvasState.selection.selectedNodeId,
        },
      });
    }
  }

  function handleDetach() {
    // Detach not available in multi-select
    if (isMultiSelect) return;
    const nodeId = isInstanceRoot
      ? instanceRootContext!.instanceNode.id
      : isInstanceChild
        ? instanceContext!.instanceId
        : null;
    if (!nodeId) return;
    dispatch({ type: "DETACH_INSTANCE", itemId: artboard.id, nodeId });
  }

  function handleAcceptUpdate() {
    // Not available in multi-select
    if (isMultiSelect) return;
    if (!instanceRootContext?.instanceNode.componentRef) return;
    const ref = instanceRootContext.instanceNode.componentRef;
    const master = instanceRootContext.master;
    if (!master) return;

    // Drop orphaned overrides and type-incompatible content
    const baseTree = getInstanceBaseTree(master, ref.presetId);
    const cleanedOverrides = { ...ref.overrides };
    for (const masterNodeId of Object.keys(cleanedOverrides)) {
      const masterNode = findDesignNodeById(baseTree, masterNodeId);
      if (!masterNode) {
        delete cleanedOverrides[masterNodeId];
        continue;
      }
      const entry = { ...cleanedOverrides[masterNodeId] };
      if (entry.content && masterNode.type !== "text" && masterNode.type !== "button") {
        delete entry.content;
        if (!entry.style && !entry.hidden) {
          delete cleanedOverrides[masterNodeId];
          continue;
        }
      }
      cleanedOverrides[masterNodeId] = entry;
    }

    // Update the instance node with bumped masterVersion and cleaned overrides
    dispatch({
      type: "UPDATE_NODE",
      itemId: artboard.id,
      nodeId: instanceRootContext.instanceNode.id,
      changes: {
        componentRef: {
          ...ref,
          masterVersion: master.version,
          overrides: cleanedOverrides,
        },
      } as Record<string, unknown>,
    });
  }

  function handleResetAllOverrides() {
    // Not available in multi-select
    if (isMultiSelect) return;
    if (isInstanceRoot) {
      dispatch({
        type: "RESET_ALL_OVERRIDES",
        itemId: artboard.id,
        nodeId: instanceRootContext!.instanceNode.id,
      });
    } else if (isInstanceChild) {
      dispatch({
        type: "RESET_INSTANCE_OVERRIDE_FIELD",
        itemId: artboard.id,
        instanceId: instanceContext!.instanceId,
        masterNodeId: instanceContext!.masterNodeId,
        category: "all",
        field: "",
      });
    }
  }

  // ── Transform helpers ──
  const updateTransform = (changes: Partial<TransformValue>) => {
    const existing = primaryNode.style.transform ?? {};
    const merged = { ...existing, ...changes };
    // If scale is being updated, merge with existing scale
    if (changes.scale) {
      merged.scale = { ...(existing.scale ?? { x: 1, y: 1 }), ...changes.scale };
    }
    // Clean up: remove defaults
    if (merged.rotate === 0) delete merged.rotate;
    if (merged.scale?.x === 1 && merged.scale?.y === 1) delete merged.scale;
    updateStyle({ transform: Object.keys(merged).length > 0 ? merged : undefined });
  };

  const updateTransformOrigin = (x: number, y: number) => {
    // Default is center (50,50) — remove if resetting to default
    if (x === 50 && y === 50) {
      updateStyle({ transformOrigin: undefined });
    } else {
      updateStyle({ transformOrigin: { x, y } });
    }
  };

  // ── Position mode ──
  const isBreakout = style.position === "absolute";

  function togglePositionMode(mode: string) {
    if (mode === "absolute") {
      applyImmediate(
        { position: "absolute", x: style.x, y: style.y, zIndex: style.zIndex ?? 1 },
        "Switched to breakout"
      );
    } else {
      applyImmediate(
        { position: "relative", x: undefined, y: undefined, zIndex: undefined },
        "Switched to flow"
      );
    }
  }

  return (
    <div data-inspector-first-section className="space-y-0 py-0">
      {/* ── Instance banners ──────────────────────────────────────────── */}
      {isInstanceRoot && instanceRootContext && instanceRootContext.instanceNode.componentRef && (
        <InstanceRootBanner
          context={instanceRootContext}
          onEditMaster={handleEditMaster}
          onDetach={handleDetach}
          overriddenMasterNodeCount={countOverriddenMasterNodes(
            instanceRootContext.instanceNode.componentRef.overrides
          )}
          onResetAllOverrides={handleResetAllOverrides}
        />
      )}
      {isInstanceRoot &&
        instanceRootContext?.master?.presets &&
        instanceRootContext.master.presets.length > 0 &&
        !isMultiSelect &&
        instanceRootContext.instanceNode.componentRef && (
          <div className="px-4 py-2 border-b border-[var(--inspector-border)]">
            <div className="text-[10px] font-mono uppercase tracking-[1px] text-[var(--text-muted)] mb-1.5">Preset</div>
            <InspectorSelect
              aria-label="Component preset"
              value={instanceRootContext.instanceNode.componentRef.presetId ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                dispatch({
                  type: "SET_INSTANCE_PRESET",
                  itemId: artboard.id,
                  instanceNodeId: instanceRootContext.instanceNode.id,
                  presetId: v === "" ? null : v,
                });
              }}
            >
              <option value="">Default</option>
              {instanceRootContext.master.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </InspectorSelect>
          </div>
        )}
      {isInstanceChild && instanceContext && (
        <InstanceChildBanner
          context={instanceContext}
          nodeName={primaryNode.name}
          onResetOverrides={handleResetAllOverrides}
        />
      )}
      {isInstanceRoot && instanceRootContext?.isStale && (
        <div className="mx-4 mt-2 p-3 bg-amber-500/12 border border-amber-500/30 rounded-[4px]">
          <div className="text-[11px] font-medium text-amber-700 dark:text-amber-300">Master updated</div>
          <div className="text-[11px] text-amber-700/80 dark:text-amber-300/80 mt-0.5">Some overrides may no longer apply.</div>
          <div className="flex gap-2 mt-2">
            <button
              type="button"
              onClick={handleAcceptUpdate}
              className="h-[26px] text-[11px] text-amber-700 dark:text-amber-300 border border-amber-500/40 rounded-[4px] px-2 hover:bg-amber-500/15 transition-colors cursor-pointer"
            >
              Accept Update
            </button>
            <button
              type="button"
              onClick={handleDetach}
              className="h-[26px] text-[11px] text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
            >
              Detach
            </button>
          </div>
        </div>
      )}

      {isNonDesktop && (
        <div className="px-4">
          <BreakpointBadge breakpoint={breakpoint} width={BREAKPOINT_WIDTHS[breakpoint]} />
        </div>
      )}

      <div className="space-y-0">
        <InspectorSectionCluster isFirst ariaLabel="Frame">
      {/* ── POSITION ─────────────────────────────────────────────────── */}
      <InspectorDrawerSection title="Position">
        <div className="px-4 space-y-1.5 pb-3">
          <InspectorFieldRow label="Mode" disabled={isForbiddenField("position")}>
            <InspectorSegmented
              value={isBreakout ? "absolute" : "relative"}
              options={[
                { value: "relative", label: "Flow" },
                { value: "absolute", label: "Breakout" },
              ]}
              onChange={togglePositionMode}
            />
          </InspectorFieldRow>

          {isBreakout && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <InspectorFieldRow
                  label="X"
                  hasOverride={hasOverride("x")}
                  onResetOverride={() => resetOverride("x")}
                  disabled={isForbiddenField("x")}
                >
                  <InspectorNumberInput
                    value={style.x ?? 0}
                    placeholder="0"
                    onChange={(e) => updateStyle({ x: Number(e.target.value) || 0 })}
                    onBlur={() => history.flush()}
                  />
                </InspectorFieldRow>
                <InspectorFieldRow
                  label="Y"
                  hasOverride={hasOverride("y")}
                  onResetOverride={() => resetOverride("y")}
                  disabled={isForbiddenField("y")}
                >
                  <InspectorNumberInput
                    value={style.y ?? 0}
                    placeholder="0"
                    onChange={(e) => updateStyle({ y: Number(e.target.value) || 0 })}
                    onBlur={() => history.flush()}
                  />
                </InspectorFieldRow>
              </div>
              <InspectorFieldRow
                label="Z-Index"
                hasOverride={hasOverride("zIndex")}
                onResetOverride={() => resetOverride("zIndex")}
                disabled={isForbiddenField("zIndex")}
              >
                <InspectorNumberInput
                  value={style.zIndex ?? 1}
                  placeholder="1"
                  min={0}
                  onChange={(e) => updateStyle({ zIndex: Number(e.target.value) || undefined })}
                  onBlur={() => history.flush()}
                />
              </InspectorFieldRow>
            </>
          )}
        </div>
      </InspectorDrawerSection>

      {/* ── SIZE ──────────────────────────────────────────────────────── */}
      {sections.showSize && (
        <InspectorDrawerSection title="Size">
          <div className="px-4 space-y-1.5 pb-3">
            {/* Width & Height with inline aspect-ratio lock (zero wasted middle row) */}
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1 space-y-1.5">
                {/* Width */}
                <div
                  className={cn(
                    "flex min-h-[26px] items-center gap-1.5 text-[11px]",
                    isForbiddenField("width") && "pointer-events-none opacity-50"
                  )}
                  title={isForbiddenField("width") ? "Controlled by master component" : undefined}
                >
                  <span className="flex w-[22px] shrink-0 items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)]">
                    {hasOverride("width") && !isForbiddenField("width") && (
                      <button
                        type="button"
                        title="Overridden — click to reset to desktop"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] transition-shadow hover:ring-2 hover:ring-[var(--accent-subtle)]"
                        onClick={(e) => {
                          e.stopPropagation();
                          resetOverride("width");
                        }}
                      />
                    )}
                    W
                  </span>
                  <InspectorSegmentedSmall
                    value={getSizingMode(style.width)}
                    options={[
                      { value: "fixed", label: "Fixed" },
                      { value: "hug", label: "Hug" },
                      { value: "fill", label: "Fill" },
                    ]}
                    onChange={(mode) => {
                      if (mode === "fill") {
                        applyImmediate({ width: "fill" }, "Set width to Fill");
                      } else if (mode === "hug") {
                        applyImmediate({ width: "hug" }, "Set width to Hug");
                      } else {
                        const el = document.querySelector(`[data-node-id="${primaryNode.id}"]`);
                        const measured = el ? Math.round(el.getBoundingClientRect().width / zoom) : 200;
                        applyImmediate({ width: measured }, "Set width to Fixed");
                      }
                    }}
                    className="min-w-0 flex-1"
                  />
                  {getSizingMode(style.width) === "fixed" ? (
                    <InspectorNumberInput
                      value={isMultiSelect
                        ? (comparisons?.width?.sharedValue as number | "") ?? ""
                        : typeof style.width === "number" ? style.width : ""
                      }
                      mixed={isMultiSelect && comparisons?.width?.status === "mixed"}
                      placeholder="0"
                      min={0}
                      className="w-[48px] shrink-0 text-right"
                      onChange={(e) => {
                        const w = Number(e.target.value) || 0;
                        if (whLocked && whRatioRef.current != null) {
                          updateStyle({
                            width: w,
                            height: Math.max(0, Math.round(w * whRatioRef.current)),
                          });
                        } else {
                          updateStyle({ width: w });
                        }
                      }}
                      onBlur={() => history.flush()}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const el = document.querySelector(`[data-node-id="${primaryNode.id}"]`);
                        const measured = el ? Math.round(el.getBoundingClientRect().width / zoom) : 200;
                        applyImmediate({ width: measured }, "Reset width to measured");
                      }}
                      className="h-[26px] w-[48px] shrink-0 cursor-pointer rounded-[4px] border border-transparent text-center font-mono text-[11px] tabular-nums text-[var(--text-muted)] transition-colors hover:border-[var(--inspector-control-border)] hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
                      title="Reset to measured value"
                    >
                      —
                    </button>
                  )}
                </div>

                {/* Height */}
                <div
                  className={cn(
                    "flex min-h-[26px] items-center gap-1.5 text-[11px]",
                    isForbiddenField("height") && "pointer-events-none opacity-50"
                  )}
                  title={isForbiddenField("height") ? "Controlled by master component" : undefined}
                >
                  <span className="flex w-[22px] shrink-0 items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)]">
                    {hasOverride("height") && !isForbiddenField("height") && (
                      <button
                        type="button"
                        title="Overridden — click to reset to desktop"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] transition-shadow hover:ring-2 hover:ring-[var(--accent-subtle)]"
                        onClick={(e) => {
                          e.stopPropagation();
                          resetOverride("height");
                        }}
                      />
                    )}
                    H
                  </span>
                  <InspectorSegmentedSmall
                    value={getSizingMode(style.height)}
                    options={[
                      { value: "fixed", label: "Fixed" },
                      { value: "hug", label: "Hug" },
                      { value: "fill", label: "Fill" },
                    ]}
                    onChange={(mode) => {
                      if (mode === "fill") {
                        applyImmediate({ height: "fill" }, "Set height to Fill");
                      } else if (mode === "hug") {
                        applyImmediate({ height: "hug" }, "Set height to Hug");
                      } else {
                        const el = document.querySelector(`[data-node-id="${primaryNode.id}"]`);
                        const measured = el ? Math.round(el.getBoundingClientRect().height / zoom) : 200;
                        applyImmediate({ height: measured }, "Set height to Fixed");
                      }
                    }}
                    className="min-w-0 flex-1"
                  />
                  {getSizingMode(style.height) === "fixed" ? (
                    <InspectorNumberInput
                      value={isMultiSelect
                        ? (comparisons?.height?.sharedValue as number | "") ?? ""
                        : typeof style.height === "number" ? style.height : ""
                      }
                      mixed={isMultiSelect && comparisons?.height?.status === "mixed"}
                      placeholder="0"
                      min={0}
                      className="w-[48px] shrink-0 text-right"
                      onChange={(e) => {
                        const h = Number(e.target.value) || 0;
                        if (whLocked && whRatioRef.current != null) {
                          updateStyle({
                            height: h,
                            width: Math.max(0, Math.round(h / whRatioRef.current)),
                          });
                        } else {
                          updateStyle({ height: h });
                        }
                      }}
                      onBlur={() => history.flush()}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const el = document.querySelector(`[data-node-id="${primaryNode.id}"]`);
                        const measured = el ? Math.round(el.getBoundingClientRect().height / zoom) : 200;
                        applyImmediate({ height: measured }, "Reset height to measured");
                      }}
                      className="h-[26px] w-[48px] shrink-0 cursor-pointer rounded-[4px] border border-transparent text-center font-mono text-[11px] tabular-nums text-[var(--text-muted)] transition-colors hover:border-[var(--inspector-control-border)] hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
                      title="Reset to measured value"
                    >
                      —
                    </button>
                  )}
                </div>
              </div>

              {/* Compact inline aspect-ratio lock beside W & H */}
              <button
                type="button"
                onClick={() => {
                  if (!whLocked) {
                    const w = typeof style.width === "number" ? style.width : null;
                    const h = typeof style.height === "number" ? style.height : null;
                    if (w != null && h != null && w > 0) {
                      whRatioRef.current = h / w;
                    } else {
                      whRatioRef.current = null;
                    }
                  }
                  setWhLocked((v) => !v);
                }}
                aria-pressed={whLocked}
                aria-label={whLocked ? "Unlock width and height" : "Lock width and height proportion"}
                className={cn(
                  "flex h-[26px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border transition-colors",
                  whLocked
                    ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                    : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
                )}
                title={whLocked ? "Unlock width and height" : "Lock width and height proportion"}
              >
                {whLocked ? <Link2 size={12} strokeWidth={1.6} /> : <Unlink2 size={12} strokeWidth={1.5} />}
              </button>
            </div>

            {/* Aspect Ratio */}
            <InspectorFieldRow
              label="Ratio"
              hasOverride={hasOverride("aspectRatio")}
              onResetOverride={() => resetOverride("aspectRatio")}
            >
              <div className="w-24">
                <InspectorSelect
                  value={String(style.aspectRatio ?? "")}
                  onChange={(e) => {
                    const v = e.target.value;
                    const val = v === "" ? undefined : v;
                    applyImmediate({ aspectRatio: val }, `Set aspect ratio ${v || "auto"}`);
                  }}
                >
                  <option value="">Auto</option>
                  <option value="16/9">16:9</option>
                  <option value="4/3">4:3</option>
                  <option value="1">1:1</option>
                  <option value="9/16">9:16</option>
                  <option value="3/2">3:2</option>
                </InspectorSelect>
              </div>
            </InspectorFieldRow>

            {/* Max Width */}
            <InspectorFieldRow
              label="Max W"
              hasOverride={hasOverride("maxWidth")}
              onResetOverride={() => resetOverride("maxWidth")}
            >
              <InspectorTextInput
                value={style.maxWidth != null ? String(style.maxWidth) : ""}
                placeholder="none"
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "") {
                    updateStyle({ maxWidth: undefined });
                  } else {
                    const num = Number(v);
                    updateStyle({ maxWidth: isNaN(num) ? v : num });
                  }
                }}
                onBlur={(e) => {
                  const v = e.target.value;
                  if (v === "") {
                    applyImmediate({ maxWidth: undefined }, "Remove max width");
                  } else {
                    const num = Number(v);
                    applyImmediate({ maxWidth: isNaN(num) ? v : num }, `Set max width ${v}`);
                  }
                }}
              />
            </InspectorFieldRow>

            <div className="grid grid-cols-2 gap-2">
              <InspectorFieldRow label="Min W" hasOverride={hasOverride("minWidth")} onResetOverride={() => resetOverride("minWidth")}>
                <InspectorTextInput
                  value={style.minWidth != null ? String(style.minWidth) : ""}
                  placeholder="—"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "") updateStyle({ minWidth: undefined });
                    else {
                      const num = Number(v);
                      updateStyle({ minWidth: isNaN(num) ? v : num });
                    }
                  }}
                  onBlur={(e) => {
                    const v = e.target.value;
                    if (v === "") applyImmediate({ minWidth: undefined }, "Remove min width");
                    else {
                      const num = Number(v);
                      applyImmediate({ minWidth: isNaN(num) ? v : num }, `Set min width ${v}`);
                    }
                  }}
                />
              </InspectorFieldRow>
              <InspectorFieldRow label="Min H" hasOverride={hasOverride("minHeight")} onResetOverride={() => resetOverride("minHeight")}>
                <InspectorTextInput
                  value={style.minHeight != null ? String(style.minHeight) : ""}
                  placeholder="—"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "") updateStyle({ minHeight: undefined });
                    else {
                      const num = Number(v);
                      updateStyle({ minHeight: isNaN(num) ? v : num });
                    }
                  }}
                  onBlur={(e) => {
                    const v = e.target.value;
                    if (v === "") applyImmediate({ minHeight: undefined }, "Remove min height");
                    else {
                      const num = Number(v);
                      applyImmediate({ minHeight: isNaN(num) ? v : num }, `Set min height ${v}`);
                    }
                  }}
                />
              </InspectorFieldRow>
            </div>
          </div>
        </InspectorDrawerSection>
      )}
        </InspectorSectionCluster>

      {/* ── LAYOUT (stack/grid + padding last) ───────────────────────── */}
      {(sections.showSpacing || sections.showLayout) && (
        <InspectorSectionCluster ariaLabel="Layout">
          {sections.showLayout ? (
            <LayoutInspectorFramer
              style={style}
              applyImmediate={applyImmediate}
              updateStyle={updateStyle}
              historyFlush={() => history.flush()}
              hasOverride={hasOverride}
              resetOverride={resetOverride}
              isForbiddenField={isForbiddenField}
              trailingContent={
                sections.showSpacing ? (
                  <SpacingDiagram
                    node={primaryNode}
                    style={style}
                    onPaddingChange={updatePadding}
                    onPaddingPatch={updatePaddingPatch}
                    onHistoryFlush={() => history.flush()}
                    hasOverride={hasOverride("padding")}
                    onResetOverride={() => resetOverride("padding")}
                  />
                ) : undefined
              }
            />
          ) : (
            sections.showSpacing && (
              <InspectorDrawerSection title="Layout">
                <div className="px-4 pb-3">
                  <SpacingDiagram
                    node={primaryNode}
                    style={style}
                    onPaddingChange={updatePadding}
                    onPaddingPatch={updatePaddingPatch}
                    onHistoryFlush={() => history.flush()}
                    hasOverride={hasOverride("padding")}
                    onResetOverride={() => resetOverride("padding")}
                  />
                </div>
              </InspectorDrawerSection>
            )
          )}
        </InspectorSectionCluster>
      )}

      {/* ── TYPOGRAPHY (text + button) ───────────────────────────────── */}
      {sections.showTypography && (
        <InspectorSectionCluster ariaLabel="Typography">
        <InspectorDrawerSection title="Typography">
          <div className="px-4 space-y-1.5 pb-3">
            {/* Font Family */}
            <InspectorFieldRow 
              label="Font"
              hasOverride={hasOverride("fontFamily")} 
              onResetOverride={() => resetOverride("fontFamily")}
            >
              <InspectorSelect
                value={isMultiSelect
                  ? (comparisons?.fontFamily?.sharedValue as string | "") ?? ""
                  : style.fontFamily || resolved?.fontFamily || ""
                }
                onChange={(e) => {
                  updateStyle({ fontFamily: (e.target as HTMLSelectElement).value || undefined });
                }}
              >
                {!style.fontFamily && resolved?.fontFamily ? (
                  <option value={resolved.fontFamily}>{resolved.fontFamily} (inherited)</option>
                ) : (
                  <option value="">Default</option>
                )}
                {getFontsByCategory().map(({ category, label, fonts }) => (
                  <optgroup key={category} label={label}>
                    {fonts.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.family}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </InspectorSelect>
            </InspectorFieldRow>

            {/* Weight + Size */}
            <div className="grid grid-cols-2 gap-2">
              <InspectorFieldRow 
                label="Weight"
                hasOverride={hasOverride("fontWeight")} 
                onResetOverride={() => resetOverride("fontWeight")}
              >
                <InspectorNumberInput
                  value={isMultiSelect
                    ? (comparisons?.fontWeight?.sharedValue as number | "") ?? ""
                    : style.fontWeight ?? resolved?.fontWeight ?? ""
                  }
                  mixed={isMultiSelect && comparisons?.fontWeight?.status === "mixed"}
                  placeholder="400"
                  min={100}
                  max={900}
                  step={100}
                  className={cn(!isMultiSelect && resolved?.isInherited.fontWeight && style.fontWeight == null && "text-[var(--text-muted)]")}
                  onChange={(e) => updateStyle({ fontWeight: Number(e.target.value) || undefined })}
                  onBlur={() => history.flush()}
                />
              </InspectorFieldRow>
              <InspectorFieldRow 
                label="Size"
                hasOverride={hasOverride("fontSize")} 
                onResetOverride={() => resetOverride("fontSize")}
              >
                <InspectorNumberInput
                  value={isMultiSelect
                    ? (comparisons?.fontSize?.sharedValue as number | "") ?? ""
                    : style.fontSize ?? resolved?.fontSize ?? ""
                  }
                  mixed={isMultiSelect && comparisons?.fontSize?.status === "mixed"}
                  placeholder="16"
                  min={1}
                  className={cn(!isMultiSelect && resolved?.isInherited.fontSize && style.fontSize == null && "text-[var(--text-muted)]")}
                  onChange={(e) => updateStyle({ fontSize: Number(e.target.value) || undefined })}
                  onBlur={() => history.flush()}
                />
              </InspectorFieldRow>
            </div>

            {/* Line Height + Tracking */}
            <div className="grid grid-cols-2 gap-2">
              <InspectorFieldRow 
                label="Height"
                hasOverride={hasOverride("lineHeight")} 
                onResetOverride={() => resetOverride("lineHeight")}
              >
                <InspectorNumberInput
                  value={isMultiSelect
                    ? (comparisons?.lineHeight?.sharedValue as number | "") ?? ""
                    : style.lineHeight ?? ""
                  }
                  mixed={isMultiSelect && comparisons?.lineHeight?.status === "mixed"}
                  placeholder="Auto"
                  step={0.1}
                  onChange={(e) => updateStyle({ lineHeight: Number(e.target.value) || undefined })}
                  onBlur={() => history.flush()}
                />
              </InspectorFieldRow>
              <InspectorFieldRow 
                label="Tracking"
                hasOverride={hasOverride("letterSpacing")} 
                onResetOverride={() => resetOverride("letterSpacing")}
              >
                <InspectorNumberInput
                  value={isMultiSelect
                    ? (comparisons?.letterSpacing?.sharedValue as number | "") ?? ""
                    : style.letterSpacing ?? ""
                  }
                  mixed={isMultiSelect && comparisons?.letterSpacing?.status === "mixed"}
                  placeholder="0"
                  step={0.1}
                  onChange={(e) => updateStyle({ letterSpacing: Number(e.target.value) || undefined })}
                  onBlur={() => history.flush()}
                />
              </InspectorFieldRow>
            </div>

            {/* Text Align */}
            <InspectorFieldRow 
              label="Align"
              hasOverride={hasOverride("textAlign")} 
              onResetOverride={() => resetOverride("textAlign")}
            >
              <div className="flex w-full h-[26px] items-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px] gap-[2px]">
                {[
                  { value: "left" as const, icon: AlignLeft, title: "Left" },
                  { value: "center" as const, icon: AlignCenter, title: "Center" },
                  { value: "right" as const, icon: AlignRight, title: "Right" },
                  { value: "justify" as const, icon: AlignJustify, title: "Justify" },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    title={opt.title}
                    onClick={() => applyImmediate({ textAlign: opt.value }, "Changed text align")}
                    className={cn(
                      "flex flex-1 h-[20px] items-center justify-center rounded-[2px] transition-colors cursor-pointer",
                      style.textAlign === opt.value
                        ? "bg-[var(--seg-active-bg)] text-[var(--accent-text)] shadow-[var(--shadow-xs)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    )}
                  >
                    <opt.icon size={12} />
                  </button>
                ))}
              </div>
            </InspectorFieldRow>

            {/* Font Style + Decoration */}
            <div className="grid grid-cols-2 gap-2">
              <InspectorFieldRow 
                label="Style"
                hasOverride={hasOverride("fontStyle")} 
                onResetOverride={() => resetOverride("fontStyle")}
              >
                <InspectorSegmentedSmall
                  value={style.fontStyle || "normal"}
                  options={[
                    { value: "normal", label: "Normal" },
                    { value: "italic", label: "Italic" },
                  ]}
                  onChange={(v) => applyImmediate({ fontStyle: v as "normal" | "italic" }, "Changed font style")}
                />
              </InspectorFieldRow>
              <InspectorFieldRow 
                label="Deco"
                hasOverride={hasOverride("textDecoration")} 
                onResetOverride={() => resetOverride("textDecoration")}
              >
                <InspectorSegmentedSmall
                  value={style.textDecoration || "none"}
                  options={[
                    { value: "none", label: "None" },
                    { value: "underline", label: "Underline" },
                  ]}
                  onChange={(v) => applyImmediate({ textDecoration: v as "none" | "underline" }, "Changed decoration")}
                />
              </InspectorFieldRow>
            </div>
          </div>
        </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}

      {/* ── STYLES (Framer-like: fill, effects, layer) ─────────────────── */}
      {(sections.showFill || sections.showAppearance) && (
        <InspectorSectionCluster ariaLabel="Styles">
        <InspectorDrawerSection title="Styles">
          <div className="px-4 space-y-1.5 pb-3">
            <InspectorFieldRow label="Fill">
              <InspectorSegmented
                value={primaryNode.style.gradient ? "gradient" : "solid"}
                options={[
                  { value: "solid", label: "Solid" },
                  { value: "gradient", label: "Gradient" },
                ]}
                onChange={(mode) => {
                  if (mode === "solid") {
                    applyImmediate({ gradient: undefined }, "Switched to solid fill");
                    return;
                  }
                  if (!primaryNode.style.gradient) {
                    applyImmediate({
                      gradient: {
                        type: "linear" as const,
                        angle: 180,
                        stops: [
                          { color: primaryNode.style.background || "#000000", position: 0 },
                          { color: "#ffffff", position: 100 },
                        ],
                      },
                    }, "Switched to gradient fill");
                  }
                }}
              />
            </InspectorFieldRow>

            {/* Text = glyph / inherited color; Frame or Fill = layer background (Framer-style). */}
            {showStylesTextColorRow && (
              <InspectorFieldRow
                label="Text"
                hasOverride={hasOverride("foreground")}
                onResetOverride={() => resetOverride("foreground")}
              >
                <InspectorColorField
                  color={isMultiSelect
                    ? (comparisons?.foreground?.sharedValue as string | "") ?? ""
                    : style.foreground || ""
                  }
                  mixed={isMultiSelect && comparisons?.foreground?.status === "mixed"}
                  documentColors={documentColors}
                  onCommit={() => history.flush()}
                  onChange={(c) => updateStyle({ foreground: c })}
                />
              </InspectorFieldRow>
            )}

            {primaryNode.style.gradient ? (
              <GradientEditor
                value={primaryNode.style.gradient}
                onChange={(gradient) => updateStyle({ gradient })}
              />
            ) : (
              <InspectorFieldRow
                label={layerFillLabel}
                hasOverride={hasOverride("background")}
                onResetOverride={() => resetOverride("background")}
              >
                <InspectorColorField
                  color={isMultiSelect
                    ? (comparisons?.background?.sharedValue as string | "") ?? ""
                    : style.background || ""
                  }
                  mixed={isMultiSelect && comparisons?.background?.status === "mixed"}
                  documentColors={documentColors}
                  onCommit={() => history.flush()}
                  onChange={(c) => updateStyle({ background: c })}
                />
              </InspectorFieldRow>
            )}

            {/* Object Fit (image nodes only) */}
            {primaryNode.type === "image" && (
              <InspectorFieldRow
                label="Fit"
                hasOverride={hasOverride("objectFit")}
                onResetOverride={() => resetOverride("objectFit")}
              >
                <InspectorSegmented
                  value={style.objectFit ?? "cover"}
                  options={[
                    { value: "cover", label: "Cover" },
                    { value: "contain", label: "Contain" },
                    { value: "fill", label: "Fill" },
                    { value: "none", label: "None" },
                  ]}
                  onChange={(v) => applyImmediate({ objectFit: v as "cover" | "contain" | "fill" }, `Set object fit ${v}`)}
                />
              </InspectorFieldRow>
            )}

            {/* Cover Image (frame only) */}
            {primaryNode.type === "frame" && (
              <div className="pt-2">
                {!style.coverImage ? (
                  <div className="flex items-center justify-between h-[26px]">
                    <span className="text-[11px] text-[var(--text-muted)]">Image</span>
                    <button
                      type="button"
                      onClick={() => applyImmediate({ coverImage: "https://", coverSize: "cover" }, "Added cover image")}
                      className="h-[26px] w-[26px] flex items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-[var(--text-muted)]">Image</span>
                      <button
                        type="button"
                        onClick={() => applyImmediate({ coverImage: undefined, coverSize: undefined, coverPosition: undefined, scrimEnabled: undefined }, "Removed cover image")}
                        className="h-[26px] w-[26px] flex items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--destructive)] transition-colors cursor-pointer"
                      >
                        <Minus size={12} />
                      </button>
                    </div>
                    
                    <InspectorTextInput
                      value={style.coverImage || ""}
                      placeholder="https://..."
                      onChange={(e) => updateStyle({ coverImage: (e.target as HTMLInputElement).value || undefined })}
                      onBlur={() => history.flush()}
                    />

                    {style.coverImage && style.coverImage !== "https://" && (
                      <div className="w-full h-[60px] rounded-[4px] border border-[var(--inspector-control-border)] overflow-hidden bg-[var(--inspector-control-bg)]">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={style.coverImage}
                          alt=""
                          className="w-full h-full object-cover"
                          onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <InspectorFieldRow label="Size">
                        <InspectorSegmentedSmall
                          value={style.coverSize || "cover"}
                          options={[
                            { value: "cover", label: "Cover" },
                            { value: "contain", label: "Contain" },
                          ]}
                          onChange={(v) => applyImmediate({ coverSize: v as "cover" | "contain" }, "Changed cover size")}
                        />
                      </InspectorFieldRow>
                      <InspectorFieldRow label="Position">
                        <InspectorTextInput
                          value={style.coverPosition || ""}
                          placeholder="center"
                          onChange={(e) => updateStyle({ coverPosition: (e.target as HTMLInputElement).value || undefined })}
                          onBlur={() => history.flush()}
                        />
                      </InspectorFieldRow>
                    </div>

                    {/* Scrim controls */}
                    {style.coverImage && style.coverImage !== "https://" && (
                      <InspectorFieldRow label="Scrim">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={!!style.scrimEnabled}
                            onChange={(e) => {
                              if (e.target.checked) {
                                applyImmediate(
                                  { scrimEnabled: true, scrimColor: style.scrimColor ?? "#000000", scrimOpacity: style.scrimOpacity ?? 40 },
                                  "Enable scrim"
                                );
                              } else {
                                applyImmediate({ scrimEnabled: false }, "Disable scrim");
                              }
                            }}
                            className="accent-[var(--accent)] w-3.5 h-3.5 cursor-pointer"
                          />
                          {style.scrimEnabled && (
                            <>
                              <InspectorColorField
                                color={style.scrimColor ?? "#000000"}
                                documentColors={documentColors}
                                onChange={(c) => updateStyle({ scrimColor: c })}
                                onCommit={() => history.flush()}
                              />
                              <InspectorNumberInput
                                value={style.scrimOpacity ?? 40}
                                onChange={(e) => updateStyle({ scrimOpacity: Number((e.target as HTMLInputElement).value) || 0 })}
                                onBlur={() => history.flush()}
                                min={0}
                                max={100}
                                unit="%"
                                className="w-14"
                              />
                            </>
                          )}
                        </div>
                      </InspectorFieldRow>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="pt-3 mt-1 border-t border-[var(--inspector-border)]">
              <span className="text-[11px] font-medium tracking-normal text-[var(--text-muted)]">
                Effects
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" onClick={() => addEffect("dropShadow")} className="h-[26px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer">+ Drop Shadow</button>
              <button type="button" onClick={() => addEffect("innerShadow")} className="h-[26px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer">+ Inner Shadow</button>
              <button type="button" onClick={() => addEffect("layerBlur")} className="h-[26px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer">+ Layer Blur</button>
              <button type="button" onClick={() => addEffect("backgroundBlur")} className="h-[26px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer">+ Background Blur</button>
            </div>

            {isMultiSelect && comparisons?.effects?.status === "mixed" && (
              <div className="text-[11px] text-[var(--text-muted)]">Mixed effects across selection.</div>
            )}

            {activeEffects.map((effect, index) => (
              <div key={effect.id} className="rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-surface)] p-2 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={effect.enabled !== false}
                    onChange={(e) => updateEffect(effect.id, { enabled: e.target.checked })}
                    className="accent-[var(--accent)] w-3.5 h-3.5 cursor-pointer"
                  />
                  <InspectorSelect
                    value={effect.type}
                    onChange={(e) => {
                      const nextType = e.target.value as EffectType;
                      const next = createDefaultEffect(nextType);
                      setEffects(activeEffects.map((item) => item.id === effect.id ? { ...next, id: effect.id } : item), "Changed effect type");
                    }}
                  >
                    <option value="dropShadow">Drop Shadow</option>
                    <option value="innerShadow">Inner Shadow</option>
                    <option value="layerBlur">Layer Blur</option>
                    <option value="backgroundBlur">Background Blur</option>
                  </InspectorSelect>
                  <button type="button" onClick={() => moveEffect(effect.id, "up")} disabled={index === 0} className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer">Up</button>
                  <button type="button" onClick={() => moveEffect(effect.id, "down")} disabled={index === activeEffects.length - 1} className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer">Down</button>
                  <button type="button" onClick={() => removeEffect(effect.id)} className="text-[11px] text-[var(--destructive)] hover:underline cursor-pointer">Remove</button>
                </div>

                {(effect.type === "dropShadow" || effect.type === "innerShadow") ? (
                  <div className="grid grid-cols-5 gap-2">
                    <InspectorNumberInput value={(effect as ShadowEffect).x} placeholder="X" onChange={(e) => updateEffect(effect.id, { x: Number(e.target.value) || 0 } as Partial<EffectEntry>)} onBlur={() => history.flush()} />
                    <InspectorNumberInput value={(effect as ShadowEffect).y} placeholder="Y" onChange={(e) => updateEffect(effect.id, { y: Number(e.target.value) || 0 } as Partial<EffectEntry>)} onBlur={() => history.flush()} />
                    <InspectorNumberInput value={(effect as ShadowEffect).blur} placeholder="Blur" onChange={(e) => updateEffect(effect.id, { blur: Number(e.target.value) || 0 } as Partial<EffectEntry>)} onBlur={() => history.flush()} />
                    <InspectorNumberInput value={(effect as ShadowEffect).spread} placeholder="Spread" onChange={(e) => updateEffect(effect.id, { spread: Number(e.target.value) || 0 } as Partial<EffectEntry>)} onBlur={() => history.flush()} />
                    <InspectorColorField color={(effect as ShadowEffect).color} documentColors={documentColors} onChange={(c) => updateEffect(effect.id, { color: c } as Partial<EffectEntry>)} onCommit={() => history.flush()} />
                  </div>
                ) : (
                  <InspectorFieldRow label="Radius">
                    <InspectorNumberInput value={(effect as BlurEffect).radius} placeholder="8" min={0} onChange={(e) => updateEffect(effect.id, { radius: Number(e.target.value) || 0 } as Partial<EffectEntry>)} onBlur={() => history.flush()} />
                  </InspectorFieldRow>
                )}
              </div>
            ))}

            <div className="pt-3 mt-1 border-t border-[var(--inspector-border)]">
              <span className="text-[11px] font-medium tracking-normal text-[var(--text-muted)]">
                Layer
              </span>
            </div>
            {/* Radius — Framer-style: one field + mode toggle, or 4 corners when "individual" */}
            {primaryNode.type !== "divider" && (
              <InspectorFieldRow
                label="Radius"
                className="!h-auto min-h-0 items-start py-0.5"
                hasOverride={hasOverride("borderRadius")}
                onResetOverride={() => resetOverride("borderRadius")}
              >
                {(() => {
                  const brValue = style.borderRadius;
                  const brString = String(brValue ?? 0);
                  const brParts = typeof brValue === "string" ? brString.trim().split(/\s+/).filter(Boolean) : null;
                  const corners =
                    brParts?.length === 4
                      ? brParts.map((v) => parseFloat(v) || 0)
                      : [
                          Number(brValue) || 0,
                          Number(brValue) || 0,
                          Number(brValue) || 0,
                          Number(brValue) || 0,
                        ];

                  function handleCornerChange(i: number, raw: string) {
                    const newVal = parseFloat(raw) || 0;
                    const next = [...corners] as [number, number, number, number];
                    next[i] = newVal;
                    if (next.every((v) => v === next[0])) {
                      applyImmediate({ borderRadius: next[0] }, "Set border radius");
                      setRadiusIndividualMode(false);
                    } else {
                      applyImmediate(
                        { borderRadius: next.join(" ") },
                        "Set corner radius"
                      );
                    }
                  }

                  function handleRadiusModeChange(mode: "uniform" | "individual") {
                    if (mode === "individual") {
                      const base =
                        typeof brValue === "number"
                          ? brValue
                          : brParts?.length === 4
                            ? parseFloat(brParts[0]) || 0
                            : parseFloat(String(brValue).split(/\s+/)[0]) || 0;
                      applyImmediate(
                        { borderRadius: `${base} ${base} ${base} ${base}` },
                        "Individual corner radii"
                      );
                      setRadiusIndividualMode(true);
                      return;
                    }
                    applyImmediate({ borderRadius: corners[0] }, "Uniform border radius");
                    setRadiusIndividualMode(false);
                  }

                  const modeValue = radiusIndividualMode ? "individual" : "uniform";

                  return (
                    <div className="flex w-full min-w-0 items-end gap-2">
                      <div className="min-w-0 flex-1">
                        {!radiusIndividualMode ? (
                          <div className="relative">
                            <InspectorNumberInput
                              id="inspector-border-radius-custom"
                              value={
                                isMultiSelect
                                  ? (comparisons?.borderRadius?.sharedValue as number | "") ?? ""
                                  : typeof style.borderRadius === "string" &&
                                      String(style.borderRadius).trim().split(/\s+/).length === 4
                                    ? parseFloat(String(style.borderRadius).trim().split(/\s+/)[0]) || ""
                                    : style.borderRadius ?? ""
                              }
                              mixed={isMultiSelect && comparisons?.borderRadius?.status === "mixed"}
                              placeholder="0"
                              min={0}
                              max={999}
                              className="w-full pr-7"
                              aria-label="Border radius in pixels — all corners"
                              onChange={(e) =>
                                updateStyle({ borderRadius: Number(e.target.value) || undefined })
                              }
                              onBlur={() => history.flush()}
                            />
                            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
                              px
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <div
                              className="flex h-[26px] overflow-hidden rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] divide-x divide-[var(--inspector-control-border)]"
                              role="group"
                              aria-label="Per-corner radius"
                            >
                              {(["TL", "TR", "BR", "BL"] as const).map((label, i) => (
                                <InspectorNumberInput
                                  key={label}
                                  value={corners[i]}
                                  placeholder="0"
                                  min={0}
                                  max={999}
                                  className={cn(
                                    "h-[24px] min-h-0 flex-1 rounded-none border-0 bg-transparent px-1 text-center font-mono tabular-nums shadow-none",
                                    "focus:z-[1] focus:ring-1 focus:ring-inset focus:ring-[var(--accent)]",
                                  )}
                                  aria-label={`${label} corner radius`}
                                  onChange={(e) => handleCornerChange(i, e.target.value)}
                                  onBlur={() => history.flush()}
                                />
                              ))}
                            </div>
                            <div className="grid grid-cols-4 gap-0 text-center text-[9px] font-mono text-[var(--text-muted)]">
                              {(["TL", "TR", "BR", "BL"] as const).map((label) => (
                                <span key={label}>{label}</span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      <InspectorSegmentedSmall
                        className="w-[72px] shrink-0"
                        value={modeValue}
                        mixed={isMultiSelect && comparisons?.borderRadius?.status === "mixed"}
                        onChange={(v) => handleRadiusModeChange(v as "uniform" | "individual")}
                        options={[
                          {
                            value: "uniform",
                            label: "",
                            icon: Square,
                          },
                          {
                            value: "individual",
                            label: "",
                            icon: BoxSelect,
                          },
                        ]}
                      />
                    </div>
                  );
                })()}
              </InspectorFieldRow>
            )}

            {/* Border */}
            {primaryNode.type === "divider" ? (
              <InspectorFieldRow label="Color">
                <InspectorColorField
                  color={style.borderColor || "rgba(0,0,0,0.1)"}
                  documentColors={documentColors}
                  onCommit={() => history.flush()}
                  onChange={(c) => updateStyle({ borderColor: c })}
                />
              </InspectorFieldRow>
            ) : (
              <>
                {!hasBorder ? (
                  <div className="flex items-center justify-between h-[26px]">
                    <span className="text-[11px] text-[var(--text-muted)]">Border</span>
                    <button
                      type="button"
                      onClick={addBorder}
                      className="h-[26px] w-[26px] flex items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-[var(--text-muted)]">Border</span>
                      <button
                        type="button"
                        onClick={removeBorder}
                        className="h-[26px] w-[26px] flex items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--destructive)] transition-colors cursor-pointer"
                      >
                        <Minus size={12} />
                      </button>
                    </div>
                    <InspectorColorField
                      color={style.borderColor || "#E5E5E0"}
                      documentColors={documentColors}
                      onCommit={() => history.flush()}
                      onChange={(c) => updateStyle({ borderColor: c })}
                    />
                    <InspectorFieldRow
                      label="Width"
                      hasOverride={hasOverride("borderWidth")}
                      onResetOverride={() => resetOverride("borderWidth")}
                    >
                      <InspectorNumberInput
                        value={isMultiSelect
                          ? (comparisons?.borderWidth?.sharedValue as number | "") ?? ""
                          : style.borderWidth ?? 1
                        }
                        mixed={isMultiSelect && comparisons?.borderWidth?.status === "mixed"}
                        placeholder="1"
                        min={0}
                        max={20}
                        onChange={(e) => updateStyle({ borderWidth: Number(e.target.value) || undefined })}
                        onBlur={() => history.flush()}
                      />
                    </InspectorFieldRow>
                  </div>
                )}
              </>
            )}

            {/* Opacity */}
            <InspectorFieldRow
              label="Opacity"
              hasOverride={hasOverride("opacity")}
              onResetOverride={() => resetOverride("opacity")}
            >
              <div className="relative flex-1">
                <InspectorNumberInput
                  value={isMultiSelect
                    ? comparisons?.opacity?.sharedValue != null
                      ? Math.round((comparisons.opacity.sharedValue as number) * 100)
                      : 100
                    : style.opacity != null ? Math.round((style.opacity ?? 1) * 100) : 100
                  }
                  mixed={isMultiSelect && comparisons?.opacity?.status === "mixed"}
                  placeholder="100"
                  min={0}
                  max={100}
                  className="pr-6"
                  onChange={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    if (val === "") {
                      updateStyle({ opacity: undefined });
                    } else {
                      const pct = Math.min(100, Math.max(0, Number(val)));
                      updateStyle({ opacity: pct >= 100 ? undefined : pct / 100 });
                    }
                  }}
                  onBlur={() => history.flush()}
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
              </div>
            </InspectorFieldRow>

            <InspectorFieldRow label="Blend">
              <InspectorSelect
                value={primaryNode.style.blendMode ?? "normal"}
                onChange={(e) => {
                  const val = e.target.value;
                  updateStyle({ blendMode: val === "normal" ? undefined : (val as DesignNodeStyle["blendMode"]) });
                  history.flush();
                }}
              >
                <optgroup label="Common">
                  <option value="normal">Normal</option>
                  <option value="multiply">Multiply</option>
                  <option value="screen">Screen</option>
                  <option value="overlay">Overlay</option>
                  <option value="darken">Darken</option>
                  <option value="lighten">Lighten</option>
                  <option value="soft-light">Soft Light</option>
                </optgroup>
                <optgroup label="More">
                  <option value="color-dodge">Color Dodge</option>
                  <option value="color-burn">Color Burn</option>
                  <option value="hard-light">Hard Light</option>
                  <option value="difference">Difference</option>
                  <option value="exclusion">Exclusion</option>
                  <option value="hue">Hue</option>
                  <option value="saturation">Saturation</option>
                  <option value="color">Color</option>
                  <option value="luminosity">Luminosity</option>
                </optgroup>
              </InspectorSelect>
            </InspectorFieldRow>

            <InspectorFieldRow
              label="Overflow"
              hasOverride={hasOverride("overflow")}
              onResetOverride={() => resetOverride("overflow")}
            >
              <InspectorSelect
                value={style.overflow ?? "visible"}
                onChange={(e) => {
                  const v = (e.target as HTMLSelectElement).value as "visible" | "hidden";
                  applyImmediate({ overflow: v }, v === "hidden" ? "Clip content" : "Overflow visible");
                }}
              >
                <option value="visible">Visible</option>
                <option value="hidden">Clip</option>
              </InspectorSelect>
            </InspectorFieldRow>

            {/* ── Clip mask (sub-block inside Styles) ───────────────── */}
            <div className="pt-3 mt-1 border-t border-[var(--inspector-border)]">
              <span className="text-[11px] font-medium tracking-normal text-[var(--text-muted)]">
                Clip mask
              </span>
            </div>

            {/* Type picker */}
            <InspectorSegmentedSmall
              value={primaryNode.style.clipPath?.type ?? "none"}
              options={[
                { value: "none", label: "None" },
                { value: "circle", label: "Circle" },
                { value: "ellipse", label: "Ellipse" },
                { value: "inset", label: "Inset" },
                { value: "polygon", label: "Poly" },
              ]}
              onChange={(val) => {
                if (val === "none") {
                  updateStyle({ clipPath: undefined });
                } else {
                  const existing = primaryNode.style.clipPath;
                  const base: ClipPathValue = {
                    type: val as ClipPathValue["type"],
                    // Preserve all sub-objects so switching back restores data
                    circle: existing?.circle ?? { radius: 50, cx: 50, cy: 50 },
                    ellipse: existing?.ellipse ?? { rx: 50, ry: 50, cx: 50, cy: 50 },
                    inset: existing?.inset ?? { top: 0, right: 0, bottom: 0, left: 0, borderRadius: 0 },
                    polygon: existing?.polygon ?? POLYGON_PRESETS.triangle,
                  };
                  updateStyle({ clipPath: base });
                }
                history.flush();
              }}
            />

            {/* Circle controls */}
            {primaryNode.style.clipPath?.type === "circle" && (() => {
              const c = primaryNode.style.clipPath.circle ?? { radius: 50, cx: 50, cy: 50 };
              const updateClipCircle = (patch: Partial<typeof c>) => {
                const existing = primaryNode.style.clipPath!;
                updateStyle({ clipPath: { ...existing, circle: { ...c, ...patch } } });
              };
              return (
                <div className="space-y-1.5 mt-1">
                  <InspectorFieldRow label="Radius">
                    <div className="relative">
                      <input
                        type="number" min={0} max={100} step={1}
                        value={c.radius}
                        onChange={(e) => updateClipCircle({ radius: Number(e.target.value) || 0 })}
                        onBlur={() => history.flush()}
                        className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                    </div>
                  </InspectorFieldRow>
                  <div className="flex gap-2">
                    <InspectorFieldRow label="CX" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={c.cx}
                          onChange={(e) => updateClipCircle({ cx: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                    <InspectorFieldRow label="CY" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={c.cy}
                          onChange={(e) => updateClipCircle({ cy: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                  </div>
                </div>
              );
            })()}

            {/* Ellipse controls */}
            {primaryNode.style.clipPath?.type === "ellipse" && (() => {
              const el = primaryNode.style.clipPath.ellipse ?? { rx: 50, ry: 50, cx: 50, cy: 50 };
              const updateClipEllipse = (patch: Partial<typeof el>) => {
                const existing = primaryNode.style.clipPath!;
                updateStyle({ clipPath: { ...existing, ellipse: { ...el, ...patch } } });
              };
              return (
                <div className="space-y-1.5 mt-1">
                  <div className="flex gap-2">
                    <InspectorFieldRow label="RX" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={el.rx}
                          onChange={(e) => updateClipEllipse({ rx: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                    <InspectorFieldRow label="RY" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={el.ry}
                          onChange={(e) => updateClipEllipse({ ry: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                  </div>
                  <div className="flex gap-2">
                    <InspectorFieldRow label="CX" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={el.cx}
                          onChange={(e) => updateClipEllipse({ cx: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                    <InspectorFieldRow label="CY" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={el.cy}
                          onChange={(e) => updateClipEllipse({ cy: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                  </div>
                </div>
              );
            })()}

            {/* Inset controls */}
            {primaryNode.style.clipPath?.type === "inset" && (() => {
              const ins = primaryNode.style.clipPath.inset ?? { top: 0, right: 0, bottom: 0, left: 0, borderRadius: 0 };
              const updateClipInset = (patch: Partial<typeof ins>) => {
                const existing = primaryNode.style.clipPath!;
                if (insetLinked && ("top" in patch || "right" in patch || "bottom" in patch || "left" in patch)) {
                  const uniformVal = patch.top ?? patch.right ?? patch.bottom ?? patch.left ?? 0;
                  updateStyle({ clipPath: { ...existing, inset: { ...ins, top: uniformVal, right: uniformVal, bottom: uniformVal, left: uniformVal, borderRadius: ins.borderRadius } } });
                } else {
                  updateStyle({ clipPath: { ...existing, inset: { ...ins, ...patch } } });
                }
              };
              return (
                <div className="space-y-1.5 mt-1">
                  <div className="flex items-center gap-1">
                    <div className="flex gap-2 flex-1">
                      <InspectorFieldRow label="T" className="flex-1">
                        <div className="relative">
                          <input
                            type="number" min={0} max={100} step={1}
                            value={ins.top}
                            onChange={(e) => updateClipInset({ top: Number(e.target.value) || 0 })}
                            onBlur={() => history.flush()}
                            className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                        </div>
                      </InspectorFieldRow>
                      <InspectorFieldRow label="R" className="flex-1">
                        <div className="relative">
                          <input
                            type="number" min={0} max={100} step={1}
                            value={ins.right}
                            onChange={(e) => updateClipInset({ right: Number(e.target.value) || 0 })}
                            onBlur={() => history.flush()}
                            className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                        </div>
                      </InspectorFieldRow>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInsetLinked(!insetLinked)}
                      className={cn(
                        "h-[26px] w-[26px] shrink-0 flex items-center justify-center rounded-[4px] border transition-colors cursor-pointer",
                        insetLinked
                          ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                          : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      )}
                      title={insetLinked ? "Unlock sides" : "Lock sides"}
                    >
                      {insetLinked ? <Link2 size={13} strokeWidth={1.5} /> : <Unlink2 size={13} strokeWidth={1.5} />}
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <InspectorFieldRow label="B" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={ins.bottom}
                          onChange={(e) => updateClipInset({ bottom: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                    <InspectorFieldRow label="L" className="flex-1">
                      <div className="relative">
                        <input
                          type="number" min={0} max={100} step={1}
                          value={ins.left}
                          onChange={(e) => updateClipInset({ left: Number(e.target.value) || 0 })}
                          onBlur={() => history.flush()}
                          className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                        />
                        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">%</span>
                      </div>
                    </InspectorFieldRow>
                  </div>
                  <InspectorFieldRow label="Radius">
                    <div className="relative">
                      <input
                        type="number" min={0} step={1}
                        value={ins.borderRadius ?? 0}
                        onChange={(e) => updateClipInset({ borderRadius: Number(e.target.value) || 0 })}
                        onBlur={() => history.flush()}
                        className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-7 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums text-[var(--text-muted)]">px</span>
                    </div>
                  </InspectorFieldRow>
                </div>
              );
            })()}

            {/* Polygon controls */}
            {primaryNode.style.clipPath?.type === "polygon" && (() => {
              const points = primaryNode.style.clipPath.polygon ?? POLYGON_PRESETS.triangle;
              const updateClipPolygon = (nextPoints: Array<{ x: number; y: number }>) => {
                const existing = primaryNode.style.clipPath!;
                updateStyle({ clipPath: { ...existing, polygon: nextPoints } });
              };
              return (
                <div className="space-y-1.5 mt-1">
                  {/* Presets dropdown */}
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-[var(--text-muted)] w-14">Preset</span>
                    <div className="flex-1 min-w-0">
                      <InspectorSelect
                        value=""
                        onChange={(e) => {
                          const preset = POLYGON_PRESETS[e.target.value];
                          if (preset) {
                            updateClipPolygon([...preset.map((p) => ({ ...p }))]);
                            history.flush();
                          }
                        }}
                      >
                        <option value="" disabled>Choose preset...</option>
                        <option value="triangle">Triangle</option>
                        <option value="diamond">Diamond</option>
                        <option value="pentagon">Pentagon</option>
                        <option value="hexagon">Hexagon</option>
                        <option value="star">Star</option>
                        <option value="arrow">Arrow</option>
                        <option value="chevron">Chevron</option>
                      </InspectorSelect>
                    </div>
                  </div>

                  {/* Point list */}
                  <div className="space-y-1">
                    {points.map((pt, idx) => (
                      <div key={idx} className="flex items-center gap-1">
                        <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)] w-4 text-right">{idx + 1}</span>
                        <div className="flex gap-1 flex-1">
                          <div className="relative flex-1">
                            <input
                              type="number" min={0} max={100} step={1}
                              value={pt.x}
                              onChange={(e) => {
                                const next = points.map((p, i) => i === idx ? { ...p, x: Number(e.target.value) || 0 } : p);
                                updateClipPolygon(next);
                              }}
                              onBlur={() => history.flush()}
                              className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[var(--text-muted)]">X</span>
                          </div>
                          <div className="relative flex-1">
                            <input
                              type="number" min={0} max={100} step={1}
                              value={pt.y}
                              onChange={(e) => {
                                const next = points.map((p, i) => i === idx ? { ...p, y: Number(e.target.value) || 0 } : p);
                                updateClipPolygon(next);
                              }}
                              onBlur={() => history.flush()}
                              className="h-[26px] w-full border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)] px-[7px] py-0 pr-6 font-mono tabular-nums text-[11px] text-[var(--inspector-control-text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[var(--text-muted)]">Y</span>
                          </div>
                        </div>
                        {points.length > 3 && (
                          <button
                            type="button"
                            onClick={() => {
                              updateClipPolygon(points.filter((_, i) => i !== idx));
                              history.flush();
                            }}
                            className="p-0.5 text-[var(--text-muted)] hover:text-[var(--destructive)] transition-colors cursor-pointer"
                            title="Remove point"
                          >
                            <X size={12} strokeWidth={1.5} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Add point button */}
                  <button
                    type="button"
                    onClick={() => {
                      updateClipPolygon([...points, { x: 50, y: 50 }]);
                      history.flush();
                    }}
                    className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent-text)] transition-colors cursor-pointer"
                  >
                    <Plus size={12} strokeWidth={1.5} />
                    <span>Add point</span>
                  </button>
                </div>
              );
            })()}

            <div className="pt-3 mt-1 border-t border-[var(--inspector-border)]">
              <span className="text-[11px] font-medium tracking-normal text-[var(--text-muted)]">
                Selection colors
              </span>
            </div>
            <div className="flex flex-col gap-1.5 pb-1">
              {selectionColorsList.map(({ hex, key }) => (
                <div key={`${key}-${hex}`} className="flex items-center gap-2 min-h-[26px]">
                  <span
                    className="h-5 w-5 shrink-0 rounded-[2px] border border-[var(--inspector-control-border)]"
                    style={{ backgroundColor: hex }}
                  />
                  <span className="font-mono tabular-nums text-[11px] text-[var(--text-primary)] flex-1 truncate uppercase">
                    {hex}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-[var(--text-muted)]">100%</span>
                </div>
              ))}
              {selectionColorsList.length === 0 && (
                <span className="text-[11px] text-[var(--text-muted)]">No solid colors in selection</span>
              )}
            </div>
          </div>
        </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}

      {/* ── IR v7 PRIMITIVES: ICON / INPUT / SVG ─────────────────────────── */}
      {!isMultiSelect && primaryNode.type === "icon" && (
        <InspectorSectionCluster ariaLabel="Icon">
          <InspectorDrawerSection title="Icon">
            <div className="px-4 space-y-2 pb-3">
              <InspectorFieldRow label="Name">
                <DraftCommitTextInput
                  key={primaryNode.id}
                  list="studio-os-lucide-icons"
                  value={primaryNode.content?.iconName ?? primaryNode.content?.icon ?? "circle"}
                  normalize={(raw) =>
                    resolveIconName(raw) ??
                    (primaryNode.content?.iconName ?? primaryNode.content?.icon ?? "circle")
                  }
                  commitsImmediately={(raw, inputType) => isDatalistPick(inputType) && ICON_NAME_SET.has(raw)}
                  onCommit={(iconName) => updateContent({ iconName }, "Changed icon")}
                />
                <datalist id="studio-os-lucide-icons">
                  {listIconNames().map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </InspectorFieldRow>
              <InspectorFieldRow label="Stroke">
                <InspectorNumberInput
                  className="w-16"
                  step={0.25}
                  min={0.75}
                  max={4}
                  value={primaryNode.content?.strokeWidth ?? 1.75}
                  onChange={(e) => {
                    const sw = Math.min(4, Math.max(0.75, Number(e.target.value) || 1.75));
                    updateContent({ strokeWidth: sw }, "Changed icon stroke", true);
                  }}
                  onBlur={() => history.flush()}
                />
              </InspectorFieldRow>
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}

      {!isMultiSelect && primaryNode.type === "input" && (
        <InspectorSectionCluster ariaLabel="Input">
          <InspectorDrawerSection title="Input">
            <div className="px-4 space-y-2 pb-3">
              <InspectorFieldRow label="Type">
                <InspectorSelect
                  value={primaryNode.content?.inputType ?? "text"}
                  onChange={(e) =>
                    updateContent({ inputType: e.target.value as DesignInputType }, "Changed input type")
                  }
                >
                  <option value="text">Text</option>
                  <option value="search">Search</option>
                  <option value="email">Email</option>
                  <option value="password">Password</option>
                  <option value="select">Select</option>
                  <option value="toggle">Toggle</option>
                </InspectorSelect>
              </InspectorFieldRow>
              <InspectorFieldRow label="State">
                <InspectorSelect
                  value={primaryNode.content?.inputState ?? "default"}
                  onChange={(e) =>
                    updateContent({ inputState: e.target.value as DesignInputState }, "Changed input state")
                  }
                >
                  <option value="default">Default</option>
                  <option value="focus">Focus</option>
                  <option value="error">Error</option>
                  <option value="disabled">Disabled</option>
                </InspectorSelect>
              </InspectorFieldRow>
              {(primaryNode.content?.inputType ?? "text") === "toggle" ? (
                <InspectorFieldRow label="Checked">
                  <input
                    type="checkbox"
                    checked={Boolean(primaryNode.content?.checked)}
                    onChange={(e) => updateContent({ checked: e.target.checked }, "Toggled input")}
                    className="accent-[var(--accent)] w-3.5 h-3.5 cursor-pointer"
                  />
                </InspectorFieldRow>
              ) : (
                <>
                  <InspectorFieldRow label="Placeholder">
                    <InspectorTextInput
                      value={primaryNode.content?.placeholder ?? ""}
                      onChange={(e) =>
                        updateContent({ placeholder: e.target.value }, "Edited input placeholder", true)
                      }
                      onBlur={() => history.flush()}
                    />
                  </InspectorFieldRow>
                  <InspectorFieldRow label="Value">
                    <InspectorTextInput
                      value={primaryNode.content?.value ?? ""}
                      onChange={(e) =>
                        updateContent({ value: e.target.value }, "Edited input value", true)
                      }
                      onBlur={() => history.flush()}
                    />
                  </InspectorFieldRow>
                </>
              )}
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}

      {!isMultiSelect && primaryNode.type === "svg" && (
        <InspectorSectionCluster ariaLabel="Vector">
          <InspectorDrawerSection title="Vector">
            <div className="px-4 space-y-2 pb-3">
              <InspectorFieldRow label="ViewBox">
                <DraftCommitTextInput
                  key={primaryNode.id}
                  value={primaryNode.content?.svgViewBox ?? "0 0 24 24"}
                  normalize={(raw) => sanitizeSvgViewBox(raw, primaryNode.content?.svgViewBox ?? "0 0 24 24")}
                  onCommit={(svgViewBox) => updateContent({ svgViewBox }, "Changed viewBox")}
                />
              </InspectorFieldRow>
              <InspectorFieldRow label="Shapes">
                <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  {primaryNode.content?.svgElements?.length ?? 0} primitives
                </span>
              </InspectorFieldRow>
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}

      {/* ── TRANSFORM (end of inspector — visual rotate / scale / origin) ─ */}
      {sections.showSize && (
        <InspectorSectionCluster ariaLabel="Transform">
          <InspectorDrawerSection title="Transform">
            <div className="px-4 space-y-1.5 pb-3">
              <p className="-mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                Rotate and scale how the layer looks on the canvas; origin is the pivot. Does not change layout size.
              </p>
              {/* Rotate */}
              <InspectorFieldRow label="Rotate">
                <div className="flex items-center gap-1">
                  <InspectorNumberInput
                    className="w-16"
                    value={style.transform?.rotate ?? 0}
                    onChange={(e) => updateTransform({ rotate: Number(e.target.value) || 0 })}
                    onBlur={() => history.flush()}
                  />
                  <span className="text-[11px] font-mono text-[var(--text-muted)]">deg</span>
                </div>
              </InspectorFieldRow>

              {/* Scale X / Y */}
              <InspectorFieldRow label="Scale">
                <div className="flex items-center gap-1">
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">X</span>
                    <InspectorNumberInput
                      className="w-14"
                      step={0.01}
                      value={style.transform?.scale?.x ?? 1}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 1;
                        if (scaleLocked) {
                          updateTransform({ scale: { x: val, y: val } });
                        } else {
                          updateTransform({ scale: { x: val, y: style.transform?.scale?.y ?? 1 } });
                        }
                      }}
                      onBlur={() => history.flush()}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setScaleLocked(!scaleLocked)}
                    className={cn(
                      "h-[26px] w-[26px] shrink-0 flex items-center justify-center rounded-[4px] border transition-colors cursor-pointer",
                      scaleLocked
                        ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                        : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    )}
                    title={scaleLocked ? "Unlock scale" : "Lock scale"}
                  >
                    {scaleLocked ? <Link2 size={13} strokeWidth={1.5} /> : <Unlink2 size={13} strokeWidth={1.5} />}
                  </button>
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">Y</span>
                    <InspectorNumberInput
                      className="w-14"
                      step={0.01}
                      value={style.transform?.scale?.y ?? 1}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 1;
                        if (scaleLocked) {
                          updateTransform({ scale: { x: val, y: val } });
                        } else {
                          updateTransform({ scale: { x: style.transform?.scale?.x ?? 1, y: val } });
                        }
                      }}
                      onBlur={() => history.flush()}
                    />
                  </div>
                </div>
              </InspectorFieldRow>

              {/* Transform Origin — 3x3 grid */}
              <InspectorFieldRow label="Origin">
                <div className="inline-grid grid-cols-3 gap-[6px] p-1.5 border border-[var(--inspector-control-border)] rounded-[4px] bg-[var(--inspector-control-bg)]">
                  {[
                    [0, 0], [50, 0], [100, 0],
                    [0, 50], [50, 50], [100, 50],
                    [0, 100], [50, 100], [100, 100],
                  ].map(([ox, oy]) => {
                    const currentX = style.transformOrigin?.x ?? 50;
                    const currentY = style.transformOrigin?.y ?? 50;
                    const isActive = currentX === ox && currentY === oy;
                    return (
                      <button
                        key={`${ox}-${oy}`}
                        type="button"
                        onClick={() => updateTransformOrigin(ox, oy)}
                        className={cn(
                          "w-[8px] h-[8px] rounded-full transition-colors cursor-pointer",
                          isActive
                            ? "bg-[var(--accent)]"
                            : "bg-[var(--text-muted)]/40 hover:bg-[var(--text-primary)]"
                        )}
                        title={`Origin ${ox}% ${oy}%`}
                      />
                    );
                  })}
                </div>
              </InspectorFieldRow>
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}
      </div>
    </div>
  );
}
