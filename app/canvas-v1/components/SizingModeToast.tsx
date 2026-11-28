"use client";

import * as React from "react";
import { useEffect } from "react";

type SizingModeToastProps = {
  /** Which axes were converted: "width", "height", or "both" */
  axes: "width" | "height" | "both" | null;
  /** Called when the toast has finished displaying */
  onDismiss: () => void;
};

export function SizingModeToast({ axes, onDismiss }: SizingModeToastProps) {
  useEffect(() => {
    if (!axes) return;
    const timer = setTimeout(() => {
      onDismiss();
    }, 3000);
    return () => clearTimeout(timer);
  }, [axes, onDismiss]);

  if (!axes) return null;

  const label =
    axes === "both" ? "Size" : axes === "width" ? "Width" : "Height";

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-[68px] left-1/2 z-[9999] -translate-x-1/2 whitespace-nowrap rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] shadow-[var(--island-shadow,var(--float-shadow))] transition-opacity duration-200"
    >
      {label} converted to Fixed · ⌘Z to undo
    </div>
  );
}
