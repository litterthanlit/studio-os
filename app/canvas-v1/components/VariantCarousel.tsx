"use client";

import React from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";

type VariantCarouselProps = {
  itemId: string;
};

export const VariantCarousel = React.memo(function VariantCarousel({ itemId }: VariantCarouselProps) {
  const dispatch = useCanvasDispatch();
  const variantPreview = useCanvasSelector((s) => s.variantPreview);
  const zoom = useCanvasSelector((s) => s.viewport.zoom);
  const invZoom = 1 / Math.max(zoom, 0.25);

  if (!variantPreview || variantPreview.itemId !== itemId) return null;

  return (
    <div
      className="z-10 flex items-center gap-1 rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] p-1 whitespace-nowrap"
      style={{
        position: "absolute",
        bottom: "100%",
        left: "50%",
        transform: `translate(-50%, ${-8 * invZoom}px) scale(${invZoom})`,
        transformOrigin: "bottom center",
        boxShadow: "var(--island-shadow, var(--float-shadow))",
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {variantPreview.variants.map((variant, i) => {
        const isActive = i === variantPreview.activeIndex;
        return (
          <button
            key={i}
            type="button"
            onClick={() => {
              dispatch({ type: "SET_ACTIVE_VARIANT", index: i });
            }}
            title={variant.changesSummary}
            className={cn(
              "cursor-pointer rounded-[4px] px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]",
              isActive
                ? "bg-[#4B57DB] text-white"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            )}
          >
            {variant.label}
          </button>
        );
      })}

      {/* Separator */}
      <div className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />

      {/* Use This button */}
      <button
        type="button"
        onClick={() => {
          dispatch({ type: "PUSH_HISTORY", description: "Pick variant" });
          dispatch({ type: "PICK_VARIANT", variantIndex: variantPreview.activeIndex });
        }}
        className="cursor-pointer rounded-[4px] bg-[#4B57DB] px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
      >
        Use This
      </button>

      {/* Dismiss (keep base, clear carousel) */}
      <button
        type="button"
        onClick={() => {
          dispatch({ type: "PICK_VARIANT", variantIndex: 0 });
        }}
        title="Keep base and dismiss"
        aria-label="Close variant comparison"
        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
      >
        <X size={12} strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
});
