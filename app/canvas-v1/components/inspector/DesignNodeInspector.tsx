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
import { isUnsetStyleValue, overridePatch } from "@/lib/canvas/breakpoint-override";
import * as React from "react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  InspectorFieldRow,
  InspectorNumberInput,
  InspectorSelect,
  InspectorTextInput,
} from "./InspectorField";
import { InspectorLayerRow, OverrideResetDot } from "./InspectorLayerRow";
import type { ColorPickerTokenOption } from "../ColorPickerPopover";
import { TokenBindPopover, type NumericTokenOption } from "./TokenBindPopover";
import { formatPaint, isEmptyPaint, parsePaint, withAlpha } from "./layer-paint";
import { LayoutSection } from "./LayoutSection";
import { ConstraintsControl } from "./ConstraintsControl";
import {
  DEFAULT_NODE_CONSTRAINTS,
  isDefaultConstraints,
  type NodeConstraints,
} from "@/lib/canvas/constraints";
import { changedOnly } from "@/lib/canvas/alignment-grid";
import {
  FORBIDDEN_FIELD_TITLE,
  InspectorGlyphNumberField,
  InspectorGlyphSelect,
  InspectorGlyphTextField,
  InspectorIconButton,
  InspectorIconSegmented,
  InspectorSubLabel,
  type InspectorUnitOption,
} from "./InspectorGlyphField";
import {
  IconBlend,
  IconChevronDown,
  IconClip,
  IconDividerLine,
  IconEye,
  IconEyeOff,
  IconImageHorizon,
  IconLetterSpacing,
  IconMinus,
  IconLineHeight,
  IconOpacity,
  IconPlus,
  IconRadius,
  IconRadiusCorners,
  IconRatioLock,
  IconRatioUnlink,
  IconRotation,
  IconTextAlignCenter,
  IconTextAlignJustify,
  IconTextAlignLeft,
  IconTextAlignRight,
} from "../EditorIcons";
import { InspectorSectionCluster } from "./InspectorSectionCluster";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import { collectStatusNodeIds, isStatusNode } from "@/lib/canvas/design-node-taste-validator";
import { TasteHintLine } from "./InspectorTaste";
import {
  fieldTaste,
  inspectorTaste,
  NO_TASTE,
  tasteHintFor,
  type TasteField,
} from "@/lib/taste/inspector-taste";
import type { TasteProfile } from "@/types/taste-profile";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import {
  createDefaultVariableStore,
  findVariableById,
  resolveVariableValue,
  type BindableStyleKey,
  type TokenBindings,
} from "@/lib/canvas/design-variables";
import { InspectorDrawerSection } from "./InspectorDrawerSection";
import { GradientEditor } from "./GradientEditor";
import { ShaderEditor } from "./ShaderEditor";
import { createDefaultGradientFromColor, formatGradientSummary, gradientToCss } from "@/lib/canvas/gradient-utils";
import {
  createDefaultShaderFromColor,
  formatShaderSummary,
  shaderToFallbackCss,
  type ShaderFillValue,
} from "@/lib/canvas/shader-utils";
import { MotionSection } from "./MotionSection";
import { InspectorSegmented } from "./InspectorSegmented";
import { getFontsByCategory } from "@/lib/canvas/font-library";
import type { ArtboardItem, FrameItem } from "@/lib/canvas/unified-canvas-state";
import type { DesignNode, DesignNodeContent, DesignNodeStyle, Breakpoint, EffectEntry, EffectType, ShadowEffect, TransformValue, ClipPathValue } from "@/lib/canvas/design-node";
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
import { isEditableVectorFrame } from "@/lib/canvas/pen-path";
import { VectorInspectorSection } from "./VectorInspectorSection";
import type { DesignInputState, DesignInputType } from "@/lib/canvas/design-node";
import { useCanvasImageUploader } from "@/lib/canvas/use-canvas-asset-upload";
import { blobToDataUrl, sha256Hex, uploadCanvasImage } from "@/lib/canvas/reference-upload";
import {
  compareProperty,
  compareSizeProperties,
  compareSpacingProperties,
  compareTypographyProperties,
  compareVisualProperties,
  resolveEffectiveStyle,
} from "@/app/canvas-v1/lib/property-comparison";
import {
  buildSparseStateDelta,
  computeSparseStateOverrideDelta,
  getActiveInteractionStates,
  INTERACTION_STATE_LABELS,
  INTERACTION_STATE_STYLE_KEYS,
  INTERACTION_STATES,
  isNonEmptyStateOverride,
  resolveNodeStyleForState,
  type EditorInteractionState,
  type InteractionState,
  type InteractionStyleOverride,
} from "@/lib/canvas/interaction-states";
import { StateSwitcherBar, type FocusRingPatch } from "./StateSwitcherBar";

/** Unique solid hex colors from selected nodes (Framer-style selection colors). */
function collectSelectionColors(
  nodes: DesignNode[],
  breakpoint: Breakpoint = "desktop"
): { hex: string; key: string }[] {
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
    const s = resolveEffectiveStyle(n, breakpoint);
    if (s.background && !s.gradient && !s.shader) pushHex(s.background, "fill");
    if (s.foreground && !(s.textGradient && s.textGradient.stops.length >= 2)) {
      pushHex(s.foreground, "text");
    }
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
  const holdRef = React.useRef(false);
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
        timerRef.current = null;
        if (holdRef.current) return;
        burstActiveRef.current = false;
      }, delay);
    },
    [delay]
  );

  const flush = React.useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    burstActiveRef.current = false;
    holdRef.current = false;
  }, []);

  /** Keeps the current burst open past the delay until flush (an edit whose Escape must revert it). */
  const hold = React.useCallback(() => {
    holdRef.current = true;
  }, []);

  React.useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      burstActiveRef.current = false;
    };
  }, []);

  return { begin, flush, hold };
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

export function resolveInheritedTypography(
  node: DesignNode,
  tree: DesignNode,
  breakpoint: Breakpoint = "desktop"
): ResolvedTypography {
  const own = resolveEffectiveStyle(node, breakpoint);
  const result: ResolvedTypography = {
    fontFamily: own.fontFamily || "",
    fontWeight: own.fontWeight ?? 0,
    fontSize: own.fontSize ?? 0,
    isInherited: {
      fontFamily: !own.fontFamily,
      fontWeight: own.fontWeight == null,
      fontSize: !own.fontSize,
    },
  };

  let current = node;
  while (result.fontFamily === "" || result.fontWeight === 0 || result.fontSize === 0) {
    const parent = findDesignNodeParent(tree, current.id);
    if (!parent) break;
    const parentStyle = resolveEffectiveStyle(parent, breakpoint);

    if (result.fontFamily === "" && parentStyle.fontFamily) {
      result.fontFamily = parentStyle.fontFamily;
    }
    if (result.fontWeight === 0 && parentStyle.fontWeight != null) {
      result.fontWeight = parentStyle.fontWeight;
    }
    if (result.fontSize === 0 && parentStyle.fontSize != null) {
      result.fontSize = parentStyle.fontSize;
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

// ── Inspector row constants ─────────────────────────────────────────────────

const SECTION_BODY = "flex flex-col gap-2 px-4 pb-3";

// ── Paint layers and effects ────────────────────────────────────────────────

/** The style slots shown as fill rows; each holds one CSS colour string. */
type PaintKey = "background" | "foreground" | "borderColor";
const DEFAULT_FILL = "#FFFFFF";
const DEFAULT_TEXT_FILL = "#1A1A1A";
const DEFAULT_BORDER = "#E5E5E0";
/** What the renderer draws for a divider without a borderColor. */
const DEFAULT_DIVIDER_LINE = "rgba(0,0,0,0.1)";

const FILL_KINDS: Array<InspectorUnitOption<"solid" | "gradient">> = [
  { value: "solid", label: "Solid colour", display: "" },
  { value: "gradient", label: "Gradient", display: "" },
];

const SURFACE_FILL_KINDS: Array<InspectorUnitOption<"solid" | "gradient" | "shader">> = [
  ...FILL_KINDS,
  { value: "shader", label: "Shader", display: "" },
];

const SHADOW_TYPES = ["dropShadow", "innerShadow"] as const;
const BLUR_TYPES = ["layerBlur", "backgroundBlur"] as const;
const EFFECT_NAMES: Record<EffectType, string> = {
  dropShadow: "drop shadow",
  innerShadow: "inner shadow",
  layerBlur: "layer blur",
  backgroundBlur: "background blur",
};
const SHADOW_FIELDS = [
  { key: "x", leading: "X", label: "X" },
  { key: "y", leading: "Y", label: "Y" },
  { key: "blur", leading: "B", label: "blur" },
  { key: "spread", leading: "S", label: "spread" },
] as const;

/**
 * The keys a Remove clears. How each is stored in an override comes from overridePatch; a
 * `blockable` key (a gradient, a clip mask) has no storable "none", so where it comes from the
 * base it cannot be cleared in an override.
 */
type SlotClear = { key: keyof DesignNodeStyle; blockable?: true };
const FILL_CLEARS: SlotClear[] = [{ key: "background" }, { key: "gradient", blockable: true }];
const GRADIENT_CLEARS: SlotClear[] = [{ key: "gradient", blockable: true }];
const BORDER_CLEARS: SlotClear[] = [{ key: "borderColor" }, { key: "borderWidth" }];
const TEXT_FILL_CLEARS: SlotClear[] = [{ key: "foreground" }];
const CLIP_CLEARS: SlotClear[] = [{ key: "clipPath", blockable: true }];

function isShadowEffect(effect: EffectEntry): effect is ShadowEffect {
  return effect.type === "dropShadow" || effect.type === "innerShadow";
}

const SIZING_OPTIONS: Array<InspectorUnitOption<SizingMode>> = [
  { value: "fixed", label: "Fixed", display: "" },
  { value: "hug", label: "Hug" },
  { value: "fill", label: "Fill" },
];

const FONT_WEIGHTS: Array<{ value: number; label: string }> = [
  { value: 100, label: "Thin" },
  { value: 200, label: "Extra Light" },
  { value: 300, label: "Light" },
  { value: 400, label: "Regular" },
  { value: 500, label: "Medium" },
  { value: 600, label: "Semibold" },
  { value: 700, label: "Bold" },
  { value: 800, label: "Extra Bold" },
  { value: 900, label: "Black" },
];

/** Placeholder value for a weight select over a mixed selection; never written. */
const WEIGHT_MIXED = "__mixed";

const RADIUS_CORNERS = [
  { key: "TL", label: "Top left radius" },
  { key: "TR", label: "Top right radius" },
  { key: "BR", label: "Bottom right radius" },
  { key: "BL", label: "Bottom left radius" },
] as const;

/** The rendered element of a node inside one canvas item (desktop and mobile share node ids). */
function findRenderedNode(itemId: string, nodeId: string): Element | null {
  return document.querySelector(`[data-canvas-item-id="${itemId}"] [data-node-id="${nodeId}"]`);
}

/** Transform with default parts dropped and keys in a fixed order, for equality checks. */
function normalizeTransform(t: TransformValue | undefined): TransformValue {
  const out: TransformValue = {};
  if (t?.rotate) out.rotate = t.rotate;
  if (t?.scale && !(t.scale.x === 1 && t.scale.y === 1)) out.scale = { x: t.scale.x, y: t.scale.y };
  return out;
}

/** Size limits accept a number (px) or a CSS string; empty clears. */
function parseSizeLimit(raw: string): number | string | undefined {
  if (raw === "") return undefined;
  const num = Number(raw);
  return isNaN(num) ? raw : num;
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
        <span className="text-[12px] font-medium text-[var(--text-primary)]">{context.master?.name}</span>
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
          className="h-7 text-[12px] text-[var(--text-secondary)] bg-[var(--inspector-control-bg)] border border-[var(--inspector-control-border)] rounded-[4px] px-2 hover:border-[var(--accent)] hover:text-[var(--accent-text)] transition-colors cursor-pointer"
        >
          Edit Master
        </button>
        {overriddenMasterNodeCount > 0 && (
          <button
            type="button"
            onClick={onResetAllOverrides}
            className="h-7 text-[12px] text-[var(--text-secondary)] bg-[var(--inspector-control-bg)] border border-[var(--inspector-control-border)] rounded-[4px] px-2 hover:border-[var(--accent)] hover:text-[var(--accent-text)] transition-colors cursor-pointer"
          >
            Reset all to master
          </button>
        )}
        <button
          type="button"
          onClick={() => confirming ? onDetach() : setConfirming(true)}
          className={cn(
            "h-7 text-[12px] bg-[var(--inspector-control-bg)] border rounded-[4px] px-2 transition-colors cursor-pointer",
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
      <span className="text-[12px] font-medium text-[var(--text-primary)]">{nodeName}</span>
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

export function classifyMultiSelect(nodes: DesignNode[]) {
  // For single-select, use the existing classification
  if (nodes.length === 1) {
    return classifyDesignNode(nodes[0]);
  }

  // For multi-select, compute shared section visibility
  const allTypes = new Set(nodes.map((n) => n.type));
  
  // Show typography only if ALL nodes support it (text, button, or input)
  const showTypography = nodes.every(
    (n) => n.type === "text" || n.type === "button" || n.type === "input"
  );
  
  // Show layout if ANY node is a frame or group
  const showLayout = nodes.some((n) => n.type === "frame" || n.isGroup);
  
  // Show spacing if ANY node is a frame, text, or input
  const showSpacing = nodes.some(
    (n) => n.type === "frame" || n.type === "text" || n.type === "input"
  );
  
  // Show size for any multi-select (all nodes have size properties)
  const showSize = true;
  
  // Show fill if ANY node supports fill (not divider)
  const showFill = nodes.some((n) => n.type !== "divider");
  
  // Show appearance for all
  const showAppearance = true;

  return { showSize, showLayout, showSpacing, showTypography, showFill, showAppearance };
}

// ── Token binding helpers ───────────────────────────────────────────────────

const BINDABLE_STYLE_KEY_SET: ReadonlySet<string> = new Set<BindableStyleKey>([
  "background",
  "foreground",
  "borderColor",
  "borderRadius",
  "gap",
  "padding",
]);

function removeTokenBindingsKeys(
  existing: TokenBindings | undefined,
  keysToRemove: BindableStyleKey[],
): { changed: boolean; next: TokenBindings | undefined } {
  if (!existing) return { changed: false, next: undefined };
  let changed = false;
  const next: TokenBindings = { ...existing };
  for (const key of keysToRemove) {
    if (key in next && next[key] !== undefined) {
      delete next[key];
      changed = true;
    }
  }
  if (!changed) return { changed: false, next: existing };
  return {
    changed: true,
    next: Object.keys(next).length > 0 ? next : undefined,
  };
}

function withAutoDetachedBindings(
  patch: Partial<DesignNodeStyle>,
  currentStyle: DesignNodeStyle,
  isOverrideMode = false,
): Partial<DesignNodeStyle> {
  if ("tokenBindings" in patch || !currentStyle.tokenBindings) return patch;

  const keysToClear: BindableStyleKey[] = [];
  for (const rawKey of Object.keys(patch)) {
    if (BINDABLE_STYLE_KEY_SET.has(rawKey)) {
      const k = rawKey as BindableStyleKey;
      if (currentStyle.tokenBindings[k]) {
        keysToClear.push(k);
      }
    }
  }
  if (
    (("gradient" in patch && patch.gradient) || ("shader" in patch && patch.shader)) &&
    currentStyle.tokenBindings.background &&
    !keysToClear.includes("background")
  ) {
    keysToClear.push("background");
  }
  if (keysToClear.length === 0) return patch;

  if (isOverrideMode) {
    const tombstones: TokenBindings = {};
    for (const key of keysToClear) tombstones[key] = "";
    return { ...patch, tokenBindings: tombstones };
  }

  const { next } = removeTokenBindingsKeys(currentStyle.tokenBindings, keysToClear);
  return { ...patch, tokenBindings: next };
}

function patchTouchesBoundKey(
  patch: Partial<DesignNodeStyle>,
  currentStyle: DesignNodeStyle,
): boolean {
  if ("tokenBindings" in patch || !currentStyle.tokenBindings) return false;
  for (const rawKey of Object.keys(patch)) {
    if (BINDABLE_STYLE_KEY_SET.has(rawKey) && currentStyle.tokenBindings[rawKey as BindableStyleKey]) {
      return true;
    }
  }
  if (
    (("gradient" in patch && patch.gradient) || ("shader" in patch && patch.shader)) &&
    currentStyle.tokenBindings.background
  ) {
    return true;
  }
  return false;
}

/**
 * Resolves a node's preview style for an active interaction state, masking inherited
 * base tokenBindings whenever the state defines a literal visual override without
 * binding a token of its own.
 */
function resolvePreviewStyleForState(
  baseStyle: DesignNodeStyle,
  state: EditorInteractionState,
): DesignNodeStyle {
  const resolved = resolveNodeStyleForState(baseStyle, state);
  if (state === "default") return resolved;
  const stateOv = baseStyle.states?.[state];
  if (!stateOv || !resolved.tokenBindings) return resolved;

  const keysToStrip: BindableStyleKey[] = [];
  if (
    (stateOv.background !== undefined || (stateOv.gradient && stateOv.gradient.stops.length >= 2)) &&
    !stateOv.tokenBindings?.background &&
    resolved.tokenBindings.background
  ) {
    keysToStrip.push("background");
  }
  if (
    (stateOv.foreground !== undefined || (stateOv.textGradient && stateOv.textGradient.stops.length >= 2)) &&
    !stateOv.tokenBindings?.foreground &&
    resolved.tokenBindings.foreground
  ) {
    keysToStrip.push("foreground");
  }
  if (stateOv.borderColor !== undefined && !stateOv.tokenBindings?.borderColor && resolved.tokenBindings.borderColor) {
    keysToStrip.push("borderColor");
  }
  if (stateOv.borderRadius !== undefined && !stateOv.tokenBindings?.borderRadius && resolved.tokenBindings.borderRadius) {
    keysToStrip.push("borderRadius");
  }
  if (keysToStrip.length === 0) return resolved;

  const nextBindings: TokenBindings = { ...resolved.tokenBindings };
  for (const k of keysToStrip) delete nextBindings[k];
  const next: DesignNodeStyle = { ...resolved };
  if (Object.keys(nextBindings).length > 0) next.tokenBindings = nextBindings;
  else delete next.tokenBindings;
  return next;
}

function splitPatchForInteractionState(patch: Partial<DesignNodeStyle>): {
  stateVisualPatch: Partial<DesignNodeStyle>;
  basePassThroughPatch: Partial<DesignNodeStyle>;
} {
  const stateVisualPatch: Record<string, unknown> = {};
  const basePassThroughPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (INTERACTION_STATE_STYLE_KEYS.has(key)) {
      stateVisualPatch[key] = value;
    } else {
      basePassThroughPatch[key] = value;
    }
  }
  return {
    stateVisualPatch: stateVisualPatch as Partial<DesignNodeStyle>,
    basePassThroughPatch: basePassThroughPatch as Partial<DesignNodeStyle>,
  };
}

// ── DesignNodeInspector ─────────────────────────────────────────────────────

type DesignNodeInspectorProps = {
  artboard: ArtboardItem;
  nodes: DesignNode[];  // Changed from node: DesignNode to support multi-select
  documentColors: string[];
  /** The project's taste profile: marks, tokens, off-taste hints and the spacing scale. */
  tasteProfile?: TasteProfile | null;
  /** Optional project design tokens used to seed default live variables. */
  designTokens?: DesignSystemTokens | null;
  isCanvasRootItem?: boolean;
  canvasPosition?: { x: number; y: number };
  onMoveCanvasItem?: (x: number, y: number) => void;
  onEditVector?: (itemId: string) => void;
};

export function DesignNodeInspector({
  artboard,
  nodes,
  documentColors,
  tasteProfile,
  designTokens,
  isCanvasRootItem = false,
  canvasPosition,
  onMoveCanvasItem,
  onEditVector,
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

  // ── Breakpoint override helpers ──
  const breakpoint: Breakpoint = artboardBreakpoint(artboard, canvasState.activeBreakpoint);
  const isNonDesktop = breakpoint !== "desktop";
  const overrides = primaryNode.responsiveOverrides?.[breakpoint];

  // ── Interaction state editing (Default | Hover | Pressed | Focus) ──
  const activeInteractionState: EditorInteractionState = canvasState.activeInteractionState ?? "default";
  const isEditingState = activeInteractionState !== "default";
  const editingState: InteractionState | null = isEditingState ? activeInteractionState : null;

  /** What renders at this breakpoint: the override merges over the base (with per-key tokenBindings merge). */
  const layoutStyle = React.useMemo<DesignNodeStyle>(
    () => resolveEffectiveStyle(primaryNode, breakpoint),
    [primaryNode, breakpoint]
  );
  const baseEffectiveStyle = layoutStyle;
  /**
   * The style every visual control reads: when editing Hover/Pressed/Focus, merges that
   * state's overrides over the breakpoint base; in Default mode, equals `layoutStyle`.
   */
  const displayStyle = React.useMemo<DesignNodeStyle>(
    () => (editingState ? resolvePreviewStyleForState(baseEffectiveStyle, editingState) : baseEffectiveStyle),
    [baseEffectiveStyle, editingState]
  );
  const effectiveStyle = displayStyle;

  const definedStates = React.useMemo<InteractionState[]>(() => {
    const seen = new Set<InteractionState>();
    for (const node of nodes) {
      const base = resolveEffectiveStyle(node, breakpoint);
      for (const s of getActiveInteractionStates(base)) {
        seen.add(s);
      }
    }
    return INTERACTION_STATES.filter((s) => seen.has(s));
  }, [nodes, breakpoint]);

  const hasOverrideForActiveState = Boolean(editingState && definedStates.includes(editingState));

  // ── Radius: uniform vs individual — individual only when 4 numeric tokens are not all equal ──
  function borderRadiusLooksIndividual(br: unknown): boolean {
    if (br == null) return false;
    const parts = String(br).trim().split(/\s+/).filter(Boolean);
    if (parts.length !== 4) return false;
    const nums = parts.map((p) => parseFloat(p) || 0);
    return !nums.every((n) => n === nums[0]);
  }
  /**
   * Per-corner mode follows the value, so undo and reset re-derive it: unequal corners always show
   * per corner; four equal corners ("6 6 6 6", written by the per-corner toggle) show per corner
   * while the toggle chose it for this selection and breakpoint.
   */
  const radiusModeKey = `${artboard.id}/${nodeIds.join(",")}/${breakpoint}/${activeInteractionState}`;
  const [radiusCornersChosen, setRadiusCornersChosen] = React.useState<string | null>(null);
  const isFourPartRadius = (br: unknown) =>
    typeof br === "string" && br.trim().split(/\s+/).filter(Boolean).length === 4;
  const radiusIndividualMode =
    borderRadiusLooksIndividual(effectiveStyle.borderRadius) ||
    (radiusCornersChosen === radiusModeKey && isFourPartRadius(effectiveStyle.borderRadius));
  const setRadiusIndividualMode = (on: boolean) => setRadiusCornersChosen(on ? radiusModeKey : null);
  const sections = isMultiSelect ? classifyMultiSelect(nodes) : classifyDesignNode(primaryNode);
  const selectionColorsList = React.useMemo(
    () => collectSelectionColors(nodes, breakpoint),
    [nodes, breakpoint]
  );

  /** Text (glyph) color vs layer fill — both editable like Framer; hide Text on image/divider-only. */
  const showStylesTextColorRow = React.useMemo(() => {
    const list = isMultiSelect ? nodes : [primaryNode];
    return list.some((n) => n.type !== "image" && n.type !== "divider");
  }, [isMultiSelect, nodes, primaryNode]);

  // ── Property comparisons for multi-select ──
  const comparisons = React.useMemo(() => {
    if (!isMultiSelect) return null;

    const sizeComparisons = compareSizeProperties(nodes, breakpoint);
    const spacingComparisons = compareSpacingProperties(nodes, breakpoint);
    const typographyComparisons = compareTypographyProperties(nodes, breakpoint);
    const visualComparisons = compareVisualProperties(nodes, breakpoint);
    const stateStyleOf = (n: DesignNode) =>
      editingState
        ? resolvePreviewStyleForState(resolveEffectiveStyle(n, breakpoint), editingState)
        : resolveEffectiveStyle(n, breakpoint);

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
      fontWeight: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).fontWeight) : typographyComparisons.fontWeight,
      lineHeight: typographyComparisons.lineHeight,
      letterSpacing: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).letterSpacing) : typographyComparisons.letterSpacing,
      fontStyle: typographyComparisons.fontStyle,
      textDecoration: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).textDecoration) : typographyComparisons.textDecoration,
      textTransform: typographyComparisons.textTransform,
      fontVariantNumeric: typographyComparisons.fontVariantNumeric,
      textAlign: typographyComparisons.textAlign,
      textGradient: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).textGradient) : typographyComparisons.textGradient,
      // Visual/Fill
      background: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).background) : visualComparisons.background,
      foreground: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).foreground) : visualComparisons.foreground,
      borderColor: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).borderColor) : visualComparisons.borderColor,
      borderWidth: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).borderWidth) : visualComparisons.borderWidth,
      borderRadius: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).borderRadius) : visualComparisons.borderRadius,
      opacity: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).opacity) : visualComparisons.opacity,
      shadow: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).shadow) : visualComparisons.shadow,
      effects: editingState ? compareProperty(nodes, (n) => stateStyleOf(n).effects) : visualComparisons.effects,
      // Layout
      flexDirection: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).flexDirection),
      alignItems: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).alignItems),
      justifyContent: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).justifyContent),
      display: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).display),
      gridTemplate: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).gridTemplate),
      // Position
      x: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).x),
      y: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).y),
      zIndex: compareProperty(nodes, (n) => resolveEffectiveStyle(n, breakpoint).zIndex),
      constraints: compareProperty(
        nodes,
        (n) => resolveEffectiveStyle(n, breakpoint).constraints ?? DEFAULT_NODE_CONSTRAINTS
      ),
      constraintsHorizontal: compareProperty(
        nodes,
        (n) => (resolveEffectiveStyle(n, breakpoint).constraints ?? DEFAULT_NODE_CONSTRAINTS).horizontal
      ),
      constraintsVertical: compareProperty(
        nodes,
        (n) => (resolveEffectiveStyle(n, breakpoint).constraints ?? DEFAULT_NODE_CONSTRAINTS).vertical
      ),
    };
  }, [nodes, isMultiSelect, breakpoint, editingState]);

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
  const instanceFieldReason = (field: string) =>
    isForbiddenField(field) ? FORBIDDEN_FIELD_TITLE : undefined;

  // The master node an instance child's override sits on.
  const instanceMasterStyle = React.useMemo<DesignNodeStyle | null>(() => {
    if (!isInstanceChild || !instanceContext?.master) return null;
    const baseTree = getInstanceBaseTree(instanceContext.master, instanceContext.instanceNode.componentRef?.presetId);
    return findDesignNodeById(baseTree, instanceContext.masterNodeId)?.style ?? null;
  }, [isInstanceChild, instanceContext]);

  const activeEffects = React.useMemo(
    () => normalizeLegacyEffects(effectiveStyle) ?? [],
    [effectiveStyle]
  );

  const storedStateOverrideOf = (
    node: DesignNode,
    state: InteractionState,
  ): InteractionStyleOverride | undefined => {
    if (isInstanceChild && node.id === primaryNode.id) {
      return (instanceContext?.overrides?.style as Partial<DesignNodeStyle> | undefined)?.states?.[state];
    }
    if (isNonDesktop) {
      return node.responsiveOverrides?.[breakpoint]?.states?.[state];
    }
    return node.style.states?.[state];
  };

  const inheritedStateOverrideOf = (
    node: DesignNode,
    state: InteractionState,
  ): InteractionStyleOverride | undefined => {
    if (isInstanceChild && node.id === primaryNode.id) {
      return instanceMasterStyle?.states?.[state];
    }
    if (isNonDesktop) {
      return node.style.states?.[state];
    }
    return undefined;
  };

  function hasOverride(property: keyof DesignNodeStyle): boolean {
    // No overrides shown in multi-select mode
    if (isMultiSelect) return false;
    if (editingState && INTERACTION_STATE_STYLE_KEYS.has(property)) {
      const stateOv = storedStateOverrideOf(primaryNode, editingState);
      if (!stateOv) return false;
      if ((stateOv as Record<string, unknown>)[property] !== undefined) return true;
      return (
        BINDABLE_STYLE_KEY_SET.has(property) &&
        stateOv.tokenBindings !== undefined &&
        property in stateOv.tokenBindings
      );
    }
    // Component override check for instance children
    if (isInstanceChild && instanceContext?.overrides?.style) {
      const instStyle = instanceContext.overrides.style as Partial<DesignNodeStyle>;
      if ((instStyle as Record<string, unknown>)[property] !== undefined) return true;
      return (
        BINDABLE_STYLE_KEY_SET.has(property) &&
        instStyle.tokenBindings !== undefined &&
        property in instStyle.tokenBindings
      );
    }
    if (!isNonDesktop || !overrides) return false;
    if ((overrides as Record<string, unknown>)[property] !== undefined) return true;
    return (
      BINDABLE_STYLE_KEY_SET.has(property) &&
      overrides.tokenBindings !== undefined &&
      property in overrides.tokenBindings
    );
  }

  function resetOverride(property: keyof DesignNodeStyle) {
    // No override reset in multi-select mode
    if (isMultiSelect) return;
    if (editingState && INTERACTION_STATE_STYLE_KEYS.has(property)) {
      resetSlot([property], String(property));
      return;
    }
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
    () => (tree && !isMultiSelect ? resolveInheritedTypography(primaryNode, tree, breakpoint) : null),
    [primaryNode, tree, isMultiSelect, breakpoint]
  );

  const isCanvasRoot = Boolean(
    isCanvasRootItem && !isMultiSelect && primaryNode.id === artboard.id
  );
  const useCanvasPosition = Boolean(
    isCanvasRoot && canvasPosition && onMoveCanvasItem
  );
  const parentNode =
    !isCanvasRoot && !isMultiSelect && tree
      ? findDesignNodeParent(tree, primaryNode.id)
      : null;
  const parentEffectiveStyle = parentNode
    ? resolveEffectiveStyle(parentNode, breakpoint)
    : null;
  const isPageRoot =
    !isCanvasRoot && !isMultiSelect && Boolean(tree && primaryNode.id === tree.id);
  const showFlexChildControls =
    !isCanvasRoot && !isPageRoot && parentEffectiveStyle?.display !== "grid";

  // Debounced history
  const history = useDebouncedHistoryBurst(
    (desc) => dispatch({ type: "PUSH_HISTORY", description: desc }),
    400
  );

  /**
   * Writes a style patch without touching history. On desktop it goes to the node(s) as is. In an
   * override (a breakpoint, or an instance child) an `undefined` never reaches the override, since
   * a save would drop it: the reducer and the instance path both follow overridePatch
   * (lib/canvas/breakpoint-override.ts).
   */
  function writeStyle(patch: Partial<DesignNodeStyle>) {
    if (isInstanceChild) {
      const { set, drop } = overridePatch(patch, instanceMasterStyle);
      dispatch({
        type: "SET_INSTANCE_OVERRIDE_KEYS",
        itemId: artboard.id,
        instanceId: instanceContext!.instanceId,
        masterNodeId: instanceContext!.masterNodeId,
        set,
        remove: drop,
        skipHistory: true,
      });
      return;
    }
    batchUpdate.updateStyle(patch);
  }

  /** One node's write at this breakpoint (multi-select layout writes differ per node). */
  function writeNodeStyle(node: DesignNode, patch: Partial<DesignNodeStyle>) {
    dispatch({ type: "UPDATE_NODE_STYLE", itemId: artboard.id, nodeId: node.id, style: patch });
  }

  /**
   * Whether a write would change anything. Only an override can turn a patch into nothing (an
   * undefined over an unset base whose key is not overridden); then no history is pushed.
   */
  function writeChanges(patch: Partial<DesignNodeStyle>, node: DesignNode | null = null): boolean {
    if (Object.keys(patch).length === 0) return false;
    if (isInstanceChild) {
      const { set, drop } = overridePatch(patch, instanceMasterStyle);
      const ov = (instanceContext?.overrides?.style ?? {}) as Record<string, unknown>;
      return Object.keys(set).length > 0 || drop.some((key) => key in ov);
    }
    if (!isNonDesktop) return true;
    return (node ? [node] : nodes).some((n) => {
      const { set, drop } = overridePatch(patch, n.style);
      const ov = n.responsiveOverrides?.[breakpoint];
      return Object.keys(set).length > 0 || drop.some((key) => ov !== undefined && key in ov);
    });
  }

  /** Keeps only the keys an instance child may override (warns about the rest, as before). */
  function allowedPatch(patch: Partial<DesignNodeStyle>): Partial<DesignNodeStyle> | null {
    if (!isInstanceChild) return patch;
    const filtered = filterAllowedOverrides({ style: patch } as NodeOverride).style;
    return filtered && Object.keys(filtered).length > 0 ? (filtered as Partial<DesignNodeStyle>) : null;
  }

  /** A node's base style at this breakpoint (before applying the active interaction state). */
  const ownBaseStyle = (node: DesignNode): DesignNodeStyle => resolveEffectiveStyle(node, breakpoint);

  /** A node's effective style as displayed in the inspector (includes active interaction state). */
  const ownStyle = (node: DesignNode): DesignNodeStyle => {
    const base = ownBaseStyle(node);
    return editingState ? resolvePreviewStyleForState(base, editingState) : base;
  };

  const isBreakpointOverride = isNonDesktop && !isInstanceChild;

  /**
   * Translates a visual style patch into a `{ states: { [state]: delta } }` patch relative to
   * `node`'s base style while passing base-only keys (`motion`, `transition`) straight through.
   */
  function translatePatchForNodeState(
    node: DesignNode,
    patch: Partial<DesignNodeStyle>,
    state: InteractionState,
  ): { finalPatch: Partial<DesignNodeStyle>; changed: boolean } {
    const { stateVisualPatch, basePassThroughPatch } = splitPatchForInteractionState(patch);
    const hasVisualKeys = Object.keys(stateVisualPatch).length > 0;
    const hasBaseKeys = Object.keys(basePassThroughPatch).length > 0;

    if (!hasVisualKeys) {
      const allowedBase = allowedPatch(basePassThroughPatch);
      if (!allowedBase) return { finalPatch: {}, changed: false };
      return { finalPatch: allowedBase, changed: writeChanges(allowedBase, node) };
    }

    const base = ownBaseStyle(node);
    const preview = resolvePreviewStyleForState(base, state);
    const adjustedVisual: Partial<DesignNodeStyle> = { ...stateVisualPatch };
    // Preserve explicit gradient/textGradient clearing over a base gradient using the empty-stops sentinel.
    if (
      "gradient" in adjustedVisual &&
      adjustedVisual.gradient === undefined &&
      base.gradient &&
      base.gradient.stops.length >= 2
    ) {
      adjustedVisual.gradient = { type: "linear", stops: [] };
    }
    if (
      "textGradient" in adjustedVisual &&
      adjustedVisual.textGradient === undefined &&
      base.textGradient &&
      base.textGradient.stops.length >= 2
    ) {
      adjustedVisual.textGradient = { type: "linear", stops: [] };
    }
    const detachedVisual = withAutoDetachedBindings(adjustedVisual, preview, true);
    const { delta, changed: stateChanged } = computeSparseStateOverrideDelta({
      baseStyle: base,
      state,
      patch: detachedVisual,
      storedStateOverride: storedStateOverrideOf(node, state),
      inheritedStateOverride: inheritedStateOverrideOf(node, state),
      isOverrideLayer: isInstanceChild || isNonDesktop,
    });

    let allowedBase: Partial<DesignNodeStyle> | null = null;
    let baseChanged = false;
    if (hasBaseKeys) {
      allowedBase = allowedPatch(basePassThroughPatch);
      baseChanged = Boolean(allowedBase && writeChanges(allowedBase, node));
    }

    if (!stateChanged && !baseChanged) {
      return { finalPatch: {}, changed: false };
    }

    const combined: Partial<DesignNodeStyle> = {
      ...(baseChanged && allowedBase ? allowedBase : {}),
      ...(stateChanged ? { states: { [state]: delta } } : {}),
    };
    const finalAllowed = allowedPatch(combined);
    if (!finalAllowed) return { finalPatch: {}, changed: false };
    return { finalPatch: finalAllowed, changed: true };
  }

  function handleResetState(state: InteractionState) {
    if (!definedStates.includes(state)) return;
    history.flush();
    dispatch({ type: "PUSH_HISTORY", description: `Reset ${INTERACTION_STATE_LABELS[state]} state` });
    writeStyle({ states: { [state]: {} } });
  }

  function handleChangeFocusOutline(patch: FocusRingPatch, immediate = false) {
    if (immediate) {
      applyImmediate(patch, "Updated focus ring");
    } else {
      updateStyle(patch);
    }
  }

  function handleClearFocusOutline() {
    applyImmediate(
      { outlineColor: undefined, outlineWidth: undefined, outlineOffset: undefined },
      "Cleared focus ring",
    );
  }

  function updateStyle(patch: Partial<DesignNodeStyle>) {
    if (editingState) {
      const writes = nodes
        .map((node) => ({ node, ...translatePatchForNodeState(node, patch, editingState) }))
        .filter((w) => w.changed);
      if (writes.length === 0) return;
      const stateLabel = INTERACTION_STATE_LABELS[editingState];
      const description = isMultiSelect
        ? `Styled ${nodes.length} nodes (${stateLabel})`
        : isInstanceChild
          ? `Styled instance override (${stateLabel})`
          : `Styled ${primaryNode.type} (${stateLabel})`;
      history.begin(description);
      if (!isMultiSelect) {
        writeStyle(writes[0].finalPatch);
      } else {
        for (const { node, finalPatch } of writes) writeNodeStyle(node, finalPatch);
      }
      return;
    }

    const baseAllowed = allowedPatch(patch);
    if (!baseAllowed) return;

    if (!isMultiSelect) {
      const nextPatch = withAutoDetachedBindings(baseAllowed, effectiveStyle, isBreakpointOverride);
      if (!writeChanges(nextPatch)) return;
      const description = isInstanceChild
        ? "Styled instance override"
        : `Styled ${primaryNode.type}`;
      history.begin(description);
      writeStyle(nextPatch);
      return;
    }

    if (!nodes.some((node) => patchTouchesBoundKey(baseAllowed, ownStyle(node)))) {
      if (!writeChanges(baseAllowed)) return;
      history.begin(`Styled ${nodes.length} nodes`);
      writeStyle(baseAllowed);
      return;
    }

    const writes = nodes
      .map((node) => ({ node, patch: withAutoDetachedBindings(baseAllowed, ownStyle(node), isBreakpointOverride) }))
      .filter((w) => writeChanges(w.patch, w.node));
    if (writes.length === 0) return;
    history.begin(`Styled ${nodes.length} nodes`);
    for (const { node, patch: nodePatch } of writes) writeNodeStyle(node, nodePatch);
  }

  function applyImmediate(patch: Partial<DesignNodeStyle>, description: string) {
    if (editingState) {
      const writes = nodes
        .map((node) => ({ node, ...translatePatchForNodeState(node, patch, editingState) }))
        .filter((w) => w.changed);
      if (writes.length === 0) return;
      history.flush();
      dispatch({
        type: "PUSH_HISTORY",
        description: `${description} (${INTERACTION_STATE_LABELS[editingState]})`,
      });
      if (!isMultiSelect) {
        writeStyle(writes[0].finalPatch);
      } else {
        for (const { node, finalPatch } of writes) writeNodeStyle(node, finalPatch);
      }
      return;
    }

    const baseAllowed = allowedPatch(patch);
    if (!baseAllowed) return;

    if (!isMultiSelect) {
      const nextPatch = withAutoDetachedBindings(baseAllowed, effectiveStyle, isBreakpointOverride);
      if (!writeChanges(nextPatch)) return;
      history.flush();
      dispatch({ type: "PUSH_HISTORY", description });
      writeStyle(nextPatch);
      return;
    }

    if (!nodes.some((node) => patchTouchesBoundKey(baseAllowed, ownStyle(node)))) {
      if (!writeChanges(baseAllowed)) return;
      history.flush();
      dispatch({ type: "PUSH_HISTORY", description });
      writeStyle(baseAllowed);
      return;
    }

    const writes = nodes
      .map((node) => ({ node, patch: withAutoDetachedBindings(baseAllowed, ownStyle(node), isBreakpointOverride) }))
      .filter((w) => writeChanges(w.patch, w.node));
    if (writes.length === 0) return;
    history.flush();
    dispatch({ type: "PUSH_HISTORY", description });
    for (const { node, patch: nodePatch } of writes) writeNodeStyle(node, nodePatch);
  }

  // ── Taste layer (single selection with a profile): see lib/taste/inspector-taste.ts ──
  // Sections exist only on real artboards: InspectorPanelV3 wraps canvas frame and text items in a
  // synthetic artboard with the same id, which is not an artboard item in the canvas.
  const realArtboard = canvasState.items.find(
    (item): item is typeof artboard => item.id === artboard.id && item.kind === "artboard"
  );
  const pageTree = realArtboard ? getNodeTree(realArtboard) : null;
  const isSection = Boolean(
    pageTree && pageTree.id !== primaryNode.id && findDesignNodeParent(pageTree, primaryNode.id)?.id === pageTree.id
  );
  const pageWidth = realArtboard
    ? realArtboard.breakpoint === breakpoint &&
      realArtboard.width > 0 &&
      (breakpoint === "desktop" || realArtboard.width !== BREAKPOINT_WIDTHS.desktop)
      ? Math.round(realArtboard.width)
      : BREAKPOINT_WIDTHS[breakpoint]
    : undefined;
  // Status UI keeps its status colours: the gate leaves it out of the palette check.
  const statusTree = isDesignNodeTree(artboard.pageTree) ? (artboard.pageTree as DesignNode) : null;
  const statusIds = React.useMemo(() => (statusTree ? collectStatusNodeIds(statusTree) : null), [statusTree]);
  const isStatus = isStatusNode(primaryNode) || Boolean(statusIds?.has(primaryNode.id))
    // An instance child is not in the page tree: its instance's place there stands in for it.
    || (primaryNode.id.includes("::") && Boolean(statusIds?.has(splitCompositeId(primaryNode.id)[0])));
  const showTaste = !isMultiSelect && Boolean(tasteProfile);
  const taste = React.useMemo(
    () =>
      !showTaste || !tasteProfile
        ? NO_TASTE
        : inspectorTaste(effectiveStyle, primaryNode.type, tasteProfile, { isSection, pageWidth, isStatus }),
    [showTaste, tasteProfile, effectiveStyle, primaryNode.type, isSection, pageWidth, isStatus]
  );
  const tasteOf = (field: TasteField) => fieldTaste(taste, field);

  /** The off-taste line for these fields; its fix is one undo step through the normal write path. */
  function tasteHint(fields: TasteField | TasteField[]) {
    const hint = tasteHintFor(taste, fields);
    if (!hint) return null;
    const forbidden = Object.keys(hint.patch).some((key) => isForbiddenField(key));
    return (
      <TasteHintLine
        hint={hint}
        disabled={forbidden}
        disabledReason={FORBIDDEN_FIELD_TITLE}
        onFix={() => applyImmediate(hint.patch, `Taste fix: ${hint.fixLabel.toLowerCase()}`)}
      />
    );
  }

  /**
   * Layout writes derived from each node's own style at this breakpoint (alignment depends on the
   * direction, so a multi-selection with mixed directions maps per node). Keys equal to the current
   * value are dropped, so a breakpoint never gains overrides for fields the click did not change,
   * and nothing is written or pushed to history when no key is left.
   */
  function applyDerived(make: (style: DesignNodeStyle) => Partial<DesignNodeStyle>, description: string, burst = false) {
    const keepBoundChanges = (raw: Partial<DesignNodeStyle>, own: DesignNodeStyle): Partial<DesignNodeStyle> => {
      const diff = changedOnly(raw, own);
      if (!own.tokenBindings) return diff;
      const out: Partial<DesignNodeStyle> = { ...diff };
      for (const rawKey of Object.keys(raw)) {
        if (BINDABLE_STYLE_KEY_SET.has(rawKey) && own.tokenBindings[rawKey as BindableStyleKey]) {
          (out as Record<string, unknown>)[rawKey] = (raw as Record<string, unknown>)[rawKey];
        }
      }
      return out;
    };
    if (editingState) {
      const writes = nodes
        .map((node) => {
          const own = ownStyle(node);
          const derived = keepBoundChanges(make(own), own);
          return { node, ...translatePatchForNodeState(node, derived, editingState) };
        })
        .filter((w) => w.changed);
      if (writes.length === 0) return;
      const stateDesc = `${description} (${INTERACTION_STATE_LABELS[editingState]})`;
      if (burst) history.begin(stateDesc);
      else {
        history.flush();
        dispatch({ type: "PUSH_HISTORY", description: stateDesc });
      }
      if (!isMultiSelect) {
        writeStyle(writes[0].finalPatch);
      } else {
        for (const { node, finalPatch } of writes) writeNodeStyle(node, finalPatch);
      }
      return;
    }
    if (!isMultiSelect) {
      const patch = keepBoundChanges(make(layoutStyle), layoutStyle);
      if (Object.keys(patch).length === 0) return;
      if (burst) updateStyle(patch);
      else applyImmediate(patch, description);
      return;
    }
    const writes = nodes
      .map((node) => {
        const own = resolveEffectiveStyle(node, breakpoint);
        const derived = keepBoundChanges(make(own), own);
        return { node, patch: withAutoDetachedBindings(derived, own, isBreakpointOverride) };
      })
      .filter((w) => writeChanges(w.patch, w.node));
    if (writes.length === 0) return;
    if (burst) history.begin(description);
    else {
      history.flush();
      dispatch({ type: "PUSH_HISTORY", description });
    }
    for (const { node, patch } of writes) writeNodeStyle(node, patch);
  }

  /**
   * Content edits for button/image/text/icon/input/svg nodes (including component instance children).
   * Only the edited fields mirror to same-site artboards.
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
    if (isInstanceChild && instanceContext) {
      dispatch({
        type: "UPDATE_INSTANCE_OVERRIDE",
        itemId: artboard.id,
        instanceId: instanceContext.instanceId,
        masterNodeId: instanceContext.masterNodeId,
        override: { content: patch },
      });
      return;
    }
    if (isInstanceRoot && instanceRootContext?.master) {
      dispatch({
        type: "UPDATE_INSTANCE_OVERRIDE",
        itemId: artboard.id,
        instanceId: instanceRootContext.instanceNode.id,
        masterNodeId: instanceRootContext.master.tree.id,
        override: { content: patch },
      });
      return;
    }
    dispatch({
      type: "UPDATE_NODE",
      itemId: artboard.id,
      nodeId: primaryNode.id,
      changes: { content: { ...primaryNode.content, ...patch } },
      siteContentPatch: patch,
    });
  }

  const imageUploader = useCanvasImageUploader();
  const imageFileInputRef = React.useRef<HTMLInputElement>(null);
  const coverFileInputRef = React.useRef<HTMLInputElement>(null);
  const [textContentOpen, setTextContentOpen] = React.useState<{ key: string; open: boolean }>({
    key: "",
    open: false,
  });
  const [imageUploadError, setImageUploadError] = React.useState<string | null>(null);
  const [coverUploadError, setCoverUploadError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setImageUploadError(null);
    setCoverUploadError(null);
  }, [primaryNode.id, artboard.id]);

  const MAX_OFFLINE_DATA_URL_BYTES = 256 * 1024;

  async function resolveUploadedImage(file: File): Promise<{
    imageUrl: string;
    storageId?: string;
    contentHash?: string;
  }> {
    if (imageUploader) {
      const uploaded = await imageUploader.upload(file);
      return {
        imageUrl: uploaded.imageUrl,
        storageId: uploaded.storageId ? String(uploaded.storageId) : undefined,
        contentHash: uploaded.contentHash,
      };
    }
    try {
      const uploaded = await uploadCanvasImage(file, null);
      return {
        imageUrl: uploaded.imageUrl,
        storageId: uploaded.storageId ? String(uploaded.storageId) : undefined,
        contentHash: uploaded.contentHash,
      };
    } catch (error) {
      if (file.size > MAX_OFFLINE_DATA_URL_BYTES) {
        throw new Error("Image upload failed — sign in or use an image under 256 KB.");
      }
      const [imageUrl, contentHash] = await Promise.all([
        blobToDataUrl(file),
        sha256Hex(file).catch(() => undefined),
      ]);
      if (!imageUrl) {
        throw error;
      }
      return { imageUrl, contentHash };
    }
  }

  async function handleImageNodeFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImageUploadError(null);
    try {
      const uploaded = await resolveUploadedImage(file);
      updateContent(
        {
          src: uploaded.imageUrl,
          ...(uploaded.storageId ? { storageId: uploaded.storageId } : {}),
          ...(uploaded.contentHash ? { contentHash: uploaded.contentHash } : {}),
        },
        "Uploaded image"
      );
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : "Image upload failed. Please try again.";
      setImageUploadError(msg);
    }
  }

  async function handleCoverImageFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCoverUploadError(null);
    try {
      const uploaded = await resolveUploadedImage(file);
      applyImmediate({ coverImage: uploaded.imageUrl }, "Uploaded cover image");
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : "Cover upload failed. Please try again.";
      setCoverUploadError(msg);
    }
  }

  function updatePaddingPatch(patch: Partial<NonNullable<DesignNodeStyle["padding"]>>) {
    const description = isMultiSelect
      ? `Styled ${nodes.length} nodes padding`
      : `Styled ${primaryNode.type} padding`;
    const basePatch = buildPaddingStylePatch(patch);
    history.begin(description);

    if (!isMultiSelect) {
      batchUpdate.updateStyle(withAutoDetachedBindings(basePatch, effectiveStyle, isBreakpointOverride));
      return;
    }

    if (!nodes.some((node) => Boolean(ownStyle(node).tokenBindings?.padding))) {
      batchUpdate.updateStyle(basePatch);
      return;
    }

    for (const node of nodes) {
      writeNodeStyle(node, withAutoDetachedBindings(basePatch, ownStyle(node), isBreakpointOverride));
    }
  }

  // ── Paint layers: fill, text fill, border (one colour string each; see layer-paint.ts) ──
  const selectionKey = `${artboard.id}/${nodeIds.join(",")}`;
  const paintRowKey = editingState ? `${selectionKey}/${editingState}` : selectionKey;

  /** The slot across the selection: shared value ("" when mixed), mixed, any node has one. */
  function paintOf(key: PaintKey) {
    const values = nodes.map((n) => {
      const value = ownStyle(n)[key];
      return isEmptyPaint(value) ? "" : value!;
    });
    const mixed = values.some((v) => v !== values[0]);
    return { value: mixed ? "" : values[0], mixed, present: values.some(Boolean) };
  }

  /** Opacity per node: each node keeps its own hex. */
  function setPaintOpacity(key: PaintKey, alpha: number, noun: string) {
    applyDerived((own) => {
      const parsed = parsePaint(own[key]);
      return parsed ? { [key]: formatPaint(parsed.hex, alpha) } : {};
    }, `Changed ${noun} opacity`, true);
  }

  /**
   * Hex typing writes per node, keeping each node's alpha. The first write snapshots what each
   * node stored and holds the edit burst open until the hex field commits, so Escape can put the
   * snapshot back inside that one undo step, however long the pauses between keystrokes.
   */
  type StyleKey = keyof DesignNodeStyle;
  type HexEntry = { nodeId: string; set: Partial<DesignNodeStyle>; remove: StyleKey[] };
  type HexStateEntry = {
    nodeId: string;
    state: InteractionState;
    snapshot: InteractionStyleOverride | undefined;
  };
  const hexSnapshotRef = React.useRef<HexEntry[] | null>(null);
  const hexStateSnapshotRef = React.useRef<HexStateEntry[] | null>(null);

  function beginHexEdit(keys: StyleKey[]) {
    if (editingState) {
      hexSnapshotRef.current = null;
      hexStateSnapshotRef.current = nodes.map((node) => {
        const storedState = storedStateOverrideOf(node, editingState);
        return {
          nodeId: node.id,
          state: editingState,
          snapshot:
            storedState !== undefined
              ? (JSON.parse(JSON.stringify(storedState)) as InteractionStyleOverride)
              : undefined,
        };
      });
      history.hold();
      return;
    }
    hexStateSnapshotRef.current = null;
    hexSnapshotRef.current = nodes.map((node) => {
      const stored = isInstanceChild ? instanceContext?.overrides?.style as Partial<DesignNodeStyle> | undefined
        : isNonDesktop ? node.responsiveOverrides?.[breakpoint] : node.style;
      // A legacy override can hold a key with no value: treat it as absent, so the revert removes it.
      const has = (key: StyleKey) => stored !== undefined && key in stored && stored[key] !== undefined;
      const remove = keys.filter((key) => !has(key));
      const set = Object.fromEntries(keys.filter(has).map((key) => [key, stored?.[key]]));
      return { nodeId: node.id, set, remove };
    });
    history.hold();
  }

  function setPaintHex(key: PaintKey, hex: string, noun: string) {
    applyDerived((own) => ({ [key]: formatPaint(hex, parsePaint(own[key])?.alpha ?? 1) }), `Changed ${noun}`, true);
  }

  /** Puts the snapshot back with no history of its own (the burst already holds the undo step). */
  function revertPaintHex() {
    if (hexStateSnapshotRef.current) {
      const isOverrideLayer = isInstanceChild || isNonDesktop;
      for (const { nodeId, state, snapshot } of hexStateSnapshotRef.current) {
        const currentNode = nodes.find((n) => n.id === nodeId);
        const currentStored = currentNode ? storedStateOverrideOf(currentNode, state) : undefined;
        const statePatchVal: InteractionStyleOverride | undefined =
          snapshot === undefined
            ? undefined
            : Object.keys(snapshot).length === 0
              ? {}
              : buildSparseStateDelta(currentStored, snapshot, { preserveInheritance: isOverrideLayer });
        if (isInstanceChild) {
          dispatch({
            type: "SET_INSTANCE_OVERRIDE_KEYS",
            itemId: artboard.id,
            instanceId: instanceContext!.instanceId,
            masterNodeId: instanceContext!.masterNodeId,
            set: { states: { [state]: statePatchVal } },
            remove: [],
            skipHistory: true,
          });
        } else {
          dispatch({
            type: "UPDATE_NODE_STYLE",
            itemId: artboard.id,
            nodeId,
            style: { states: { [state]: statePatchVal } },
          });
        }
      }
      hexStateSnapshotRef.current = null;
      history.flush();
      dispatch({ type: "DROP_NOOP_HISTORY" });
      return;
    }
    for (const { nodeId, set, remove } of hexSnapshotRef.current ?? []) {
      if (isInstanceChild) {
        dispatch({ type: "SET_INSTANCE_OVERRIDE_KEYS", itemId: artboard.id, instanceId: instanceContext!.instanceId,
          masterNodeId: instanceContext!.masterNodeId, set, remove, skipHistory: true });
      } else {
        const patch = isNonDesktop ? set : { ...Object.fromEntries(remove.map((key) => [key, undefined])), ...set };
        if (Object.keys(patch).length) dispatch({ type: "UPDATE_NODE_STYLE", itemId: artboard.id, nodeId, style: patch });
        if (isNonDesktop) for (const property of remove) {
          dispatch({ type: "RESET_NODE_STYLE_OVERRIDE", itemId: artboard.id, nodeId, breakpoint, property, skipHistory: true });
        }
      }
    }
    hexSnapshotRef.current = null;
    // The burst's entry now records no change: drop it, so Escape leaves no empty undo step.
    history.flush();
    dispatch({ type: "DROP_NOOP_HISTORY" });
  }

  // A new selection or interaction state ends the hex burst: a focused field must not revert onto another node/state.
  const flushHistory = history.flush;
  React.useEffect(() => {
    hexSnapshotRef.current = null;
    hexStateSnapshotRef.current = null;
    flushHistory();
  }, [selectionKey, activeInteractionState, flushHistory]);

  function commitPaint() {
    hexSnapshotRef.current = null;
    hexStateSnapshotRef.current = null;
    history.flush();
  }

  /** A gradient has no storable "none": where it comes from the base, it cannot be removed here. */
  function clearBlockedReason(clears: SlotClear[]): string | undefined {
    if (editingState) {
      for (const { key, blockable } of clears) {
        if (!blockable || key === "gradient") continue;
        if (nodes.some((n) => !isUnsetStyleValue(ownBaseStyle(n)[key]))) {
          return "Set in Default state; remove it in Default state";
        }
      }
      return undefined;
    }
    for (const { key, blockable } of clears) {
      if (!blockable) continue;
      if (isInstanceChild) {
        if (!isUnsetStyleValue(instanceMasterStyle?.[key])) return "Set by the master component; remove it in the master";
      } else if (isNonDesktop && nodes.some((n) => !isUnsetStyleValue(n.style[key]))) {
        return "Set on desktop; remove it on the desktop artboard";
      }
    }
    return undefined;
  }

  /**
   * Remove: one undo step. On desktop the keys are deleted; in an override writeStyle stores ""
   * or 0 over a base value and drops the key where the base has none (see overridePatch).
   */
  function clearSlot(clears: SlotClear[], description: string) {
    if (clearBlockedReason(clears)) return;
    applyImmediate(
      Object.fromEntries(clears.map(({ key }) => [key, undefined])) as Partial<DesignNodeStyle>,
      description
    );
  }

  /** The header dot: drops every overridden key of a slot in one undo step. */
  function resetSlot(keys: Array<keyof DesignNodeStyle>, label: string) {
    history.flush();
    if (editingState && keys.every((key) => INTERACTION_STATE_STYLE_KEYS.has(key))) {
      const storedOv = storedStateOverrideOf(primaryNode, editingState);
      if (!storedOv || Object.keys(storedOv).length === 0) return;
      const nextOv: Record<string, unknown> = { ...storedOv };
      const nextBindings = storedOv.tokenBindings ? { ...storedOv.tokenBindings } : undefined;
      for (const key of keys) {
        delete nextOv[key];
        if (nextBindings && BINDABLE_STYLE_KEY_SET.has(key)) {
          delete nextBindings[key as BindableStyleKey];
        }
      }
      if (nextBindings) {
        if (Object.keys(nextBindings).length > 0) nextOv.tokenBindings = nextBindings;
        else delete nextOv.tokenBindings;
      }
      const typedNext = nextOv as InteractionStyleOverride;
      const cleanedNext = isNonEmptyStateOverride(typedNext) ? typedNext : undefined;
      if (JSON.stringify(cleanedNext ?? null) === JSON.stringify(storedOv ?? null)) return;
      const delta = buildSparseStateDelta(storedOv, cleanedNext, {
        preserveInheritance: isInstanceChild || isNonDesktop,
      });
      dispatch({
        type: "PUSH_HISTORY",
        description: `Reset ${label} in ${INTERACTION_STATE_LABELS[editingState]} state`,
      });
      writeStyle({ states: { [editingState]: delta } });
      return;
    }
    if (isInstanceChild) {
      dispatch({
        type: "SET_INSTANCE_OVERRIDE_KEYS",
        itemId: artboard.id,
        instanceId: instanceContext!.instanceId,
        masterNodeId: instanceContext!.masterNodeId,
        remove: keys,
        description: `Reset ${label} override`,
      });
      return;
    }
    dispatch({ type: "PUSH_HISTORY", description: `Reset ${label} override` });
    for (const key of keys) {
      dispatch({ type: "RESET_NODE_STYLE_OVERRIDE", itemId: artboard.id, nodeId: primaryNode.id, breakpoint, property: key, skipHistory: true });
    }
  }

  /** Text colour a text node shows without its own: the nearest ancestor's, else the ink default. */
  function inheritedForeground(): string {
    if (!tree || isMultiSelect) return DEFAULT_TEXT_FILL;
    let parent = findDesignNodeParent(tree, primaryNode.id);
    while (parent) {
      const value = parent.responsiveOverrides?.[breakpoint]?.foreground ?? parent.style.foreground;
      if (value && !isEmptyPaint(value)) return value;
      parent = findDesignNodeParent(tree, parent.id);
    }
    return DEFAULT_TEXT_FILL;
  }

  // ── Live design variables (token binding & detach) ──────────────────────
  const variableStore = React.useMemo(
    () => canvasState.variables ?? createDefaultVariableStore(designTokens, tasteProfile),
    [canvasState.variables, designTokens, tasteProfile]
  );

  const colorTokens = React.useMemo<ColorPickerTokenOption[]>(() => {
    const out: ColorPickerTokenOption[] = [];
    for (const v of variableStore.variables) {
      if (v.scope !== "color") continue;
      const val = resolveVariableValue(variableStore, v.id, variableStore.activeModeId);
      if (typeof val !== "string" || !val) continue;
      out.push({ id: v.id, name: v.name, cssVar: v.cssVar, resolvedValue: val });
    }
    return out;
  }, [variableStore]);

  const radiusTokens = React.useMemo<NumericTokenOption[]>(() => {
    const out: NumericTokenOption[] = [];
    for (const v of variableStore.variables) {
      if (v.scope !== "radius") continue;
      const val = resolveVariableValue(variableStore, v.id, variableStore.activeModeId);
      if (typeof val !== "number" || !Number.isFinite(val)) continue;
      out.push({ id: v.id, name: v.name, cssVar: v.cssVar, resolvedValue: val });
    }
    return out;
  }, [variableStore]);

  const spacingTokens = React.useMemo<NumericTokenOption[]>(() => {
    const out: NumericTokenOption[] = [];
    for (const v of variableStore.variables) {
      if (v.scope !== "spacing") continue;
      const val = resolveVariableValue(variableStore, v.id, variableStore.activeModeId);
      if (typeof val !== "number" || !Number.isFinite(val)) continue;
      out.push({ id: v.id, name: v.name, cssVar: v.cssVar, resolvedValue: val });
    }
    return out;
  }, [variableStore]);

  const boundFillToken = React.useMemo(() => {
    if (isMultiSelect) return null;
    const id = effectiveStyle.tokenBindings?.background;
    return id ? (colorTokens.find((t) => t.id === id) ?? null) : null;
  }, [colorTokens, effectiveStyle.tokenBindings?.background, isMultiSelect]);

  const boundTextToken = React.useMemo(() => {
    if (isMultiSelect) return null;
    const id = effectiveStyle.tokenBindings?.foreground;
    return id ? (colorTokens.find((t) => t.id === id) ?? null) : null;
  }, [colorTokens, effectiveStyle.tokenBindings?.foreground, isMultiSelect]);

  const boundBorderToken = React.useMemo(() => {
    if (isMultiSelect) return null;
    const id = effectiveStyle.tokenBindings?.borderColor;
    return id ? (colorTokens.find((t) => t.id === id) ?? null) : null;
  }, [colorTokens, effectiveStyle.tokenBindings?.borderColor, isMultiSelect]);

  const boundRadiusToken = React.useMemo(() => {
    if (isMultiSelect) return null;
    const id = effectiveStyle.tokenBindings?.borderRadius;
    return id ? (radiusTokens.find((t) => t.id === id) ?? null) : null;
  }, [effectiveStyle.tokenBindings?.borderRadius, isMultiSelect, radiusTokens]);
  const boundRadiusTokenId = boundRadiusToken?.id ?? null;

  const boundGapTokenId = React.useMemo(() => {
    if (isMultiSelect) return null;
    const id = effectiveStyle.tokenBindings?.gap;
    return id && spacingTokens.some((t) => t.id === id) ? id : null;
  }, [effectiveStyle.tokenBindings?.gap, isMultiSelect, spacingTokens]);

  const boundPaddingTokenId = React.useMemo(() => {
    if (isMultiSelect) return null;
    const id = effectiveStyle.tokenBindings?.padding;
    return id && spacingTokens.some((t) => t.id === id) ? id : null;
  }, [effectiveStyle.tokenBindings?.padding, isMultiSelect, spacingTokens]);

  const fillPaint = paintOf("background");
  const textPaint = paintOf("foreground");
  const borderPaint = paintOf("borderColor");
  const supportsShaderFill = !editingState && nodes.every((node) => node.type === "frame");
  const anyShader = supportsShaderFill && nodes.some((node) => Boolean(ownStyle(node).shader));
  const hasAnyStoredShader = nodes.some((node) =>
    Boolean(node.style.shader || node.responsiveOverrides?.[breakpoint]?.shader)
  );
  const allShader = supportsShaderFill && nodes.every((node) => Boolean(ownStyle(node).shader));
  const anyGradient = nodes.some((node) => (ownStyle(node).gradient?.stops.length ?? 0) >= 2);
  const nodeFillKinds = nodes.map((node) =>
    supportsShaderFill && Boolean(ownStyle(node).shader)
      ? "shader"
      : (ownStyle(node).gradient?.stops.length ?? 0) >= 2
        ? "gradient"
        : "solid"
  );
  const mixedFillKind = nodeFillKinds.some((k) => k !== nodeFillKinds[0]);
  const fillShader: ShaderFillValue | undefined =
    !mixedFillKind && allShader && effectiveStyle.shader ? effectiveStyle.shader : undefined;
  const fillGradient =
    mixedFillKind || fillShader || (effectiveStyle.gradient?.stops.length ?? 0) < 2
      ? undefined
      : effectiveStyle.gradient;
  const hasFill = fillPaint.present || anyGradient || anyShader || Boolean(boundFillToken);
  const supportsTextGradient = nodes.every((node) => node.type === "text");
  const hasAnyStoredTextGradient = nodes.some(
    (node) => (ownStyle(node).textGradient?.stops.length ?? 0) >= 2
  );
  const anyTextGradient = supportsTextGradient && hasAnyStoredTextGradient;
  const mixedTextFillKind =
    anyTextGradient && nodes.some((node) => (ownStyle(node).textGradient?.stops.length ?? 0) < 2);
  const textFillGradient =
    !supportsTextGradient || mixedTextFillKind || (effectiveStyle.textGradient?.stops.length ?? 0) < 2
      ? undefined
      : effectiveStyle.textGradient;
  const hasTextFill = textPaint.present || anyTextGradient || Boolean(boundTextToken);
  const hasBorder = borderPaint.present || Boolean(boundBorderToken);
  const fillRemoveBlocked = clearBlockedReason(FILL_CLEARS);
  const solidBlocked = anyGradient ? clearBlockedReason(GRADIENT_CLEARS) : undefined;

  function bindStyleToken(
    key: BindableStyleKey,
    tokenId: string | null,
    options?: { burst?: boolean }
  ) {
    if (isMultiSelect || isForbiddenField(key)) return;
    if (editingState && !INTERACTION_STATE_STYLE_KEYS.has(key)) return;

    if (tokenId === null) {
      const existingTokenId = effectiveStyle.tokenBindings?.[key];
      const { changed, next } = removeTokenBindingsKeys(effectiveStyle.tokenBindings, [key]);
      if (!changed) return;

      const activeVal = existingTokenId
        ? resolveVariableValue(variableStore, existingTokenId, variableStore.activeModeId)
        : undefined;
      const detachPatch: Partial<DesignNodeStyle> = {
        tokenBindings: editingState || isBreakpointOverride ? { [key]: "" } : next,
      };
      if (activeVal !== undefined) {
        if (
          (key === "background" || key === "foreground" || key === "borderColor") &&
          typeof activeVal === "string"
        ) {
          detachPatch[key] = activeVal;
        } else if ((key === "borderRadius" || key === "gap") && typeof activeVal === "number") {
          detachPatch[key] = activeVal;
        } else if (key === "padding" && typeof activeVal === "number") {
          detachPatch.padding = { top: activeVal, right: activeVal, bottom: activeVal, left: activeVal };
        }
      }

      if (options?.burst) {
        updateStyle(detachPatch);
      } else {
        applyImmediate(detachPatch, `Detached ${key} token`);
      }
      return;
    }

    const variable = findVariableById(variableStore, tokenId);
    if (!variable) return;
    const resolvedVal = resolveVariableValue(variableStore, tokenId, variableStore.activeModeId);
    if (resolvedVal === undefined) return;

    const nextBindings: TokenBindings =
      editingState || isBreakpointOverride
        ? { [key]: tokenId }
        : {
            ...effectiveStyle.tokenBindings,
            [key]: tokenId,
          };

    let bindPatch: Partial<DesignNodeStyle>;
    if (key === "background") {
      bindPatch = {
        background: String(resolvedVal),
        ...(effectiveStyle.gradient && !solidBlocked ? { gradient: undefined } : {}),
        ...(effectiveStyle.shader ? { shader: undefined } : {}),
        tokenBindings: nextBindings,
      };
    } else if (key === "foreground" || key === "borderColor") {
      bindPatch = {
        [key]: String(resolvedVal),
        tokenBindings: nextBindings,
      };
    } else if (key === "borderRadius") {
      const num = Number(resolvedVal);
      if (!Number.isFinite(num)) return;
      bindPatch = {
        borderRadius: num,
        tokenBindings: nextBindings,
      };
      setRadiusIndividualMode(false);
    } else if (key === "gap") {
      const num = Number(resolvedVal);
      if (!Number.isFinite(num)) return;
      bindPatch = {
        gap: num,
        tokenBindings: nextBindings,
      };
    } else {
      const num = Number(resolvedVal);
      if (!Number.isFinite(num)) return;
      bindPatch = {
        padding: { top: num, right: num, bottom: num, left: num },
        tokenBindings: nextBindings,
      };
    }

    if (editingState) {
      const { finalPatch, changed } = translatePatchForNodeState(primaryNode, bindPatch, editingState);
      if (!changed) return;
      history.flush();
      dispatch({
        type: "PUSH_HISTORY",
        description: `Bound ${key} token (${INTERACTION_STATE_LABELS[editingState]})`,
      });
      if (!canvasState.variables) {
        dispatch({ type: "SET_VARIABLE_STORE", store: variableStore });
      }
      writeStyle(finalPatch);
      return;
    }

    const allowed = allowedPatch(bindPatch);
    if (!allowed || !writeChanges(allowed)) return;
    history.flush();
    dispatch({ type: "PUSH_HISTORY", description: `Bound ${key} token` });
    if (!canvasState.variables) {
      dispatch({ type: "SET_VARIABLE_STORE", store: variableStore });
    }
    writeStyle(allowed);
  }

  // Border width lives behind a disclosure on the border row; open while it differs from 1px.
  const [borderExtras, setBorderExtras] = React.useState<{ key: string; open: boolean } | null>(null);
  const borderWidthSet =
    (effectiveStyle.borderWidth != null && effectiveStyle.borderWidth !== 1) || hasOverride("borderWidth");
  const borderExtrasOpen = borderExtras?.key === selectionKey ? borderExtras.open : borderWidthSet;
  const borderExtrasId = React.useId();

  function setFillKind(kind: string) {
    const resolveSeedColor = (own: DesignNodeStyle): string | undefined => {
      const boundBgId = own.tokenBindings?.background;
      const resolvedBoundBg = boundBgId
        ? resolveVariableValue(variableStore, boundBgId, variableStore.activeModeId)
        : undefined;
      return typeof resolvedBoundBg === "string" && resolvedBoundBg
        ? resolvedBoundBg
        : own.background;
    };

    if (kind === "solid") {
      applyDerived(
        (own) => {
          const patch: Partial<DesignNodeStyle> = {};
          if (own.gradient && !solidBlocked) patch.gradient = undefined;
          if (own.shader) {
            patch.shader = undefined;
            if (isEmptyPaint(own.background)) patch.background = DEFAULT_FILL;
          }
          return patch;
        },
        "Switched to solid fill"
      );
      return;
    }

    if (kind === "shader") {
      if (!supportsShaderFill) return;
      applyDerived(
        (own) => {
          if (own.shader) return {};
          return {
            shader: createDefaultShaderFromColor(resolveSeedColor(own)),
            ...(own.gradient && !solidBlocked ? { gradient: undefined } : {}),
          };
        },
        "Switched to shader fill"
      );
      return;
    }

    applyDerived(
      (own) => {
        if (own.gradient && !own.shader) return {};
        return {
          gradient: own.gradient ?? createDefaultGradientFromColor(resolveSeedColor(own)),
          ...(own.shader ? { shader: undefined } : {}),
        };
      },
      "Switched to gradient fill"
    );
  }

  function handleShaderChange(shader: ShaderFillValue) {
    if (
      shader.colorTokens &&
      Object.keys(shader.colorTokens).length > 0 &&
      !canvasState.variables
    ) {
      dispatch({ type: "SET_VARIABLE_STORE", store: variableStore });
    }
    updateStyle({ shader });
  }

  function setTextFillKind(kind: string) {
    if (kind === "solid") {
      applyDerived(
        (own) => {
          if ((own.textGradient?.stops.length ?? 0) < 2) return {};
          return isEmptyPaint(own.foreground)
            ? { textGradient: undefined, foreground: inheritedForeground() }
            : { textGradient: undefined };
        },
        "Switched to solid text fill"
      );
      return;
    }
    applyDerived(
      (own) =>
        (own.textGradient?.stops.length ?? 0) >= 2
          ? {}
          : {
              textGradient: createDefaultGradientFromColor(
                isEmptyPaint(own.foreground) ? "#4B57DB" : own.foreground
              ),
            },
      "Switched to gradient text fill"
    );
  }

  // ── Shadow and Effects: one `effects` list, shown as two sections ──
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

  /** Swaps an effect with its neighbour in the same section (shadows with shadows, blurs with blurs). */
  function moveEffect(effectId: string, direction: "up" | "down") {
    const index = activeEffects.findIndex((effect) => effect.id === effectId);
    if (index === -1) return;
    const shadow = isShadowEffect(activeEffects[index]);
    const group = activeEffects
      .map((effect, i) => ({ effect, i }))
      .filter(({ effect }) => isShadowEffect(effect) === shadow)
      .map(({ i }) => i);
    const at = group.indexOf(index);
    const target = group[direction === "up" ? at - 1 : at + 1];
    if (target === undefined) return;
    const next = [...activeEffects];
    [next[index], next[target]] = [next[target], next[index]];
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
      const supportsContentOverride =
        masterNode.type === "text" ||
        masterNode.type === "button" ||
        masterNode.type === "image" ||
        masterNode.type === "icon" ||
        masterNode.type === "input" ||
        masterNode.type === "svg";
      if (entry.content && !supportsContentOverride) {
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
    const existing = effectiveStyle.transform ?? {};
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

  /** The transform override at this breakpoint (or on this instance child, or active state), if any. */
  const transformOverride: TransformValue | undefined = isMultiSelect
    ? undefined
    : editingState
      ? storedStateOverrideOf(primaryNode, editingState)?.transform
      : isInstanceChild
        ? (instanceContext?.overrides?.style as Partial<DesignNodeStyle> | undefined)?.transform
        : isNonDesktop
          ? overrides?.transform
          : undefined;
  /**
   * The transform an override sits on: the inherited state / breakpoint base (for interaction states),
   * the desktop style, or the master node for an instance child.
   */
  const baseTransform: TransformValue | undefined = React.useMemo(() => {
    if (isMultiSelect) return undefined;
    if (editingState) {
      const inheritedStateTransform = isInstanceChild
        ? instanceMasterStyle?.states?.[editingState]?.transform
        : isNonDesktop
          ? primaryNode.style.states?.[editingState]?.transform
          : undefined;
      return inheritedStateTransform ?? baseEffectiveStyle.transform;
    }
    if (isInstanceChild) {
      const master = instanceContext?.master;
      if (!master) return undefined;
      const baseTree = getInstanceBaseTree(master, instanceContext.instanceNode.componentRef?.presetId);
      return findDesignNodeById(baseTree, instanceContext.masterNodeId)?.style.transform;
    }
    return primaryNode.style.transform;
  }, [
    isMultiSelect,
    editingState,
    isInstanceChild,
    isNonDesktop,
    instanceMasterStyle,
    baseEffectiveStyle.transform,
    instanceContext,
    primaryNode.style.states,
    primaryNode.style.transform,
  ]);
  const baseRotate = baseTransform?.rotate ?? 0;
  /** Rotation is overridden when the override's effective rotate differs from the base's. */
  const hasRotateOverride =
    transformOverride !== undefined && (transformOverride.rotate ?? 0) !== baseRotate;

  /** Put the base rotation back in the transform override; a scale override survives. */
  function resetRotateOverride() {
    if (!transformOverride) return;
    const next: TransformValue = { ...transformOverride };
    if (baseRotate) next.rotate = baseRotate;
    else delete next.rotate;
    const sameAsBase = JSON.stringify(normalizeTransform(next)) === JSON.stringify(normalizeTransform(baseTransform));
    if (Object.keys(next).length === 0 || sameAsBase) {
      resetOverride("transform");
      return;
    }
    applyImmediate({ transform: next }, "Reset rotation override");
  }

  const updateTransformOrigin = (x: number, y: number) => {
    // Default is center (50,50) — remove if resetting to default
    if (x === 50 && y === 50) {
      updateStyle({ transformOrigin: undefined });
    } else {
      updateStyle({ transformOrigin: { x, y } });
    }
  };

  const hasTransform = Boolean(
    (isEditingState && effectiveStyle.transform?.rotate && effectiveStyle.transform.rotate !== 0) ||
      (effectiveStyle.transform?.scale &&
        (effectiveStyle.transform.scale.x !== 1 || effectiveStyle.transform.scale.y !== 1)) ||
      (effectiveStyle.transformOrigin &&
        (effectiveStyle.transformOrigin.x !== 50 || effectiveStyle.transformOrigin.y !== 50))
  );
  const [transformExpandedState, setTransformExpandedState] = React.useState<{ key: string; open: boolean } | null>(
    null
  );
  const transformExpanded =
    transformExpandedState?.key === selectionKey ? transformExpandedState.open : false;
  const setTransformExpanded = (open: boolean) =>
    setTransformExpandedState({ key: selectionKey, open });
  const showTransformBody = hasTransform || transformExpanded;

  function resetTransformSection() {
    const patch: Partial<DesignNodeStyle> = {};
    if (isEditingState) {
      if (effectiveStyle.transform && (effectiveStyle.transform.rotate || effectiveStyle.transform.scale)) {
        patch.transform = undefined;
      }
    } else if (
      effectiveStyle.transform?.scale &&
      (effectiveStyle.transform.scale.x !== 1 || effectiveStyle.transform.scale.y !== 1)
    ) {
      const rotate = effectiveStyle.transform.rotate;
      patch.transform = rotate && rotate !== 0 ? { rotate } : undefined;
    }
    if (
      effectiveStyle.transformOrigin &&
      (effectiveStyle.transformOrigin.x !== 50 || effectiveStyle.transformOrigin.y !== 50)
    ) {
      patch.transformOrigin = undefined;
    }
    if (Object.keys(patch).length > 0) {
      applyImmediate(patch, "Reset transform");
    }
    setTransformExpanded(false);
  }

  // ── Position mode ──
  const isBreakout = effectiveStyle.position === "absolute";
  /** X/Y exist for a canvas-surface item and a Breakout node; a Flow node has no position to edit. */
  const showPositionXY = useCanvasPosition || isBreakout;

  function togglePositionMode(mode: string) {
    if (mode === "absolute") {
      applyImmediate(
        {
          position: "absolute",
          x: effectiveStyle.x,
          y: effectiveStyle.y,
          zIndex: effectiveStyle.zIndex ?? 1,
        },
        "Switched to breakout"
      );
    } else {
      applyImmediate(
        { position: "relative", x: undefined, y: undefined, zIndex: undefined, constraints: undefined },
        "Switched to flow"
      );
    }
  }

  // ── Size: W/H sizing modes and the min/max/ratio extras ──
  function measureNodeSize(axis: "width" | "height"): number {
    const el = findRenderedNode(artboard.id, primaryNode.id);
    return el ? Math.round(el.getBoundingClientRect()[axis] / zoom) : 200;
  }

  function setSizingMode(axis: "width" | "height", mode: SizingMode) {
    const noun = axis === "width" ? "width" : "height";
    if (mode === "fill") {
      applyImmediate({ [axis]: "fill" }, `Set ${noun} to Fill`);
    } else if (mode === "hug") {
      applyImmediate({ [axis]: "hug" }, `Set ${noun} to Hug`);
    } else {
      applyImmediate({ [axis]: measureNodeSize(axis) }, `Set ${noun} to Fixed`);
    }
  }

  // Hug/Fill fields show the rendered size as a muted placeholder (prototype: "1440 Fill").
  // A ResizeObserver on each selected node's element (border box: layout px, unaffected by the
  // canvas zoom transform) keeps it current through content, font and parent changes. The result
  // is keyed by artboard and selection, so a stale reading never shows for another selection.
  const widthMode = getSizingMode(effectiveStyle.width);
  const heightMode = getSizingMode(effectiveStyle.height);
  const measureKey = [artboard.id, ...nodeIds].join("\n");
  const needsMeasure = widthMode !== "fixed" || heightMode !== "fixed";
  const [measured, setMeasured] = React.useState<{
    key: string;
    sizes: Record<string, { width: number; height: number }>;
  } | null>(null);
  React.useEffect(() => {
    if (!needsMeasure || typeof ResizeObserver === "undefined") return;
    const [itemId, ...ids] = measureKey.split("\n");
    const targets = ids
      .map((id) => [id, findRenderedNode(itemId, id)] as const)
      .filter((entry): entry is readonly [string, Element] => entry[1] !== null);
    if (targets.length === 0) return;
    const idByElement = new Map<Element, string>(targets.map(([id, el]) => [el, id]));
    const observer = new ResizeObserver((entries) => {
      setMeasured((prev) => {
        const sizes = { ...(prev?.key === measureKey ? prev.sizes : {}) };
        for (const entry of entries) {
          const id = idByElement.get(entry.target);
          const box = entry.borderBoxSize?.[0];
          if (!id || !box) continue;
          sizes[id] = { width: Math.round(box.inlineSize), height: Math.round(box.blockSize) };
        }
        return { key: measureKey, sizes };
      });
    });
    for (const [, el] of targets) observer.observe(el, { box: "border-box" });
    return () => observer.disconnect();
  }, [measureKey, needsMeasure]);

  /** Placeholder for a Hug/Fill field: the measured size, "Mixed" when the selection differs. */
  function measuredPlaceholder(axis: "width" | "height"): string {
    if (!measured || measured.key !== measureKey) return "—";
    const values = nodeIds.map((id) => measured.sizes[id]?.[axis]);
    if (values.some((v) => v === undefined)) return "—";
    return values.every((v) => v === values[0]) ? String(values[0]) : "Mixed";
  }

  const [appearanceExtras, setAppearanceExtras] = React.useState<{ key: string; open: boolean } | null>(null);
  const appearanceExtrasSet =
    (effectiveStyle.blendMode != null && effectiveStyle.blendMode !== "normal") ||
    effectiveStyle.overflow === "hidden" ||
    Boolean(effectiveStyle.clipPath);
  const showAppearanceExtras =
    appearanceExtrasSet ||
    (appearanceExtras?.key === selectionKey ? appearanceExtras.open : false);
  const appearanceExtrasId = React.useId();
  const [sizeExtrasOpen, setSizeExtrasOpen] = React.useState(false);
  const sizeExtrasSet =
    effectiveStyle.minWidth != null ||
    effectiveStyle.minHeight != null ||
    effectiveStyle.maxWidth != null ||
    effectiveStyle.maxHeight != null ||
    effectiveStyle.aspectRatio != null;
  const showSizeExtras = sizeExtrasOpen || sizeExtrasSet;

  // ── Radius: one value, or four corners ──
  const radiusCorners = React.useMemo(() => {
    const br = effectiveStyle.borderRadius;
    const parts = typeof br === "string" ? br.trim().split(/\s+/).filter(Boolean) : null;
    const isFour = parts?.length === 4;
    const values = isFour
      ? parts!.map((v) => parseFloat(v) || 0)
      : [Number(br) || 0, Number(br) || 0, Number(br) || 0, Number(br) || 0];
    return { isFour, parts, values };
  }, [effectiveStyle.borderRadius]);

  function handleCornerChange(i: number, raw: string) {
    const next = [...radiusCorners.values];
    next[i] = parseFloat(raw) || 0;
    if (next.every((v) => v === next[0])) {
      applyImmediate({ borderRadius: next[0] }, "Set border radius");
      setRadiusIndividualMode(false);
    } else {
      applyImmediate({ borderRadius: next.join(" ") }, "Set corner radius");
    }
  }

  function handleRadiusModeChange(mode: "uniform" | "individual") {
    const brValue = effectiveStyle.borderRadius;
    if (mode === "individual") {
      const base =
        typeof brValue === "number"
          ? brValue
          : radiusCorners.isFour
            ? parseFloat(radiusCorners.parts![0]) || 0
            : parseFloat(String(brValue).split(/\s+/)[0]) || 0;
      applyImmediate({ borderRadius: `${base} ${base} ${base} ${base}` }, "Individual corner radii");
      setRadiusIndividualMode(true);
      return;
    }
    applyImmediate({ borderRadius: radiusCorners.values[0] }, "Uniform border radius");
    setRadiusIndividualMode(false);
  }

  // ── Section order follows the selection: text leads with Typography and its text fill ──
  const textFirst = nodes.every((n) => n.type === "text");

  /**
   * The override dot for a collapsed slot: a breakpoint or instance child that removed the base
   * value shows an empty header, and the dot brings the base value back.
   */
  function slotOverrideDot(label: string, keys: Array<keyof DesignNodeStyle>) {
    const overridden = keys.filter((key) => hasOverride(key));
    if (overridden.length === 0) return null;
    return <OverrideResetDot label={label} onReset={() => resetSlot(overridden, label)} />;
  }

  const hideEmptyRootTextFill =
    isCanvasRoot && primaryNode.type === "frame" && !hasTextFill;

  const textFillSection = showStylesTextColorRow && !hideEmptyRootTextFill ? (
    <InspectorSectionCluster ariaLabel="Text fill">
      <InspectorDrawerSection
        title="Text fill"
        empty={!hasTextFill}
        onEmptyClick={() => applyImmediate({ foreground: inheritedForeground() }, "Added text fill")}
        emptyDisabled={isForbiddenField("foreground")}
        actions={
          !hasTextFill ? (
            <>
              {slotOverrideDot("Text fill", ["foreground", "textGradient"])}
              <InspectorIconButton
                label="Add text fill"
                disabled={isForbiddenField("foreground")}
                onClick={() => applyImmediate({ foreground: inheritedForeground() }, "Added text fill")}
              >
                <IconPlus />
              </InspectorIconButton>
            </>
          ) : null
        }
      >
        <div className={SECTION_BODY}>
          <InspectorLayerRow
            key={paintRowKey}
            label="Text fill"
            color={textPaint.value}
            mixed={textPaint.mixed}
            documentColors={documentColors}
            colorTokens={isMultiSelect ? undefined : colorTokens}
            boundToken={boundTextToken}
            onBindToken={
              isMultiSelect
                ? undefined
                : (id, opts) => bindStyleToken("foreground", id, { burst: id === null && !opts?.immediate })
            }
            hasOverride={hasOverride("foreground") || hasOverride("textGradient")}
            onResetOverride={() => {
              const keys = (["foreground", "textGradient"] as Array<keyof DesignNodeStyle>).filter((k) =>
                hasOverride(k)
              );
              if (keys.length > 0) resetSlot(keys, "Text fill");
            }}
            disabled={isForbiddenField("foreground")}
            onChange={(c) => updateStyle({ foreground: c })}
            onHexChange={(hex) => setPaintHex("foreground", hex, "text fill")}
            onHexStart={() => beginHexEdit(["foreground"])}
            onHexRevert={revertPaintHex}
            onOpacityChange={(a) => setPaintOpacity("foreground", a, "text fill")}
            onCommit={commitPaint}
            onRemove={() =>
              clearSlot(
                hasAnyStoredTextGradient ? [...TEXT_FILL_CLEARS, { key: "textGradient" }] : TEXT_FILL_CLEARS,
                "Removed text fill"
              )
            }
            taste={tasteOf("foreground")}
            kindMenu={
              supportsTextGradient
                ? {
                    value: mixedTextFillKind ? "mixed" : textFillGradient ? "gradient" : "solid",
                    options: mixedTextFillKind
                      ? [{ value: "mixed", label: "Mixed", disabled: true }, ...FILL_KINDS]
                      : FILL_KINDS,
                    onChange: setTextFillKind,
                    ariaLabel: "Text fill type",
                  }
                : undefined
            }
            gradient={
              textFillGradient
                ? {
                    css: gradientToCss(textFillGradient),
                    text: formatGradientSummary(textFillGradient),
                  }
                : undefined
            }
            gradientSupport={
              supportsTextGradient && !mixedTextFillKind
                ? {
                    mode: textFillGradient ? "gradient" : "solid",
                    gradient: textFillGradient ?? null,
                    onModeChange: setTextFillKind,
                    onGradientChange: (textGradient) => updateStyle({ textGradient }),
                  }
                : undefined
            }
          />
          {!textFillGradient && tasteHint("foreground")}
          {textFillGradient && (
            <GradientEditor
              value={textFillGradient}
              documentColors={documentColors}
              onChange={(textGradient) => updateStyle({ textGradient })}
              onCommit={commitPaint}
            />
          )}
        </div>
      </InspectorDrawerSection>
    </InspectorSectionCluster>
  ) : null;

  function renderEffectsSection(title: "Shadow" | "Effects") {
    const shadow = title === "Shadow";
    const list = activeEffects.filter((effect) => isShadowEffect(effect) === shadow);
    const forbidden = isForbiddenField("effects");
    // Shadow and Effects share one `effects` list: the mixed note shows once, under Shadow.
    const mixedNote = shadow && isMultiSelect && comparisons?.effects?.status === "mixed";
    return (
      <InspectorSectionCluster ariaLabel={title}>
        <InspectorDrawerSection
          title={title}
          empty={list.length === 0 && !mixedNote}
          onEmptyClick={() => addEffect(shadow ? "dropShadow" : "layerBlur")}
          emptyDisabled={forbidden}
          actions={
            <InspectorIconButton
              label={shadow ? "Add shadow" : "Add effect"}
              disabled={forbidden}
              onClick={() => addEffect(shadow ? "dropShadow" : "layerBlur")}
            >
              <IconPlus />
            </InspectorIconButton>
          }
        >
          <div className={SECTION_BODY}>
            {mixedNote && (
              <div className="text-[11px] text-[var(--text-muted)]">Mixed effects across selection.</div>
            )}
            {list.map((effect, i) => {
              const name = EFFECT_NAMES[effect.type];
              const enabled = effect.enabled !== false;
              return (
                <div key={effect.id} data-effect={effect.type} className="flex flex-col gap-1.5">
                  <div className="grid grid-cols-[minmax(0,1fr)_24px_24px_24px_24px] items-center gap-[2px]">
                    <InspectorGlyphSelect
                      label={`${title} type`}
                      value={effect.type}
                      disabled={forbidden}
                      onChange={(e) => {
                        const next = createDefaultEffect(e.target.value as EffectType);
                        setEffects(
                          activeEffects.map((item) => (item.id === effect.id ? { ...next, id: effect.id } : item)),
                          "Changed effect type"
                        );
                      }}
                    >
                      {(shadow ? SHADOW_TYPES : BLUR_TYPES).map((type) => (
                        <option key={type} value={type}>
                          {EFFECT_NAMES[type][0].toUpperCase() + EFFECT_NAMES[type].slice(1)}
                        </option>
                      ))}
                    </InspectorGlyphSelect>
                    <InspectorIconButton
                      label={enabled ? `Hide ${name}` : `Show ${name}`}
                      disabled={forbidden}
                      onClick={() =>
                        setEffects(
                          activeEffects.map((item) => (item.id === effect.id ? { ...item, enabled: !enabled } : item)),
                          enabled ? `Hid ${name}` : `Showed ${name}`
                        )
                      }
                    >
                      {enabled ? <IconEye /> : <IconEyeOff />}
                    </InspectorIconButton>
                    <InspectorIconButton
                      label={`Move ${name} up`}
                      disabled={forbidden || i === 0}
                      disabledReason={forbidden ? undefined : "Already first"}
                      onClick={() => moveEffect(effect.id, "up")}
                    >
                      <IconChevronDown className="rotate-180" />
                    </InspectorIconButton>
                    <InspectorIconButton
                      label={`Move ${name} down`}
                      disabled={forbidden || i === list.length - 1}
                      disabledReason={forbidden ? undefined : "Already last"}
                      onClick={() => moveEffect(effect.id, "down")}
                    >
                      <IconChevronDown />
                    </InspectorIconButton>
                    <InspectorIconButton label={`Remove ${name}`} disabled={forbidden} onClick={() => removeEffect(effect.id)}>
                      <IconMinus />
                    </InspectorIconButton>
                  </div>

                  {isShadowEffect(effect) ? (
                    <>
                      <div className="grid grid-cols-2 gap-1.5">
                        {SHADOW_FIELDS.map(({ key, leading, label }) => (
                          <InspectorGlyphNumberField
                            key={key}
                            leading={leading}
                            label={`${name} ${label}`}
                            unit="px"
                            value={effect[key]}
                            min={key === "blur" ? 0 : undefined}
                            disabled={forbidden}
                            onChange={(e) => updateEffect(effect.id, { [key]: Number(e.target.value) || 0 } as Partial<EffectEntry>)}
                            onBlur={() => history.flush()}
                          />
                        ))}
                      </div>
                      <InspectorLayerRow
                        key={paintRowKey}
                        label={name}
                        color={effect.color}
                        documentColors={documentColors}
                        disabled={forbidden}
                        onChange={(c) => updateEffect(effect.id, { color: c } as Partial<EffectEntry>)}
                        onHexStart={() => beginHexEdit(["effects", "shadow", "blur"])}
                        onHexRevert={revertPaintHex}
                        onCommit={commitPaint}
                      />
                    </>
                  ) : (
                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] gap-1.5">
                      <InspectorGlyphNumberField
                        leading="B"
                        label={`${name} radius`}
                        unit="px"
                        value={effect.radius}
                        placeholder="8"
                        min={0}
                        disabled={forbidden}
                        onChange={(e) => updateEffect(effect.id, { radius: Number(e.target.value) || 0 } as Partial<EffectEntry>)}
                        onBlur={() => history.flush()}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </InspectorDrawerSection>
      </InspectorSectionCluster>
    );
  }

  // ── Clip mask (under Appearance) ──
  const clip = effectiveStyle.clipPath;
  const clipForbidden = isForbiddenField("clipPath");
  // The model has no "no clip" shape, so a mask from the base cannot be removed in an override.
  const clipNoneBlocked = clip ? clearBlockedReason(CLIP_CLEARS) : undefined;
  function setClipType(type: string) {
    if (type === "none") {
      // clearSlot refuses when the mask comes from the base (clipNoneBlocked).
      clearSlot(CLIP_CLEARS, "Removed clip mask");
      return;
    }
    // Keep every shape's values, so switching back restores them.
    applyImmediate(
      {
        clipPath: {
          type: type as ClipPathValue["type"],
          circle: clip?.circle ?? { radius: 50, cx: 50, cy: 50 },
          ellipse: clip?.ellipse ?? { rx: 50, ry: 50, cx: 50, cy: 50 },
          inset: clip?.inset ?? { top: 0, right: 0, bottom: 0, left: 0, borderRadius: 0 },
          polygon: clip?.polygon ?? POLYGON_PRESETS.triangle,
        },
      },
      `Clip mask ${type}`
    );
  }
  function clipField(leading: React.ReactNode, label: string, value: number, onValue: (n: number) => void, unit = "%") {
    return (
      <InspectorGlyphNumberField
        key={label}
        leading={leading}
        label={label}
        unit={unit}
        value={value}
        min={0}
        max={unit === "%" ? 100 : undefined}
        disabled={clipForbidden}
        onChange={(e) => onValue(Number(e.target.value) || 0)}
        onBlur={() => history.flush()}
      />
    );
  }
  function renderClipControls() {
    if (!clip) return null;
    if (clip.type === "circle") {
      const c = clip.circle ?? { radius: 50, cx: 50, cy: 50 };
      const set = (patch: Partial<typeof c>) => updateStyle({ clipPath: { ...clip, circle: { ...c, ...patch } } });
      return (
        <div className="grid grid-cols-3 gap-1.5" data-clip-controls="circle">
          {clipField("R", "Clip radius", c.radius, (radius) => set({ radius }))}
          {clipField("X", "Clip centre X", c.cx, (cx) => set({ cx }))}
          {clipField("Y", "Clip centre Y", c.cy, (cy) => set({ cy }))}
        </div>
      );
    }
    if (clip.type === "ellipse") {
      const el = clip.ellipse ?? { rx: 50, ry: 50, cx: 50, cy: 50 };
      const set = (patch: Partial<typeof el>) => updateStyle({ clipPath: { ...clip, ellipse: { ...el, ...patch } } });
      return (
        <div className="grid grid-cols-2 gap-1.5" data-clip-controls="ellipse">
          {clipField("Rx", "Clip radius X", el.rx, (rx) => set({ rx }))}
          {clipField("Ry", "Clip radius Y", el.ry, (ry) => set({ ry }))}
          {clipField("X", "Clip centre X", el.cx, (cx) => set({ cx }))}
          {clipField("Y", "Clip centre Y", el.cy, (cy) => set({ cy }))}
        </div>
      );
    }
    if (clip.type === "inset") {
      const ins = clip.inset ?? { top: 0, right: 0, bottom: 0, left: 0, borderRadius: 0 };
      const setSide = (side: "top" | "right" | "bottom" | "left", v: number) =>
        updateStyle({
          clipPath: {
            ...clip,
            inset: insetLinked ? { ...ins, top: v, right: v, bottom: v, left: v } : { ...ins, [side]: v },
          },
        });
      return (
        <div className="flex flex-col gap-1.5" data-clip-controls="inset">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] items-center gap-1.5">
            {clipField("T", "Clip inset top", ins.top, (v) => setSide("top", v))}
            {clipField("R", "Clip inset right", ins.right, (v) => setSide("right", v))}
            <InspectorIconButton
              label={insetLinked ? "Edit each inset side" : "Same inset on all sides"}
              pressed={insetLinked}
              disabled={clipForbidden}
              onClick={() => setInsetLinked(!insetLinked)}
            >
              {insetLinked ? <IconRatioLock /> : <IconRatioUnlink />}
            </InspectorIconButton>
            {clipField("B", "Clip inset bottom", ins.bottom, (v) => setSide("bottom", v))}
            {clipField("L", "Clip inset left", ins.left, (v) => setSide("left", v))}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] gap-1.5">
            {clipField(<IconRadius />, "Clip inset radius", ins.borderRadius ?? 0, (borderRadius) =>
              updateStyle({ clipPath: { ...clip, inset: { ...ins, borderRadius } } }), "px")}
          </div>
        </div>
      );
    }
    const points = clip.polygon ?? POLYGON_PRESETS.triangle;
    const setPoints = (next: Array<{ x: number; y: number }>) => updateStyle({ clipPath: { ...clip, polygon: next } });
    return (
      <div className="flex flex-col gap-1.5" data-clip-controls="polygon">
        <InspectorGlyphSelect
          leading="Pr"
          label="Polygon preset"
          value=""
          disabled={clipForbidden}
          onChange={(e) => {
            const preset = POLYGON_PRESETS[e.target.value];
            if (preset) applyImmediate({ clipPath: { ...clip, polygon: preset.map((p) => ({ ...p })) } }, "Clip polygon preset");
          }}
        >
          <option value="" disabled>Choose preset…</option>
          {Object.keys(POLYGON_PRESETS).map((name) => (
            <option key={name} value={name}>{name[0].toUpperCase() + name.slice(1)}</option>
          ))}
        </InspectorGlyphSelect>
        {points.map((pt, idx) => (
          <div key={idx} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] items-center gap-1.5">
            {clipField("X", `Point ${idx + 1} X`, pt.x, (x) => setPoints(points.map((p, i) => (i === idx ? { ...p, x } : p))))}
            {clipField("Y", `Point ${idx + 1} Y`, pt.y, (y) => setPoints(points.map((p, i) => (i === idx ? { ...p, y } : p))))}
            {points.length > 3 ? (
              <InspectorIconButton
                label={`Remove point ${idx + 1}`}
                disabled={clipForbidden}
                onClick={() => applyImmediate({ clipPath: { ...clip, polygon: points.filter((_, i) => i !== idx) } }, "Removed clip point")}
              >
                <IconMinus />
              </InspectorIconButton>
            ) : (
              <span aria-hidden />
            )}
          </div>
        ))}
        <button
          type="button"
          disabled={clipForbidden}
          onClick={() => applyImmediate({ clipPath: { ...clip, polygon: [...points, { x: 50, y: 50 }] } }, "Added clip point")}
          className="flex h-6 w-fit cursor-pointer items-center gap-1 rounded-[4px] px-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--accent-text)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <IconPlus size={12} />
          Add point
        </button>
      </div>
    );
  }

  const weightControl = (() => {
    const weightMixed = isMultiSelect && comparisons?.fontWeight?.status === "mixed";
    const explicitWeight = isMultiSelect
      ? (comparisons?.fontWeight?.sharedValue as number | undefined)
      : effectiveStyle.fontWeight;
    const inheritedWeight = isMultiSelect ? undefined : resolved?.fontWeight;
    const options = explicitWeight != null && !FONT_WEIGHTS.some((w) => w.value === explicitWeight)
      ? [...FONT_WEIGHTS, { value: explicitWeight, label: String(explicitWeight) }].sort((a, b) => a.value - b.value)
      : FONT_WEIGHTS;
    const weightInheritsByReset = isInstanceChild || isNonDesktop || isEditingState;
    const inheritedLabel = inheritedWeight != null
      ? FONT_WEIGHTS.find((w) => w.value === inheritedWeight)?.label ?? String(inheritedWeight)
      : null;
    const emptyWeightLabel = weightMixed || explicitWeight != null
      ? "Inherit"
      : inheritedLabel ?? "Regular";
    return (
      <InspectorGlyphSelect
        leading="Wt"
        label="Font weight"
        hasOverride={hasOverride("fontWeight")}
        onResetOverride={() => resetOverride("fontWeight")}
        value={weightMixed ? WEIGHT_MIXED : explicitWeight != null ? String(explicitWeight) : ""}
        selectClassName={cn(!weightMixed && explicitWeight == null && "text-[var(--text-muted)]")}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === WEIGHT_MIXED) return;
          if (raw === "") {
            // On a breakpoint, instance child, or interaction state, "inherit" drops the override.
            if (weightInheritsByReset) {
              if (hasOverride("fontWeight")) resetOverride("fontWeight");
              return;
            }
            applyImmediate({ fontWeight: undefined }, "Inherit font weight");
            return;
          }
          const next = Number(raw);
          if (next) applyImmediate({ fontWeight: next }, "Changed font weight");
        }}
      >
        {weightMixed && (
          <option value={WEIGHT_MIXED} disabled>
            Mixed
          </option>
        )}
        <option value="" disabled={weightInheritsByReset && !hasOverride("fontWeight")}>
          {emptyWeightLabel}
        </option>
        {options.map((w) => (
          <option key={w.value} value={String(w.value)}>
            {w.label}
          </option>
        ))}
      </InspectorGlyphSelect>
    );
  })();

  const letterSpacingControl = (
    <InspectorGlyphNumberField
      leading={<IconLetterSpacing />}
      label="Letter spacing"
      unit="px"
      value={isMultiSelect
        ? (comparisons?.letterSpacing?.sharedValue as number | "") ?? ""
        : effectiveStyle.letterSpacing ?? ""
      }
      mixed={isMultiSelect && comparisons?.letterSpacing?.status === "mixed"}
      placeholder="0"
      step={0.1}
      hasOverride={hasOverride("letterSpacing")}
      onResetOverride={() => resetOverride("letterSpacing")}
      onChange={(e) => updateStyle({ letterSpacing: Number(e.target.value) || undefined })}
      onBlur={() => history.flush()}
    />
  );

  const textDecorationControl = (
    <InspectorIconSegmented
      ariaLabel="Text decoration"
      value={
        isMultiSelect && comparisons?.textDecoration?.status === "mixed"
          ? undefined
          : effectiveStyle.textDecoration || "none"
      }
      hasOverride={hasOverride("textDecoration")}
      onResetOverride={() => resetOverride("textDecoration")}
      options={[
        { value: "none", icon: <span className="text-[11px]">None</span>, label: "No decoration" },
        { value: "underline", icon: <span className="text-[11px] underline">Under</span>, label: "Underline" },
        { value: "line-through", icon: <span className="text-[11px] line-through">Strike</span>, label: "Strikethrough" },
      ]}
      onChange={(v) => applyImmediate({ textDecoration: v }, "Changed decoration")}
    />
  );

  const typographySection = sections.showTypography ? (
    isEditingState ? (
      <InspectorSectionCluster ariaLabel="Typography">
        <InspectorDrawerSection title="Typography">
          <div className={SECTION_BODY}>
            <div className="grid grid-cols-2 gap-1.5">
              {weightControl}
              {letterSpacingControl}
            </div>
            {textDecorationControl}
          </div>
        </InspectorDrawerSection>
      </InspectorSectionCluster>
    ) : (
    <InspectorSectionCluster isFirst={textFirst} ariaLabel="Typography">
    <InspectorDrawerSection title="Typography">
      <div className={SECTION_BODY}>
        <InspectorGlyphSelect
          leading="Ff"
          label="Font"
          taste={tasteOf("fontFamily")}
          hasOverride={hasOverride("fontFamily")}
          onResetOverride={() => resetOverride("fontFamily")}
          value={isMultiSelect
            ? (comparisons?.fontFamily?.sharedValue as string | "") ?? ""
            : effectiveStyle.fontFamily || resolved?.fontFamily || ""
          }
          onChange={(e) => {
            updateStyle({ fontFamily: e.target.value || undefined });
          }}
        >
          {!effectiveStyle.fontFamily && resolved?.fontFamily ? (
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
        </InspectorGlyphSelect>

        <div
          className={cn(
            "grid gap-1.5",
            // A measured type scale keeps a token slot beside the size, in one template.
            taste.typeScale ? "grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]" : "grid-cols-2"
          )}
        >
          {weightControl}
          <InspectorGlyphNumberField
            leading="Aa"
            label="Font size"
            unit="px"
            value={isMultiSelect
              ? (comparisons?.fontSize?.sharedValue as number | "") ?? ""
              : effectiveStyle.fontSize ?? resolved?.fontSize ?? ""
            }
            mixed={isMultiSelect && comparisons?.fontSize?.status === "mixed"}
            placeholder="16"
            min={1}
            inputClassName={cn(!isMultiSelect && resolved?.isInherited.fontSize && effectiveStyle.fontSize == null && "text-[var(--text-muted)]")}
            hasOverride={hasOverride("fontSize")}
            onResetOverride={() => resetOverride("fontSize")}
            taste={tasteOf("fontSize")}
            tokenSlot={taste.typeScale}
            onChange={(e) => updateStyle({ fontSize: Number(e.target.value) || undefined })}
            onBlur={() => history.flush()}
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <InspectorGlyphNumberField
            leading={<IconLineHeight />}
            label="Line height"
            value={isMultiSelect
              ? (comparisons?.lineHeight?.sharedValue as number | "") ?? ""
              : effectiveStyle.lineHeight ?? ""
            }
            mixed={isMultiSelect && comparisons?.lineHeight?.status === "mixed"}
            placeholder="Auto"
            step={0.1}
            hasOverride={hasOverride("lineHeight")}
            onResetOverride={() => resetOverride("lineHeight")}
            onChange={(e) => updateStyle({ lineHeight: Number(e.target.value) || undefined })}
            onBlur={() => history.flush()}
          />
          {letterSpacingControl}
        </div>

        <InspectorIconSegmented
          ariaLabel="Text align"
          value={effectiveStyle.textAlign}
          hasOverride={hasOverride("textAlign")}
          onResetOverride={() => resetOverride("textAlign")}
          options={[
            { value: "left", icon: <IconTextAlignLeft />, label: "Align left" },
            { value: "center", icon: <IconTextAlignCenter />, label: "Align centre" },
            { value: "right", icon: <IconTextAlignRight />, label: "Align right" },
            { value: "justify", icon: <IconTextAlignJustify />, label: "Justify" },
          ]}
          onChange={(v) => applyImmediate({ textAlign: v }, "Changed text align")}
        />

        <div className="grid grid-cols-[1fr_1.45fr] gap-1.5">
          <InspectorIconSegmented
            ariaLabel="Font style"
            value={
              isMultiSelect && comparisons?.fontStyle?.status === "mixed"
                ? undefined
                : effectiveStyle.fontStyle || "normal"
            }
            hasOverride={hasOverride("fontStyle")}
            onResetOverride={() => resetOverride("fontStyle")}
            options={[
              { value: "normal", icon: <span className="text-[11px]">Normal</span>, label: "Normal" },
              { value: "italic", icon: <span className="text-[11px] italic">Italic</span>, label: "Italic" },
            ]}
            onChange={(v) => applyImmediate({ fontStyle: v }, "Changed font style")}
          />
          {textDecorationControl}
        </div>

        <div className="grid grid-cols-[1.45fr_1fr] gap-1.5">
          <InspectorIconSegmented
            ariaLabel="Text transform"
            value={
              isMultiSelect && comparisons?.textTransform?.status === "mixed"
                ? undefined
                : effectiveStyle.textTransform || "none"
            }
            hasOverride={hasOverride("textTransform")}
            onResetOverride={() => resetOverride("textTransform")}
            options={[
              { value: "none", icon: <span className="text-[10.5px]">Aa</span>, label: "Normal case" },
              { value: "uppercase", icon: <span className="text-[10.5px] font-medium">AA</span>, label: "Uppercase" },
              { value: "capitalize", icon: <span className="text-[10.5px]">Title</span>, label: "Capitalize" },
              { value: "lowercase", icon: <span className="text-[10.5px]">aa</span>, label: "Lowercase" },
            ]}
            onChange={(v) => applyImmediate({ textTransform: v }, "Changed text transform")}
          />
          <InspectorIconSegmented
            ariaLabel="Numeric figures"
            value={
              isMultiSelect && comparisons?.fontVariantNumeric?.status === "mixed"
                ? undefined
                : effectiveStyle.fontVariantNumeric || "normal"
            }
            hasOverride={hasOverride("fontVariantNumeric")}
            onResetOverride={() => resetOverride("fontVariantNumeric")}
            options={[
              { value: "normal", icon: <span className="text-[10.5px]">Prop</span>, label: "Proportional figures" },
              { value: "tabular-nums", icon: <span className="font-mono text-[10.5px] tabular-nums">01</span>, label: "Tabular figures" },
            ]}
            onChange={(v) => applyImmediate({ fontVariantNumeric: v }, "Changed numeric figures")}
          />
        </div>
      </div>
    </InspectorDrawerSection>
    </InspectorSectionCluster>
    )
  ) : null;

  const parentCanvasItem =
    canvasState.items.find((item) => item.id === artboard.id) ?? null;
  const editableVectorFrame: FrameItem | null = isEditableVectorFrame(parentCanvasItem)
    ? parentCanvasItem
    : null;
  const isVectorFrameRoot = Boolean(
    !isMultiSelect &&
      parentCanvasItem?.kind === "frame" &&
      primaryNode.id === parentCanvasItem.id &&
      primaryNode.children?.length === 1 &&
      primaryNode.children[0]?.type === "svg"
  );
  const vectorTargetSvgNode: DesignNode | null = !isMultiSelect
    ? primaryNode.type === "svg"
      ? primaryNode
      : isVectorFrameRoot
        ? primaryNode.children![0]!
        : null
    : null;

  const handleUpdateVectorSvgContent = (
    patch: Partial<DesignNodeContent>,
    historyLabel: string,
    burst = false
  ) => {
    if (!vectorTargetSvgNode) return;
    if (primaryNode.type === "svg") {
      updateContent(patch, historyLabel, burst);
      return;
    }
    if (burst) {
      history.begin(historyLabel);
    } else {
      history.flush();
      dispatch({ type: "PUSH_HISTORY", description: historyLabel });
    }
    dispatch({
      type: "UPDATE_NODE",
      itemId: artboard.id,
      nodeId: vectorTargetSvgNode.id,
      changes: { content: { ...vectorTargetSvgNode.content, ...patch } },
      siteContentPatch: patch,
    });
  };

  const handleUpdateVectorFrame = editableVectorFrame
    ? (changes: Partial<FrameItem>, historyLabel: string, burst = false) => {
        if (burst) {
          history.begin(historyLabel);
        } else {
          history.flush();
          dispatch({ type: "PUSH_HISTORY", description: historyLabel });
        }
        dispatch({
          type: "UPDATE_ITEM",
          itemId: editableVectorFrame.id,
          changes,
        });
      }
    : undefined;

  const hasLeadingContentSection =
    !isMultiSelect &&
    (primaryNode.type === "button" ||
      primaryNode.type === "image" ||
      primaryNode.type === "icon" ||
      primaryNode.type === "input" ||
      vectorTargetSvgNode !== null);

  const imageFitControl = (
    <div
      className={cn("flex flex-col gap-1", isForbiddenField("objectFit") && "cursor-not-allowed opacity-50")}
      title={isForbiddenField("objectFit") ? FORBIDDEN_FIELD_TITLE : undefined}
      data-inspector-segmented="Image fit"
      data-disabled={isForbiddenField("objectFit") ? "true" : undefined}
    >
      <InspectorSubLabel>Image fit</InspectorSubLabel>
      <InspectorSegmented
        value={effectiveStyle.objectFit ?? "cover"}
        options={[
          { value: "cover", label: "Cover" },
          { value: "contain", label: "Contain" },
          { value: "fill", label: "Fill" },
          { value: "none", label: "None" },
        ]}
        disabled={isForbiddenField("objectFit")}
        onChange={(v) => applyImmediate({ objectFit: v as "cover" | "contain" | "fill" }, `Set object fit ${v}`)}
      />
    </div>
  );

  const leadingContentSection = !isMultiSelect ? (
    primaryNode.type === "button" ? (
      <InspectorSectionCluster isFirst ariaLabel="Button">
        <InspectorDrawerSection title="Button">
          <div className="px-4 space-y-2 pb-3">
            <InspectorFieldRow label="Label">
              <InspectorTextInput
                aria-label="Button label"
                value={primaryNode.content?.label ?? primaryNode.content?.text ?? ""}
                placeholder="Button"
                onChange={(e) => {
                  const next = e.target.value;
                  updateContent(
                    {
                      label: next,
                      ...(primaryNode.content?.text !== undefined ? { text: next } : {}),
                    },
                    "Edited button label",
                    true
                  );
                }}
                onBlur={() => history.flush()}
              />
            </InspectorFieldRow>
            <InspectorFieldRow label="Link">
              <InspectorTextInput
                aria-label="Button link"
                value={primaryNode.content?.href ?? ""}
                placeholder="https://… or /path"
                onChange={(e) =>
                  updateContent({ href: e.target.value }, "Edited button link", true)
                }
                onBlur={() => history.flush()}
              />
            </InspectorFieldRow>
          </div>
        </InspectorDrawerSection>
      </InspectorSectionCluster>
    ) : primaryNode.type === "image" ? (
      <InspectorSectionCluster isFirst ariaLabel="Image">
        <InspectorDrawerSection title="Image">
          <div className="px-4 space-y-2 pb-3">
            <InspectorFieldRow label="Source">
              <div className="flex w-full items-center gap-1">
                <InspectorTextInput
                  aria-label="Image source"
                  className="min-w-0 flex-1"
                  value={primaryNode.content?.src ?? ""}
                  placeholder="https://…"
                  onChange={(e) =>
                    updateContent({ src: e.target.value }, "Changed image source", true)
                  }
                  onBlur={() => history.flush()}
                />
                <input
                  ref={imageFileInputRef}
                  type="file"
                  accept="image/*"
                  aria-label="Upload image file"
                  className="sr-only"
                  onChange={handleImageNodeFileUpload}
                />
                <button
                  type="button"
                  aria-label="Upload image"
                  onClick={() => imageFileInputRef.current?.click()}
                  className="h-7 shrink-0 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  Upload
                </button>
              </div>
            </InspectorFieldRow>
            {imageUploadError && (
              <p role="alert" className="text-[11px] leading-[1.4] text-[var(--destructive)]">
                {imageUploadError}
              </p>
            )}
            <InspectorFieldRow label="Alt">
              <InspectorTextInput
                aria-label="Image alt text"
                value={primaryNode.content?.alt ?? ""}
                placeholder="Describe image"
                onChange={(e) =>
                  updateContent({ alt: e.target.value }, "Edited image alt text", true)
                }
                onBlur={() => history.flush()}
              />
            </InspectorFieldRow>
            {imageFitControl}
            <InspectorFieldRow label="Link">
              <InspectorTextInput
                aria-label="Image link"
                value={primaryNode.content?.href ?? ""}
                placeholder="https://… or /path"
                onChange={(e) =>
                  updateContent({ href: e.target.value }, "Edited image link", true)
                }
                onBlur={() => history.flush()}
              />
            </InspectorFieldRow>
          </div>
        </InspectorDrawerSection>
      </InspectorSectionCluster>
    ) : primaryNode.type === "icon" ? (
      <InspectorSectionCluster isFirst ariaLabel="Icon">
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
    ) : primaryNode.type === "input" ? (
      <InspectorSectionCluster isFirst ariaLabel="Input">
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
    ) : vectorTargetSvgNode ? (
      <VectorInspectorSection
        key={vectorTargetSvgNode.id}
        svgNode={vectorTargetSvgNode}
        vectorFrame={editableVectorFrame}
        documentColors={documentColors}
        onUpdateSvgContent={handleUpdateVectorSvgContent}
        onUpdateVectorFrame={handleUpdateVectorFrame}
        onFlushHistory={() => history.flush()}
        onEditVector={
          editableVectorFrame && onEditVector
            ? () => onEditVector(editableVectorFrame.id)
            : undefined
        }
      />
    ) : null
  ) : null;

  const textContentSection =
    !isMultiSelect && primaryNode.type === "text"
      ? (() => {
          const hasAnyTextContentMeta = Boolean(
            primaryNode.content?.href ||
              primaryNode.content?.kicker ||
              primaryNode.content?.subtext
          );
          const showTextContentFields =
            hasAnyTextContentMeta ||
            (textContentOpen.key === selectionKey && textContentOpen.open);
          return (
            <InspectorSectionCluster ariaLabel="Content">
              <InspectorDrawerSection
                title="Content"
                empty={!showTextContentFields}
                actions={
                  <InspectorIconButton
                    label={
                      hasAnyTextContentMeta
                        ? "Content fields stay open while set"
                        : showTextContentFields
                          ? "Hide link, kicker and subtext"
                          : "Add link, kicker or subtext"
                    }
                    pressed={showTextContentFields}
                    disabled={hasAnyTextContentMeta}
                    disabledReason="Content fields stay open while set"
                    onClick={() =>
                      setTextContentOpen({
                        key: selectionKey,
                        open: !showTextContentFields,
                      })
                    }
                  >
                    <IconPlus />
                  </InspectorIconButton>
                }
              >
                {showTextContentFields ? (
                  <div className="px-4 space-y-2 pb-3">
                    <InspectorFieldRow label="Link">
                      <InspectorTextInput
                        aria-label="Text link"
                        value={primaryNode.content?.href ?? ""}
                        placeholder="https://… or /path"
                        onChange={(e) =>
                          updateContent({ href: e.target.value }, "Edited text link", true)
                        }
                        onBlur={() => history.flush()}
                      />
                    </InspectorFieldRow>
                    <InspectorFieldRow label="Kicker">
                      <InspectorTextInput
                        aria-label="Text kicker"
                        value={primaryNode.content?.kicker ?? ""}
                        placeholder="Eyebrow label"
                        onChange={(e) =>
                          updateContent({ kicker: e.target.value }, "Edited kicker", true)
                        }
                        onBlur={() => history.flush()}
                      />
                    </InspectorFieldRow>
                    <InspectorFieldRow label="Subtext">
                      <InspectorTextInput
                        aria-label="Text subtext"
                        value={primaryNode.content?.subtext ?? ""}
                        placeholder="Supporting caption"
                        onChange={(e) =>
                          updateContent({ subtext: e.target.value }, "Edited subtext", true)
                        }
                        onBlur={() => history.flush()}
                      />
                    </InspectorFieldRow>
                  </div>
                ) : null}
              </InspectorDrawerSection>
            </InspectorSectionCluster>
          );
        })()
      : null;

  const appearanceSection = sections.showAppearance ? (
    <InspectorSectionCluster ariaLabel="Appearance">
      <InspectorDrawerSection
        title="Appearance"
        actions={
          <InspectorIconButton
            label={
              appearanceExtrasSet
                ? "Blend mode, overflow and clip mask stay open while set"
                : showAppearanceExtras
                  ? "Hide more appearance options"
                  : "More appearance options"
            }
            expanded={showAppearanceExtras}
            controls={appearanceExtrasId}
            disabled={appearanceExtrasSet}
            disabledReason="Blend mode, overflow and clip mask stay open while any of them is set"
            onClick={() =>
              setAppearanceExtras({ key: selectionKey, open: !showAppearanceExtras })
            }
          >
            <IconPlus />
          </InspectorIconButton>
        }
      >
        <div className={SECTION_BODY}>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5">
            <InspectorGlyphNumberField
              leading={<IconOpacity />}
              label="Opacity"
              unit="%"
              value={isMultiSelect
                ? comparisons?.opacity?.sharedValue != null
                  ? Math.round((comparisons.opacity.sharedValue as number) * 100)
                  : 100
                : effectiveStyle.opacity != null ? Math.round((effectiveStyle.opacity ?? 1) * 100) : 100
              }
              mixed={isMultiSelect && comparisons?.opacity?.status === "mixed"}
              placeholder="100"
              min={0}
              max={100}
              hasOverride={hasOverride("opacity")}
              onResetOverride={() => resetOverride("opacity")}
              onChange={(e) => {
                const val = e.target.value;
                if (val === "") {
                  updateStyle({ opacity: undefined });
                } else {
                  const pct = Math.min(100, Math.max(0, Number(val)));
                  updateStyle({ opacity: pct >= 100 ? undefined : pct / 100 });
                }
              }}
              onBlur={() => history.flush()}
            />
            {primaryNode.type !== "divider" && (
              <>
                <InspectorGlyphNumberField
                  leading={radiusIndividualMode ? <IconRadiusCorners /> : <IconRadius />}
                  label="Corner radius"
                  value={
                    radiusIndividualMode
                      ? ""
                      : isMultiSelect
                        ? (comparisons?.borderRadius?.sharedValue as number | "") ?? ""
                        : boundRadiusToken !== null
                          ? boundRadiusToken.resolvedValue
                          : radiusCorners.isFour
                            ? radiusCorners.values[0] || ""
                            : effectiveStyle.borderRadius ?? ""
                  }
                  mixed={isMultiSelect && comparisons?.borderRadius?.status === "mixed"}
                  placeholder={radiusIndividualMode ? "Mixed" : "0"}
                  min={0}
                  max={999}
                  disabled={radiusIndividualMode}
                  disabledReason="Edit each corner below"
                  hasOverride={hasOverride("borderRadius")}
                  onResetOverride={() => resetOverride("borderRadius")}
                  taste={radiusIndividualMode ? undefined : tasteOf("borderRadius")}
                  onChange={(e) => updateStyle({ borderRadius: Number(e.target.value) || undefined })}
                  onBlur={() => history.flush()}
                />
                <div className="flex items-center gap-[2px]">
                  {!isMultiSelect && radiusTokens.length > 0 && (
                    <TokenBindPopover
                      label="Radius"
                      tokens={radiusTokens}
                      boundTokenId={boundRadiusTokenId}
                      disabled={isForbiddenField("borderRadius")}
                      onBind={(id) => bindStyleToken("borderRadius", id)}
                    />
                  )}
                  <InspectorIconButton
                    label={radiusIndividualMode ? "Same radius on all corners" : "Radius per corner"}
                    pressed={radiusIndividualMode}
                    onClick={() => handleRadiusModeChange(radiusIndividualMode ? "uniform" : "individual")}
                  >
                    <IconRadiusCorners />
                  </InspectorIconButton>
                </div>
              </>
            )}
          </div>
          {tasteHint("borderRadius")}

          {primaryNode.type !== "divider" && radiusIndividualMode && (
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Per-corner radius">
              {RADIUS_CORNERS.map(({ key, label }, i) => (
                <InspectorGlyphNumberField
                  key={key}
                  leading={key}
                  label={label}
                  value={radiusCorners.values[i]}
                  placeholder="0"
                  min={0}
                  max={999}
                  hasOverride={hasOverride("borderRadius")}
                  onResetOverride={() => resetOverride("borderRadius")}
                  onChange={(e) => handleCornerChange(i, e.target.value)}
                  onBlur={() => history.flush()}
                />
              ))}
            </div>
          )}

          {/* Object fit (multi-select image nodes; single-select renders inside top Image section) */}
          {!isEditingState && isMultiSelect && nodes.every((n) => n.type === "image") && imageFitControl}

          <div
            id={appearanceExtrasId}
            data-appearance-extras
            hidden={!showAppearanceExtras}
            className={cn("flex flex-col gap-2", !showAppearanceExtras && "hidden")}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] items-center gap-1.5">
              <InspectorGlyphSelect
                leading={<IconBlend />}
                label="Blend mode"
                value={effectiveStyle.blendMode ?? "normal"}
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
              </InspectorGlyphSelect>
              {!isEditingState && (
                <InspectorGlyphSelect
                  leading={<IconClip />}
                  label="Overflow"
                  value={effectiveStyle.overflow ?? "visible"}
                  hasOverride={hasOverride("overflow")}
                  onResetOverride={() => resetOverride("overflow")}
                  disabled={isForbiddenField("overflow")}
                  onChange={(e) => {
                    const v = e.target.value as "visible" | "hidden";
                    applyImmediate({ overflow: v }, v === "hidden" ? "Clip content" : "Overflow visible");
                  }}
                >
                  <option value="visible">Visible</option>
                  <option value="hidden">Clip</option>
                </InspectorGlyphSelect>
              )}
            </div>

            {/* Clip mask: a shape the layer is cut to */}
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] items-center gap-1.5">
              <InspectorGlyphSelect
                leading={<IconClip />}
                label="Clip mask"
                value={clip?.type ?? "none"}
                hasOverride={hasOverride("clipPath")}
                onResetOverride={() => resetOverride("clipPath")}
                disabled={clipForbidden}
                onChange={(e) => setClipType(e.target.value)}
                className="col-span-2"
                title={clipNoneBlocked}
              >
                <option value="none" disabled={Boolean(clipNoneBlocked)}>
                  {clipNoneBlocked
                    ? `No clip mask (set ${isEditingState ? "in Default state" : isInstanceChild ? "by the master" : "on desktop"})`
                    : "No clip mask"}
                </option>
                <option value="circle">Circle</option>
                <option value="ellipse">Ellipse</option>
                <option value="inset">Inset</option>
                <option value="polygon">Polygon</option>
              </InspectorGlyphSelect>
            </div>
            {renderClipControls()}
          </div>
        </div>
      </InspectorDrawerSection>
    </InspectorSectionCluster>
  ) : null;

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
          <div className="text-[12px] font-medium text-amber-700 dark:text-amber-300">Master updated</div>
          <div className="text-[11px] text-amber-700/80 dark:text-amber-300/80 mt-0.5">Some overrides may no longer apply.</div>
          <div className="flex gap-2 mt-2">
            <button
              type="button"
              onClick={handleAcceptUpdate}
              className="h-7 text-[12px] text-amber-700 dark:text-amber-300 border border-amber-500/40 rounded-[4px] px-2 hover:bg-amber-500/15 transition-colors cursor-pointer"
            >
              Accept Update
            </button>
            <button
              type="button"
              onClick={handleDetach}
              className="h-7 text-[12px] text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
            >
              Detach
            </button>
          </div>
        </div>
      )}

      {/* ── Interaction state switcher (Default | Hover | Pressed | Focus) ── */}
      <StateSwitcherBar
        activeState={activeInteractionState}
        definedStates={definedStates}
        onChangeState={(nextState) => dispatch({ type: "SET_INTERACTION_STATE", state: nextState })}
        onResetState={handleResetState}
        hasOverrideForActiveState={hasOverrideForActiveState}
        outlineColor={effectiveStyle.outlineColor}
        outlineWidth={effectiveStyle.outlineWidth}
        outlineOffset={effectiveStyle.outlineOffset}
        onChangeOutline={handleChangeFocusOutline}
        onFlushOutlineHistory={() => history.flush()}
        onResetOutline={() =>
          resetSlot(["outlineColor", "outlineWidth", "outlineOffset"], "Focus ring")
        }
        onClearOutline={handleClearFocusOutline}
        hasOutlineOverride={
          hasOverride("outlineColor") || hasOverride("outlineWidth") || hasOverride("outlineOffset")
        }
      />

      <div className="space-y-0">
        {!isEditingState && leadingContentSection}
        {!isEditingState && textFirst && typographySection}
        {!isEditingState && textContentSection}
        {!isEditingState && (
        <InspectorSectionCluster isFirst={!textFirst && !hasLeadingContentSection} ariaLabel="Frame">
      {/* ── POSITION ─────────────────────────────────────────────────── */}
      {(showPositionXY || sections.showSize || !isCanvasRoot) && (
        <InspectorDrawerSection title="Position">
          <div className={SECTION_BODY}>
            {(showPositionXY || sections.showSize) && (
              <div className="grid grid-cols-3 gap-1.5">
                {/* Flow children have no X/Y: the Flow/Breakout toggle below says why. */}
                {showPositionXY && (
                  <InspectorGlyphNumberField
                    leading="X"
                    label="X"
                    value={useCanvasPosition ? Math.round(canvasPosition!.x) : effectiveStyle.x ?? 0}
                    placeholder="0"
                    hasOverride={!useCanvasPosition && hasOverride("x")}
                    onResetOverride={useCanvasPosition ? undefined : () => resetOverride("x")}
                    disabled={useCanvasPosition ? false : isForbiddenField("x")}
                    onChange={(e) => {
                      const nextX = Number(e.target.value) || 0;
                      if (useCanvasPosition) {
                        history.begin(`Moved ${primaryNode.type}`);
                        onMoveCanvasItem!(nextX, canvasPosition!.y);
                      } else {
                        updateStyle({ x: nextX });
                      }
                    }}
                    onBlur={() => history.flush()}
                  />
                )}
                {showPositionXY && (
                  <InspectorGlyphNumberField
                    leading="Y"
                    label="Y"
                    value={useCanvasPosition ? Math.round(canvasPosition!.y) : effectiveStyle.y ?? 0}
                    placeholder="0"
                    hasOverride={!useCanvasPosition && hasOverride("y")}
                    onResetOverride={useCanvasPosition ? undefined : () => resetOverride("y")}
                    disabled={useCanvasPosition ? false : isForbiddenField("y")}
                    onChange={(e) => {
                      const nextY = Number(e.target.value) || 0;
                      if (useCanvasPosition) {
                        history.begin(`Moved ${primaryNode.type}`);
                        onMoveCanvasItem!(canvasPosition!.x, nextY);
                      } else {
                        updateStyle({ y: nextY });
                      }
                    }}
                    onBlur={() => history.flush()}
                  />
                )}
                {/* Rotation shows where the old Transform › Rotate row did (sections.showSize). */}
                {sections.showSize && (
                  <InspectorGlyphNumberField
                    leading={<IconRotation />}
                    label="Rotation"
                    unit="°"
                    value={effectiveStyle.transform?.rotate ?? 0}
                    placeholder="0"
                    hasOverride={hasRotateOverride}
                    onResetOverride={resetRotateOverride}
                    disabled={isForbiddenField("transform")}
                    onChange={(e) => updateTransform({ rotate: Number(e.target.value) || 0 })}
                    onBlur={() => history.flush()}
                  />
                )}
              </div>
            )}

            {!isCanvasRoot && (
              <div
                className={cn(isForbiddenField("position") && "cursor-not-allowed opacity-50")}
                title={isForbiddenField("position") ? FORBIDDEN_FIELD_TITLE : undefined}
                data-inspector-segmented="Position mode"
                data-disabled={isForbiddenField("position") ? "true" : undefined}
              >
                <InspectorSegmented
                  value={isBreakout ? "absolute" : "relative"}
                  options={[
                    { value: "relative", label: "Flow" },
                    { value: "absolute", label: "Breakout" },
                  ]}
                  onChange={togglePositionMode}
                  disabled={isForbiddenField("position")}
                />
              </div>
            )}

            {!isCanvasRoot && isBreakout && (
              <>
                <div className="grid grid-cols-3 gap-1.5">
                  <InspectorGlyphNumberField
                    leading="Z"
                    label="Z-index"
                    value={effectiveStyle.zIndex ?? 1}
                    placeholder="1"
                    min={0}
                    hasOverride={hasOverride("zIndex")}
                    onResetOverride={() => resetOverride("zIndex")}
                    disabled={isForbiddenField("zIndex")}
                    onChange={(e) => updateStyle({ zIndex: Number(e.target.value) || undefined })}
                    onBlur={() => history.flush()}
                  />
                </div>
                <ConstraintsControl
                  value={effectiveStyle.constraints ?? DEFAULT_NODE_CONSTRAINTS}
                  mixed={isMultiSelect && comparisons?.constraints?.status === "mixed"}
                  mixedHorizontal={isMultiSelect && comparisons?.constraintsHorizontal?.status === "mixed"}
                  mixedVertical={isMultiSelect && comparisons?.constraintsVertical?.status === "mixed"}
                  disabled={isForbiddenField("constraints")}
                  disabledReason={instanceFieldReason("constraints")}
                  hasOverride={hasOverride("constraints")}
                  onResetOverride={() => resetOverride("constraints")}
                  onChange={(partial) => {
                    if (!isMultiSelect) {
                      const cur = effectiveStyle.constraints ?? DEFAULT_NODE_CONSTRAINTS;
                      const next: NodeConstraints = {
                        horizontal: partial.horizontal ?? cur.horizontal,
                        vertical: partial.vertical ?? cur.vertical,
                      };
                      applyImmediate(
                        { constraints: isDefaultConstraints(next) ? undefined : next },
                        "Changed constraints"
                      );
                      return;
                    }
                    const writes = nodes
                      .map((node) => {
                        const cur =
                          resolveEffectiveStyle(node, breakpoint).constraints ??
                          DEFAULT_NODE_CONSTRAINTS;
                        const next: NodeConstraints = {
                          horizontal: partial.horizontal ?? cur.horizontal,
                          vertical: partial.vertical ?? cur.vertical,
                        };
                        if (next.horizontal === cur.horizontal && next.vertical === cur.vertical) {
                          return null;
                        }
                        const rawPatch: Partial<DesignNodeStyle> = {
                          constraints: isDefaultConstraints(next) ? undefined : next,
                        };
                        const allowed = allowedPatch(rawPatch);
                        if (!allowed || !writeChanges(allowed, node)) return null;
                        return { node, patch: allowed };
                      })
                      .filter(
                        (w): w is { node: DesignNode; patch: Partial<DesignNodeStyle> } =>
                          w !== null
                      );
                    if (writes.length === 0) return;
                    history.flush();
                    dispatch({ type: "PUSH_HISTORY", description: "Changed constraints" });
                    for (const { node, patch } of writes) writeNodeStyle(node, patch);
                  }}
                />
              </>
            )}
          </div>
        </InspectorDrawerSection>
      )}

      {/* ── SIZE ──────────────────────────────────────────────────────── */}
      {sections.showSize && (
        <InspectorDrawerSection
          title="Size"
          actions={
            <InspectorIconButton
              label={
                sizeExtrasSet
                  ? "Min, max and ratio stay open while set"
                  : showSizeExtras
                    ? "Hide min, max and ratio"
                    : "Min, max and ratio"
              }
              pressed={showSizeExtras}
              disabled={sizeExtrasSet}
              disabledReason="Min, max and ratio stay open while any of them is set"
              onClick={() => setSizeExtrasOpen((open) => !open)}
            >
              <IconPlus />
            </InspectorIconButton>
          }
        >
          <div className={SECTION_BODY}>
            {/* W and H: one field each, Fixed/Hug/Fill in the unit menu, ratio lock beside */}
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] items-center gap-1.5">
              {(["width", "height"] as const).map((axis) => {
                const mode = getSizingMode(effectiveStyle[axis]);
                const comparison = comparisons?.[axis];
                return (
                  <InspectorGlyphNumberField
                    key={axis}
                    leading={axis === "width" ? "W" : "H"}
                    label={axis === "width" ? "Width" : "Height"}
                    unitMenu={{
                      value: mode,
                      options: SIZING_OPTIONS,
                      onChange: (next) => setSizingMode(axis, next as SizingMode),
                      ariaLabel: axis === "width" ? "Width sizing" : "Height sizing",
                    }}
                    value={
                      mode !== "fixed"
                        ? ""
                        : isMultiSelect
                          ? (comparison?.sharedValue as number | "") ?? ""
                          : (effectiveStyle[axis] as number)
                    }
                    mixed={isMultiSelect && comparison?.status === "mixed"}
                    placeholder={mode === "fixed" ? "0" : measuredPlaceholder(axis)}
                    min={0}
                    scrubOrigin={() => measureNodeSize(axis)}
                    hasOverride={hasOverride(axis)}
                    onResetOverride={() => resetOverride(axis)}
                    disabled={isForbiddenField(axis)}
                    onChange={(e) => {
                      const next = Number(e.target.value) || 0;
                      const ratio = whRatioRef.current;
                      if (whLocked && ratio != null) {
                        updateStyle(
                          axis === "width"
                            ? { width: next, height: Math.max(0, Math.round(next * ratio)) }
                            : { height: next, width: Math.max(0, Math.round(next / ratio)) }
                        );
                      } else {
                        updateStyle({ [axis]: next });
                      }
                    }}
                    onBlur={() => history.flush()}
                  />
                );
              })}
              <InspectorIconButton
                label={whLocked ? "Unlock width and height" : "Lock width and height proportion"}
                pressed={whLocked}
                onClick={() => {
                  if (!whLocked) {
                    const w = typeof effectiveStyle.width === "number" ? effectiveStyle.width : null;
                    const h = typeof effectiveStyle.height === "number" ? effectiveStyle.height : null;
                    whRatioRef.current = w != null && h != null && w > 0 ? h / w : null;
                  }
                  setWhLocked((v) => !v);
                }}
              >
                {whLocked ? <IconRatioLock /> : <IconRatioUnlink />}
              </InspectorIconButton>
            </div>

            {showSizeExtras && (
              <>
                <InspectorSubLabel>Min</InspectorSubLabel>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] gap-1.5">
                  {(["minWidth", "minHeight"] as const).map((prop) => (
                    <InspectorGlyphTextField
                      key={prop}
                      leading={prop === "minWidth" ? "W" : "H"}
                      label={prop === "minWidth" ? "Min width" : "Min height"}
                      value={effectiveStyle[prop] != null ? String(effectiveStyle[prop]) : ""}
                      placeholder="—"
                      hasOverride={hasOverride(prop)}
                      onResetOverride={() => resetOverride(prop)}
                      onChange={(e) => updateStyle({ [prop]: parseSizeLimit(e.target.value) })}
                      onBlur={(e) => {
                        const v = e.target.value;
                        const noun = prop === "minWidth" ? "min width" : "min height";
                        applyImmediate(
                          { [prop]: parseSizeLimit(v) },
                          v === "" ? `Remove ${noun}` : `Set ${noun} ${v}`
                        );
                      }}
                    />
                  ))}
                </div>
                <InspectorSubLabel>Max</InspectorSubLabel>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] gap-1.5">
                  {(["maxWidth", "maxHeight"] as const).map((prop) => (
                    <InspectorGlyphTextField
                      key={prop}
                      leading={prop === "maxWidth" ? "W" : "H"}
                      label={prop === "maxWidth" ? "Max width" : "Max height"}
                      value={effectiveStyle[prop] != null ? String(effectiveStyle[prop]) : ""}
                      placeholder="none"
                      disabled={isForbiddenField(prop)}
                      disabledReason={instanceFieldReason(prop)}
                      hasOverride={hasOverride(prop)}
                      onResetOverride={() => resetOverride(prop)}
                      onChange={(e) => updateStyle({ [prop]: parseSizeLimit(e.target.value) })}
                      onBlur={(e) => {
                        const v = e.target.value;
                        const noun = prop === "maxWidth" ? "max width" : "max height";
                        applyImmediate(
                          { [prop]: parseSizeLimit(v) },
                          v === "" ? `Remove ${noun}` : `Set ${noun} ${v}`
                        );
                      }}
                    />
                  ))}
                </div>
                <InspectorSubLabel>Aspect ratio</InspectorSubLabel>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] gap-1.5">
                  <InspectorGlyphSelect
                    leading="R"
                    label="Aspect ratio"
                    value={String(effectiveStyle.aspectRatio ?? "")}
                    hasOverride={hasOverride("aspectRatio")}
                    onResetOverride={() => resetOverride("aspectRatio")}
                    onChange={(e) => {
                      const v = e.target.value;
                      applyImmediate({ aspectRatio: v === "" ? undefined : v }, `Set aspect ratio ${v || "auto"}`);
                    }}
                  >
                    <option value="">Auto</option>
                    <option value="16/9">16:9</option>
                    <option value="4/3">4:3</option>
                    <option value="1">1:1</option>
                    <option value="9/16">9:16</option>
                    <option value="3/2">3:2</option>
                  </InspectorGlyphSelect>
                </div>
              </>
            )}
          </div>
        </InspectorDrawerSection>
      )}
        </InspectorSectionCluster>
        )}

      {/* ── LAYOUT (mode, alignment, gap, grid, padding) ──────────────── */}
      {!isEditingState && (sections.showSpacing || sections.showLayout) && (
        <InspectorSectionCluster ariaLabel="Layout">
          <LayoutSection
            style={layoutStyle}
            showLayout={sections.showLayout}
            showPadding={sections.showSpacing}
            selectionKey={`${artboard.id}/${nodeIds.join(",")}`}
            applyImmediate={applyImmediate}
            applyDerived={applyDerived}
            isBreakpoint={isNonDesktop}
            updateStyle={updateStyle}
            updatePaddingPatch={updatePaddingPatch}
            historyFlush={() => history.flush()}
            hasOverride={hasOverride}
            resetOverride={resetOverride}
            isForbiddenField={isForbiddenField}
            showFlexChildControls={showFlexChildControls}
            taste={
              taste === NO_TASTE
                ? undefined
                : {
                    field: tasteOf,
                    spacingScale: taste.spacingScale,
                    isSection,
                    paddingHint: tasteHint(["paddingTop", "paddingBottom"]),
                  }
            }
            spacingTokens={isMultiSelect ? undefined : spacingTokens}
            boundGapTokenId={boundGapTokenId}
            boundPaddingTokenId={boundPaddingTokenId}
            onBindGapToken={isMultiSelect ? undefined : (id) => bindStyleToken("gap", id)}
            onBindPaddingToken={isMultiSelect ? undefined : (id) => bindStyleToken("padding", id)}
          />
        </InspectorSectionCluster>
      )}

      {/* ── TYPOGRAPHY (text + button): first for text, after Layout otherwise ── */}
      {!isEditingState && !textFirst && typographySection}

      {/* ── APPEARANCE (opacity, radius, blend, overflow, clip mask) ──────────────────────── */}
      {!isEditingState && appearanceSection}

      {/* ── FILL ROWS (fill, text fill, border) — one colour slot each ──── */}
      {!isEditingState && textFirst && textFillSection}
      {sections.showFill && (
        <InspectorSectionCluster isFirst={isEditingState} ariaLabel="Fill">
          <InspectorDrawerSection
            title="Fill"
            empty={!hasFill && (isEditingState || primaryNode.type !== "frame")}
            onEmptyClick={() => applyImmediate({ background: DEFAULT_FILL }, "Added fill")}
            emptyDisabled={isForbiddenField("background")}
            actions={
              !hasFill ? (
                <>
                  {slotOverrideDot("Fill", ["background", "gradient", "shader"])}
                  <InspectorIconButton
                    label="Add fill"
                    disabled={isForbiddenField("background")}
                    onClick={() => applyImmediate({ background: DEFAULT_FILL }, "Added fill")}
                  >
                    <IconPlus />
                  </InspectorIconButton>
                </>
              ) : null
            }
          >
            <div className={SECTION_BODY}>
              {hasFill && (
                <InspectorLayerRow
                  key={paintRowKey}
                  label="Fill"
                  color={fillPaint.value}
                  mixed={fillPaint.mixed}
                  documentColors={documentColors}
                  colorTokens={isMultiSelect ? undefined : colorTokens}
                  boundToken={boundFillToken}
                  onBindToken={
                    isMultiSelect
                      ? undefined
                      : (id, opts) => bindStyleToken("background", id, { burst: id === null && !opts?.immediate })
                  }
                  hasOverride={hasOverride("background") || hasOverride("gradient") || hasOverride("shader")}
                  onResetOverride={() => {
                    if (editingState) {
                      const keys = (["background", "gradient"] as Array<keyof DesignNodeStyle>).filter((k) =>
                        hasOverride(k)
                      );
                      if (keys.length > 0) resetSlot(keys, "Fill");
                      return;
                    }
                    if (hasOverride("background")) resetOverride("background");
                    if (hasOverride("gradient")) resetOverride("gradient");
                    if (hasOverride("shader")) resetOverride("shader");
                  }}
                  disabled={isForbiddenField("background")}
                  onChange={(c) => updateStyle({ background: c })}
                  onHexChange={(hex) => setPaintHex("background", hex, "fill")}
                  onHexStart={() => beginHexEdit(["background"])}
                  onHexRevert={revertPaintHex}
                  onOpacityChange={(a) => setPaintOpacity("background", a, "fill")}
                  onCommit={commitPaint}
                  taste={tasteOf("background")}
                  onRemove={() =>
                    clearSlot(
                      anyShader || hasAnyStoredShader ? [...FILL_CLEARS, { key: "shader" }] : FILL_CLEARS,
                      "Removed fill"
                    )
                  }
                  removeDisabledReason={fillRemoveBlocked}
                  kindMenu={{
                    value: mixedFillKind ? "mixed" : fillShader ? "shader" : fillGradient ? "gradient" : "solid",
                    options: mixedFillKind
                      ? [
                          { value: "mixed", label: "Mixed", disabled: true },
                          ...(supportsShaderFill ? SURFACE_FILL_KINDS : FILL_KINDS).map((option) => ({
                            ...option,
                            disabled:
                              (option.value === "solid" || option.value === "shader") &&
                              Boolean(solidBlocked),
                          })),
                        ]
                      : supportsShaderFill
                        ? SURFACE_FILL_KINDS
                        : FILL_KINDS,
                    onChange: setFillKind,
                    ariaLabel: "Fill type",
                    disabledReason: mixedFillKind ? undefined : solidBlocked,
                  }}
                  gradient={
                    fillGradient
                      ? {
                          css: gradientToCss(fillGradient),
                          text: formatGradientSummary(fillGradient),
                        }
                      : undefined
                  }
                  shader={
                    fillShader
                      ? {
                          css: shaderToFallbackCss(fillShader, variableStore),
                          text: formatShaderSummary(fillShader),
                        }
                      : undefined
                  }
                  gradientSupport={
                    mixedFillKind
                      ? undefined
                      : {
                          mode: fillGradient ? "gradient" : "solid",
                          gradient: fillGradient ?? null,
                          onModeChange: setFillKind,
                          onGradientChange: (gradient) => updateStyle({ gradient }),
                          solidDisabledReason: fillGradient ? solidBlocked : undefined,
                        }
                  }
                  shaderSupport={
                    supportsShaderFill && !mixedFillKind
                      ? {
                          active: Boolean(fillShader),
                          shader: fillShader ?? null,
                          onSelectShaderMode: () => setFillKind("shader"),
                          onShaderChange: handleShaderChange,
                          disabledReason: fillGradient ? solidBlocked : undefined,
                        }
                      : undefined
                  }
                />
              )}
              {hasFill && !fillGradient && !fillShader && tasteHint("background")}
              {fillGradient && (
                <GradientEditor
                  value={fillGradient}
                  documentColors={documentColors}
                  onChange={(gradient) => updateStyle({ gradient })}
                  onCommit={() => history.flush()}
                />
              )}
              {fillShader && (
                <ShaderEditor
                  shader={fillShader}
                  variableStore={variableStore}
                  colorTokens={isMultiSelect ? undefined : colorTokens}
                  documentColors={documentColors}
                  disabled={isForbiddenField("background") || isForbiddenField("shader")}
                  onChange={handleShaderChange}
                  onCommit={() => history.flush()}
                />
              )}

              {/* Image fill (frame only): coverImage keeps its editor, reached from the Fill section */}
              {!isEditingState && primaryNode.type === "frame" && (
                !effectiveStyle.coverImage ? (
                  <div className="flex h-7 items-center justify-between rounded-[6px] px-1.5 -mx-1.5 transition-colors hover:bg-[var(--inspector-surface)]">
                    <button
                      type="button"
                      disabled={isForbiddenField("coverImage")}
                      onClick={() => applyImmediate({ coverImage: "https://", coverSize: "cover" }, "Added cover image")}
                      className="flex h-7 min-w-0 flex-1 cursor-pointer items-center text-left text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Image
                    </button>
                    <InspectorIconButton
                      label="Add image fill"
                      disabled={isForbiddenField("coverImage")}
                      onClick={() => applyImmediate({ coverImage: "https://", coverSize: "cover" }, "Added cover image")}
                    >
                      <IconPlus />
                    </InspectorIconButton>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5" data-image-fill>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_24px] items-center gap-1">
                      <InspectorGlyphTextField
                        leading={<IconImageHorizon />}
                        label="Image URL"
                        value={effectiveStyle.coverImage || ""}
                        placeholder="https://..."
                        hasOverride={hasOverride("coverImage")}
                        onResetOverride={() => resetOverride("coverImage")}
                        disabled={isForbiddenField("coverImage")}
                        onChange={(e) => updateStyle({ coverImage: e.target.value || undefined })}
                        onBlur={() => history.flush()}
                      />
                      <input
                        ref={coverFileInputRef}
                        type="file"
                        accept="image/*"
                        aria-label="Upload cover image file"
                        className="sr-only"
                        disabled={isForbiddenField("coverImage")}
                        onChange={handleCoverImageFileUpload}
                      />
                      <button
                        type="button"
                        aria-label="Upload cover image"
                        disabled={isForbiddenField("coverImage")}
                        onClick={() => coverFileInputRef.current?.click()}
                        className="h-7 shrink-0 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Upload
                      </button>
                      <InspectorIconButton
                        label="Remove image fill"
                        disabled={isForbiddenField("coverImage")}
                        onClick={() =>
                          applyImmediate(
                            {
                              coverImage: undefined,
                              coverSize: undefined,
                              coverPosition: undefined,
                              scrimEnabled: undefined,
                              scrimColor: undefined,
                              scrimOpacity: undefined,
                            },
                            "Removed cover image"
                          )
                        }
                      >
                        <IconMinus />
                      </InspectorIconButton>
                    </div>
                    {coverUploadError && (
                      <p role="alert" className="text-[11px] leading-[1.4] text-[var(--destructive)]">
                        {coverUploadError}
                      </p>
                    )}

                    {effectiveStyle.coverImage !== "https://" && (
                      <div className="h-[60px] w-full overflow-hidden rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)]">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={effectiveStyle.coverImage}
                          alt=""
                          className="h-full w-full object-cover"
                          onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5">
                      <InspectorGlyphSelect
                        leading="Sz"
                        label="Image size"
                        value={effectiveStyle.coverSize || "cover"}
                        hasOverride={hasOverride("coverSize")}
                        onResetOverride={() => resetOverride("coverSize")}
                        disabled={isForbiddenField("coverSize")}
                        onChange={(e) => applyImmediate({ coverSize: e.target.value as "cover" | "contain" }, "Changed cover size")}
                      >
                        <option value="cover">Cover</option>
                        <option value="contain">Contain</option>
                      </InspectorGlyphSelect>
                      <InspectorGlyphTextField
                        leading="Ps"
                        label="Image position"
                        value={effectiveStyle.coverPosition || ""}
                        placeholder="center"
                        hasOverride={hasOverride("coverPosition")}
                        onResetOverride={() => resetOverride("coverPosition")}
                        disabled={isForbiddenField("coverPosition")}
                        onChange={(e) => updateStyle({ coverPosition: e.target.value || undefined })}
                        onBlur={() => history.flush()}
                      />
                    </div>

                    {/* Scrim over the image */}
                    {effectiveStyle.coverImage !== "https://" && (
                      <div
                        className={cn("flex items-center gap-1.5", isForbiddenField("scrimEnabled") && "cursor-not-allowed opacity-50")}
                        title={isForbiddenField("scrimEnabled") ? FORBIDDEN_FIELD_TITLE : undefined}
                        data-inspector-field="Scrim toggle"
                        data-disabled={isForbiddenField("scrimEnabled") ? "true" : undefined}
                      >
                        <label className="flex h-6 shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                          <input
                            type="checkbox"
                            aria-label="Scrim"
                            checked={!!effectiveStyle.scrimEnabled}
                            disabled={isForbiddenField("scrimEnabled")}
                            onChange={(e) => {
                              if (e.target.checked) {
                                applyImmediate(
                                  { scrimEnabled: true, scrimColor: effectiveStyle.scrimColor ?? "#000000", scrimOpacity: effectiveStyle.scrimOpacity ?? 40 },
                                  "Enable scrim"
                                );
                              } else {
                                applyImmediate({ scrimEnabled: false }, "Disable scrim");
                              }
                            }}
                            className="h-3.5 w-3.5 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
                          />
                          Scrim
                        </label>
                        {effectiveStyle.scrimEnabled && (
                          <div className="min-w-0 flex-1">
                            <InspectorLayerRow
                              label="Scrim"
                              color={(() => {
                                const raw = effectiveStyle.scrimColor ?? "#000000";
                                const parsed = parsePaint(raw);
                                // A CSS name ("black") shows as written; its opacity stays scrimOpacity.
                                return parsed ? formatPaint(parsed.hex, (effectiveStyle.scrimOpacity ?? 40) / 100) : raw;
                              })()}
                              documentColors={documentColors}
                              disabled={isForbiddenField("scrimColor")}
                              onChange={(c) => {
                                const parsed = parsePaint(c);
                                if (!parsed) return;
                                updateStyle({ scrimColor: `#${parsed.hex}`, scrimOpacity: Math.round(parsed.alpha * 100) });
                              }}
                              onHexStart={() => beginHexEdit(["scrimColor", "scrimOpacity"])}
                              onHexRevert={revertPaintHex}
                              onCommit={commitPaint}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}

      {isEditingState && textFillSection}

      {primaryNode.type === "divider" && !isMultiSelect ? (
        <InspectorSectionCluster isFirst={isEditingState && !sections.showFill && !textFillSection} ariaLabel="Line">
          <InspectorDrawerSection title="Line">
            <div className={SECTION_BODY}>
              <InspectorLayerRow
                key={paintRowKey}
                label="Line"
                color={borderPaint.value || DEFAULT_DIVIDER_LINE}
                documentColors={documentColors}
                colorTokens={colorTokens}
                boundToken={boundBorderToken}
                onBindToken={(id, opts) => bindStyleToken("borderColor", id, { burst: id === null && !opts?.immediate })}
                hasOverride={hasOverride("borderColor")}
                onResetOverride={() => resetOverride("borderColor")}
                disabled={isForbiddenField("borderColor")}
                onChange={(c) => updateStyle({ borderColor: c })}
                onOpacityChange={(a) =>
                  updateStyle({ borderColor: withAlpha(borderPaint.value || DEFAULT_DIVIDER_LINE, a) ?? undefined })
                }
                onHexStart={() => beginHexEdit(["borderColor"])}
                onHexRevert={revertPaintHex}
                onCommit={commitPaint}
              />
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      ) : (
        <InspectorSectionCluster isFirst={isEditingState && !sections.showFill && !textFillSection} ariaLabel="Border">
          <InspectorDrawerSection
            title="Border"
            empty={!hasBorder}
            onEmptyClick={() => applyImmediate({ borderColor: DEFAULT_BORDER, borderWidth: 1 }, "Added border")}
            emptyDisabled={isForbiddenField("borderColor")}
            actions={
              !hasBorder ? (
                <>
                  {slotOverrideDot("Border", ["borderColor", "borderWidth"])}
                  <InspectorIconButton
                    label="Add border"
                    disabled={isForbiddenField("borderColor")}
                    onClick={() => applyImmediate({ borderColor: DEFAULT_BORDER, borderWidth: 1 }, "Added border")}
                  >
                    <IconPlus />
                  </InspectorIconButton>
                </>
              ) : null
            }
          >
            <div className={SECTION_BODY}>
              <InspectorLayerRow
                key={paintRowKey}
                label="Border"
                color={borderPaint.value}
                mixed={borderPaint.mixed}
                documentColors={documentColors}
                colorTokens={isMultiSelect ? undefined : colorTokens}
                boundToken={boundBorderToken}
                onBindToken={
                  isMultiSelect
                    ? undefined
                    : (id, opts) => bindStyleToken("borderColor", id, { burst: id === null && !opts?.immediate })
                }
                hasOverride={hasOverride("borderColor")}
                onResetOverride={() => resetOverride("borderColor")}
                disabled={isForbiddenField("borderColor")}
                onChange={(c) => updateStyle({ borderColor: c })}
                onHexChange={(hex) => setPaintHex("borderColor", hex, "border")}
                onHexStart={() => beginHexEdit(["borderColor"])}
                onHexRevert={revertPaintHex}
                onOpacityChange={(a) => setPaintOpacity("borderColor", a, "border")}
                onCommit={commitPaint}
                taste={tasteOf("borderColor")}
                onRemove={() => clearSlot(BORDER_CLEARS, "Removed border")}
                extra={
                  <InspectorIconButton
                    label="Border width"
                    expanded={borderExtrasOpen}
                    controls={borderExtrasId}
                    onClick={() => setBorderExtras({ key: selectionKey, open: !borderExtrasOpen })}
                  >
                    <IconChevronDown className={cn("transition-transform", !borderExtrasOpen && "-rotate-90")} />
                  </InspectorIconButton>
                }
              />
              {tasteHint("borderColor")}
              {borderExtrasOpen && (
                <div id={borderExtrasId} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_24px] gap-1.5" data-border-extras>
                  <InspectorGlyphNumberField
                    leading={<IconDividerLine />}
                    label="Border width"
                    unit="px"
                    value={
                      isMultiSelect
                        ? (comparisons?.borderWidth?.sharedValue as number | "") ?? ""
                        : effectiveStyle.borderWidth ?? 1
                    }
                    mixed={isMultiSelect && comparisons?.borderWidth?.status === "mixed"}
                    placeholder="1"
                    min={0}
                    max={20}
                    hasOverride={hasOverride("borderWidth")}
                    onResetOverride={() => resetOverride("borderWidth")}
                    disabled={isForbiddenField("borderWidth")}
                    onChange={(e) => {
                      const n = e.target.value.trim() === "" ? NaN : Number(e.target.value);
                      updateStyle({ borderWidth: Number.isFinite(n) ? n : undefined });
                    }}
                    onBlur={() => history.flush()}
                  />
                  {/* The model stores no border style; the renderer always draws solid. */}
                  <span
                    className="flex h-7 items-center px-1.5 text-[12px] text-[var(--text-muted)]"
                    title="Borders render solid; the design model has no border style"
                  >
                    Solid
                  </span>
                </div>
              )}
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}
      {!isEditingState && !textFirst && textFillSection}
      {isEditingState && appearanceSection}

      {/* ── SHADOW and EFFECTS: one row with a + until used ──────────────── */}
      {renderEffectsSection("Shadow")}
      {renderEffectsSection("Effects")}

      {/* ── TRANSFORM (end of inspector — visual scale / origin) ───────── */}
      {sections.showSize && (
        <InspectorSectionCluster ariaLabel="Transform">
          <InspectorDrawerSection
            title="Transform"
            empty={!showTransformBody}
            onEmptyClick={() => setTransformExpanded(true)}
            emptyDisabled={isForbiddenField("transform")}
            actions={
              !showTransformBody ? (
                <InspectorIconButton
                  label="Add transform"
                  expanded={showTransformBody}
                  disabled={isForbiddenField("transform")}
                  onClick={() => setTransformExpanded(true)}
                >
                  <IconPlus />
                </InspectorIconButton>
              ) : (
                <InspectorIconButton
                  label={hasTransform ? "Reset transform" : "Collapse transform"}
                  disabled={isForbiddenField("transform")}
                  onClick={resetTransformSection}
                >
                  <IconMinus />
                </InspectorIconButton>
              )
            }
          >
            <div className="px-4 space-y-1.5 pb-3">
              {isEditingState && (
                <div className="grid grid-cols-2 gap-1.5">
                  <InspectorGlyphNumberField
                    leading={<IconRotation />}
                    label="Rotation"
                    unit="°"
                    value={effectiveStyle.transform?.rotate ?? 0}
                    placeholder="0"
                    hasOverride={hasRotateOverride}
                    onResetOverride={resetRotateOverride}
                    disabled={isForbiddenField("transform")}
                    onChange={(e) => updateTransform({ rotate: Number(e.target.value) || 0 })}
                    onBlur={() => history.flush()}
                  />
                </div>
              )}
              {/* Scale X / Y */}
              <InspectorFieldRow label="Scale">
                <div className="flex items-center gap-1">
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">X</span>
                    <InspectorNumberInput
                      aria-label="Scale X"
                      className="w-14"
                      step={0.01}
                      value={effectiveStyle.transform?.scale?.x ?? 1}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 1;
                        if (scaleLocked) {
                          updateTransform({ scale: { x: val, y: val } });
                        } else {
                          updateTransform({ scale: { x: val, y: effectiveStyle.transform?.scale?.y ?? 1 } });
                        }
                      }}
                      onBlur={() => history.flush()}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setScaleLocked(!scaleLocked)}
                    className={cn(
                      "h-7 w-7 shrink-0 flex items-center justify-center rounded-[4px] border transition-colors cursor-pointer",
                      scaleLocked
                        ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                        : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    )}
                    title={scaleLocked ? "Unlock scale" : "Lock scale"}
                  >
                    {scaleLocked ? <IconRatioLock /> : <IconRatioUnlink />}
                  </button>
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">Y</span>
                    <InspectorNumberInput
                      aria-label="Scale Y"
                      className="w-14"
                      step={0.01}
                      value={effectiveStyle.transform?.scale?.y ?? 1}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 1;
                        if (scaleLocked) {
                          updateTransform({ scale: { x: val, y: val } });
                        } else {
                          updateTransform({ scale: { x: effectiveStyle.transform?.scale?.x ?? 1, y: val } });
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
                    const currentX = effectiveStyle.transformOrigin?.x ?? 50;
                    const currentY = effectiveStyle.transformOrigin?.y ?? 50;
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

      {isEditingState && typographySection}

      {/* ── MOTION (native entrance / loop / hover transition) ────────── */}
      <MotionSection
        itemId={artboard.id}
        primaryNodeId={primaryNode.id}
        motion={effectiveStyle.motion}
        transition={effectiveStyle.transition}
        isMultiSelect={isMultiSelect}
        isMixedMotion={
          isMultiSelect &&
          nodes.some(
            (n) =>
              JSON.stringify(ownStyle(n).motion ?? null) !== JSON.stringify(effectiveStyle.motion ?? null) ||
              JSON.stringify(ownStyle(n).transition ?? null) !== JSON.stringify(effectiveStyle.transition ?? null),
          )
        }
        hasMotionOverride={hasOverride("motion")}
        hasTransitionOverride={hasOverride("transition")}
        onResetMotionOverride={() => resetOverride("motion")}
        onResetTransitionOverride={() => resetOverride("transition")}
        overrideDot={slotOverrideDot("Motion", ["motion", "transition"])}
        motionDisabled={isForbiddenField("motion")}
        transitionDisabled={isForbiddenField("transition")}
        onApplyImmediate={applyImmediate}
        onApplyDerived={applyDerived}
        onFlushHistory={() => history.flush()}
      />

      {/* ── SELECTION COLOURS (last) ─────────────────────────────────────── */}
      {!isEditingState && (selectionColorsList.length > 0 || !nodes.every((n) => n.type === "frame")) && (
        <InspectorSectionCluster ariaLabel="Selection colours">
          <InspectorDrawerSection title="Selection colours">
            <div className="flex flex-col gap-1.5 px-4 pb-3">
              {selectionColorsList.map(({ hex, key }) => (
                <div key={`${key}-${hex}`} className="flex min-h-7 items-center gap-2">
                  <span
                    className="h-[14px] w-[14px] shrink-0 rounded-[2px] border border-[var(--inspector-control-border)]"
                    style={{ backgroundColor: hex }}
                  />
                  <span className="flex-1 truncate font-mono text-[12px] uppercase tabular-nums text-[var(--text-primary)]">
                    {hex.slice(1)}
                  </span>
                  <span className="font-mono text-[12px] tabular-nums text-[var(--text-muted)]">100%</span>
                </div>
              ))}
              {selectionColorsList.length === 0 && (
                <span className="text-[12px] text-[var(--text-muted)]">No solid colours in selection</span>
              )}
            </div>
          </InspectorDrawerSection>
        </InspectorSectionCluster>
      )}
      </div>
    </div>
  );
}
