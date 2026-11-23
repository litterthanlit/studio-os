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

  // Portaled to body: the host (the Direction drawer) has a transform and overflow-hidden,
  // which would clip a position:fixed overlay to the drawer. The dialog only opens after
  // a user action, so it never renders on the server; the guard keeps SSR safe anyway.
  if (typeof document === "undefined") return null;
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
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 99999,
        background: "rgba(0,0,0,0.5)",
      }}
      onClick={onDismiss}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          outline: "none",
          background: "#1A1A1A",
          border: "1px solid rgba(255,255,255,0.1)",
          borderRadius: 8,
          padding: 24,
          maxWidth: 440,
          width: "100%",
          color: "#E5E5E0",
        }}
      >
        <h3 style={{
          fontSize: 14,
          fontWeight: 600,
          marginBottom: 4,
          fontFamily: "var(--font-geist-sans)",
          margin: "0 0 4px 0",
        }}>
          Taste changes detected
        </h3>
        <p style={{
          fontSize: 12,
          color: "#6B6B6B",
          marginBottom: 16,
          fontFamily: "var(--font-geist-sans)",
          margin: "0 0 16px 0",
        }}>
          Since your last generation, you made {edits.length} change{edits.length !== 1 ? "s" : ""} that differ from what was generated:
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 20 }}>
          {edits.map((edit, i) => (
            <div
              key={i}
              style={{
                fontSize: 12,
                fontFamily: "var(--font-geist-mono)",
                color: "#A0A0A0",
                padding: "6px 10px",
                background: "rgba(255,255,255,0.04)",
                borderRadius: 4,
              }}
            >
              {edit.description}
            </div>
          ))}
        </div>

        <p style={{
          fontSize: 12,
          color: "#6B6B6B",
          marginBottom: 16,
          fontFamily: "var(--font-geist-sans)",
          margin: "0 0 16px 0",
        }}>
          Apply to future generations?
        </p>

        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={onApplyAll}
            style={{
              flex: 1,
              padding: "8px 16px",
              fontSize: 12,
              fontFamily: "var(--font-geist-sans)",
              fontWeight: 500,
              background: "#4B57DB",
              color: "#FFF",
              border: "none",
              borderRadius: 4,
              cursor: "pointer",
            }}
          >
            Apply All
          </button>
          <button
            onClick={onSkip}
            style={{
              flex: 1,
              padding: "8px 16px",
              fontSize: 12,
              fontFamily: "var(--font-geist-sans)",
              fontWeight: 500,
              background: "transparent",
              color: "#A0A0A0",
              border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: 4,
              cursor: "pointer",
            }}
          >
            Skip
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
