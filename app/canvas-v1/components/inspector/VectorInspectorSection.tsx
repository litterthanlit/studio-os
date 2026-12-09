"use client";

import * as React from "react";
import { PenTool } from "lucide-react";
import type {
  DesignNode,
  DesignNodeContent,
  SvgPrimitiveElement,
} from "@/lib/canvas/design-node";
import type { FrameItem } from "@/lib/canvas/unified-canvas-state";
import type {
  PenAnchor,
  PenPoint,
  VectorDocumentData,
  VectorStyle,
} from "@/lib/canvas/vector-types";
import {
  DEFAULT_VECTOR_STYLE,
  extractVectorDocumentFromFrame,
  readStoredVectorDocument,
  readVectorSvg,
  sanitizeVectorColor,
  updateVectorFrameItem,
  vectorDocumentToSvgElements,
} from "@/lib/canvas/pen-path";
import { sanitizeSvgElements, sanitizeSvgViewBox } from "@/lib/canvas/safe-svg";
import { IconPlus } from "../EditorIcons";
import { InspectorDrawerSection } from "./InspectorDrawerSection";
import {
  InspectorFieldRow,
  InspectorNumberInput,
  InspectorTextInput,
} from "./InspectorField";
import { InspectorIconButton } from "./InspectorGlyphField";
import { InspectorLayerRow } from "./InspectorLayerRow";
import { InspectorSectionCluster } from "./InspectorSectionCluster";
import { InspectorSegmented } from "./InspectorSegmented";
import { formatPaint, isEmptyPaint, parsePaint } from "./layer-paint";

const DEFAULT_VECTOR_FILL_COLOR = "#4B57DB";
const DEFAULT_VECTOR_FILL_OPACITY = 0.14;
const DEFAULT_VECTOR_STROKE_COLOR = "#4B57DB";
const DEFAULT_VECTOR_STROKE_WIDTH = 2;

const CAP_OPTIONS = [
  { value: "butt", label: "Butt" },
  { value: "round", label: "Round" },
  { value: "square", label: "Square" },
];

const JOIN_OPTIONS = [
  { value: "miter", label: "Miter" },
  { value: "round", label: "Round" },
  { value: "bevel", label: "Bevel" },
];

export type VectorInspectorSectionProps = {
  svgNode: DesignNode;
  /** Parent vector FrameItem when inspecting a top-level vector frame (enables frame-bound recompute & Edit Vector button). */
  vectorFrame?: FrameItem | null;
  breakpoint?: "desktop" | "mobile";
  documentColors?: string[];
  onUpdateSvgContent: (
    patch: Partial<DesignNodeContent>,
    historyLabel: string,
    burst?: boolean,
  ) => void;
  onUpdateVectorFrame?: (
    changes: Partial<FrameItem>,
    historyLabel: string,
    burst?: boolean,
  ) => void;
  onFlushHistory?: () => void;
  onEditVector?: () => void;
};

function hasNonZeroHandle(
  anchor: PenAnchor,
  handle: PenPoint | undefined,
): boolean {
  if (!handle) return false;
  return (
    Math.abs(handle.x - anchor.x) > 0.01 ||
    Math.abs(handle.y - anchor.y) > 0.01
  );
}

function isSharpCornerAnchor(anchor: PenAnchor): boolean {
  return (
    !hasNonZeroHandle(anchor, anchor.handleIn) &&
    !hasNonZeroHandle(anchor, anchor.handleOut)
  );
}

function isFilletableCorner(
  anchors: readonly PenAnchor[],
  index: number,
  closed: boolean,
): boolean {
  const n = anchors.length;
  if (n < 3) return false;
  if (!closed && (index === 0 || index === n - 1)) return false;
  const curr = anchors[index]!;
  if (!isSharpCornerAnchor(curr)) return false;
  const prev = anchors[(index - 1 + n) % n]!;
  const next = anchors[(index + 1) % n]!;
  return (
    !hasNonZeroHandle(prev, prev.handleOut) &&
    !hasNonZeroHandle(next, next.handleIn)
  );
}

function readEffectiveVectorStyle(
  firstPathStyle: VectorStyle | undefined,
  elements: SvgPrimitiveElement[],
): VectorStyle {
  if (firstPathStyle) return { ...DEFAULT_VECTOR_STYLE, ...firstPathStyle };

  const firstAttrs = elements[0]?.attrs;
  if (firstAttrs) {
    const rawFill =
      typeof firstAttrs.fill === "string" ? firstAttrs.fill : undefined;
    const rawStroke =
      typeof firstAttrs.stroke === "string" ? firstAttrs.stroke : undefined;
    const rawStrokeWidth =
      firstAttrs["stroke-width"] !== undefined
        ? Number(firstAttrs["stroke-width"])
        : NaN;
    const rawCap =
      typeof firstAttrs["stroke-linecap"] === "string"
        ? firstAttrs["stroke-linecap"]
        : undefined;
    const rawJoin =
      typeof firstAttrs["stroke-linejoin"] === "string"
        ? firstAttrs["stroke-linejoin"]
        : undefined;
    const rawFillOpacity =
      firstAttrs["fill-opacity"] !== undefined
        ? Number(firstAttrs["fill-opacity"])
        : undefined;
    const rawStrokeOpacity =
      firstAttrs["stroke-opacity"] !== undefined
        ? Number(firstAttrs["stroke-opacity"])
        : undefined;

    return {
      ...DEFAULT_VECTOR_STYLE,
      fill: rawFill ?? "none",
      stroke: rawStroke ?? "currentColor",
      strokeWidth: Number.isFinite(rawStrokeWidth)
        ? Math.max(0, Math.min(32, rawStrokeWidth))
        : 1,
      strokeLinecap:
        rawCap === "butt" || rawCap === "round" || rawCap === "square"
          ? rawCap
          : "butt",
      strokeLinejoin:
        rawJoin === "miter" || rawJoin === "round" || rawJoin === "bevel"
          ? rawJoin
          : "miter",
      ...(rawFillOpacity !== undefined && Number.isFinite(rawFillOpacity)
        ? { fillOpacity: Math.max(0, Math.min(1, rawFillOpacity)) }
        : {}),
      ...(rawStrokeOpacity !== undefined && Number.isFinite(rawStrokeOpacity)
        ? { strokeOpacity: Math.max(0, Math.min(1, rawStrokeOpacity)) }
        : {}),
    };
  }

  return { ...DEFAULT_VECTOR_STYLE };
}

function toLayerPaintColor(
  rawColor: string | undefined,
  opacityProp: number | undefined,
): string {
  if (isEmptyPaint(rawColor)) return "";
  const parsed = parsePaint(rawColor);
  if (!parsed) return rawColor ?? "";
  const op =
    typeof opacityProp === "number" && Number.isFinite(opacityProp)
      ? Math.max(0, Math.min(1, opacityProp))
      : 1;
  const combinedAlpha = Math.round(parsed.alpha * op * 100) / 100;
  return formatPaint(parsed.hex, combinedAlpha);
}

function inspectSharpCorners(doc: VectorDocumentData | undefined): {
  hasSharpCorners: boolean;
  value: number;
  mixed: boolean;
} {
  if (!doc || doc.paths.length === 0) {
    return { hasSharpCorners: false, value: 0, mixed: false };
  }

  let count = 0;
  let firstRadius = 0;
  let mixed = false;

  const scanLoop = (anchors: readonly PenAnchor[], closed: boolean) => {
    if (anchors.length < 3) return;
    for (let i = 0; i < anchors.length; i += 1) {
      if (!isFilletableCorner(anchors, i, closed)) continue;
      const anchor = anchors[i]!;
      const r =
        typeof anchor.cornerRadius === "number" &&
        Number.isFinite(anchor.cornerRadius) &&
        anchor.cornerRadius > 0
          ? Math.round(anchor.cornerRadius * 10) / 10
          : 0;
      if (count === 0) {
        firstRadius = r;
      } else if (Math.abs(r - firstRadius) > 0.05) {
        mixed = true;
      }
      count += 1;
    }
  };

  for (const path of doc.paths) {
    scanLoop(path.anchors, path.closed);
    if (path.holes) {
      for (const hole of path.holes) {
        scanLoop(hole, true);
      }
    }
  }

  return { hasSharpCorners: count > 0, value: firstRadius, mixed };
}

function ViewBoxCommitInput({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = React.useState(value);
  const [syncedValue, setSyncedValue] = React.useState(value);
  const skipBlurCommit = React.useRef(false);

  if (syncedValue !== value) {
    setSyncedValue(value);
    setDraft(value);
  }

  const commit = (raw: string) => {
    const next = sanitizeSvgViewBox(raw, value);
    setDraft(next);
    if (next !== value) {
      onCommit(next);
    }
  };

  return (
    <InspectorTextInput
      aria-label="ViewBox"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        if (skipBlurCommit.current) {
          skipBlurCommit.current = false;
          return;
        }
        commit(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          if (e.key === "Escape") {
            skipBlurCommit.current = true;
            setDraft(value);
          }
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function VectorInspectorSection({
  svgNode,
  vectorFrame,
  breakpoint = "desktop",
  documentColors,
  onUpdateSvgContent,
  onUpdateVectorFrame,
  onFlushHistory,
  onEditVector,
}: VectorInspectorSectionProps) {
  const [saveError, setSaveError] = React.useState(false);
  const { elements, viewBox } = React.useMemo(() => readVectorSvg(svgNode.content), [svgNode.content]);
  const vectorData = React.useMemo(() => readStoredVectorDocument(svgNode.content), [svgNode.content]);
  const canvasDocument = React.useMemo(
    () => vectorData && vectorFrame ? extractVectorDocumentFromFrame(vectorFrame, breakpoint) : undefined,
    [breakpoint, vectorData, vectorFrame],
  );
  const effectiveStyle = readEffectiveVectorStyle(
    (canvasDocument ?? vectorData)?.paths[0]?.style,
    elements,
  );

  const hasFill = !isEmptyPaint(effectiveStyle.fill);
  const hasStroke = !isEmptyPaint(effectiveStyle.stroke);
  const fillLayerColor = toLayerPaintColor(
    effectiveStyle.fill,
    effectiveStyle.fillOpacity,
  );
  const strokeLayerColor = toLayerPaintColor(
    effectiveStyle.stroke,
    effectiveStyle.strokeOpacity,
  );

  const cornerState = React.useMemo(
    () => inspectSharpCorners(canvasDocument ?? vectorData),
    [canvasDocument, vectorData],
  );
  const guideCount = vectorData?.guides?.length ?? 0;
  const shapeCount = elements.length;
  const paintRevertRef = React.useRef<Pick<DesignNodeContent, "vectorData" | "svgElements"> | null>(null);
  const beginPaintDraft = () => {
    paintRevertRef.current = {
      vectorData: svgNode.content?.vectorData,
      svgElements: svgNode.content?.svgElements,
    };
  };
  const commitPaintDraft = () => {
    paintRevertRef.current = null;
    onFlushHistory?.();
  };
  const revertPaintDraft = () => {
    if (paintRevertRef.current) {
      onUpdateSvgContent(paintRevertRef.current, "Restored vector paint", true);
    }
    commitPaintDraft();
  };

  const applyStylePatch = React.useCallback(
    (stylePatch: Partial<VectorStyle>, label: string, burst = false) => {
      setSaveError(false);
      if (vectorData && vectorData.paths.length > 0) {
        // When stroke width changes on a top-level vector frame, recompute tight bounds so thick strokes never clip.
        if (
          (stylePatch.strokeWidth !== undefined || stylePatch.strokeLinecap !== undefined || stylePatch.strokeLinejoin !== undefined) &&
          canvasDocument &&
          vectorFrame &&
          onUpdateVectorFrame
        ) {
          const updatedCanvasDoc: VectorDocumentData = {
            ...canvasDocument,
            paths: canvasDocument.paths.map((p) => ({
              ...p,
              style: {
                ...p.style,
                ...stylePatch,
              },
            })),
          };
          const framePatch = updateVectorFrameItem(
            vectorFrame,
            updatedCanvasDoc,
            breakpoint,
          );
          if (framePatch) onUpdateVectorFrame(framePatch, label, burst);
          else setSaveError(true);
          return;
        }

        const nextDoc: VectorDocumentData = {
          ...vectorData,
          paths: vectorData.paths.map((p) => ({
            ...p,
            style: {
              ...p.style,
              ...stylePatch,
            },
          })),
        };
        const svgElements = vectorDocumentToSvgElements(nextDoc, {
          x: 0,
          y: 0,
        });
        if (svgElements.length) onUpdateSvgContent({ vectorData: nextDoc, svgElements }, label, burst);
        else setSaveError(true);
        return;
      }

      // Legacy or AI-generated SVG node without vectorData: mutate presentation attributes directly.
      const nextRawElements: SvgPrimitiveElement[] = elements.map(
        (el) => {
          const nextAttrs: Record<string, string | number> = { ...el.attrs };
          if (stylePatch.fill !== undefined) {
            nextAttrs.fill = stylePatch.fill;
          }
          if (stylePatch.stroke !== undefined) {
            nextAttrs.stroke = stylePatch.stroke;
          }
          if (stylePatch.strokeWidth !== undefined) {
            nextAttrs["stroke-width"] = stylePatch.strokeWidth;
          }
          if (stylePatch.strokeLinecap !== undefined) {
            nextAttrs["stroke-linecap"] = stylePatch.strokeLinecap;
          }
          if (stylePatch.strokeLinejoin !== undefined) {
            nextAttrs["stroke-linejoin"] = stylePatch.strokeLinejoin;
          }
          if (stylePatch.fillOpacity !== undefined) {
            const op = Math.max(0, Math.min(1, stylePatch.fillOpacity));
            if (op < 1) {
              nextAttrs["fill-opacity"] = op;
            } else {
              delete nextAttrs["fill-opacity"];
            }
          }
          if (stylePatch.strokeOpacity !== undefined) {
            const op = Math.max(0, Math.min(1, stylePatch.strokeOpacity));
            if (op < 1) {
              nextAttrs["stroke-opacity"] = op;
            } else {
              delete nextAttrs["stroke-opacity"];
            }
          }
          return { tag: el.tag, attrs: nextAttrs };
        },
      );

      const sanitized = sanitizeSvgElements(nextRawElements);
      onUpdateSvgContent({ svgElements: sanitized }, label, burst);
    },
    [
      breakpoint,
      onUpdateSvgContent,
      onUpdateVectorFrame,
      canvasDocument,
      elements,
      vectorData,
      vectorFrame,
    ],
  );

  const applyUniformCornerRadius = React.useCallback(
    (radius: number, burst = false) => {
      const doc = canvasDocument ?? vectorData;
      if (!doc || doc.paths.length === 0) return;
      setSaveError(false);
      const clamped = Math.max(0, Math.min(120, Math.round(radius * 10) / 10));
      if (!cornerState.mixed && Math.abs(clamped - cornerState.value) < 0.05) {
        return;
      }

      const updateLoop = (
        anchors: readonly PenAnchor[],
        closed: boolean,
      ): PenAnchor[] =>
        anchors.map((anchor, idx) => {
          if (!isFilletableCorner(anchors, idx, closed)) return anchor;
          if (clamped <= 0) {
            const rest = { ...anchor };
            delete rest.cornerRadius;
            return rest;
          }
          return { ...anchor, cornerRadius: clamped };
        });

      const nextDoc: VectorDocumentData = {
        ...doc,
        paths: doc.paths.map((path) => ({
          ...path,
          anchors: updateLoop(path.anchors, path.closed),
          ...(path.holes
            ? {
                holes: path.holes.map((hole) => updateLoop(hole, true)),
              }
            : {}),
        })),
      };

      if (canvasDocument && vectorFrame && onUpdateVectorFrame) {
        const changes = updateVectorFrameItem(vectorFrame, nextDoc, breakpoint);
        if (changes) onUpdateVectorFrame(changes, "Changed corner radius", burst);
        else setSaveError(true);
        return;
      }
      const svgElements = vectorDocumentToSvgElements(nextDoc);
      if (svgElements.length) onUpdateSvgContent({ vectorData: nextDoc, svgElements }, "Changed corner radius", burst);
      else setSaveError(true);
    },
    [breakpoint, canvasDocument, cornerState.mixed, cornerState.value, onUpdateSvgContent, onUpdateVectorFrame, vectorData, vectorFrame],
  );

  const clearConstructionGuides = React.useCallback(() => {
    if (!vectorData || vectorData.guides.length === 0) return;
    const nextDoc: VectorDocumentData = {
      ...vectorData,
      guides: [],
    };
    onUpdateSvgContent({ vectorData: nextDoc }, "Cleared construction guides");
  }, [onUpdateSvgContent, vectorData]);

  const handleAddFill = () => {
    applyStylePatch(
      {
        fill: DEFAULT_VECTOR_FILL_COLOR,
        fillOpacity: DEFAULT_VECTOR_FILL_OPACITY,
      },
      "Added vector fill",
    );
  };

  const handleRemoveFill = () => {
    applyStylePatch({ fill: "none", fillOpacity: 1 }, "Removed vector fill");
  };

  const handleFillColorChange = (rawColor: string) => {
    if (isEmptyPaint(rawColor)) {
      handleRemoveFill();
      return;
    }
    const parsed = parsePaint(rawColor);
    if (parsed) {
      applyStylePatch(
        { fill: `#${parsed.hex}`, fillOpacity: parsed.alpha },
        "Changed vector fill",
        true,
      );
      return;
    }
    const safe = sanitizeVectorColor(rawColor);
    if (!safe) return;
    applyStylePatch({ fill: safe }, "Changed vector fill", true);
  };

  const handleAddStroke = () => {
    const nextWidth =
      effectiveStyle.strokeWidth > 0
        ? effectiveStyle.strokeWidth
        : DEFAULT_VECTOR_STROKE_WIDTH;
    applyStylePatch(
      {
        stroke: DEFAULT_VECTOR_STROKE_COLOR,
        strokeOpacity: 1,
        strokeWidth: nextWidth,
      },
      "Added vector stroke",
    );
  };

  const handleRemoveStroke = () => {
    applyStylePatch(
      { stroke: "none", strokeOpacity: 1 },
      "Removed vector stroke",
    );
  };

  const handleStrokeColorChange = (rawColor: string) => {
    if (isEmptyPaint(rawColor)) {
      handleRemoveStroke();
      return;
    }
    const parsed = parsePaint(rawColor);
    if (parsed) {
      applyStylePatch(
        { stroke: `#${parsed.hex}`, strokeOpacity: parsed.alpha },
        "Changed vector stroke",
        true,
      );
      return;
    }
    const safe = sanitizeVectorColor(rawColor);
    if (!safe) return;
    applyStylePatch({ stroke: safe }, "Changed vector stroke", true);
  };

  return (
    <InspectorSectionCluster isFirst ariaLabel="Vector">
      <InspectorDrawerSection title="Vector">
        <div className="flex flex-col gap-2 px-3 pb-3">
          {saveError && <p role="status" className="text-[11px] text-[var(--text-secondary)]">This change exceeds the vector size limit.</p>}
          {onEditVector && (
            <button
              type="button"
              onClick={onEditVector}
              className="flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--inspector-surface-hover)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
            >
              <PenTool size={13} strokeWidth={1.6} aria-hidden />
              Edit vector path
            </button>
          )}

          <InspectorFieldRow label="Fill">
            {hasFill ? (
              <InspectorLayerRow
                key={`${svgNode.id}-fill`}
                label="Vector fill"
                color={fillLayerColor}
                documentColors={documentColors}
                onChange={handleFillColorChange}
                onHexStart={beginPaintDraft}
                onHexRevert={revertPaintDraft}
                onCommit={commitPaintDraft}
                onRemove={handleRemoveFill}
              />
            ) : (
              <div className="flex h-7 items-center justify-between rounded-[6px] border border-transparent bg-[var(--inspector-control-bg)] pl-2 pr-0.5">
                <span className="text-[11px] text-[var(--text-muted)]">
                  None
                </span>
                <InspectorIconButton
                  label="Add vector fill"
                  onClick={handleAddFill}
                >
                  <IconPlus />
                </InspectorIconButton>
              </div>
            )}
          </InspectorFieldRow>

          <InspectorFieldRow label="Stroke">
            {hasStroke ? (
              <InspectorLayerRow
                key={`${svgNode.id}-stroke`}
                label="Vector stroke"
                color={strokeLayerColor}
                documentColors={documentColors}
                onChange={handleStrokeColorChange}
                onHexStart={beginPaintDraft}
                onHexRevert={revertPaintDraft}
                onCommit={commitPaintDraft}
                onRemove={handleRemoveStroke}
              />
            ) : (
              <div className="flex h-7 items-center justify-between rounded-[6px] border border-transparent bg-[var(--inspector-control-bg)] pl-2 pr-0.5">
                <span className="text-[11px] text-[var(--text-muted)]">
                  None
                </span>
                <InspectorIconButton
                  label="Add vector stroke"
                  onClick={handleAddStroke}
                >
                  <IconPlus />
                </InspectorIconButton>
              </div>
            )}
          </InspectorFieldRow>

          <InspectorFieldRow label="Width">
            <InspectorNumberInput
              aria-label="Stroke width"
              unit="px"
              min={0}
              max={32}
              step={0.5}
              value={effectiveStyle.strokeWidth}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "") return;
                const parsed = Number(raw);
                if (!Number.isFinite(parsed)) return;
                const clamped = Math.max(
                  0,
                  Math.min(32, Math.round(parsed * 100) / 100),
                );
                if (clamped === effectiveStyle.strokeWidth) return;
                applyStylePatch(
                  { strokeWidth: clamped },
                  "Changed stroke width",
                  true,
                );
              }}
              onBlur={() => onFlushHistory?.()}
            />
          </InspectorFieldRow>

          <InspectorFieldRow label="Cap">
            <InspectorSegmented
              value={effectiveStyle.strokeLinecap}
              options={CAP_OPTIONS}
              onChange={(value) => {
                const cap = value as VectorStyle["strokeLinecap"];
                if (cap === effectiveStyle.strokeLinecap) return;
                applyStylePatch({ strokeLinecap: cap }, "Changed stroke cap");
              }}
            />
          </InspectorFieldRow>

          <InspectorFieldRow label="Join">
            <InspectorSegmented
              value={effectiveStyle.strokeLinejoin}
              options={JOIN_OPTIONS}
              onChange={(value) => {
                const join = value as VectorStyle["strokeLinejoin"];
                if (join === effectiveStyle.strokeLinejoin) return;
                applyStylePatch(
                  { strokeLinejoin: join },
                  "Changed stroke join",
                );
              }}
            />
          </InspectorFieldRow>

          {cornerState.hasSharpCorners && (
            <InspectorFieldRow label="Corner">
              <InspectorNumberInput
                aria-label="Corner radius"
                unit="px"
                min={0}
                max={120}
                step={1}
                value={cornerState.mixed ? "" : cornerState.value}
                mixed={cornerState.mixed}
                placeholder={cornerState.mixed ? "Mixed" : "0"}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === "") return;
                  const parsed = Number(raw);
                  if (!Number.isFinite(parsed)) return;
                  applyUniformCornerRadius(parsed, true);
                }}
                onBlur={() => onFlushHistory?.()}
              />
            </InspectorFieldRow>
          )}

          {guideCount > 0 && (
            <InspectorFieldRow label="Guides">
              <div className="flex h-7 items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  {guideCount} construction{" "}
                  {guideCount === 1 ? "guide" : "guides"}
                </span>
                <button
                  type="button"
                  onClick={clearConstructionGuides}
                  className="h-6 shrink-0 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-light)]"
                >
                  Clear
                </button>
              </div>
            </InspectorFieldRow>
          )}

          <InspectorFieldRow label="ViewBox">
            <ViewBoxCommitInput
              key={svgNode.id}
              value={viewBox}
              onCommit={(svgViewBox) =>
                onUpdateSvgContent({ svgViewBox }, "Changed viewBox")
              }
            />
          </InspectorFieldRow>

          <InspectorFieldRow label="Shapes">
            <span className="flex h-7 items-center font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
              {shapeCount} {shapeCount === 1 ? "primitive" : "primitives"}
            </span>
          </InspectorFieldRow>
        </div>
      </InspectorDrawerSection>
    </InspectorSectionCluster>
  );
}
