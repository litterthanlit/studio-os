"use client";

import React from "react";
import { createPortal } from "react-dom";
import type { TasteEdit } from "@/lib/canvas/taste-edit-tracker";

interface TasteFeedbackDialogProps {
  edits: TasteEdit[];
  onApplyAll: () => void;
  onSkip: () => void;
  onDismiss: () => void;
}

export function TasteFeedbackDialog({ edits, onApplyAll, onSkip, onDismiss }: TasteFeedbackDialogProps) {
  const panelRef = React.useRef<HTMLDivElement>(null);
  // Take focus so Escape reaches this dialog rather than the prompt textarea behind it.
  // On close, hand focus back to whatever had it before the dialog opened.
  React.useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => {
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  // Keep Tab inside the dialog: wrap from the last button to the first and back.
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !panelRef.current) return;
    const focusable = Array.from(
      panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    if (focusable.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    const active = document.activeElement;
    const inside = active instanceof Node && panelRef.current.contains(active);
    if (e.shiftKey && (active === first || active === panelRef.current || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };

  // Portaled to .editor-shell (falling back to body): the Direction drawer has a transform
  // and overflow-hidden, which would clip a position:fixed overlay, and .editor-shell
  // provides semantic Light/Dark CSS variables.
  if (typeof document === "undefined") return null;
  const portalTarget = document.querySelector(".editor-shell") ?? document.body;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Taste changes detected"
      onKeyDown={(e) => {
        if (e.key === "Tab") {
          trapTab(e);
          return;
        }
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        // Handled here: React events bubble through the portal to the drawer, so mark it.
        e.preventDefault();
        e.stopPropagation();
        onDismiss();
      }}
      className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/50 p-4"
      onClick={onDismiss}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] rounded-[6px] border border-[var(--border-control)] bg-[var(--card-bg)] p-5 text-[var(--text-primary)] shadow-[var(--float-shadow)] outline-none"
      >
        <h3 className="mb-1 text-[14px] font-semibold text-[var(--text-primary)]">
          Taste changes detected
        </h3>
        <p className="mb-4 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
          Since your last generation, you made {edits.length} change{edits.length !== 1 ? "s" : ""} that differ from what was generated:
        </p>

        <div className="mb-5 flex flex-col gap-2">
          {edits.map((edit, i) => (
            <div
              key={i}
              className="rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-secondary)]"
            >
              {edit.description}
            </div>
          ))}
        </div>

        <p className="mb-4 text-[12px] text-[var(--text-secondary)]">
          Apply to future generations?
        </p>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onApplyAll}
            className="flex-1 cursor-pointer rounded-[4px] bg-[#4B57DB] px-4 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#3D49C7] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          >
            Apply All
          </button>
          <button
            type="button"
            onClick={onSkip}
            className="flex-1 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-4 py-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#4B57DB]"
          >
            Skip
          </button>
        </div>
      </div>
    </div>,
    portalTarget,
  );
}
