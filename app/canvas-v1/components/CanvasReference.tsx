"use client";

import * as React from "react";
import { Layers, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import { getEffectiveReferenceWeight, referenceWeightForSelection } from "@/lib/canvas/unified-canvas-state";
import type { ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { HandlePosition } from "../hooks/useResize";
import { ReferenceWeightMenu } from "./ReferenceWeightMenu";
import { ResizeHandles } from "./ResizeHandles";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";
import { ReferenceXray } from "./intent/ReferenceXray";
import { RegionLasso } from "./intent/RegionLasso";
import { RoleChips } from "./intent/RoleChips";
import {
  addReferenceRegion,
  removeReferenceRegion,
  toggleReferenceRole,
  xrayFacts,
} from "@/lib/intent/reference-actions";
import type { ReferenceRole } from "@/lib/design-memory/types";

const REGION_ROLES: ReferenceRole[] = ["layout", "typography", "color", "imagery", "components", "mood"];

type CanvasReferenceProps = {
  item: ReferenceItem;
  isDragging?: boolean;
  isResizing?: boolean;
  isAnalyzing?: boolean;
  /** Reference X-ray is on (editor-wide, toggled with X). */
  xray?: boolean;
  /** Opt-in conversion of a captured repo screen into an editable DesignNode artboard. */
  onConvertScreen?: (item: ReferenceItem) => Promise<{ ok: boolean; error?: string }>;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
  onResizeHandlePointerDown?: (
    e: React.PointerEvent,
    itemId: string,
    handle: HandlePosition,
    itemX: number,
    itemY: number,
    itemW: number,
    itemH: number
  ) => void;
};

export const CanvasReference = React.memo(function CanvasReference({
  item,
  isDragging,
  isResizing,
  isAnalyzing,
  xray = false,
  onConvertScreen,
  onPointerDown,
  onResizeHandlePointerDown,
}: CanvasReferenceProps) {
  const dispatch = useCanvasDispatch();
  const [natural, setNatural] = React.useState<{ width: number; height: number } | null>(null);
  const [lassoRole, setLassoRole] = React.useState<ReferenceRole | null>(null);
  const [xrayOpen, setXrayOpen] = React.useState(false);
  const [isHovered, setIsHovered] = React.useState(false);
  const [converting, setConverting] = React.useState(false);
  const [convertError, setConvertError] = React.useState<string | null>(null);
  const roles = item.roles ?? [];
  const isScreen = isCapturedPageReference(item);
  const displayName = item.title || "reference";
  const setRoles = (role: ReferenceRole) =>
    dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { roles: toggleReferenceRole(item.roles, role) } });
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  const invZoom = 1 / Math.max(zoom, 0.25);
  // Zoom only feeds the region lasso; keep lassoZoom gated on lassoActive.
  const showXrayOverlay = xray || (isSelected && xrayOpen);
  const lassoActive = showXrayOverlay && isSelected && lassoRole !== null;
  const lassoZoom = useCanvasSelector((s) => (lassoActive ? s.viewport.zoom : 1));
  const extractedColors = item.extracted?.colors ?? [];
  const hasExtractedColors = extractedColors.length > 0;

  const currentWeight = getEffectiveReferenceWeight(item);
  const isAutoWeighted = !item.weight && currentWeight !== "default";

  const handleWeightChange = (weight: NonNullable<ReferenceItem["weight"]>) => {
    dispatch({ type: "PUSH_HISTORY", description: "Updated reference weight" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { weight: referenceWeightForSelection(item, weight) },
    });
  };

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      zIndex: item.zIndex,
    }),
    [item.x, item.y, item.zIndex]
  );

  const cardStyle = React.useMemo<React.CSSProperties>(
    () => ({
      width: item.width,
      height: item.height,
      boxShadow:
        isDragging || isResizing
          ? "var(--float-shadow)"
          : "var(--artboard-shadow, 0 1px 2px rgba(0,0,0,0.06), 0 8px 20px rgba(0,0,0,0.08))",
    }),
    [item.width, item.height, isDragging, isResizing]
  );

  const xrayBox = React.useMemo(
    () => ({ width: item.width, height: item.height }),
    [item.width, item.height]
  );

  const rolesPanelStyle = React.useMemo<React.CSSProperties>(
    () => ({
      position: "absolute",
      top: "100%",
      left: 0,
      marginTop: (hasExtractedColors ? 18 : 6) * invZoom,
      minWidth: 220,
      width: Math.max(220, Math.round(item.width / invZoom)),
      zIndex: 20,
      transform: `scale(${invZoom})`,
      transformOrigin: "top left",
      boxShadow: "var(--island-shadow, var(--float-shadow))",
    }),
    [hasExtractedColors, invZoom, item.width]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      className="absolute"
      style={wrapperStyle}
    >
      {/* Keep the label in the 20-unit gap above the artwork as the canvas zooms. */}
      {isScreen && (
        <div
          className="pointer-events-none absolute bottom-full left-0 origin-bottom-left select-none truncate text-[12px] font-medium text-[var(--text-secondary)]"
          style={{ marginBottom: 8 * invZoom, transform: `scale(${invZoom})`, maxWidth: item.width / invZoom }}
        >
          {displayName}
        </div>
      )}
      {!isScreen && (item.isStyleRef || isAutoWeighted) && (
        <div className="pointer-events-none absolute bottom-full left-0 mb-1 select-none rounded-sm bg-accent px-1.5 py-0.5 text-[8.5px] leading-3 uppercase tracking-[0.06em] text-white">
          {item.isStyleRef ? "Style" : "AI"}
        </div>
      )}

      {/* Reference card */}
      <div
        className={cn(
          "canvas-reference group relative cursor-pointer overflow-hidden rounded-[4px] border bg-[var(--card-bg)] transition-[border-color,box-shadow] duration-150",
          isSelected ? "border-[#4B57DB]" : "border-[var(--border-control)]"
        )}
        data-selected={isSelected}
        style={cardStyle}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onPointerDown={(e) => onPointerDown?.(e, item.id, item.x, item.y)}
        onClick={(e) => {
          e.stopPropagation();
          dispatch({
            type: "SELECT_ITEM",
            itemId: item.id,
            addToSelection: e.shiftKey,
          });
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.imageUrl}
          alt={item.title || "Reference"}
          className={cn("h-full w-full transition-opacity", isScreen ? "object-contain" : "object-cover", currentWeight === "muted" && "opacity-40")}
          draggable={false}
          onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        />

        {(isSelected || currentWeight === "primary" || isHovered) && (
          <SelectionOutlineOverlay
            color={
              isSelected || currentWeight === "primary"
                ? "#4B57DB"
                : "rgba(75, 87, 219, 0.45)"
            }
            zoom={zoom}
            offsetPx={-0.5}
          />
        )}

        {showXrayOverlay && (
          <ReferenceXray summary={item.perception} regions={item.regions} natural={natural} box={xrayBox} />
        )}
        {showXrayOverlay && isSelected && lassoRole && (
          <RegionLasso
            role={lassoRole}
            natural={natural}
            box={xrayBox}
            zoom={lassoZoom}
            onCommit={(bbox) => {
              dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { regions: addReferenceRegion(item.regions, bbox, lassoRole) } });
              setLassoRole(null);
            }}
            onCancel={() => setLassoRole(null)}
          />
        )}

        {/* Annotation pin */}
        {item.annotation && (
          <div className="absolute bottom-2 right-2 h-2.5 w-2.5 rounded-full bg-[#4B57DB] ring-1 ring-white/40" />
        )}

        {/* Analyzing indicator — pulsing dot */}
        {isAnalyzing && (
          <div className="absolute top-2 left-2 h-2 w-2 rounded-full bg-[#4B57DB] opacity-70 animate-pulse" />
        )}

        <ReferenceWeightMenu
          name={displayName}
          weight={currentWeight}
          invZoom={invZoom}
          compact={item.width / invZoom < 100}
          onChange={handleWeightChange}
        />
      </div>

      {/* Resize handles — visible only when selected */}
      {isSelected && onResizeHandlePointerDown && (
        <ResizeHandles
          width={item.width}
          height={item.height}
          zoom={zoom}
          onHandlePointerDown={(e, handle) =>
            onResizeHandlePointerDown(e, item.id, handle, item.x, item.y, item.width, item.height)
          }
        />
      )}

      {/* Roles, regions and X-ray facts for the selected reference (1.8) */}
      {isSelected && (
        <div
          className="flex flex-col gap-1.5 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] p-2"
          style={rolesPanelStyle}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex flex-wrap items-center gap-1">
            {isScreen && Boolean(item.sourceUrl) && onConvertScreen && (
              <button
                type="button"
                disabled={converting}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={async (e) => {
                  e.stopPropagation();
                  if (converting) return;
                  setConverting(true);
                  setConvertError(null);
                  try {
                    const result = await onConvertScreen(item);
                    if (!result.ok && result.error) {
                      setConvertError(result.error);
                    }
                  } catch {
                    setConvertError("Could not convert this screen right now. Try again.");
                  } finally {
                    setConverting(false);
                  }
                }}
                className="flex cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] outline-none transition-colors hover:border-[#4B57DB]/60 hover:bg-[var(--surface-hover)] focus-visible:ring-1 focus-visible:ring-[#4B57DB] disabled:cursor-wait disabled:opacity-60"
              >
                {converting ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Layers size={11} strokeWidth={1.6} />
                )}
                <span>{converting ? "Creating copy…" : "Create editable copy"}</span>
              </button>
            )}
            <RoleChips roles={roles} onToggle={setRoles} label={`Roles for ${displayName}`} />
            {(xray || Boolean(item.perception) || (item.regions ?? []).length > 0) && (
              <button
                type="button"
                aria-expanded={xrayOpen}
                aria-pressed={xrayOpen}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setXrayOpen((prev) => !prev);
                }}
                className={cn(
                  "cursor-pointer rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.05em] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-[#4B57DB]",
                  xrayOpen
                    ? "border-[#4B57DB] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                    : "border-[var(--border-control)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:border-[#4B57DB]/60 hover:text-[var(--text-primary)]"
                )}
              >
                X-ray
              </button>
            )}
          </div>
          {convertError && (
            <p role="alert" className="text-[11px] leading-snug text-[var(--text-secondary)]">
              {convertError}
            </p>
          )}
          {xrayOpen && (
            <>
              <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                <span className="mono-kicker mr-1">Region</span>
                {REGION_ROLES.map((role) => (
                  <button
                    key={role}
                    type="button"
                    aria-pressed={lassoRole === role}
                    onClick={(e) => {
                      e.stopPropagation();
                      setLassoRole(lassoRole === role ? null : role);
                    }}
                    className={
                      "cursor-pointer rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] uppercase outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#D1E4FC] " +
                      (lassoRole === role
                        ? "border-[#4B57DB] bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                        : "border-[var(--border-control)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:border-[#4B57DB]/60 hover:text-[var(--text-primary)]")
                    }
                  >
                    {role === "typography" ? "Type" : role}
                  </button>
                ))}
              </div>
              {(item.regions ?? []).length > 0 && (
                <ul className="flex flex-wrap gap-1" aria-label="Regions">
                  {(item.regions ?? []).map((region, index) => (
                    <li
                      key={index}
                      className="flex items-center gap-1 rounded-[2px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]"
                    >
                      {`${region.role} ${index + 1}`}
                      <button
                        type="button"
                        aria-label={`Remove ${region.role} region ${index + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { regions: removeReferenceRegion(item.regions, index) } });
                        }}
                        className="cursor-pointer text-[var(--text-muted)] outline-none transition-colors hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[#D1E4FC]"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {item.perception && (
                <ul
                  className="flex flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-1.5 text-[10px] leading-snug text-[var(--text-secondary)]"
                  aria-label="Measured facts"
                >
                  {xrayFacts(item.perception).map((fact) => (
                    <li key={fact}>{fact}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}

      {/* Extracted color dots — below the card, outside the border */}
      {extractedColors.length > 0 && (
        <div
          className="flex gap-1 opacity-80"
          style={{
            marginTop: 6 * invZoom,
            transform: `scale(${invZoom})`,
            transformOrigin: "top left",
          }}
        >
          {extractedColors.slice(0, 5).map((color, i) => (
            <div
              key={`${color}-${i}`}
              className="h-1.5 w-1.5 rounded-full ring-1 ring-black/15"
              style={{ backgroundColor: color }}
            />
          ))}
        </div>
      )}
    </div>
  );
});
