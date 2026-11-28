"use client";

import { X } from "lucide-react";

type ExternalCanvasUpdateToastProps = {
  visible: boolean;
  message?: string;
  /** Text of the action button. "OK" when the toast reports a finished merge. */
  actionLabel?: string;
  onReload: () => void;
  onDismiss: () => void;
};

export function ExternalCanvasUpdateToast({
  visible,
  message = "Canvas updated externally",
  actionLabel = "Reload",
  onReload,
  onDismiss,
}: ExternalCanvasUpdateToastProps) {
  // The live region stays mounted so a screen reader announces the message when it appears.
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-[68px] left-1/2 z-[9999] -translate-x-1/2"
    >
      {visible ? (
        <div
          data-external-canvas-toast="true"
          className="pointer-events-auto flex w-max max-w-[min(560px,calc(100vw-32px))] items-center gap-2.5 rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] px-3 py-1.5 text-[11.5px] leading-[1.4] text-[var(--text-primary)] shadow-[var(--island-shadow,var(--float-shadow))]"
        >
          <span className="min-w-0 font-medium">{message}</span>
          <button
            type="button"
            onClick={onReload}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-[4px] bg-[#4B57DB] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          >
            {actionLabel}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[3px] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          >
            <X size={13} strokeWidth={1.5} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
