"use client";

import * as React from "react";
import { Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import { getEffectiveReferenceWeight } from "@/lib/canvas/unified-canvas-state";
import type { ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import type { HandlePosition } from "../hooks/useResize";
import { ResizeHandles } from "./ResizeHandles";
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
  onPointerDown,
  onResizeHandlePointerDown,
}: CanvasReferenceProps) {
  const dispatch = useCanvasDispatch();
  const [natural, setNatural] = React.useState<{ width: number; height: number } | null>(null);
  const [lassoRole, setLassoRole] = React.useState<ReferenceRole | null>(null);
  const roles = item.roles ?? [];
  const displayName = item.title || "reference";
  const setRoles = (role: ReferenceRole) =>
    dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { roles: toggleReferenceRole(item.roles, role) } });
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  // Zoom only feeds the region lasso; other references select a constant and skip zoom changes.
  const lassoActive = xray && isSelected && lassoRole !== null;
  const lassoZoom = useCanvasSelector((s) => (lassoActive ? s.viewport.zoom : 1));
  const extractedColors = item.extracted?.colors ?? [];

  const currentWeight = getEffectiveReferenceWeight(item);
  const isAutoWeighted = !item.weight && currentWeight !== "default";
  const nextWeight =
    currentWeight === "default" ? "primary"
    : currentWeight === "primary" ? "muted"
    : "default";

  const handleWeightToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { weight: nextWeight === "default" ? undefined : nextWeight },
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
      opacity: currentWeight === "muted" ? 0.4 : 1,
      outline: currentWeight === "primary" ? "2px solid #4B57DB" : undefined,
      boxShadow:
        isDragging || isResizing
          ? "var(--float-shadow)"
          : "var(--artboard-shadow, 0 1px 2px rgba(0,0,0,0.06), 0 8px 20px rgba(0,0,0,0.08))",
    }),
    [item.width, item.height, currentWeight, isDragging, isResizing]
  );

  const xrayBox = React.useMemo(
    () => ({ width: item.width, height: item.height }),
    [item.width, item.height]
  );

  const rolesPanelStyle = React.useMemo<React.CSSProperties>(
    () => ({
      width: Math.max(item.width, 240),
      boxShadow: "var(--float-shadow)",
    }),
    [item.width]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      className="absolute"
      style={wrapperStyle}
    >
      {/* Reference card */}
      <div
        className={cn(
          "canvas-reference group relative cursor-pointer overflow-hidden rounded-[4px] border bg-[var(--card-bg)] transition-[border-color,box-shadow,opacity] duration-150",
          isSelected
            ? "border-[#4B57DB] outline outline-1 outline-[#4B57DB]"
            : "border-[var(--border-control)] hover:outline hover:outline-1 hover:outline-[#4B57DB]/45"
        )}
        style={cardStyle}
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
          className="h-full w-full object-cover"
          draggable={false}
          onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        />

        {xray && (
          <ReferenceXray summary={item.perception} regions={item.regions} natural={natural} box={xrayBox} />
        )}
        {xray && isSelected && lassoRole && (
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

        {/* Style ref badge — moved to top-left to avoid overlap with weight toggle */}
        {(item.isStyleRef || isAutoWeighted) && (
          <div className="absolute top-2 left-2 rounded-[3px] bg-[#4B57DB] px-1.5 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.06em] text-white">
            {item.isStyleRef ? "Style" : "AI"}
          </div>
        )}

        {/* Weight toggle — subtle star badge in top-right corner */}
        <button
          type="button"
          onClick={handleWeightToggle}
          className={cn(
            "absolute top-2 right-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded-[3px] border border-white/15 transition-opacity",
            currentWeight === "default" ? "opacity-0 group-hover:opacity-100" : "opacity-100"
          )}
          style={{
            background:
              currentWeight === "primary"
                ? "#4B57DB"
                : currentWeight === "muted"
                  ? "rgba(17,17,19,0.72)"
                  : "rgba(17,17,19,0.58)",
          }}
          title={
            currentWeight === "primary"
              ? "Primary reference (click to mute)"
              : currentWeight === "muted"
                ? "Muted (click to reset)"
                : "Click to star as primary"
          }
        >
          {currentWeight === "primary" && <Star size={11} fill="#FFFFFF" stroke="none" />}
          {currentWeight === "default" && <Star size={11} stroke="#FFFFFF" strokeWidth={1.6} fill="none" />}
          {currentWeight === "muted" && <span className="font-mono text-[10px] leading-none text-white">×</span>}
        </button>
      </div>

      {/* Resize handles — visible only when selected */}
      {isSelected && onResizeHandlePointerDown && (
        <ResizeHandles
          width={item.width}
          height={item.height}
          onHandlePointerDown={(e, handle) =>
            onResizeHandlePointerDown(e, item.id, handle, item.x, item.y, item.width, item.height)
          }
        />
      )}

      {/* Roles, regions and X-ray facts for the selected reference (1.8) */}
      {isSelected && (
        <div
          className="mt-1.5 flex flex-col gap-1.5 rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] p-2"
          style={rolesPanelStyle}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <RoleChips roles={roles} onToggle={setRoles} label={`Roles for ${displayName}`} />
          {xray && (
            <>
              <div className="flex flex-wrap items-center gap-1">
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
                      "cursor-pointer rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] uppercase outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#D1E4FC] " +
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
                      className="flex items-center gap-1 rounded-[3px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]"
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
        <div className="mt-1.5 flex gap-1 opacity-80">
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
