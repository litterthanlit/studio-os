// app/canvas-v1/components/ComposeDocumentViewV6.tsx
// V6 renderer — renders DesignNode trees as live HTML/CSS.
// Phase 1a: render. Phase 1b: selection + inline text editing.

"use client";

import React from "react";
import type { DesignNode, DesignNodeStyle, ComponentMaster } from "@/lib/canvas/design-node";
import { findDesignNodeById, findDesignNodeParent } from "@/lib/canvas/design-node";
import { getParent } from "@/lib/canvas/nested-selection";
import { resolveTree, computeComponentsResolveEpoch } from "@/lib/canvas/component-resolver";
import type { Breakpoint } from "@/lib/canvas/compose";
import { designStyleToCSS } from "@/lib/canvas/design-style-to-css";
import {
  variablesToCssVars,
  type BindableStyleKey,
  type DesignVariableStore,
  type TokenBindings,
} from "@/lib/canvas/design-variables";
import {
  collectTreeMotionCss,
  escapeCssAttributeValue,
  isLoopMotionPreset,
  sanitizeMotionValue,
  treeHasMotion,
  withoutMotionStyleProperties,
} from "@/lib/canvas/design-motion";
import {
  collectTreeStateCss,
  INTERACTION_STATES,
  resolveNodeStyleForState,
  treeHasInteractionStates,
  type EditorInteractionState,
} from "@/lib/canvas/interaction-states";
import { resolveEffectiveStyle } from "@/lib/canvas/breakpoint-override";
import { resolveBreakpointTree } from "@/lib/canvas/responsive-tree";
import {
  TEXT_KICKER_STYLE,
  TEXT_SUBTEXT_STYLE,
  buttonLabel,
  buttonReset,
  childWrapperStyle,
  dividerRuleStyle,
  iconStrokeWidthOf,
  iconWrapperStyle,
  inputDisplayText,
  inputShellStyle,
  inputTextSpanStyle,
  inputTypeOf,
  resolveCoverScrimBackground,
  svgWrapperStyle,
  textBlockStyle,
  toggleThumbStyle,
  toggleTrackStyle,
  withoutBorder,
} from "@/lib/canvas/node-content-style";
import { safeImageSrc } from "@/lib/security/safe-url";
import { contrastRatio, parseColor } from "@/lib/verify/color";
import { resolveIcon } from "@/lib/canvas/icon-registry";
import {
  parseSafeSvgMarkup,
  sanitizeSvgElements,
  sanitizeSvgViewBox,
  svgAttrsToReactProps,
} from "@/lib/canvas/safe-svg";
import { useDragDesignNode } from "@/app/canvas-v1/hooks/useDragDesignNode";
import { useSnapGuides } from "@/app/canvas-v1/hooks/useSnapGuides";
import { ENTER_TEXT_EDIT_MODE_EVENT } from "@/app/canvas-v1/hooks/useCanvasKeyboard";
import { DesignNodeResizeHandles } from "./DesignNodeResizeHandles";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";
import { DimensionPill } from "./DimensionPill";
import { SizingModeToast } from "./SizingModeToast";
import { SnapGuideLines } from "./SnapGuideLines";
import { Plus } from "lucide-react";
import { ComponentQuickPicker } from "./ComponentQuickPicker";
import { useRubberBandSelection } from "@/app/canvas-v1/hooks/useRubberBandSelection";
import { useFrameDraw, type FrameDrawCommitPayload } from "@/app/canvas-v1/hooks/useFrameDraw";
import { useTextPlace, type TextPlaceCommitPayload } from "@/app/canvas-v1/hooks/useTextPlace";
import { resolveInsertTargetForRawTree } from "@/lib/canvas/design-canvas-hit";
import { useCanvasReparentAltDrag } from "@/app/canvas-v1/hooks/useCanvasReparentAltDrag";
import { useNestedSelection } from "../hooks/useNestedSelection";
import { shouldCanvasHandleKey } from "../hooks/canvas-keyboard-scope";
import { NestedHoverPreview } from "./NestedHoverPreview";
import { InlineRichTextToolbar } from "./InlineRichTextToolbar";
import { ShaderFillLayer } from "./ShaderFillLayer";
import {
  applyMarkToRange,
  clearMarksInRange,
  getActiveMarksInRange,
  getEffectiveRichText,
  hasRichFormatting,
  plainTextToSpans,
  reconcileTextEditWithSpans,
  sanitizeSpanHref,
  spansToPlainText,
  spanToInlineCss,
  textGradientToCss,
  toggleBooleanMarkInRange,
  type ActiveMarksSummary,
  type TextSpan,
  type TextSpanMarkKey,
} from "@/lib/canvas/rich-text";
import {
  CANVAS_SEL_CARET,
  CANVAS_SEL_DRAG_DIM,
  CANVAS_SEL_FILL_SOFT,
  CANVAS_SEL_LABEL,
  CANVAS_SEL_LIVE,
  CANVAS_SEL_MARQUEE_BORDER,
  CANVAS_SEL_MARQUEE_FILL,
  CANVAS_SEL_PRIMARY,
  CANVAS_SEL_SECONDARY,
  CANVAS_SEL_TEXT_LIVE,
  CANVAS_SEL_TEXT_PRIMARY,
  CANVAS_SEL_TEXT_SECONDARY,
} from "@/app/canvas-v1/canvas-selection-tokens";

// ── Blank section factory for insertion ────────────────────────────────────
let _insertCounter = 0;
function createBlankDesignSection(): DesignNode {
  const id = `frame-${Date.now()}-${++_insertCounter}`;
  return {
    id,
    type: "frame",
    name: "Section",
    style: {
      width: "fill",
      height: "hug",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 24,
      padding: { top: 80, right: 40, bottom: 80, left: 40 },
    },
    children: [],
  };
}

// ── Insertion Bar ──────────────────────────────────────────────────
function V6InsertionBar({
  onInsert,
  onOpenGallery,
}: {
  onInsert: (node: DesignNode) => void;
  onOpenGallery?: () => void;
}) {
  const [hovered, setHovered] = React.useState(false);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerAnchorRect, setPickerAnchorRect] = React.useState<DOMRect | null>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);

  return (
    <div
      data-editor-overlay="true"
      className="relative flex items-center justify-center"
      style={{ height: 8 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* Dashed line */}
      <div
        className={`absolute inset-x-0 top-1/2 border-t border-dashed transition-colors transition-opacity duration-100 ${hovered ? "border-[#D1E4FC]" : "border-[#E5E5E0]"}`}
        style={{ opacity: hovered ? 0.8 : 0 }}
      />
      {/* Plus button */}
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setPickerAnchorRect(e.currentTarget.getBoundingClientRect());
          setPickerOpen(true);
        }}
        className={`relative z-10 flex h-5 w-5 items-center justify-center rounded-full bg-white transition-all duration-100 ${hovered ? "border border-[#4B57DB] text-[#4B57DB]" : "border border-[#E5E5E0] text-text-muted hover:border-[#4B57DB] hover:text-[#4B57DB]"}`}
        style={{ opacity: hovered || pickerOpen ? 1 : 0, transform: hovered || pickerOpen ? "scale(1)" : "scale(0.8)" }}
      >
        <Plus size={12} />
      </button>
      {pickerOpen && pickerAnchorRect && (
        <ComponentQuickPicker
          anchorRect={pickerAnchorRect}
          onInsert={(node) => { onInsert(node); setPickerOpen(false); }}
          onBrowseAll={() => { onOpenGallery?.(); setPickerOpen(false); }}
          onDismiss={() => {
            setPickerOpen(false);
            setPickerAnchorRect(null);
          }}
        />
      )}
    </div>
  );
}

// ── Types ──────────────────────────────────────────────────────────

type ComposeDocumentViewV6Props = {
  tree: DesignNode;
  /** Active breakpoint for hidden node filtering ("desktop" | "mobile"). */
  breakpoint?: Breakpoint;
  /** Component masters for resolving instance nodes (Track 3). */
  components?: ComponentMaster[];
  selectedNodeId?: string | null;
  /** All selected node IDs (multi-select). Primary = selectedNodeId, rest = secondary. */
  selectedNodeIds?: string[];
  onSelectNode?: (nodeId: string | null) => void;
  /** Toggle a node in/out of multi-selection (Shift+Click). */
  onToggleNodeSelection?: (nodeId: string) => void;
  /** Set the full multi-select set (rubber-band marquee). First ID = primary. */
  onSetSelectedNodes?: (nodeIds: string[]) => void;
  onUpdateContent?: (nodeId: string, key: string, value: string) => void;
  onUpdateRichText?: (nodeId: string, text: string, richText: TextSpan[] | undefined) => void;
  onUpdateNodeStyle?: (nodeId: string, style: Partial<DesignNodeStyle>) => void;
  onPushHistory?: (description: string, coalesceKey?: symbol) => void;
  onRevertHistorySession?: (coalesceKey: symbol) => void;
  onDropNoopHistory?: () => void;
  /**
   * Escape on unchanged placeholder text — remove the text layer (canvas) or delete the node (artboard).
   */
  onDiscardTextEdit?: (nodeId: string) => void;
  interactive?: boolean;
  /** Artboard ID — needed for drag-to-reposition dispatch */
  itemId?: string | null;
  /** Current canvas zoom — needed for zoom-aware drag */
  zoom?: number;
  /** Right-click context menu handler for DesignNodes */
  onContextMenu?: (node: DesignNode, event: React.MouseEvent) => void;
  /** Insert under `parentNodeId` when set (frame/group); else legacy root children. */
  onInsertSection?: (index: number, section: DesignNode, parentNodeId?: string | null) => void;
  /** Matches EditorTransportBar: select | hand | prompt | frame | text */
  canvasTool?: string;
  /**
   * When true, `resolveTree` memo depends on full `components` so live master edits re-resolve.
   * When false, memo uses `computeComponentsResolveEpoch` (id:version:presetKeys) to avoid churn
   * from new array identity (Track 9 Phase E).
   */
  masterEditDirty?: boolean;
  /** Opens the full component library (e.g. from insertion bar “Browse all”). */
  onOpenGallery?: () => void;
  /** Hide root frame's selection outline & label when the host wrapper (CanvasFrame) renders them. */
  hideRootSelectionChrome?: boolean;
  /** Invoked when an inline frame draw or text placement inside V6 commits. */
  onDrawComplete?: () => void;
  /** Pause native motion while the containing canvas item is being dragged. */
  isItemDragging?: boolean;
  /** Live design variables store for CSS custom property injection & token bindings. */
  variableStore?: DesignVariableStore | null;
  /** Active editor interaction state ("default" | "hover" | "active" | "focus"). */
  activeInteractionState?: EditorInteractionState;
  /**
   * Treat the root tree as an atomic canvas item (e.g. a vector frame wrapping a single SVG).
   * Disables child node selection, child drag/breakout, nested hover, and inline draw/marquee
   * while keeping root resize handles intact so pointer events bubble to the canvas item wrapper.
   */
  atomicRoot?: boolean;
};

/**
 * Resolves a node's preview style for an active interaction state, masking inherited
 * base tokenBindings whenever the state explicitly overrides a literal visual value.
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

/** Legacy ADD_TEXT placeholder — Esc still discards if unchanged from this string. */
const LEGACY_TEXT_PLACEHOLDER = "Type something";

function textEditableSurfaceStyle(node: DesignNode, isEditing: boolean): React.CSSProperties {
  const base = textBlockStyle(node);
  const gradTextCss = isEditing
    ? (textGradientToCss(node.style.textGradient) as React.CSSProperties | null)
    : null;
  return {
    ...base,
    ...(gradTextCss ?? {}),
    minWidth: isEditing ? 16 : "0.6ch",
    outline: "none",
    ...(isEditing
      ? {
          minHeight: typeof base.minHeight === "number" ? Math.max(base.minHeight, 20) : 20,
          caretColor: CANVAS_SEL_CARET,
        }
      : {}),
  };
}

type InlineTextEditEventDetail = {
  itemId: string;
  nodeId: string;
};

// ── Motion replay custom event (shared by inspector & canvas items) ─

const MOTION_REPLAY_EVENT = "studio-os:replay-motion";

type MotionReplayEventDetail = {
  itemId: string;
  nodeId?: string;
};

export function dispatchMotionReplay(itemId: string, nodeId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<MotionReplayEventDetail>(MOTION_REPLAY_EVENT, {
      detail: { itemId, nodeId },
    }),
  );
}

export function treeHasReplayableMotion(
  tree: DesignNode,
  breakpoint: Breakpoint,
  components: ComponentMaster[],
): boolean {
  function visit(node: DesignNode): boolean {
    if (node.hidden?.[breakpoint]) return false;
    const motion = sanitizeMotionValue(resolveEffectiveStyle(node, breakpoint).motion);
    const trigger = motion?.trigger ?? (motion && isLoopMotionPreset(motion.preset) ? "loop" : "mount");
    return Boolean(motion && trigger !== "hover") || Boolean(node.children?.some(visit));
  }

  return visit(resolveTree(tree, components));
}

// ── Exit any active text editing (exported for CanvasArtboard) ─────

export function exitAnyActiveTextEditingV6(): void {
  const el = document.querySelector<HTMLElement>(
    "[data-v6-text-editing='true']"
  );
  if (el) {
    el.contentEditable = "false";
    el.removeAttribute("data-v6-text-editing");
    el.blur();
  }
}

// ── Cover Image ────────────────────────────────────────────────────

function CoverImage({ src, size, position }: {
  src: string;
  size?: "cover" | "contain";
  position?: string;
}) {
  return (
    <img
      src={src}
      alt=""
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        objectFit: size || "cover",
        objectPosition: position || "center",
        zIndex: 0,
        pointerEvents: "none",
      }}
    />
  );
}

// ── Scrim ──────────────────────────────────────────────────────────

function CoverScrim({ background }: { background?: string }) {
  const scrimBg = background || "linear-gradient(to bottom, rgba(0,0,0,0.1) 0%, rgba(0,0,0,0.45) 100%)";
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        background: scrimBg,
        zIndex: 0,
        pointerEvents: "none",
      }}
    />
  );
}

// ── Light color detection ──────────────────────────────────────────

function isLightColor(hex?: string): boolean {
  if (!hex || !hex.startsWith("#")) return false;
  let c = hex.replace("#", "");
  if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
  if (c.length !== 6) return false;
  const r = parseInt(c.substring(0, 2), 16);
  const g = parseInt(c.substring(2, 4), 16);
  const b = parseInt(c.substring(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6;
}

// ── Selection outline style ────────────────────────────────────────

type SelectionLevel = "primary" | "secondary" | "none";

const SELECTION_OUTLINE_COLORS = {
  box: { primary: CANVAS_SEL_PRIMARY, secondary: CANVAS_SEL_SECONDARY, live: CANVAS_SEL_LIVE },
  text: { primary: CANVAS_SEL_TEXT_PRIMARY, secondary: CANVAS_SEL_TEXT_SECONDARY, live: CANVAS_SEL_TEXT_LIVE },
};

function selectionOutlineStyle({
  level,
  isLiveHit,
  isText,
  isMultiSelect,
  zoom,
  authoredShadow,
}: {
  level: SelectionLevel;
  isLiveHit?: boolean;
  isText: boolean;
  isMultiSelect: boolean;
  zoom: number;
  authoredShadow: React.CSSProperties["boxShadow"];
}): React.CSSProperties {
  if (level === "none" && !isLiveHit) return {};
  const color = SELECTION_OUTLINE_COLORS[isText ? "text" : "box"][level === "none" ? "live" : level];

  const invZoom = 1 / Math.max(zoom, 0.1);
  if (zoom > 1) {
    // A single primary selection is drawn by the measured overlay.
    if (level === "primary" && !isMultiSelect) return {};
    const highlight = `inset 0 0 0 ${invZoom}px ${color}`;
    return {
      boxShadow: authoredShadow && authoredShadow !== "none"
        ? `${highlight}, ${authoredShadow}`
        : highlight,
    };
  }
  return {
    outline: `${invZoom}px solid ${color}`,
    outlineOffset: isText ? 3 * invZoom : -invZoom,
  };
}

/** Determine selection level for a node given primary ID and selection set. */
function getSelectionLevel(
  nodeId: string,
  selectedNodeId: string | null,
  selectedNodeIds: ReadonlySet<string>,
): SelectionLevel {
  if (nodeId === selectedNodeId) return "primary";
  if (selectedNodeIds.has(nodeId)) return "secondary";
  return "none";
}

/** One consistent title-style label (avoids "FRAME" vs "Frame" from name vs type). */
function formatDesignNodeLabel(node: DesignNode): string {
  const raw = (node.name || "").trim();
  if (raw) {
    return raw.replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  }
  const t = node.type;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// ── Rich Text Span Rendering & Selection Helpers ───────────────────

const EMPTY_ACTIVE_MARKS: ActiveMarksSummary = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  code: false,
  color: null,
  href: null,
  hasAnyMark: false,
};

function renderRichTextSpans(
  spans: readonly TextSpan[],
  disableLinks = false,
): React.ReactNode {
  return spans.map((span, i) => {
    const safeHref = disableLinks ? undefined : sanitizeSpanHref(span.href);
    const inlineCss = spanToInlineCss(span) as React.CSSProperties;
    const hasInlineStyle = Object.keys(inlineCss).length > 0;

    if (safeHref) {
      if (span.code) {
        return (
          <a
            key={i}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.preventDefault()}
          >
            <code style={inlineCss}>{span.text}</code>
          </a>
        );
      }
      return (
        <a
          key={i}
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          style={hasInlineStyle ? inlineCss : undefined}
          onClick={(e) => e.preventDefault()}
        >
          {span.text}
        </a>
      );
    }

    if (span.code) {
      return (
        <code key={i} style={inlineCss}>
          {span.text}
        </code>
      );
    }

    if (hasInlineStyle) {
      return (
        <span key={i} style={inlineCss}>
          {span.text}
        </span>
      );
    }

    return <React.Fragment key={i}>{span.text}</React.Fragment>;
  });
}

function applyInlineCssToElement(el: HTMLElement, css: Record<string, string | number>): void {
  for (const [key, value] of Object.entries(css)) {
    if (value === undefined || value === null || value === "") continue;
    const prop = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    el.style.setProperty(prop, String(value));
  }
}

function isCaretPadBr(node: Node): boolean {
  return (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).tagName === "BR" &&
    (node as HTMLElement).getAttribute("data-caret-pad") === "true"
  );
}

function isRealBr(node: Node): boolean {
  return (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).tagName === "BR" &&
    (node as HTMLElement).getAttribute("data-caret-pad") !== "true"
  );
}

/**
 * Reads plain text from a contentEditable root while mapping real `<br>` nodes to `"\n"`
 * and ignoring internal `<br data-caret-pad="true">` elements used to keep a trailing blank line focusable.
 */
function readEditablePlainText(root: HTMLElement): string {
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? "";
      return;
    }
    if (isRealBr(node)) {
      out += "\n";
      return;
    }
    if (isCaretPadBr(node)) {
      return;
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      walk(children[i]!);
    }
  };
  walk(root);
  return out;
}

function syncTrailingCaretPad(root: HTMLElement, plainText: string): void {
  const existingPads = root.querySelectorAll("br[data-caret-pad='true']");
  const needsPad = plainText.endsWith("\n");
  if (!needsPad) {
    existingPads.forEach((pad) => pad.remove());
    return;
  }
  if (existingPads.length === 1 && root.lastChild === existingPads[0]) {
    return;
  }
  existingPads.forEach((pad) => pad.remove());
  const padBr = root.ownerDocument.createElement("br");
  padBr.setAttribute("data-caret-pad", "true");
  root.appendChild(padBr);
}

function syncSpansToElement(
  el: HTMLElement,
  spans: readonly TextSpan[],
  disableLinks = false,
): void {
  const doc = el.ownerDocument;
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  for (const span of spans) {
    if (!span.text) continue;
    const safeHref = disableLinks ? undefined : sanitizeSpanHref(span.href);
    const css = spanToInlineCss(span);
    const hasCss = Object.keys(css).length > 0;

    if (safeHref) {
      const a = doc.createElement("a");
      a.setAttribute("href", safeHref);
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
      if (span.code) {
        const code = doc.createElement("code");
        applyInlineCssToElement(code, css);
        code.appendChild(doc.createTextNode(span.text));
        a.appendChild(code);
      } else {
        if (hasCss) applyInlineCssToElement(a, css);
        a.appendChild(doc.createTextNode(span.text));
      }
      el.appendChild(a);
    } else if (span.code) {
      const code = doc.createElement("code");
      applyInlineCssToElement(code, css);
      code.appendChild(doc.createTextNode(span.text));
      el.appendChild(code);
    } else if (hasCss) {
      const spanEl = doc.createElement("span");
      applyInlineCssToElement(spanEl, css);
      spanEl.appendChild(doc.createTextNode(span.text));
      el.appendChild(spanEl);
    } else {
      el.appendChild(doc.createTextNode(span.text));
    }
  }

  if (spansToPlainText(spans).endsWith("\n")) {
    const padBr = doc.createElement("br");
    padBr.setAttribute("data-caret-pad", "true");
    el.appendChild(padBr);
  }
}

type SelectionOffsets = {
  start: number;
  end: number;
  rect: { top: number; left: number; width: number; height: number; bottom: number };
};

function getOffsetWithinRoot(
  root: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number | null {
  if (!root.contains(targetNode)) return null;

  let total = 0;
  let found = false;

  const countSubtree = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      total += node.nodeValue?.length ?? 0;
      return;
    }
    if (isRealBr(node)) {
      total += 1;
      return;
    }
    if (isCaretPadBr(node)) {
      return;
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      countSubtree(children[i]!);
    }
  };

  const walk = (node: Node): void => {
    if (found) return;

    if (node === targetNode) {
      if (node.nodeType === Node.TEXT_NODE) {
        const textLen = node.nodeValue?.length ?? 0;
        total += Math.max(0, Math.min(targetOffset, textLen));
        found = true;
        return;
      }
      const children = node.childNodes;
      const limit = Math.max(0, Math.min(targetOffset, children.length));
      for (let i = 0; i < limit; i++) {
        countSubtree(children[i]!);
      }
      found = true;
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      total += node.nodeValue?.length ?? 0;
      return;
    }
    if (isRealBr(node)) {
      total += 1;
      return;
    }
    if (isCaretPadBr(node)) {
      return;
    }

    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      walk(children[i]!);
      if (found) return;
    }
  };

  walk(root);
  return found ? total : null;
}

function getSelectionOffsets(root: HTMLElement): SelectionOffsets | null {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const rawStart = getOffsetWithinRoot(root, range.startContainer, range.startOffset);
  const rawEnd = getOffsetWithinRoot(root, range.endContainer, range.endOffset);
  if (rawStart === null || rawEnd === null) return null;
  const start = Math.min(rawStart, rawEnd);
  const end = Math.max(rawStart, rawEnd);

  let rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const rects = range.getClientRects();
    if (rects.length > 0) {
      rect = rects[0]!;
    } else {
      rect = root.getBoundingClientRect();
    }
  }

  return {
    start,
    end,
    rect: {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      bottom: rect.bottom,
    },
  };
}

type EditableUnit =
  | { kind: "text"; node: Text; start: number; end: number }
  | { kind: "br"; node: HTMLElement; start: number; end: number };

function collectEditableUnits(root: HTMLElement): EditableUnit[] {
  const units: EditableUnit[] = [];
  let offset = 0;

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.nodeValue?.length ?? 0;
      units.push({ kind: "text", node: node as Text, start: offset, end: offset + len });
      offset += len;
      return;
    }
    if (isRealBr(node)) {
      units.push({ kind: "br", node: node as HTMLElement, start: offset, end: offset + 1 });
      offset += 1;
      return;
    }
    if (isCaretPadBr(node)) {
      return;
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      walk(children[i]!);
    }
  };

  walk(root);
  return units;
}

function resolveEditableDomPoint(
  root: HTMLElement,
  units: readonly EditableUnit[],
  target: number,
  preferNextAtBoundary: boolean,
): { node: Node; offset: number } {
  for (const unit of units) {
    const match = preferNextAtBoundary ? target < unit.end : target <= unit.end;
    if (!match) continue;

    if (unit.kind === "text") {
      const len = unit.node.nodeValue?.length ?? 0;
      return {
        node: unit.node,
        offset: Math.max(0, Math.min(len, target - unit.start)),
      };
    }

    const parent = unit.node.parentNode ?? root;
    const idx = Array.prototype.indexOf.call(parent.childNodes, unit.node);
    const safeIdx = idx >= 0 ? idx : 0;
    return {
      node: parent,
      offset: target <= unit.start ? safeIdx : safeIdx + 1,
    };
  }

  const last = units[units.length - 1];
  if (last) {
    if (last.kind === "text") {
      return { node: last.node, offset: last.node.nodeValue?.length ?? 0 };
    }
    const parent = last.node.parentNode ?? root;
    const idx = Array.prototype.indexOf.call(parent.childNodes, last.node);
    return { node: parent, offset: idx >= 0 ? idx + 1 : parent.childNodes.length };
  }

  return { node: root, offset: 0 };
}

function restoreSelectionOffsets(root: HTMLElement, start: number, end: number): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (typeof window.getSelection !== "function") {
    return;
  }
  const sel = window.getSelection();
  if (!sel) return;

  const units = collectEditableUnits(root);
  const totalLen = units.length > 0 ? units[units.length - 1]!.end : 0;
  const clampedStart = Math.max(0, Math.min(totalLen, Math.min(start, end)));
  const clampedEnd = Math.max(0, Math.min(totalLen, Math.max(start, end)));
  const isRange = clampedStart < clampedEnd;

  const range = document.createRange();
  if (units.length === 0) {
    range.setStart(root, 0);
    range.setEnd(root, 0);
  } else {
    const startPoint = resolveEditableDomPoint(root, units, clampedStart, isRange);
    const endPoint = resolveEditableDomPoint(root, units, clampedEnd, false);
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
  }

  sel.removeAllRanges();
  sel.addRange(range);
}

// ── Text Content Renderer ──────────────────────────────────────────

function TextContent({
  node,
  isEditing,
  onStartEdit,
  onCommitEdit,
  onLiveRichText,
  onDiscardEdit,
}: {
  node: DesignNode;
  isEditing: boolean;
  onStartEdit: () => void;
  onCommitEdit: (newText: string, richText?: TextSpan[], isRevert?: boolean) => void;
  onLiveRichText?: (newText: string, richText?: TextSpan[]) => void;
  /** When Esc or blur with no typed text — parent removes the layer/node. */
  onDiscardEdit?: () => void;
}) {
  const textRef = React.useRef<HTMLDivElement>(null);
  const originalTextRef = React.useRef<string>("");
  const originalSpansRef = React.useRef<TextSpan[] | undefined>(undefined);
  const draftSpansRef = React.useRef<TextSpan[]>([]);
  const discardedRef = React.useRef(false);
  const committedRef = React.useRef(false);
  const subPopoverOpenRef = React.useRef(false);
  const outsideDismissRef = React.useRef(false);
  const selectionRangeRef = React.useRef<{ start: number; end: number } | null>(null);
  const pendingEditRangeRef = React.useRef<{ replaceStart: number; replaceEnd: number } | null>(null);
  const onCommitEditRef = React.useRef(onCommitEdit);
  const onLiveRichTextRef = React.useRef(onLiveRichText);
  const onDiscardEditRef = React.useRef(onDiscardEdit);
  onCommitEditRef.current = onCommitEdit;
  onLiveRichTextRef.current = onLiveRichText;
  onDiscardEditRef.current = onDiscardEdit;

  const content = node.content;
  const effectiveRichText = getEffectiveRichText(content);
  const hasRich = Boolean(effectiveRichText);
  const disableInnerLinks = Boolean(content?.href);
  const disableInnerLinksRef = React.useRef(disableInnerLinks);
  disableInnerLinksRef.current = disableInnerLinks;
  const currentPlainText =
    typeof content?.text === "string"
      ? content.text
      : effectiveRichText
        ? spansToPlainText(effectiveRichText)
        : "";
  const contentTextRef = React.useRef(currentPlainText);
  const contentRichTextRef = React.useRef<TextSpan[] | undefined>(effectiveRichText);
  contentTextRef.current = currentPlainText;
  contentRichTextRef.current = effectiveRichText;

  const [selectionState, setSelectionState] = React.useState<SelectionOffsets | null>(null);
  const [marksRevision, setMarksRevision] = React.useState(0);

  const clickCountRef = React.useRef(0);
  const clickTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);

  const applySpanTransform = React.useCallback(
    (transform: (spans: TextSpan[], start: number, end: number) => TextSpan[]) => {
      const el = textRef.current;
      if (!el) return;
      const liveSel = getSelectionOffsets(el);
      const activeRange =
        liveSel && liveSel.end > liveSel.start ? liveSel : selectionRangeRef.current;
      if (!activeRange || activeRange.end <= activeRange.start) return;

      const { start, end } = activeRange;
      const base = reconcileTextEditWithSpans(
        draftSpansRef.current,
        readEditablePlainText(el),
        liveSel ? { caretAfter: liveSel.end } : undefined,
      );
      const nextSpans = transform(base, start, end);
      draftSpansRef.current = nextSpans;
      syncSpansToElement(el, nextSpans, disableInnerLinksRef.current);

      const nextPlain = spansToPlainText(nextSpans);
      const nextRich = hasRichFormatting(nextSpans) ? nextSpans : undefined;
      onLiveRichTextRef.current?.(nextPlain, nextRich);

      selectionRangeRef.current = { start, end };
      setMarksRevision((v) => v + 1);

      if (!subPopoverOpenRef.current) {
        el.focus();
        restoreSelectionOffsets(el, start, end);
        requestAnimationFrame(() => {
          if (!textRef.current || subPopoverOpenRef.current) return;
          restoreSelectionOffsets(textRef.current, start, end);
          const refreshed = getSelectionOffsets(textRef.current);
          if (refreshed && refreshed.end > refreshed.start) {
            setSelectionState(refreshed);
          }
        });
      }
    },
    [],
  );

  const applySpanTransformRef = React.useRef(applySpanTransform);
  applySpanTransformRef.current = applySpanTransform;

  const handleSubPopoverOpenChange = React.useCallback((open: boolean) => {
    const wasOpen = subPopoverOpenRef.current;
    subPopoverOpenRef.current = open;
    if (open) {
      outsideDismissRef.current = false;
      return;
    }
    if (wasOpen && !outsideDismissRef.current && textRef.current && !committedRef.current) {
      const el = textRef.current;
      const savedRange = selectionRangeRef.current;
      el.focus();
      if (savedRange) {
        restoreSelectionOffsets(el, savedRange.start, savedRange.end);
      }
      requestAnimationFrame(() => {
        if (!textRef.current || committedRef.current || subPopoverOpenRef.current) return;
        if (savedRange) {
          restoreSelectionOffsets(textRef.current, savedRange.start, savedRange.end);
        }
        const refreshed = getSelectionOffsets(textRef.current);
        if (refreshed && refreshed.end > refreshed.start) {
          setSelectionState(refreshed);
        }
      });
    }
    outsideDismissRef.current = false;
  }, []);

  // Enter edit mode (U-08: depend ONLY on `isEditing` so unrelated renders
  // never re-initialize contentEditable or collapse cursor/selection mid-edit).
  React.useEffect(() => {
    if (!isEditing || !textRef.current) {
      setSelectionState(null);
      selectionRangeRef.current = null;
      subPopoverOpenRef.current = false;
      return;
    }
    const el = textRef.current;
    discardedRef.current = false;
    committedRef.current = false;
    subPopoverOpenRef.current = false;
    outsideDismissRef.current = false;
    pendingEditRangeRef.current = null;
    originalTextRef.current = contentTextRef.current;
    originalSpansRef.current = contentRichTextRef.current;
    const initialSpans = contentRichTextRef.current
      ? contentRichTextRef.current.map((s) => ({ ...s }))
      : plainTextToSpans(contentTextRef.current);
    draftSpansRef.current = initialSpans;
    syncSpansToElement(el, initialSpans, disableInnerLinksRef.current);

    el.contentEditable = "true";
    el.setAttribute("data-v6-text-editing", "true");
    el.style.caretColor = CANVAS_SEL_CARET;
    el.style.outline = "none";
    el.focus();

    // Place cursor at end (before any trailing caret-pad <br>)
    const initialLen = spansToPlainText(initialSpans).length;
    restoreSelectionOffsets(el, initialLen, initialLen);

    const commit = (
      overrideText?: string,
      overrideSpans?: TextSpan[] | undefined,
      isRevert?: boolean,
    ) => {
      if (discardedRef.current || committedRef.current) return;
      committedRef.current = true;
      setSelectionState(null);
      selectionRangeRef.current = null;
      subPopoverOpenRef.current = false;
      el.contentEditable = "false";
      el.removeAttribute("data-v6-text-editing");
      if (overrideText !== undefined) {
        onCommitEditRef.current(overrideText, overrideSpans, isRevert);
        return;
      }
      const newText = readEditablePlainText(el);
      const selAfter = getSelectionOffsets(el);
      const finalSpans = reconcileTextEditWithSpans(
        draftSpansRef.current,
        newText,
        selAfter ? { caretAfter: selAfter.end } : undefined,
      );
      draftSpansRef.current = finalSpans;
      onCommitEditRef.current(newText, hasRichFormatting(finalSpans) ? finalSpans : undefined);
    };

    const shouldDiscardEmptyNewText = () => {
      const origTrim = (originalTextRef.current || "").trim();
      const newTrim = readEditablePlainText(el).trim();
      const startedEmpty =
        origTrim === "" || origTrim === LEGACY_TEXT_PLACEHOLDER;
      return Boolean(onDiscardEditRef.current) && startedEmpty && newTrim === "";
    };

    const handleBeforeInput = (e: Event) => {
      const inputEvent = e as InputEvent;
      if (inputEvent.isComposing) {
        pendingEditRangeRef.current = null;
        return;
      }
      const targetRanges =
        typeof inputEvent.getTargetRanges === "function" ? inputEvent.getTargetRanges() : [];
      if (targetRanges.length > 0) {
        const range = targetRanges[0]!;
        const rawStart = getOffsetWithinRoot(el, range.startContainer, range.startOffset);
        const rawEnd = getOffsetWithinRoot(el, range.endContainer, range.endOffset);
        if (rawStart !== null && rawEnd !== null) {
          pendingEditRangeRef.current = {
            replaceStart: Math.min(rawStart, rawEnd),
            replaceEnd: Math.max(rawStart, rawEnd),
          };
          return;
        }
      }
      const selBefore = getSelectionOffsets(el);
      if (selBefore && selBefore.end > selBefore.start) {
        pendingEditRangeRef.current = {
          replaceStart: selBefore.start,
          replaceEnd: selBefore.end,
        };
      } else {
        pendingEditRangeRef.current = null;
      }
    };

    const handleInput = () => {
      const plain = readEditablePlainText(el);
      syncTrailingCaretPad(el, plain);
      const pending = pendingEditRangeRef.current;
      pendingEditRangeRef.current = null;
      const selAfter = getSelectionOffsets(el);
      draftSpansRef.current = reconcileTextEditWithSpans(draftSpansRef.current, plain, {
        ...(pending ?? {}),
        ...(selAfter ? { caretAfter: selAfter.end } : {}),
      });
    };

    const handlePaste = (e: ClipboardEvent) => {
      const plain = e.clipboardData?.getData("text/plain");
      if (typeof plain !== "string") return;
      e.preventDefault();
      const activeSel = window.getSelection();
      if (!activeSel || activeSel.rangeCount === 0) return;
      const beforeSel = getSelectionOffsets(el);
      const pasteRange = activeSel.getRangeAt(0);
      pasteRange.deleteContents();
      const textNode = document.createTextNode(plain);
      pasteRange.insertNode(textNode);
      pasteRange.setStartAfter(textNode);
      pasteRange.collapse(true);
      activeSel.removeAllRanges();
      activeSel.addRange(pasteRange);
      const fullPlain = readEditablePlainText(el);
      syncTrailingCaretPad(el, fullPlain);
      draftSpansRef.current = reconcileTextEditWithSpans(draftSpansRef.current, fullPlain, {
        ...(beforeSel ? { replaceStart: beforeSel.start, replaceEnd: beforeSel.end } : {}),
        caretAfter: (beforeSel?.start ?? 0) + plain.length,
      });
    };

    const handleSelectionChange = () => {
      if (discardedRef.current || committedRef.current) return;
      if (subPopoverOpenRef.current) return;
      const offsets = getSelectionOffsets(el);
      if (offsets && offsets.end > offsets.start) {
        selectionRangeRef.current = { start: offsets.start, end: offsets.end };
        setSelectionState(offsets);
      } else {
        selectionRangeRef.current = null;
        setSelectionState(null);
      }
    };

    const handleDocumentMouseDown = (e: MouseEvent) => {
      if (!subPopoverOpenRef.current) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("[data-inline-rich-text-toolbar='true']")) return;
      outsideDismissRef.current = true;
      subPopoverOpenRef.current = false;
      if (el.contains(target)) {
        return;
      }
      if (shouldDiscardEmptyNewText() && onDiscardEditRef.current) {
        discardedRef.current = true;
        committedRef.current = true;
        setSelectionState(null);
        el.contentEditable = "false";
        el.removeAttribute("data-v6-text-editing");
        onDiscardEditRef.current();
        return;
      }
      commit();
    };

    const handleBlur = () => {
      if (discardedRef.current || committedRef.current) return;
      if (subPopoverOpenRef.current) return;
      if (shouldDiscardEmptyNewText() && onDiscardEditRef.current) {
        discardedRef.current = true;
        committedRef.current = true;
        setSelectionState(null);
        el.contentEditable = "false";
        el.removeAttribute("data-v6-text-editing");
        el.removeEventListener("keydown", handleKeyDown);
        el.removeEventListener("blur", handleBlur);
        onDiscardEditRef.current();
        return;
      }
      commit();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // U-08: Do not commit or cancel while IME composition (CJK/accents) is active.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        const currentPlain = readEditablePlainText(el);
        const selOffsets = getSelectionOffsets(el);
        const baseSpans = reconcileTextEditWithSpans(
          draftSpansRef.current,
          currentPlain,
          selOffsets ? { caretAfter: selOffsets.end } : undefined,
        );
        const start = selOffsets ? selOffsets.start : currentPlain.length;
        const end = selOffsets ? selOffsets.end : currentPlain.length;
        const nextPlain = currentPlain.slice(0, start) + "\n" + currentPlain.slice(end);
        const nextSpans = reconcileTextEditWithSpans(baseSpans, nextPlain, {
          replaceStart: start,
          replaceEnd: end,
          caretAfter: start + 1,
        });
        draftSpansRef.current = nextSpans;
        syncSpansToElement(el, nextSpans, disableInnerLinksRef.current);
        const nextCaret = start + 1;
        selectionRangeRef.current = null;
        setSelectionState(null);
        restoreSelectionOffsets(el, nextCaret, nextCaret);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (shouldDiscardEmptyNewText() && onDiscardEditRef.current) {
          discardedRef.current = true;
          committedRef.current = true;
          setSelectionState(null);
          el.contentEditable = "false";
          el.removeAttribute("data-v6-text-editing");
          el.removeEventListener("keydown", handleKeyDown);
          el.removeEventListener("blur", handleBlur);
          onDiscardEditRef.current();
          return;
        }
        commit();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (shouldDiscardEmptyNewText() && onDiscardEditRef.current) {
          discardedRef.current = true;
          committedRef.current = true;
          setSelectionState(null);
          el.contentEditable = "false";
          el.removeAttribute("data-v6-text-editing");
          el.removeEventListener("keydown", handleKeyDown);
          el.removeEventListener("blur", handleBlur);
          onDiscardEditRef.current();
          return;
        }
        const revertedSpans = originalSpansRef.current
          ? originalSpansRef.current.map((s) => ({ ...s }))
          : plainTextToSpans(originalTextRef.current);
        draftSpansRef.current = revertedSpans;
        syncSpansToElement(el, revertedSpans, disableInnerLinksRef.current);
        commit(originalTextRef.current, originalSpansRef.current, true);
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey) {
        const lower = e.key.toLowerCase();
        // Cmd+A in edit mode selects all text (not the layer)
        if (lower === "a" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          const allRange = document.createRange();
          allRange.selectNodeContents(el);
          const activeSel = window.getSelection();
          activeSel?.removeAllRanges();
          activeSel?.addRange(allRange);
          return;
        }
        let shortcutMark: TextSpanMarkKey | null = null;
        if (lower === "b" && !e.shiftKey) shortcutMark = "bold";
        else if (lower === "i" && !e.shiftKey) shortcutMark = "italic";
        else if (lower === "u" && !e.shiftKey) shortcutMark = "underline";
        else if (lower === "x" && e.shiftKey) shortcutMark = "strikethrough";
        else if (lower === "e" && !e.shiftKey) shortcutMark = "code";
        if (shortcutMark) {
          e.preventDefault();
          e.stopPropagation();
          const key = shortcutMark;
          applySpanTransformRef.current((spans, start, end) =>
            toggleBooleanMarkInRange(spans, start, end, key),
          );
          return;
        }
      }
    };

    el.addEventListener("keydown", handleKeyDown);
    el.addEventListener("blur", handleBlur);
    el.addEventListener("beforeinput", handleBeforeInput);
    el.addEventListener("input", handleInput);
    el.addEventListener("paste", handlePaste);
    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("mousedown", handleDocumentMouseDown, true);

    return () => {
      el.removeEventListener("keydown", handleKeyDown);
      el.removeEventListener("blur", handleBlur);
      el.removeEventListener("beforeinput", handleBeforeInput);
      el.removeEventListener("input", handleInput);
      el.removeEventListener("paste", handlePaste);
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("mousedown", handleDocumentMouseDown, true);
      el.contentEditable = "false";
      el.removeAttribute("data-v6-text-editing");
      setSelectionState(null);
      selectionRangeRef.current = null;
      pendingEditRangeRef.current = null;
      subPopoverOpenRef.current = false;
    };
  }, [isEditing]);

  // Triple-click handler
  const handleClick = React.useCallback((e: React.MouseEvent) => {
    if (isEditing) return;

    clickCountRef.current += 1;

    if (clickCountRef.current === 3) {
      // Triple-click: select all text
      e.stopPropagation();
      if (textRef.current) {
        const range = document.createRange();
        range.selectNodeContents(textRef.current);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      if (clickTimeoutRef.current) {
        clearTimeout(clickTimeoutRef.current);
        clickTimeoutRef.current = null;
      }
      clickCountRef.current = 0;
    } else {
      // Single/double click: start edit mode timer
      if (clickTimeoutRef.current) {
        clearTimeout(clickTimeoutRef.current);
      }
      clickTimeoutRef.current = setTimeout(() => {
        clickCountRef.current = 0;
      }, 500);
    }
  }, [isEditing]);

  // Cleanup timeout on unmount
  React.useEffect(() => {
    return () => {
      if (clickTimeoutRef.current) {
        clearTimeout(clickTimeoutRef.current);
      }
    };
  }, []);

  const handleToggleMark = React.useCallback(
    (key: TextSpanMarkKey) => {
      applySpanTransform((spans, start, end) =>
        toggleBooleanMarkInRange(spans, start, end, key),
      );
    },
    [applySpanTransform],
  );

  const handleSetColor = React.useCallback(
    (color: string | undefined) => {
      applySpanTransform((spans, start, end) =>
        applyMarkToRange(spans, start, end, { color }),
      );
    },
    [applySpanTransform],
  );

  const handleSetHref = React.useCallback(
    (href: string | undefined) => {
      if (disableInnerLinksRef.current) return;
      applySpanTransform((spans, start, end) =>
        applyMarkToRange(spans, start, end, { href }),
      );
    },
    [applySpanTransform],
  );

  const handleClearFormatting = React.useCallback(() => {
    applySpanTransform((spans, start, end) => clearMarksInRange(spans, start, end));
  }, [applySpanTransform]);

  if (!content) return null;

  const hasTextBody = typeof content.text === "string" || hasRich;
  const gradTextCss = textGradientToCss(node.style.textGradient) as React.CSSProperties | null;
  const hasAnyStateTextGradient = Boolean(
    node.style.states &&
      INTERACTION_STATES.some((s) => {
        const tg = node.style.states?.[s]?.textGradient;
        return Boolean(tg && tg.stops.length >= 2);
      }),
  );

  const activeMarks: ActiveMarksSummary =
    isEditing && selectionState && selectionState.end > selectionState.start
      ? getActiveMarksInRange(
          draftSpansRef.current,
          selectionState.start,
          selectionState.end,
        )
      : EMPTY_ACTIVE_MARKS;
  void marksRevision;

  const renderedViewContent = effectiveRichText
    ? renderRichTextSpans(effectiveRichText, disableInnerLinks)
    : (content.text ?? "");

  const editableSurface = (
    <>
      <div
        key={isEditing ? "edit" : "view"}
        ref={textRef}
        data-text-edit-target="true"
        style={textEditableSurfaceStyle(node, isEditing)}
        onClick={handleClick}
        onDoubleClick={(e) => {
          e.stopPropagation();
          // Already editing — let native double-click-to-select-word work
          if (isEditing) return;
          onStartEdit();
        }}
        suppressContentEditableWarning
      >
        {isEditing ? null : gradTextCss || hasAnyStateTextGradient ? (
          <span data-text-gradient="true" style={gradTextCss ?? undefined}>
            {renderedViewContent}
          </span>
        ) : (
          renderedViewContent
        )}
      </div>
      {isEditing && (
        <InlineRichTextToolbar
          open={Boolean(selectionState && selectionState.end > selectionState.start)}
          anchorRect={selectionState?.rect ?? null}
          activeMarks={activeMarks}
          onToggleMark={handleToggleMark}
          onSetColor={handleSetColor}
          onSetHref={handleSetHref}
          onClearFormatting={handleClearFormatting}
          disableLinks={disableInnerLinks}
          onSubPopoverOpenChange={handleSubPopoverOpenChange}
        />
      )}
    </>
  );

  // Single text field (incl. empty string) — do not use `content.text &&` or "" skips this branch
  const hasOnlyText = hasTextBody && !content.kicker && !content.subtext;

  // Double-click to edit text inline
  if (hasOnlyText) {
    return editableSurface;
  }

  // Multi-field text content (kicker + text + subtext)
  return (
    <div style={{ position: "relative" }}>
      {content.kicker && (
        <span style={TEXT_KICKER_STYLE}>
          {content.kicker}
        </span>
      )}
      {hasTextBody && editableSurface}
      {content.subtext && (
        <span style={TEXT_SUBTEXT_STYLE}>
          {content.subtext}
        </span>
      )}
    </div>
  );
}

// ── Inline Button Label Editing ───────────────────────────────────

function EditableButtonLabel({
  node,
  isEditing,
  onCommitEdit,
}: {
  node: DesignNode;
  isEditing: boolean;
  onCommitEdit: (newLabel: string, isRevert?: boolean) => void;
}): React.ReactElement {
  const spanRef = React.useRef<HTMLSpanElement>(null);
  const originalTextRef = React.useRef<string>("");
  const committedRef = React.useRef(false);
  const onCommitEditRef = React.useRef(onCommitEdit);
  onCommitEditRef.current = onCommitEdit;

  React.useEffect(() => {
    if (!isEditing || !spanRef.current) return;
    const el = spanRef.current;
    committedRef.current = false;
    originalTextRef.current = el.textContent || "";
    el.contentEditable = "true";
    el.setAttribute("data-v6-text-editing", "true");
    el.style.caretColor = CANVAS_SEL_CARET;
    el.style.outline = "none";
    el.focus();

    const range = document.createRange();
    const sel = window.getSelection();
    range.selectNodeContents(el);
    range.collapse(false);
    sel?.removeAllRanges();
    sel?.addRange(range);

    const commit = (textOverride?: string, isRevert?: boolean) => {
      if (committedRef.current) return;
      committedRef.current = true;
      const newText = textOverride !== undefined ? textOverride : (el.textContent || "");
      el.contentEditable = "false";
      el.removeAttribute("data-v6-text-editing");
      onCommitEditRef.current(newText, isRevert);
    };

    const handleBlur = () => commit();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        el.textContent = originalTextRef.current;
        commit(originalTextRef.current, true);
      } else if (e.key === "a" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        e.stopPropagation();
        const r = document.createRange();
        r.selectNodeContents(el);
        const s = window.getSelection();
        s?.removeAllRanges();
        s?.addRange(r);
      } else if (e.key === " ") {
        e.stopPropagation();
      }
    };

    el.addEventListener("keydown", handleKeyDown);
    el.addEventListener("blur", handleBlur);
    return () => {
      el.removeEventListener("keydown", handleKeyDown);
      el.removeEventListener("blur", handleBlur);
      el.contentEditable = "false";
      el.removeAttribute("data-v6-text-editing");
    };
  }, [isEditing]);

  if (!isEditing) {
    return <>{buttonLabel(node) || "Button"}</>;
  }

  return (
    <span
      ref={spanRef}
      data-text-edit-target="true"
      style={{ minWidth: "0.6ch", outline: "none", display: "inline-block" }}
      onClick={(e) => e.stopPropagation()}
      suppressContentEditableWarning
    >
      {buttonLabel(node) || "Button"}
    </span>
  );
}

// ── Breakout Badge ────────────────────────────────────────────────

function BreakoutBadge({ zoom = 1 }: { zoom?: number }) {
  const invZoom = 1 / Math.max(zoom, 0.25);
  return (
    <div
      data-breakout-badge="true"
      style={{
        position: "absolute",
        bottom: "100%",
        right: 0,
        marginBottom: 4 * invZoom,
        transform: `scale(${invZoom})`,
        transformOrigin: "bottom right",
        zIndex: 9999,
        fontSize: 9,
        lineHeight: 1.2,
        fontFamily: "'IBM Plex Mono', monospace",
        textTransform: "uppercase" as const,
        letterSpacing: "0.05em",
        color: "#A0A0A0",
        background: "#F5F5F0",
        border: "1px solid #E5E5E0",
        padding: "1px 4px",
        borderRadius: 2,
        pointerEvents: "none" as const,
        whiteSpace: "nowrap" as const,
      }}
    >
      Breakout
    </div>
  );
}

// ── Main Render Function ───────────────────────────────────────────

function RenderDesignNode({ node, breakpoint = "desktop", zoom = 1, variableStore = null, shaderPaused = false, activeInteractionState = "default", selectedNodeId, selectedNodeIds, editingNodeId, interactive, onSelect, onToggleSelect, onStartEdit, onCommitEdit, onLiveRichText, onDiscardTextEdit, onContextMenu, rootNodeId, hideRootSelectionChrome = false, onInsertSection, onOpenGallery, liveHits }: {
  node: DesignNode;
  breakpoint?: Breakpoint;
  zoom?: number;
  variableStore?: DesignVariableStore | null;
  shaderPaused?: boolean;
  activeInteractionState?: EditorInteractionState;
  selectedNodeId: string | null;
  /** All selected node IDs for multi-select outline rendering. */
  selectedNodeIds: ReadonlySet<string>;
  editingNodeId: string | null;
  interactive: boolean;
  onSelect: (nodeId: string) => void;
  /** Shift+Click toggle handler for multi-select. */
  onToggleSelect?: (nodeId: string) => void;
  onStartEdit: (nodeId: string) => void;
  onCommitEdit: (nodeId: string, newText: string, richText?: TextSpan[], isRevert?: boolean) => void;
  onLiveRichText?: (nodeId: string, newText: string, richText?: TextSpan[]) => void;
  onDiscardTextEdit?: (nodeId: string) => void;
  onContextMenu?: (node: DesignNode, event: React.MouseEvent) => void;
  /** ID of the root node — used to detect root frame for insertion bars */
  rootNodeId?: string;
  /** Suppress root frame selection outline when rendered inside CanvasFrame */
  hideRootSelectionChrome?: boolean;
  /** Insert callback — only used at root frame level */
  onInsertSection?: (index: number, section: DesignNode, parentNodeId?: string | null) => void;
  onOpenGallery?: () => void;
  /** Node IDs currently intersecting the rubber-band marquee. */
  liveHits?: Set<string>;
}): React.ReactElement | null {
  const [isHovered, setIsHovered] = React.useState(false);
  if (node.hidden?.[breakpoint]) return null;
  const selLevel = interactive ? getSelectionLevel(node.id, selectedNodeId, selectedNodeIds) : "none";
  const isRootNode = rootNodeId != null && node.id === rootNodeId;
  const suppressRootOutline = isRootNode && hideRootSelectionChrome;
  const isSelected = selLevel !== "none";
  const statePreviewAttr =
    interactive && isSelected && activeInteractionState !== "default"
      ? activeInteractionState
      : undefined;
  const effectiveRenderStyle = statePreviewAttr
    ? resolvePreviewStyleForState(node.style, activeInteractionState)
    : node.style;
  const renderNode =
    effectiveRenderStyle === node.style ? node : { ...node, style: effectiveRenderStyle };
  const cssStyle = withoutMotionStyleProperties(
    designStyleToCSS(effectiveRenderStyle, variableStore ? { variableStore } : undefined),
    renderNode,
    breakpoint,
  );
  const isLiveHit = interactive && !isSelected && liveHits?.has(node.id);
  const isEditing = node.id === editingNodeId;
  const rawSelectionStyle = isEditing || suppressRootOutline
    ? {}
    : selectionOutlineStyle({
        level: selLevel,
        isLiveHit,
        isText: node.type === "text",
        isMultiSelect: selectedNodeIds.size > 1,
        zoom,
        authoredShadow: cssStyle.boxShadow,
      });
  // When previewing Focus state with an authored focus ring, let the focus ring outline render instead of the selection outline.
  const hasAuthoredOutlinePreview =
    statePreviewAttr === "focus" && Boolean(cssStyle.outline) && cssStyle.outline !== "none";
  const selectionStyle: React.CSSProperties = hasAuthoredOutlinePreview
    ? (() => {
        const { outlineOffset: _ignoredSelectionOffset, ...restSelectionStyle } = rawSelectionStyle;
        return {
          ...restSelectionStyle,
          outline: cssStyle.outline,
          ...(cssStyle.outlineOffset !== undefined ? { outlineOffset: cssStyle.outlineOffset } : {}),
        };
      })()
    : rawSelectionStyle;
  const hasSelectionChrome =
    !isEditing &&
    !suppressRootOutline &&
    !hasAuthoredOutlinePreview &&
    (selLevel !== "none" || Boolean(isLiveHit));
  const selectionNodeAttrs: {
    "data-node-selected"?: "true";
    "data-selection-shadow"?: string;
  } = hasSelectionChrome
    ? {
        "data-node-selected": "true",
        ...(rawSelectionStyle.boxShadow
          ? {
              "data-selection-shadow":
                typeof cssStyle.boxShadow === "string" ? cssStyle.boxShadow : "none",
            }
          : {}),
      }
    : {};
  const isAbsolute = node.style.position === "absolute";
  const showBreakoutBadge = interactive && isAbsolute && (isSelected || isHovered);

  const hoverHandlers = interactive && isAbsolute
    ? {
        onMouseEnter: () => setIsHovered(true),
        onMouseLeave: () => setIsHovered(false),
      }
    : {};

  const renderChildren = (hasBgLayer: boolean) =>
    node.children?.map((child) => {
      if (child.hidden?.[breakpoint]) return null;
      if (child.type === "image" && !safeImageSrc(child.content?.src)) return null;
      const wrapper = childWrapperStyle(node, child, hasBgLayer);
      return (
        <div key={child.id} style={wrapper}>
          <RenderDesignNode
            node={child}
            breakpoint={breakpoint}
            zoom={zoom}
            variableStore={variableStore}
            shaderPaused={shaderPaused}
            activeInteractionState={activeInteractionState}
            selectedNodeId={selectedNodeId}
            selectedNodeIds={selectedNodeIds}
            editingNodeId={editingNodeId}
            interactive={interactive}
            onSelect={onSelect}
            onToggleSelect={onToggleSelect}
            onStartEdit={onStartEdit}
            onCommitEdit={onCommitEdit}
            onLiveRichText={onLiveRichText}
            onDiscardTextEdit={onDiscardTextEdit}
            onContextMenu={onContextMenu}
            onOpenGallery={onOpenGallery}
            liveHits={liveHits}
          />
        </div>
      );
    });

  switch (node.type) {
    case "frame": {
      const coverSrc = safeImageSrc(renderNode.style.coverImage);
      const hasCover = Boolean(coverSrc);
      const activeShader = renderNode.style.shader ?? null;
      const hasShader = Boolean(activeShader);
      const hasBgLayer = hasCover || hasShader;
      const needsScrim = hasCover && (
        renderNode.style.scrimEnabled !== undefined
          ? renderNode.style.scrimEnabled
          : isLightColor(renderNode.style.foreground)
      );

      // Check if this is the root frame — interleave insertion bars only when populated
      const isRootFrame = isRootNode;

      const frameStyle: React.CSSProperties = {
        ...cssStyle,
        ...(hasBgLayer
          ? { position: cssStyle.position ?? "relative", overflow: cssStyle.overflow ?? "hidden" }
          : {}),
        boxSizing: "border-box",
        ...selectionStyle,
      };

      // Breakout badge needs a positioning context
      if (showBreakoutBadge && !hasBgLayer && frameStyle.position !== "absolute") {
        frameStyle.position = "relative";
      }

      const showInsertionBars =
        isRootFrame && interactive && onInsertSection && (node.children?.length ?? 0) > 0;

      const renderedChildren =
        showInsertionBars && onInsertSection
        ? (() => {
            const children = node.children ?? [];
            const elements: React.ReactNode[] = [];
            children.forEach((child, index) => {
              elements.push(
                <V6InsertionBar
                  key={`insert-${index}`}
                  onInsert={(sect) => onInsertSection(index, sect, node.id)}
                  onOpenGallery={onOpenGallery}
                />
              );
              if (child.hidden?.[breakpoint]) return;
              if (child.type === "image" && !safeImageSrc(child.content?.src)) return;
              const wrapper = childWrapperStyle(node, child, hasBgLayer);
              elements.push(
                <div key={child.id} style={wrapper}>
                  <RenderDesignNode
                    node={child}
                    breakpoint={breakpoint}
                    zoom={zoom}
                    variableStore={variableStore}
                    shaderPaused={shaderPaused}
                    activeInteractionState={activeInteractionState}
                    selectedNodeId={selectedNodeId}
                    selectedNodeIds={selectedNodeIds}
                    editingNodeId={editingNodeId}
                    interactive={interactive}
                    onSelect={onSelect}
                    onToggleSelect={onToggleSelect}
                    onStartEdit={onStartEdit}
                    onCommitEdit={onCommitEdit}
                    onLiveRichText={onLiveRichText}
                    onDiscardTextEdit={onDiscardTextEdit}
                    onContextMenu={onContextMenu}
                    onOpenGallery={onOpenGallery}
                    liveHits={liveHits}
                  />
                </div>
              );
            });
            elements.push(
              <V6InsertionBar
                key="insert-end"
                onInsert={(sect) => onInsertSection(children.length, sect, node.id)}
                onOpenGallery={onOpenGallery}
              />
            );
            return elements;
          })()
        : renderChildren(hasBgLayer);

      return (
        <div
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={frameStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          {activeShader && (
            <ShaderFillLayer
              shader={activeShader}
              variableStore={variableStore}
              paused={shaderPaused}
            />
          )}
          {hasCover && <CoverImage src={coverSrc} size={renderNode.style.coverSize} position={renderNode.style.coverPosition} />}
          {needsScrim && <CoverScrim background={resolveCoverScrimBackground(renderNode.style)} />}
          {renderedChildren}
        </div>
      );
    }

    case "text": {
      const textStyle: React.CSSProperties = {
        ...cssStyle,
        boxSizing: "border-box",
        ...selectionStyle,
      };

      if (showBreakoutBadge && textStyle.position !== "absolute") {
        textStyle.position = "relative";
      }

      return (
        <div
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={textStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            // Don't re-select (which exits edit mode) if clicking inside active contentEditable
            if (isEditing) return;
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          <TextContent
            node={renderNode}
            isEditing={isEditing}
            onStartEdit={() => onStartEdit(node.id)}
            onCommitEdit={(newText, richText, isRevert) => onCommitEdit(node.id, newText, richText, isRevert)}
            onLiveRichText={
              onLiveRichText
                ? (newText, richText) => onLiveRichText(node.id, newText, richText)
                : undefined
            }
            onDiscardEdit={
              onDiscardTextEdit ? () => onDiscardTextEdit(node.id) : undefined
            }
          />
        </div>
      );
    }

    case "image": {
      const src = safeImageSrc(node.content?.src);
      if (!src) return null;

      const wrapperStyle: React.CSSProperties = {
        ...cssStyle,
        display: "block",
        boxSizing: "border-box",
        overflow: cssStyle.overflow ?? "hidden",
        ...selectionStyle,
      };

      if (showBreakoutBadge && wrapperStyle.position !== "absolute") {
        wrapperStyle.position = "relative";
      }

      const imgStyle: React.CSSProperties = {
        display: "block",
        width: "100%",
        height: cssStyle.height != null ? "100%" : "auto",
        objectFit: renderNode.style.objectFit || "cover",
        pointerEvents: "none",
      };

      return (
        <div
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={wrapperStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          <img
            src={src}
            alt={node.content?.alt || ""}
            style={imgStyle}
          />
        </div>
      );
    }

    case "button": {
      const btnStyle: React.CSSProperties = {
        ...buttonReset(renderNode),
        ...cssStyle,
        cursor: interactive ? "default" : "pointer",
        boxSizing: "border-box",
        ...selectionStyle,
      };

      if (showBreakoutBadge && btnStyle.position !== "absolute") {
        btnStyle.position = "relative";
      }

      return (
        <button
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={btnStyle}
          onClick={interactive ? (e) => {
            e.preventDefault(); e.stopPropagation();
            if (isEditing) return;
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onDoubleClick={interactive ? (e) => {
            e.preventDefault(); e.stopPropagation();
            if (isEditing) return;
            onStartEdit(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          {interactive ? (
            <EditableButtonLabel
              node={renderNode}
              isEditing={isEditing}
              onCommitEdit={(newLabel, isRevert) => onCommitEdit(node.id, newLabel, undefined, isRevert)}
            />
          ) : (
            buttonLabel(renderNode) || "Button"
          )}
        </button>
      );
    }

    case "divider": {
      const wrapperStyle: React.CSSProperties = {
        ...withoutBorder(cssStyle),
        boxSizing: "border-box",
        ...selectionStyle,
      };

      if (showBreakoutBadge && wrapperStyle.position !== "absolute") {
        wrapperStyle.position = "relative";
      }

      const hrStyle: React.CSSProperties = {
        ...dividerRuleStyle(
          renderNode,
          typeof cssStyle.borderColor === "string" ? cssStyle.borderColor : undefined,
        ),
        pointerEvents: "none",
      };

      return (
        <div
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={wrapperStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          <hr style={hrStyle} />
        </div>
      );
    }

    case "icon": {
      const icon = resolveIcon(node.content?.iconName ?? node.content?.icon);
      const strokeWidth = iconStrokeWidthOf(node);
      const wrapperStyle: React.CSSProperties = {
        ...iconWrapperStyle(cssStyle, renderNode),
        ...selectionStyle,
      };
      if (showBreakoutBadge && wrapperStyle.position !== "absolute") {
        wrapperStyle.position = "relative";
      }

      return (
        <span
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          role={node.content?.label ? "img" : undefined}
          aria-label={node.content?.label || undefined}
          aria-hidden={node.content?.label ? undefined : true}
          style={wrapperStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          <svg
            viewBox="0 0 24 24"
            width="100%"
            height="100%"
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ display: "block", width: "100%", height: "100%", flexShrink: 0, pointerEvents: "none" }}
          >
            {icon.elements.map((el, idx) =>
              React.createElement(el.tag, { key: idx, ...svgAttrsToReactProps(el.attrs) }),
            )}
          </svg>
        </span>
      );
    }

    case "input": {
      const iType = inputTypeOf(node);
      if (iType === "toggle") {
        const checked = Boolean(node.content?.checked);
        const wrapperStyle: React.CSSProperties = {
          ...withoutMotionStyleProperties(toggleTrackStyle(cssStyle, renderNode), renderNode, breakpoint),
          ...selectionStyle,
        };
        if (showBreakoutBadge && wrapperStyle.position !== "absolute") {
          wrapperStyle.position = "relative";
        }
        return (
          <div
            key={node.id}
            data-node-id={node.id}
            data-node-type={node.type}
            data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
            role="switch"
            aria-checked={checked}
            style={wrapperStyle}
            onClick={interactive ? (e) => {
              e.stopPropagation();
              if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
              onSelect(node.id);
            } : undefined}
            onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
            {...hoverHandlers}
          >
            {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
            <span style={toggleThumbStyle(renderNode)} />
          </div>
        );
      }

      const { text: displayText, isPlaceholder } = inputDisplayText(node);
      const wrapperStyle: React.CSSProperties = {
        ...withoutMotionStyleProperties(inputShellStyle(cssStyle, renderNode), renderNode, breakpoint),
        ...selectionStyle,
      };
      if (showBreakoutBadge && wrapperStyle.position !== "absolute") {
        wrapperStyle.position = "relative";
      }
      const searchIcon = iType === "search" ? resolveIcon("search") : null;
      const chevronIcon = iType === "select" ? resolveIcon("chevron-down") : null;

      return (
        <div
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={wrapperStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          {searchIcon && (
            <svg
              viewBox="0 0 24 24"
              width={15}
              height={15}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ display: "block", flexShrink: 0, opacity: 0.55, pointerEvents: "none" }}
            >
              {searchIcon.elements.map((el, idx) =>
                React.createElement(el.tag, { key: idx, ...svgAttrsToReactProps(el.attrs) }),
              )}
            </svg>
          )}
          <span style={inputTextSpanStyle(isPlaceholder)}>{displayText}</span>
          {chevronIcon && (
            <svg
              viewBox="0 0 24 24"
              width={15}
              height={15}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ display: "block", flexShrink: 0, opacity: 0.55, pointerEvents: "none" }}
            >
              {chevronIcon.elements.map((el, idx) =>
                React.createElement(el.tag, { key: idx, ...svgAttrsToReactProps(el.attrs) }),
              )}
            </svg>
          )}
        </div>
      );
    }

    case "svg": {
      let viewBox = sanitizeSvgViewBox(node.content?.svgViewBox);
      let elements = sanitizeSvgElements(node.content?.svgElements);
      if (elements.length === 0 && node.content?.svgMarkup) {
        const parsed = parseSafeSvgMarkup(node.content.svgMarkup);
        viewBox = node.content.svgViewBox ? sanitizeSvgViewBox(node.content.svgViewBox, parsed.viewBox) : parsed.viewBox;
        elements = parsed.elements;
      }
      const wrapperStyle: React.CSSProperties = {
        ...svgWrapperStyle(cssStyle),
        ...selectionStyle,
      };
      if (showBreakoutBadge && wrapperStyle.position !== "absolute") {
        wrapperStyle.position = "relative";
      }

      return (
        <div
          key={node.id}
          data-node-id={node.id}
          data-node-type={node.type}
          data-state-preview-active={statePreviewAttr}
          {...selectionNodeAttrs}
          style={wrapperStyle}
          onClick={interactive ? (e) => {
            e.stopPropagation();
            if (e.shiftKey && onToggleSelect) { onToggleSelect(node.id); return; }
            onSelect(node.id);
          } : undefined}
          onContextMenu={interactive && onContextMenu ? (e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); } : undefined}
          {...hoverHandlers}
        >
          {showBreakoutBadge && <BreakoutBadge zoom={zoom} />}
          <svg
            viewBox={viewBox}
            width="100%"
            height="100%"
            fill="none"
            stroke="currentColor"
            preserveAspectRatio="xMidYMid meet"
            style={{ display: "block", width: "100%", height: "100%", pointerEvents: "none" }}
          >
            {elements.map((el, idx) =>
              React.createElement(el.tag, { key: idx, ...svgAttrsToReactProps(el.attrs) }),
            )}
          </svg>
        </div>
      );
    }

    default:
      return null;
  }
}

// ── Unscaled Layout Measurement ─────────────────────────────────────
// Reads world-space box relative to `container` via offsetParent chain so
// parent CSS `transform: scale(zoom)` transitions never produce stale rects.

function measureRelativeToContainer(
  el: HTMLElement,
  container: HTMLElement,
  zoom: number,
): { top: number; left: number; width: number; height: number } {
  let top = 0;
  let left = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== container) {
    left += cur.offsetLeft;
    top += cur.offsetTop;
    const parent = cur.offsetParent as HTMLElement | null;
    if (!parent) break;
    if (parent !== container) {
      left += parent.clientLeft;
      top += parent.clientTop;
    }
    cur = parent;
  }
  if (cur === container && (el.offsetWidth > 0 || el.offsetHeight > 0)) {
    return {
      top,
      left,
      width: el.offsetWidth,
      height: el.offsetHeight,
    };
  }
  const cr = container.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  const safeZoom = zoom || 1;
  return {
    top: (er.top - cr.top) / safeZoom,
    left: (er.left - cr.left) / safeZoom,
    width: el.offsetWidth > 0 ? el.offsetWidth : er.width / safeZoom,
    height: el.offsetHeight > 0 ? el.offsetHeight : er.height / safeZoom,
  };
}

// ── Resize Overlay ────────────────────────────────────────────────
// Measures the selected node's DOM element and positions resize handles over it.

function ResizeOverlay({
  selectedNodeId,
  editingNodeId,
  tree,
  containerRef,
  zoom,
  hideRootSelectionChrome = false,
  onUpdateNodeStyle,
  onPushHistory,
  onResizeStart,
  onResizeDone,
  onSizingModeChanged,
}: {
  selectedNodeId: string | null;
  editingNodeId: string | null;
  tree: DesignNode;
  containerRef: React.RefObject<HTMLDivElement | null>;
  zoom: number;
  hideRootSelectionChrome?: boolean;
  onUpdateNodeStyle?: (nodeId: string, style: Partial<DesignNodeStyle>) => void;
  onPushHistory?: (description: string) => void;
  onResizeStart?: () => void;
  onResizeDone?: () => void;
  onSizingModeChanged?: (axes: "width" | "height" | "both") => void;
}) {
  const [nodeRect, setNodeRect] = React.useState<{ top: number; left: number; width: number; height: number } | null>(null);

  // Measure the selected node's bounding box relative to the container
  React.useEffect(() => {
    if (!selectedNodeId || editingNodeId || !containerRef.current) {
      setNodeRect(null);
      return;
    }

    const container = containerRef.current;
    const nodeEl = container.querySelector<HTMLElement>(`[data-node-id="${selectedNodeId}"]`);
    if (!nodeEl) {
      setNodeRect(null);
      return;
    }

    const measure = () => {
      setNodeRect(measureRelativeToContainer(nodeEl, container, zoom));
    };

    measure();

    // Re-measure on resize/mutation (handles layout changes during resize)
    const observer = new ResizeObserver(measure);
    observer.observe(nodeEl);

    // Also observe mutations on the container in case DOM structure changes
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(container, { childList: true, subtree: true });

    // Re-measure after discrete zoom CSS transform transition settles
    const surface = container.closest<HTMLElement>('[data-canvas-surface="true"]');
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.propertyName === "transform") measure();
    };
    surface?.addEventListener("transitionend", onTransitionEnd);
    const fallbackTimer = window.setTimeout(measure, 180);

    return () => {
      observer.disconnect();
      mutationObserver.disconnect();
      surface?.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(fallbackTimer);
    };
  }, [selectedNodeId, editingNodeId, containerRef, zoom, tree]);

  const selectedNode = selectedNodeId ? findDesignNodeById(tree, selectedNodeId) : null;
  const getResizeBreakoutOrigin = React.useCallback(() => {
    if (!containerRef.current || !selectedNode || selectedNode.style.position === "absolute") {
      return null;
    }

    const parentNode = findDesignNodeParent(tree, selectedNode.id);
    if (!parentNode) return null;

    const nodeEl = containerRef.current.querySelector<HTMLElement>(`[data-node-id="${selectedNode.id}"]`);
    const parentEl = containerRef.current.querySelector<HTMLElement>(`[data-node-id="${parentNode.id}"]`);
    if (!nodeEl || !parentEl) return null;

    const nodeDomRect = nodeEl.getBoundingClientRect();
    const parentDomRect = parentEl.getBoundingClientRect();
    const scale = zoom || 1;

    return {
      x: Math.round((nodeDomRect.left - parentDomRect.left) / scale),
      y: Math.round((nodeDomRect.top - parentDomRect.top) / scale),
      zIndex: selectedNode.style.zIndex ?? 1,
    };
  }, [containerRef, selectedNode, tree, zoom]);

  if (!nodeRect || !selectedNode || editingNodeId) return null;
  const showOutline = zoom > 1 && (!hideRootSelectionChrome || selectedNode.id !== tree.id);
  if (!showOutline && !onUpdateNodeStyle) return null;

  // Apply the node's rotation to the resize overlay so handles match the element
  const rotation = selectedNode.style.transform?.rotate ?? 0;
  const originX = selectedNode.style.transformOrigin?.x ?? 50;
  const originY = selectedNode.style.transformOrigin?.y ?? 50;

  return (
    <div
      data-editor-overlay="true"
      style={{
        position: "absolute",
        top: nodeRect.top,
        left: nodeRect.left,
        width: nodeRect.width,
        height: nodeRect.height,
        pointerEvents: "none",
        zIndex: 30,
        ...(rotation !== 0 ? {
          transform: `rotate(${rotation}deg)`,
          transformOrigin: `${originX}% ${originY}%`,
        } : {}),
      }}
    >
      {showOutline && (
        <SelectionOutlineOverlay
          color={selectedNode.type === "text" ? CANVAS_SEL_TEXT_PRIMARY : CANVAS_SEL_PRIMARY}
          zoom={zoom}
          offsetPx={selectedNode.type === "text" ? 3 : 0}
        />
      )}
      {onUpdateNodeStyle && (
        <div style={{ pointerEvents: "auto" }}>
          <DesignNodeResizeHandles
            node={selectedNode}
            nodeRect={{ width: nodeRect.width, height: nodeRect.height }}
            zoom={zoom}
            onResize={(styleUpdate) => {
              onUpdateNodeStyle(selectedNode.id, styleUpdate);
            }}
            onResizeEnd={(styleUpdate) => {
              onUpdateNodeStyle(selectedNode.id, styleUpdate);
              onPushHistory?.("Resize element");
            }}
            onResizeStart={onResizeStart}
            onResizeDone={onResizeDone}
            onSizingModeChanged={onSizingModeChanged}
            getBreakoutOrigin={getResizeBreakoutOrigin}
          />
        </div>
      )}
    </div>
  );
}

// ── Public Component ───────────────────────────────────────────────

export function ComposeDocumentViewV6({
  tree,
  breakpoint = "desktop",
  components = [],
  selectedNodeId = null,
  selectedNodeIds = [],
  onSelectNode,
  onToggleNodeSelection,
  onSetSelectedNodes,
  onUpdateContent,
  onUpdateRichText,
  onUpdateNodeStyle,
  onPushHistory,
  onRevertHistorySession,
  onDropNoopHistory,
  onDiscardTextEdit,
  interactive = false,
  itemId = null,
  zoom = 1,
  onContextMenu,
  onInsertSection,
  canvasTool = "select",
  masterEditDirty = false,
  onOpenGallery,
  hideRootSelectionChrome = false,
  onDrawComplete,
  isItemDragging = false,
  variableStore = null,
  activeInteractionState = "default",
  atomicRoot = false,
}: ComposeDocumentViewV6Props) {
  const selectedIds = React.useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);
  const childInteractive = interactive && !atomicRoot;
  const [editingNodeId, setEditingNodeId] = React.useState<string | null>(null);
  const historyPushedRef = React.useRef(false);
  const liveMutatedInSessionRef = React.useRef(false);
  const sessionHistoryKeyRef = React.useRef<symbol | null>(null);
  const pendingAutoEditNodeIdRef = React.useRef<string | null>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const motionScopeId = React.useId();
  const [replay, setReplay] = React.useState(() => ({ all: 0, nodes: new Map<string, number>() }));
  const cssVars = React.useMemo(() => variablesToCssVars(variableStore), [variableStore]);

  const componentsEpoch = computeComponentsResolveEpoch(components);
  const instanceTree = React.useMemo(
    () => resolveTree(tree, components),
    masterEditDirty ? [tree, components] : [tree, componentsEpoch]
  );
  const resolvedTree = React.useMemo(() => resolveBreakpointTree(instanceTree, breakpoint), [instanceTree, breakpoint]);

  React.useEffect(() => {
    if (!itemId) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<MotionReplayEventDetail>).detail;
      if (detail?.itemId !== itemId) return;
      const { nodeId } = detail;
      setReplay((current) => {
        if (nodeId === undefined) return { all: current.all + 1, nodes: new Map() };
        const nodes = new Map(current.nodes);
        nodes.set(nodeId, (nodes.get(nodeId) ?? 0) + 1);
        return { all: current.all, nodes };
      });
    };
    window.addEventListener(MOTION_REPLAY_EVENT, handler);
    return () => window.removeEventListener(MOTION_REPLAY_EVENT, handler);
  }, [itemId]);

  const motionScope = `[data-motion-scope="${escapeCssAttributeValue(motionScopeId)}"]`;
  const motionCss = React.useMemo(() => {
    if (!treeHasMotion(resolvedTree, breakpoint)) return "";
    return collectTreeMotionCss(resolvedTree, {
      breakpoint,
      scopePrefix: motionScopeId,
      selectorForNode: (nodeId) => `${motionScope} [data-node-id="${escapeCssAttributeValue(nodeId)}"]`,
      replayKeyForNode: (nodeId) => `${replay.all}:${replay.nodes.get(nodeId) ?? 0}`,
    }).css;
  }, [breakpoint, motionScope, motionScopeId, replay, resolvedTree]);

  const stateCss = React.useMemo(() => {
    if (!treeHasInteractionStates(resolvedTree, breakpoint)) return "";
    return collectTreeStateCss(resolvedTree, {
      breakpoint,
      selectorForNode: (nodeId) => `${motionScope} [data-node-id="${escapeCssAttributeValue(nodeId)}"]`,
      variableStore: variableStore ?? undefined,
      editorCanvas: true,
    }).css;
  }, [breakpoint, motionScope, resolvedTree, variableStore]);

  const combinedScopedCss = React.useMemo(
    () => [motionCss, stateCss].filter(Boolean).join("\n"),
    [motionCss, stateCss],
  );

  // ── Resize state lifted from DesignNodeResizeHandles ──────────────
  const [isResizing, setIsResizing] = React.useState(false);

  // ── Sizing mode toast state ────────────────────────────────────────
  const [sizingToast, setSizingToast] = React.useState<"width" | "height" | "both" | null>(null);
  const handleSizingModeChanged = React.useCallback((axes: "width" | "height" | "both") => {
    setSizingToast(axes);
  }, []);
  const handleToastDismiss = React.useCallback(() => {
    setSizingToast(null);
  }, []);

  // ── Shared interaction suppression flag ────────────────────────────
  // True when ANY interaction is active: drag, resize, pan, text edit.
  // The hover handler reads this to suppress outlines during interactions.
  const isInteractingRef = React.useRef(false);

  // ── Local space-held tracking (for hover suppression) ─────────────
  const spaceHeldRef = React.useRef(false);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat) {
        // Same rule as the canvas pan in useCanvasGestures: only Space the canvas owns.
        if (!shouldCanvasHandleKey(e)) return;
        spaceHeldRef.current = true;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceHeldRef.current = false;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // ── Hover outline (direct DOM, zero re-renders) ────────────────────
  const hoverElRef = React.useRef<HTMLElement | null>(null);

  // ── Hover label (direct DOM mutation, same pattern as hover outline) ──
  const hoverLabelRef = React.useRef<HTMLDivElement | null>(null);

  // ── Measurement guides (direct DOM mutation — up to 4 line+pill pairs) ──
  const measureGuidesRef = React.useRef<{
    lines: HTMLDivElement[];
    pills: HTMLDivElement[];
  } | null>(null);

  React.useEffect(() => {
    if (!containerRef.current) return;
    const lines: HTMLDivElement[] = [];
    const pills: HTMLDivElement[] = [];

    for (let i = 0; i < 4; i++) {
      const line = document.createElement("div");
      line.style.cssText = `
        position: absolute; background: rgba(75, 87, 219, 0.75);
        pointer-events: none; z-index: 10000; display: none;
      `;
      containerRef.current.appendChild(line);
      lines.push(line);

      const pill = document.createElement("div");
      pill.style.cssText = `
        position: absolute; z-index: 10001; pointer-events: none; display: none;
        transform: translate(-50%, -50%);
      `;
      pill.innerHTML = `<span style="
        font-size: 9px; font-family: 'IBM Plex Mono', monospace;
        color: white; background: #4B57DB;
        padding: 0 4px; border-radius: 2px; white-space: nowrap;
      ">0</span>`;
      containerRef.current.appendChild(pill);
      pills.push(pill);
    }

    measureGuidesRef.current = { lines, pills };
    return () => {
      lines.forEach(l => l.remove());
      pills.forEach(p => p.remove());
    };
  }, []);

  function hideMeasureGuides() {
    if (!measureGuidesRef.current) return;
    for (const line of measureGuidesRef.current.lines) line.style.display = "none";
    for (const pill of measureGuidesRef.current.pills) pill.style.display = "none";
  }

  React.useEffect(() => {
    if (!containerRef.current) return;
    const label = document.createElement("div");
    label.style.cssText = `
      position: absolute; z-index: 10001; pointer-events: none;
      opacity: 0; transition: opacity 100ms ease;
    `;
    label.innerHTML = `<span style="
      font-size: 10px; font-family: system-ui, -apple-system, sans-serif;
      font-weight: 500;
      color: ${CANVAS_SEL_LABEL};
      background: transparent;
      padding: 0;
      white-space: nowrap;
    "></span>`;
    containerRef.current.appendChild(label);
    hoverLabelRef.current = label;
    return () => { label.remove(); };
  }, []);

  const clearHoverOutline = React.useCallback(() => {
    const el = hoverElRef.current;
    if (el) {
      const nodeId = el.getAttribute("data-node-id");
      const selected = nodeId === selectedNodeId || (nodeId && selectedIds.has(nodeId));
      // At high zoom, selection uses the SVG overlay or an inset shadow.
      if (zoom > 1 || !selected) {
        el.style.outline = "";
        el.style.outlineOffset = "";
      }
      el.style.cursor = "";
    }
    hoverElRef.current = null;
    if (hoverLabelRef.current) {
      hoverLabelRef.current.style.opacity = "0";
    }
    hideMeasureGuides();
  }, [selectedNodeId, selectedIds, zoom]);

  const handleHoverMove = React.useCallback(
    (e: React.MouseEvent) => {
      if (!interactive) return;

      // ── Suppress hover during any active interaction ──────────────
      if (isInteractingRef.current || spaceHeldRef.current) {
        if (hoverElRef.current) {
          hoverElRef.current.style.outline = "";
          hoverElRef.current.style.outlineOffset = "";
          hoverElRef.current.style.cursor = "";
          hoverElRef.current = null;
        }
        if (hoverLabelRef.current) {
          hoverLabelRef.current.style.opacity = "0";
        }
        hideMeasureGuides();
        return;
      }

      const target = (e.target as HTMLElement).closest<HTMLElement>("[data-node-id]");
      if (!target) {
        clearHoverOutline();
        return;
      }
      const nodeId = target.getAttribute("data-node-id");
      // Selected nodes (or root frame when CanvasFrame owns root chrome) must never keep hover chrome
      if (
        (hideRootSelectionChrome && nodeId === resolvedTree.id) ||
        (nodeId && (nodeId === selectedNodeId || selectedIds.has(nodeId)))
      ) {
        clearHoverOutline();
        return;
      }
      // Same unselected element — nothing to do
      if (target === hoverElRef.current) return;
      // Swap outline
      clearHoverOutline();
      const hoverInvZoom = 1 / Math.max(zoom, 0.1);
      target.style.outline = `${hoverInvZoom}px solid rgba(75, 87, 219, 0.45)`;
      target.style.outlineOffset = `${-hoverInvZoom}px`;
      // ── Cursor: pointer for unselected hovered nodes ──────────────
      target.style.cursor = "pointer";
      hoverElRef.current = target;

      // ── Hover label: position and show (same formatter as selection label) ──
      // Root only, as in Figma: a nested node's label would sit 16px up, on the
      // previous sibling's content. The layers panel and inspector name nested nodes.
      if (hoverLabelRef.current && nodeId !== resolvedTree.id) {
        hoverLabelRef.current.style.opacity = "0";
      } else if (hoverLabelRef.current && containerRef.current) {
        const containerRect = containerRef.current.getBoundingClientRect();
        const nodeRect = target.getBoundingClientRect();
        const hoveredDesign = nodeId ? findDesignNodeById(resolvedTree, nodeId) : null;
        const displayType = hoveredDesign
          ? formatDesignNodeLabel(hoveredDesign)
          : (() => {
              const nodeType = target.getAttribute("data-node-type") || "frame";
              return nodeType.charAt(0).toUpperCase() + nodeType.slice(1);
            })();

        const invZoom = 1 / Math.max(zoom, 0.25);
        hoverLabelRef.current.style.height = "16px";
        hoverLabelRef.current.style.display = "flex";
        hoverLabelRef.current.style.alignItems = "flex-end";
        hoverLabelRef.current.style.paddingBottom = "4px";
        hoverLabelRef.current.style.top = `${(nodeRect.top - containerRect.top) / zoom - 16}px`;
        hoverLabelRef.current.style.left = `${(nodeRect.left - containerRect.left) / zoom}px`;
        hoverLabelRef.current.style.transform = `scale(${invZoom})`;
        hoverLabelRef.current.style.transformOrigin = "bottom left";
        hoverLabelRef.current.querySelector("span")!.textContent = displayType;
        hoverLabelRef.current.style.opacity = "1";
      }

      // ── Measurement guides: show spacing to nearest siblings ────────
      const hoveredNodeId = target.getAttribute("data-node-id");
      if (hoveredNodeId && hoveredNodeId !== selectedNodeId && !selectedIds.has(hoveredNodeId) && measureGuidesRef.current) {
        const parent = findDesignNodeParent(resolvedTree, hoveredNodeId);
        if (parent && containerRef.current) {
          const cr = containerRef.current.getBoundingClientRect();
          const hr = target.getBoundingClientRect();

          // Hovered node rect in container-relative coords
          const H = {
            top: (hr.top - cr.top) / zoom,
            left: (hr.left - cr.left) / zoom,
            right: (hr.right - cr.left) / zoom,
            bottom: (hr.bottom - cr.top) / zoom,
          };

          const MAX_GAP = 500;
          let guideIndex = 0;

          // Check each sibling — find closest per direction
          type SiblingGap = { direction: "top" | "bottom" | "left" | "right"; gap: number; sRect: typeof H };
          const closestPerDir: Record<string, SiblingGap> = {};

          for (const sibling of parent.children ?? []) {
            if (sibling.id === hoveredNodeId) continue;
            const sibEl = containerRef.current.querySelector<HTMLElement>(
              `[data-node-id="${sibling.id}"]`
            );
            if (!sibEl) continue;
            const sr = sibEl.getBoundingClientRect();
            const S = {
              top: (sr.top - cr.top) / zoom,
              left: (sr.left - cr.left) / zoom,
              right: (sr.right - cr.left) / zoom,
              bottom: (sr.bottom - cr.top) / zoom,
            };

            // Horizontal overlap check
            const hOverlap = S.right > H.left && S.left < H.right;
            // Vertical overlap check
            const vOverlap = S.bottom > H.top && S.top < H.bottom;

            // Above
            if (hOverlap && S.bottom <= H.top) {
              const gap = H.top - S.bottom;
              if (gap > 0 && gap < MAX_GAP && (!closestPerDir.top || gap < closestPerDir.top.gap)) {
                closestPerDir.top = { direction: "top", gap, sRect: S };
              }
            }
            // Below
            if (hOverlap && S.top >= H.bottom) {
              const gap = S.top - H.bottom;
              if (gap > 0 && gap < MAX_GAP && (!closestPerDir.bottom || gap < closestPerDir.bottom.gap)) {
                closestPerDir.bottom = { direction: "bottom", gap, sRect: S };
              }
            }
            // Left
            if (vOverlap && S.right <= H.left) {
              const gap = H.left - S.right;
              if (gap > 0 && gap < MAX_GAP && (!closestPerDir.left || gap < closestPerDir.left.gap)) {
                closestPerDir.left = { direction: "left", gap, sRect: S };
              }
            }
            // Right
            if (vOverlap && S.left >= H.right) {
              const gap = S.left - H.right;
              if (gap > 0 && gap < MAX_GAP && (!closestPerDir.right || gap < closestPerDir.right.gap)) {
                closestPerDir.right = { direction: "right", gap, sRect: S };
              }
            }
          }

          // Position the guide elements
          const { lines, pills } = measureGuidesRef.current;
          const guideInvZoom = 1 / Math.max(zoom, 0.1);
          const pillInvScale = 1 / Math.max(zoom, 0.25);

          for (const [dir, info] of Object.entries(closestPerDir)) {
            if (guideIndex >= 4) break;
            const line = lines[guideIndex];
            const pill = pills[guideIndex];
            const dist = Math.round(info.gap);

            if (dir === "top" || dir === "bottom") {
              // Vertical line between nodes
              const x = (H.left + H.right) / 2;
              const y1 = dir === "top" ? info.sRect.bottom : H.bottom;
              const y2 = dir === "top" ? H.top : info.sRect.top;
              line.style.cssText = `
                position: absolute; background: rgba(75, 87, 219, 0.75);
                pointer-events: none; z-index: 10000; display: block;
                left: ${x}px; top: ${y1}px; width: ${guideInvZoom}px; height: ${y2 - y1}px;
              `;
              pill.style.cssText = `
                position: absolute; z-index: 10001; pointer-events: none; display: block;
                transform: translate(-50%, -50%) scale(${pillInvScale});
                left: ${x}px; top: ${(y1 + y2) / 2}px;
              `;
            } else {
              // Horizontal line between nodes
              const y = (H.top + H.bottom) / 2;
              const x1 = dir === "left" ? info.sRect.right : H.right;
              const x2 = dir === "left" ? H.left : info.sRect.left;
              line.style.cssText = `
                position: absolute; background: rgba(75, 87, 219, 0.75);
                pointer-events: none; z-index: 10000; display: block;
                left: ${x1}px; top: ${y}px; width: ${x2 - x1}px; height: ${guideInvZoom}px;
              `;
              pill.style.cssText = `
                position: absolute; z-index: 10001; pointer-events: none; display: block;
                transform: translate(-50%, -50%) scale(${pillInvScale});
                left: ${(x1 + x2) / 2}px; top: ${y}px;
              `;
            }

            pill.querySelector("span")!.textContent = String(dist);
            guideIndex++;
          }

          // Hide unused guides
          for (let i = guideIndex; i < 4; i++) {
            lines[i].style.display = "none";
            pills[i].style.display = "none";
          }
        } else {
          hideMeasureGuides();
        }
      } else {
        hideMeasureGuides();
      }
    },
    [interactive, selectedNodeId, selectedIds, clearHoverOutline, zoom, resolvedTree, hideRootSelectionChrome]
  );

  const handleHoverLeave = React.useCallback(() => {
    clearHoverOutline();
    hideMeasureGuides();
  }, [clearHoverOutline]);

  // Clear hover outline when selection changes (it now gets the solid outline)
  React.useEffect(() => {
    if (hoverElRef.current) {
      const hoveredId = hoverElRef.current.getAttribute("data-node-id");
      if (hoveredId === selectedNodeId || (hoveredId && selectedIds.has(hoveredId))) {
        clearHoverOutline();
      }
    }
  }, [selectedNodeId, selectedIds, clearHoverOutline]);

  // ── Snap guides for drag alignment ──────────────────────────────
  // Track drag state at the component level so snap hook can react
  const [dragState, setDragState] = React.useState<{ isDragging: boolean; draggedNodeId: string | null }>({
    isDragging: false,
    draggedNodeId: null,
  });

  const snapGuidesHook = useSnapGuides({
    tree,
    draggedNodeId: dragState.draggedNodeId,
    isDragging: dragState.isDragging,
  });

  // ── Drag-to-reposition for absolute-positioned nodes ────────────
  const { isDragging, draggedNodeId } = useDragDesignNode({
    tree,
    breakpoint,
    selectedNodeId,
    selectedNodeIds,
    itemId,
    zoom,
    interactive: childInteractive,
    canvasTool,
    containerRef,
    snapPosition: snapGuidesHook.snapPosition,
    onSelectNode: (nodeId) => {
      exitAnyActiveTextEditingV6();
      setEditingNodeId(null);
      onSelectNode?.(nodeId);
    },
  });

  // Sync drag state from the drag hook into the snap hook's input
  React.useEffect(() => {
    setDragState({ isDragging, draggedNodeId: draggedNodeId ?? null });
  }, [isDragging, draggedNodeId]);

  // ── Rubber-band (marquee) selection ───────────────────────────────
  const rubberBandHandleSetNodes = React.useCallback(
    (nodeIds: string[]) => {
      if (nodeIds.length === 0) return;
      if (nodeIds.length === 1) {
        // Single node — equivalent to single-select
        onSelectNode?.(nodeIds[0]);
        return;
      }
      // Multi-select — use batch setter if available, fall back to single-select on primary
      if (onSetSelectedNodes) {
        onSetSelectedNodes(nodeIds);
      } else {
        onSelectNode?.(nodeIds[0]);
      }
    },
    [onSelectNode, onSetSelectedNodes],
  );

  const rubberBandHandleDeselectAll = React.useCallback(() => {
    onSelectNode?.(null);
  }, [onSelectNode]);

  const rubberBandEnabled = canvasTool === "select";
  const suppressNextClickRef = React.useRef(false);

  const handleFrameCommit = React.useCallback(
    (payload: FrameDrawCommitPayload) => {
      if (!onInsertSection) return;
      const target = resolveInsertTargetForRawTree(
        tree,
        resolvedTree,
        payload.startClientX,
        payload.startClientY,
        containerRef.current
      );
      if (!target) return;
      const parentNode = findDesignNodeById(tree, target.parentId);
      if (!parentNode) return;
      const index = parentNode.children?.length ?? 0;

      const parentDisplay = designStyleToCSS(parentNode.style).display;
      const isFlowParent = parentDisplay === "flex" || parentDisplay === "grid";

      const cr = containerRef.current?.getBoundingClientRect();
      if (!cr) return;
      const pr = target.offsetElement.getBoundingClientRect();
      const ox = (pr.left - cr.left) / zoom;
      const oy = (pr.top - cr.top) / zoom;

      const id = `frame-${Date.now()}-${++_insertCounter}`;
      const section: DesignNode = {
        id,
        type: "frame",
        name: "Frame",
        style: {
          ...(isFlowParent
            ? {}
            : {
                position: "absolute" as const,
                x: Math.round(payload.x - ox),
                y: Math.round(payload.y - oy),
              }),
          width: Math.max(24, Math.round(payload.width)),
          height: Math.max(24, Math.round(payload.height)),
          display: "flex",
          flexDirection: "column",
          background: "#FFFFFF",
          borderWidth: 1,
          borderColor: "rgba(0, 0, 0, 0.1)",
          padding: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        children: [],
      };
      suppressNextClickRef.current = true;
      requestAnimationFrame(() => {
        suppressNextClickRef.current = false;
      });
      onInsertSection(index, section, target.parentId);
      onSelectNode?.(id);
      onDrawComplete?.();
    },
    [onInsertSection, onSelectNode, onDrawComplete, tree, resolvedTree, zoom]
  );

  const handleTextCommit = React.useCallback(
    (payload: TextPlaceCommitPayload) => {
      if (!onInsertSection) return;
      const target = resolveInsertTargetForRawTree(
        tree,
        resolvedTree,
        payload.startClientX,
        payload.startClientY,
        containerRef.current
      );
      if (!target) return;
      const parentNode = findDesignNodeById(tree, target.parentId);
      if (!parentNode) return;
      const index = parentNode.children?.length ?? 0;

      const parentDisplay = designStyleToCSS(parentNode.style).display;
      const isFlowParent = parentDisplay === "flex" || parentDisplay === "grid";
      const parentBg = parseColor(parentNode.style.background);
      const darkText = parseColor("#161618")!;
      const lightText = parseColor("#F0F0F2")!;
      const defaultForeground =
        parentBg?.a === 1 && contrastRatio(lightText, parentBg) > contrastRatio(darkText, parentBg)
          ? "#F0F0F2"
          : "#161618";

      const cr = containerRef.current?.getBoundingClientRect();
      if (!cr) return;
      const pr = target.offsetElement.getBoundingClientRect();
      const ox = (pr.left - cr.left) / zoom;
      const oy = (pr.top - cr.top) / zoom;

      const id = `text-${Date.now()}-${++_insertCounter}`;
      const isClick = payload.mode === "click";
      const w = isClick ? ("hug" as const) : Math.max(24, Math.round(payload.width));
      const h = isClick ? ("hug" as const) : Math.max(20, Math.round(payload.height));

      const section: DesignNode = {
        id,
        type: "text",
        name: "Text",
        style: {
          ...(isFlowParent
            ? {}
            : {
                position: "absolute" as const,
                x: Math.round(payload.x - ox),
                y: Math.round(payload.y - oy),
              }),
          width: w,
          height: h,
          fontSize: 16,
          lineHeight: 1.4,
          foreground: defaultForeground,
        },
        content: { text: "" },
      };
      suppressNextClickRef.current = true;
      requestAnimationFrame(() => {
        suppressNextClickRef.current = false;
      });
      pendingAutoEditNodeIdRef.current = id;
      onInsertSection(index, section, target.parentId);
      onSelectNode?.(id);
      onDrawComplete?.();
    },
    [onInsertSection, onSelectNode, onDrawComplete, tree, resolvedTree, zoom]
  );

  const frameDraw = useFrameDraw({
    containerRef,
    zoom,
    interactive: childInteractive,
    canvasTool,
    spaceHeldRef,
    onCommit: handleFrameCommit,
  });

  const textPlace = useTextPlace({
    containerRef,
    zoom,
    interactive: childInteractive,
    canvasTool,
    spaceHeldRef,
    onCommit: handleTextCommit,
  });

  const rubberBand = useRubberBandSelection({
    containerRef,
    tree,
    zoom,
    interactive: childInteractive,
    enabled: rubberBandEnabled && childInteractive,
    spaceHeldRef,
    isInteractingRef,
    existingSelection: selectedNodeIds,
    itemId: itemId ?? null,
    onSetSelectedNodes: rubberBandHandleSetNodes,
    onDeselectAll: rubberBandHandleDeselectAll,
  });

  useCanvasReparentAltDrag({
    tree,
    itemId,
    selectedNodeIds,
    interactive: childInteractive,
    containerRef,
  });

  const mergedPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      if (!interactive) return;
      if ((e.target as HTMLElement).closest("[data-resize-handle]")) return;
      if (canvasTool === "frame") {
        frameDraw.handlePointerDown(e);
        e.stopPropagation();
        const targetNodeId =
          (e.target as HTMLElement).closest("[data-node-id]")?.getAttribute("data-node-id") ?? null;
        return;
      }
      if (canvasTool === "text") {
        textPlace.handlePointerDown(e);
        e.stopPropagation();
        const targetNodeId =
          (e.target as HTMLElement).closest("[data-node-id]")?.getAttribute("data-node-id") ?? null;
        return;
      }
      rubberBand.handlePointerDown(e);
      // Keep document pointer events off CanvasArtboard's useDrag (moves whole artboard).
      e.stopPropagation();
    },
    [interactive, canvasTool, frameDraw, textPlace, rubberBand]
  );

  const mergedPointerMove = React.useCallback(
    (e: React.PointerEvent) => {
      if (!interactive) return;
      if (isResizing) {
        e.stopPropagation();
        return;
      }
      if (canvasTool === "frame") {
        frameDraw.handlePointerMove(e);
        e.stopPropagation();
        return;
      }
      if (canvasTool === "text") {
        textPlace.handlePointerMove(e);
        e.stopPropagation();
        return;
      }
      rubberBand.handlePointerMove(e);
      e.stopPropagation();
    },
    [interactive, isResizing, canvasTool, frameDraw, textPlace, rubberBand]
  );

  const mergedPointerUp = React.useCallback(
    (e: React.PointerEvent) => {
      if (!interactive) return;
      if (isResizing) {
        e.stopPropagation();
        return;
      }
      if (canvasTool === "frame") {
        frameDraw.handlePointerUp(e);
        e.stopPropagation();
        return;
      }
      if (canvasTool === "text") {
        textPlace.handlePointerUp(e);
        e.stopPropagation();
        return;
      }
      rubberBand.handlePointerUp(e);
      e.stopPropagation();
    },
    [interactive, isResizing, canvasTool, frameDraw, textPlace, rubberBand]
  );

  // ── Update interaction suppression flag ────────────────────────────
  // isDragging, isResizing, editingNodeId, marquee are reactive — update ref in effect.
  // spaceHeld is read directly from ref in the hover handler (no effect needed).
  React.useEffect(() => {
    isInteractingRef.current =
      isDragging ||
      isResizing ||
      editingNodeId !== null ||
      rubberBand.marqueeRect !== null ||
      frameDraw.drawRect !== null ||
      textPlace.drawRect !== null;
  }, [isDragging, isResizing, editingNodeId, rubberBand.marqueeRect, frameDraw.drawRect, textPlace.drawRect]);

  // ── Selection label (React-rendered, only changes on selection) ──────
  const selectedNodeInfo = React.useMemo(() => {
    if (!selectedNodeId || editingNodeId) return null;
    if (hideRootSelectionChrome && selectedNodeId === resolvedTree.id) return null;
    // Root only, as in Figma: a nested node's label would paint over the sibling
    // above it. The inspector header and layers panel name nested selections.
    if (selectedNodeId !== resolvedTree.id) return null;
    const node = findDesignNodeById(resolvedTree, selectedNodeId);
    if (!node) return null;
    return {
      text: formatDesignNodeLabel(node),
      nodeId: selectedNodeId,
    };
  }, [selectedNodeId, editingNodeId, resolvedTree, hideRootSelectionChrome]);

  const [selLabelPos, setSelLabelPos] = React.useState<{ top: number; left: number } | null>(null);

  React.useEffect(() => {
    if (!selectedNodeInfo || !containerRef.current) { setSelLabelPos(null); return; }
    const container = containerRef.current;
    const el = container.querySelector<HTMLElement>(
      `[data-node-id="${selectedNodeInfo.nodeId}"]`
    );
    if (!el) { setSelLabelPos(null); return; }
    const measure = () => {
      const rect = measureRelativeToContainer(el, container, zoom);
      setSelLabelPos({
        top: rect.top - 16,
        left: rect.left,
      });
    };
    measure();
    const surface = container.closest<HTMLElement>('[data-canvas-surface="true"]');
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.propertyName === "transform") measure();
    };
    surface?.addEventListener("transitionend", onTransitionEnd);
    const fallbackTimer = window.setTimeout(measure, 180);
    return () => {
      surface?.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(fallbackTimer);
    };
  }, [selectedNodeInfo, zoom, resolvedTree]);

  // ── Parent boundary on drill-in (React-rendered) ────────────────────
  const parentBoundaryId = React.useMemo(() => {
    if (!selectedNodeId) return null;
    const parent = findDesignNodeParent(resolvedTree, selectedNodeId);
    if (!parent || parent.id === resolvedTree.id) return null;
    return parent.id;
  }, [selectedNodeId, resolvedTree]);

  const [parentBounds, setParentBounds] = React.useState<{
    top: number; left: number; width: number; height: number;
  } | null>(null);

  React.useEffect(() => {
    if (editingNodeId) {
      setParentBounds(null);
      return;
    }
    if (!parentBoundaryId || !containerRef.current) { setParentBounds(null); return; }
    const container = containerRef.current;
    const el = container.querySelector<HTMLElement>(
      `[data-node-id="${parentBoundaryId}"]`
    );
    if (!el) { setParentBounds(null); return; }
    const measure = () => {
      setParentBounds(measureRelativeToContainer(el, container, zoom));
    };
    measure();
    const surface = container.closest<HTMLElement>('[data-canvas-surface="true"]');
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.propertyName === "transform") measure();
    };
    surface?.addEventListener("transitionend", onTransitionEnd);
    const fallbackTimer = window.setTimeout(measure, 180);
    return () => {
      surface?.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(fallbackTimer);
    };
  }, [parentBoundaryId, zoom, resolvedTree, editingNodeId]);

  // Determine if selected node is absolute (for move cursor)
  const selectedNodeIsAbsolute = React.useMemo(() => {
    if (!selectedNodeId || !interactive) return false;
    const node = findDesignNodeById(resolvedTree, selectedNodeId);
    return node?.style.position === "absolute";
  }, [selectedNodeId, interactive, resolvedTree]);

  // Clear editing state when selection changes, or promote newly inserted text straight into edit mode.
  React.useEffect(() => {
    const pendingId = pendingAutoEditNodeIdRef.current;
    if (
      pendingId &&
      interactive &&
      selectedNodeId === pendingId &&
      findDesignNodeById(resolvedTree, pendingId)
    ) {
      pendingAutoEditNodeIdRef.current = null;
      historyPushedRef.current = false;
      liveMutatedInSessionRef.current = false;
      setEditingNodeId(pendingId);
      return;
    }
    if (selectedNodeId !== editingNodeId) {
      setEditingNodeId(null);
    }
  }, [resolvedTree, selectedNodeId, editingNodeId, interactive]);

  // Apply move cursor to selected absolute node (not while typing)
  React.useEffect(() => {
    if (!containerRef.current || !selectedNodeId || !selectedNodeIsAbsolute || editingNodeId) return;
    const el = containerRef.current.querySelector<HTMLElement>(
      `[data-node-id="${selectedNodeId}"]`
    );
    if (!el) return;
    el.style.cursor = "move";
    return () => {
      el.style.cursor = "";
    };
  }, [selectedNodeId, selectedNodeIsAbsolute, editingNodeId]);

  // ── Drag opacity: dim selection outline during drag ────────────────
  React.useEffect(() => {
    if (!isDragging || !selectedNodeId || !containerRef.current || editingNodeId) return;
    if (hideRootSelectionChrome && selectedNodeId === resolvedTree.id) return;
    const el = containerRef.current.querySelector<HTMLElement>(
      `[data-node-id="${selectedNodeId}"]`
    );
    if (!el) return;
    const dragInvZoom = 1 / Math.max(zoom, 0.1);
    // Drop selection outline to 60% opacity during drag
    el.style.outline = `${dragInvZoom}px solid ${CANVAS_SEL_DRAG_DIM}`;
    el.style.outlineOffset = `${-dragInvZoom}px`;
    return () => {
      // Restore full selection outline on drag end
      el.style.outline = `${dragInvZoom}px solid ${CANVAS_SEL_PRIMARY}`;
      el.style.outlineOffset = `${-dragInvZoom}px`;
    };
  }, [isDragging, selectedNodeId, editingNodeId, hideRootSelectionChrome, resolvedTree.id, zoom]);

  const handleSelect = React.useCallback(
    (nodeId: string) => {
      if (suppressNextClickRef.current || canvasTool === "frame" || canvasTool === "text") return;
      exitAnyActiveTextEditingV6();
      setEditingNodeId(null);
      onSelectNode?.(nodeId);
    },
    [onSelectNode, canvasTool]
  );

  const handleToggleSelect = React.useCallback(
    (nodeId: string) => {
      if (suppressNextClickRef.current || canvasTool === "frame" || canvasTool === "text") return;
      exitAnyActiveTextEditingV6();
      setEditingNodeId(null);
      onToggleNodeSelection?.(nodeId);
    },
    [onToggleNodeSelection, canvasTool]
  );

  const handleStartEdit = React.useCallback(
    (nodeId: string) => {
      if (!interactive) return;
      // Keep selection in sync without handleSelect (that clears editing state).
      if (selectedNodeId !== nodeId) {
        onSelectNode?.(nodeId);
      }
      const sessionKey = Symbol("inline-text-edit");
      sessionHistoryKeyRef.current = sessionKey;
      liveMutatedInSessionRef.current = false;
      // Defer history push for brand-new empty text so Esc/empty blur leaves undo clean.
      const targetNode = findDesignNodeById(resolvedTree, nodeId);
      const isEmptyNewText =
        targetNode?.type === "text" &&
        (targetNode.content?.text ?? "").trim() === "" &&
        !hasRichFormatting(targetNode.content?.richText);
      if (!historyPushedRef.current && !isEmptyNewText) {
        onPushHistory?.("Edit text", sessionKey);
        historyPushedRef.current = true;
      }
      setEditingNodeId(nodeId);
    },
    [interactive, onPushHistory, selectedNodeId, onSelectNode, resolvedTree]
  );

  const handleLiveRichText = React.useCallback(
    (nodeId: string, newText: string, richText?: TextSpan[]) => {
      if (!sessionHistoryKeyRef.current) {
        sessionHistoryKeyRef.current = Symbol("inline-text-edit");
      }
      if (!historyPushedRef.current) {
        onPushHistory?.("Edit text", sessionHistoryKeyRef.current);
        historyPushedRef.current = true;
      }
      liveMutatedInSessionRef.current = true;
      if (onUpdateRichText) {
        onUpdateRichText(nodeId, newText, richText);
      } else {
        onUpdateContent?.(nodeId, "text", newText);
      }
    },
    [onUpdateRichText, onUpdateContent, onPushHistory]
  );

  const handleCommitEdit = React.useCallback(
    (nodeId: string, newText: string, richText?: TextSpan[], isRevert?: boolean) => {
      setEditingNodeId(null);
      const sessionKey = sessionHistoryKeyRef.current;
      const wasLiveMutated = liveMutatedInSessionRef.current;
      const wasHistoryPushed = historyPushedRef.current;
      sessionHistoryKeyRef.current = null;
      historyPushedRef.current = false;
      liveMutatedInSessionRef.current = false;

      if (isRevert) {
        if (wasHistoryPushed && sessionKey && onRevertHistorySession) {
          onRevertHistorySession(sessionKey);
          return;
        }
        if (wasLiveMutated) {
          const editedNode = findDesignNodeById(resolvedTree, nodeId);
          if (editedNode?.type === "button") {
            onUpdateContent?.(nodeId, "label", newText);
          } else if (onUpdateRichText) {
            onUpdateRichText(nodeId, newText, richText);
          } else {
            onUpdateContent?.(nodeId, "text", newText);
          }
        }
        if (wasHistoryPushed) {
          onDropNoopHistory?.();
        }
        return;
      }

      const editedNode = findDesignNodeById(resolvedTree, nodeId);
      const isButton = editedNode?.type === "button";
      const prevText = isButton
        ? (editedNode.content?.label ?? editedNode.content?.text ?? "")
        : (editedNode?.content?.text ?? "");
      const prevRichJson = JSON.stringify(editedNode?.content?.richText ?? null);
      const nextRichJson = JSON.stringify(richText ?? null);
      const changed = newText !== prevText || prevRichJson !== nextRichJson;

      if (changed && !wasHistoryPushed) {
        onPushHistory?.("Edit text", sessionKey ?? undefined);
      }

      if (changed) {
        if (isButton) {
          onUpdateContent?.(nodeId, "label", newText);
          return;
        }
        if (onUpdateRichText) {
          onUpdateRichText(nodeId, newText, richText);
        } else {
          onUpdateContent?.(nodeId, "text", newText);
        }
      } else if (wasHistoryPushed) {
        onDropNoopHistory?.();
      }
    },
    [
      onUpdateRichText,
      onUpdateContent,
      onPushHistory,
      onRevertHistorySession,
      onDropNoopHistory,
      resolvedTree,
    ]
  );

  const handleDiscardTextEditInner = React.useCallback(
    (nodeId: string) => {
      setEditingNodeId(null);
      sessionHistoryKeyRef.current = null;
      historyPushedRef.current = false;
      liveMutatedInSessionRef.current = false;
      onDiscardTextEdit?.(nodeId);
    },
    [onDiscardTextEdit]
  );

  React.useEffect(() => {
    if (!editingNodeId) return;
    if (!findDesignNodeById(resolvedTree, editingNodeId)) {
      setEditingNodeId(null);
      sessionHistoryKeyRef.current = null;
      historyPushedRef.current = false;
      liveMutatedInSessionRef.current = false;
    }
  }, [resolvedTree, editingNodeId]);

  // Listen for keyboard-initiated Enter-to-edit and route through the
  // normal V6 edit path so history/edit state stays coherent.
  React.useEffect(() => {
    if (!interactive || !itemId) return;

    const handler = (event: Event) => {
      const detail = (event as CustomEvent<InlineTextEditEventDetail>).detail;
      if (!detail) return;
      if (detail.itemId !== itemId || detail.nodeId !== selectedNodeId) return;
      handleStartEdit(detail.nodeId);
    };

    window.addEventListener(
      ENTER_TEXT_EDIT_MODE_EVENT,
      handler as EventListener
    );
    return () => {
      window.removeEventListener(
        ENTER_TEXT_EDIT_MODE_EVENT,
        handler as EventListener
      );
    };
  }, [interactive, itemId, selectedNodeId, handleStartEdit]);

  // ── Double-click to drill into children (Framer-style) ────────────
  const handleDoubleClick = React.useCallback(
    (e: React.MouseEvent) => {
      if (!interactive || !onSelectNode) return;

      // If text is currently being edited, don't interfere — let native
      // word selection / contentEditable behavior handle it
      if (editingNodeId) return;

      // Multi-select collapse: if multiple nodes are selected, double-click
      // collapses to single-select on the clicked node instead of drilling
      if (selectedNodeIds.length > 1) {
        const target = (e.target as HTMLElement).closest<HTMLElement>("[data-node-id]");
        const clickedId = target?.getAttribute("data-node-id");
        if (clickedId) {
          e.preventDefault();
          exitAnyActiveTextEditingV6();
          setEditingNodeId(null);
          onSelectNode(clickedId);
        }
        return;
      }

      // Find all elements at the click point with data-node-id
      const elementsAtPoint = document.elementsFromPoint(e.clientX, e.clientY);
      const nodeElements = elementsAtPoint.filter(
        (el) => el.hasAttribute("data-node-id")
      );

      if (nodeElements.length === 0) return;

      // The deepest node in the DOM tree is the first element returned by
      // elementsFromPoint (topmost in stacking order = deepest in tree)
      const deepestEl = nodeElements[0];
      const deepestId = deepestEl.getAttribute("data-node-id");
      if (!deepestId) return;

      // If the deepest node is already selected, this is a text node
      // double-click — let existing contentEditable behavior handle it
      if (deepestId === selectedNodeId) return;

      // Select the deepest node
      e.preventDefault();
      exitAnyActiveTextEditingV6();
      setEditingNodeId(null);
      onSelectNode(deepestId);
    },
    [interactive, onSelectNode, selectedNodeId, selectedNodeIds, editingNodeId]
  );

  // ── Track 4: Nested selection cycling (Cmd+Click) ─────────────────
  const {
    hoverTarget,
    parentChain,
    setHoverPosition,
    clearHover,
    cycleAtPosition,
    cycleSiblings,
    cycleInfo,
    resetCycle,
  } = useNestedSelection(resolvedTree, selectedNodeId);

  // Track hover position for cycle indicator
  const [hoverPosition, setHoverPositionLocal] = React.useState<{ x: number; y: number } | null>(null);

  // ── Container dimensions for snap guide lines ──────────────────
  const containerWidth = typeof tree.style.width === "number" ? tree.style.width : 0;
  const containerHeight = typeof tree.style.height === "number" ? tree.style.height : 0;

  return (
    <div
      style={{ ...cssVars, position: "relative", width: "100%" } as React.CSSProperties}
      data-motion-scope={combinedScopedCss ? motionScopeId : undefined}
      data-motion-paused={combinedScopedCss && (isItemDragging || isDragging || isResizing) ? "true" : undefined}
    >
      {combinedScopedCss && (
        <style data-motion-style={motionScopeId}>
          {`${combinedScopedCss}\n${motionScope}[data-motion-paused="true"] [data-node-id] { animation-play-state: paused !important; transition: none !important; }`}
        </style>
      )}
      <div
        ref={containerRef}
        tabIndex={-1}
        style={{
          width: "100%",
          overflow: interactive && tree.style.overflow !== "hidden" ? "visible" : "hidden",
          outline: "none",
          position: "relative",
        }}
        onMouseMove={childInteractive ? handleHoverMove : undefined}
        onMouseLeave={childInteractive ? handleHoverLeave : undefined}
        onDoubleClick={childInteractive ? handleDoubleClick : undefined}
        onPointerDown={childInteractive ? mergedPointerDown : undefined}
        onPointerMove={childInteractive ? (e) => {
          // Track hover position for nested selection (Track 4)
          if (!isDragging && !isResizing && !editingNodeId) {
            setHoverPosition(e.clientX, e.clientY);
            setHoverPositionLocal({ x: e.clientX, y: e.clientY });
          }
          mergedPointerMove(e);
        } : undefined}
        onPointerUp={childInteractive ? mergedPointerUp : undefined}
        onPointerLeave={childInteractive ? () => {
          clearHover();
          resetCycle();
        } : undefined}
        onClickCapture={childInteractive ? (e) => {
          if (suppressNextClickRef.current) {
            e.stopPropagation();
          }
        } : undefined}
        onClick={childInteractive ? (e) => {
          const isCmd = e.metaKey || e.ctrlKey;
          const isShift = e.shiftKey;

          // Cmd+Click: cycle through depth levels
          if (isCmd && !isShift) {
            e.preventDefault();
            e.stopPropagation();

            const nextId = cycleAtPosition(
              e.clientX,
              e.clientY,
              selectedNodeId,
              zoom,
              0, // scrollX - artboard is at container origin
              0  // scrollY
            );

            if (nextId) {
              exitAnyActiveTextEditingV6();
              setEditingNodeId(null);
              onSelectNode?.(nextId);
            }
            return;
          }

          // Cmd+Shift+Click: cycle through siblings
          if (isCmd && isShift && selectedNodeId && hoverTarget) {
            e.preventDefault();
            e.stopPropagation();

            const parent = getParent(hoverTarget, resolvedTree);
            if (parent) {
              const siblingId = cycleSiblings(selectedNodeId, parent, "next");
              if (siblingId && siblingId !== selectedNodeId) {
                exitAnyActiveTextEditingV6();
                setEditingNodeId(null);
                onSelectNode?.(siblingId);
              }
            }
            return;
          }

          // Shift+Click for multi-select: let it bubble to node handlers
          // Regular click: also bubbles to node handlers
        } : undefined}
      >
        <RenderDesignNode
          node={resolvedTree}
          breakpoint={breakpoint}
          zoom={zoom}
          variableStore={variableStore}
          shaderPaused={isItemDragging || isDragging || isResizing}
          activeInteractionState={activeInteractionState}
          selectedNodeId={selectedNodeId}
          selectedNodeIds={selectedIds}
          editingNodeId={editingNodeId}
          interactive={childInteractive}
          onSelect={handleSelect}
          onToggleSelect={onToggleNodeSelection ? handleToggleSelect : undefined}
          onStartEdit={handleStartEdit}
          onCommitEdit={handleCommitEdit}
          onLiveRichText={handleLiveRichText}
          onDiscardTextEdit={handleDiscardTextEditInner}
          onContextMenu={onContextMenu}
          rootNodeId={tree.id}
          hideRootSelectionChrome={hideRootSelectionChrome}
          onInsertSection={onInsertSection}
          onOpenGallery={onOpenGallery}
          liveHits={rubberBand.liveHits}
        />
        {interactive && dragState.isDragging && snapGuidesHook.activeGuides.length > 0 && (
          <SnapGuideLines
            guides={snapGuidesHook.activeGuides}
            containerWidth={containerWidth || 1200}
            containerHeight={containerHeight || 2000}
            zoom={zoom}
          />
        )}
        {/* ── Rubber-band marquee overlay ── */}
        {interactive && rubberBand.marqueeRect && (
          <div
            data-editor-overlay="true"
            style={{
              position: "absolute",
              left: rubberBand.marqueeRect.x,
              top: rubberBand.marqueeRect.y,
              width: rubberBand.marqueeRect.width,
              height: rubberBand.marqueeRect.height,
              border: `${1 / Math.max(zoom, 0.1)}px solid ${CANVAS_SEL_MARQUEE_BORDER}`,
              background: CANVAS_SEL_MARQUEE_FILL,
              pointerEvents: "none",
              zIndex: 9999,
            }}
          >
          </div>
        )}
        {interactive && canvasTool === "frame" && frameDraw.drawRect && (
          <div
            data-editor-overlay="true"
            style={{
              position: "absolute",
              left: frameDraw.drawRect.x,
              top: frameDraw.drawRect.y,
              width: frameDraw.drawRect.width,
              height: frameDraw.drawRect.height,
              border: `${1 / Math.max(zoom, 0.1)}px solid ${CANVAS_SEL_PRIMARY}`,
              background: CANVAS_SEL_FILL_SOFT,
              pointerEvents: "none",
              zIndex: 9998,
            }}
          >
            {(frameDraw.drawRect.width >= 4 || frameDraw.drawRect.height >= 4) && (
              <DimensionPill
                width={frameDraw.drawRect.width}
                height={frameDraw.drawRect.height}
                zoom={zoom}
              />
            )}
          </div>
        )}
        {interactive && canvasTool === "text" && textPlace.drawRect && (
          <div
            data-editor-overlay="true"
            style={{
              position: "absolute",
              left: textPlace.drawRect.x,
              top: textPlace.drawRect.y,
              width: textPlace.drawRect.width,
              height: textPlace.drawRect.height,
              border: `${1 / Math.max(zoom, 0.1)}px solid ${CANVAS_SEL_PRIMARY}`,
              background: CANVAS_SEL_FILL_SOFT,
              pointerEvents: "none",
              zIndex: 9998,
            }}
          >
            {(textPlace.drawRect.width >= 4 || textPlace.drawRect.height >= 4) && (
              <DimensionPill
                width={textPlace.drawRect.width}
                height={textPlace.drawRect.height}
                zoom={zoom}
              />
            )}
          </div>
        )}
      </div>
      {interactive && selectedNodeId && !editingNodeId && selectedNodeIds.length <= 1 && (
        <ResizeOverlay
          selectedNodeId={selectedNodeId}
          editingNodeId={editingNodeId}
          tree={resolvedTree}
          containerRef={containerRef}
          zoom={zoom}
          hideRootSelectionChrome={hideRootSelectionChrome}
          onUpdateNodeStyle={onUpdateNodeStyle}
          onPushHistory={onPushHistory}
          onResizeStart={() => setIsResizing(true)}
          onResizeDone={() => setIsResizing(false)}
          onSizingModeChanged={handleSizingModeChanged}
        />
      )}
      <SizingModeToast axes={sizingToast} onDismiss={handleToastDismiss} />
      {/* ── Selection label ── */}
      {childInteractive && selectedNodeInfo && selLabelPos && (
        <div
          data-editor-overlay="true"
          style={{
            position: "absolute",
            top: selLabelPos.top,
            left: selLabelPos.left,
            height: 16,
            display: "flex",
            alignItems: "flex-end",
            paddingBottom: 4,
            transform: `scale(${1 / Math.max(zoom, 0.25)})`,
            transformOrigin: "bottom left",
            zIndex: 10001,
            pointerEvents: "none",
          }}
        >
          <span style={{
            fontSize: 10,
            lineHeight: 1,
            fontFamily: "system-ui, -apple-system, sans-serif",
            fontWeight: 500,
            color: CANVAS_SEL_LABEL,
            background: "transparent",
            padding: 0,
            whiteSpace: "nowrap",
          }}>
            {selectedNodeInfo.text}
          </span>
        </div>
      )}
      {/* ── Parent boundary on drill-in ── */}
      {childInteractive && parentBounds && !editingNodeId && (
        <div
          data-editor-overlay="true"
          style={{
            position: "absolute",
            top: parentBounds.top, left: parentBounds.left,
            width: parentBounds.width, height: parentBounds.height,
            border: `${1 / Math.max(zoom, 0.1)}px dashed #E5E5E0`,
            pointerEvents: "none", zIndex: 9998,
          }}
        />
      )}
      {/* ── Track 4: Nested hover preview — skip when target is already selected (no duplicate chrome) ── */}
      {childInteractive &&
        !editingNodeId &&
        hoverTarget &&
        hoverTarget.id !== selectedNodeId &&
        !selectedIds.has(hoverTarget.id) && (
        <NestedHoverPreview
          targetNode={hoverTarget}
          parentChain={parentChain}
          zoom={zoom}
          scrollX={0}
          scrollY={0}
          artboardX={0}
          artboardY={0}
        />
      )}
      {/* ── Track 4: Cycle indicator ── */}
      {childInteractive && cycleInfo && cycleInfo.totalHits > 1 && (
        <div
          data-editor-overlay="true"
          style={{
            position: "fixed",
            left: hoverPosition?.x ?? 0,
            top: (hoverPosition?.y ?? 0) - 24,
            transform: "translateX(-50%)",
            zIndex: 10002,
            pointerEvents: "none",
          }}
        >
          <span style={{
            fontSize: 10,
            fontFamily: "'IBM Plex Mono', monospace",
            color: CANVAS_SEL_LABEL,
            background: "rgba(255,255,255,0.94)",
            border: "1px solid rgba(75, 87, 219, 0.35)",
            padding: "2px 6px",
            borderRadius: 4,
            whiteSpace: "nowrap",
          }}>
            {cycleInfo.currentIndex + 1} of {cycleInfo.totalHits}
          </span>
        </div>
      )}
    </div>
  );
}
