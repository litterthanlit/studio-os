"use client";

/**
 * Welcome Overlay — shown on first visit when `studio-os:onboarding-seen`
 * is not set in localStorage. Teaches the launch loop in 5 scannable steps
 * and offers two paths: open a starter canvas or start from scratch.
 */

import * as React from "react";
import { persistStarterCanvas, STARTER_CANVAS_PROJECT_ID } from "@/lib/canvas/starter-canvas";
import { LOCAL_PROJECT_SAVE_ERROR } from "@/lib/project-store";

// ── Constants ────────────────────────────────────────────────────────────────

const ONBOARDING_KEY = "studio-os:onboarding-seen";

const STEPS = [
  { num: "1", text: "Add references", desc: "drop 3–4 screenshots, sites, or moodboards that define the direction" },
  { num: "2", text: "Review the Taste Brief", desc: "see the typography, spacing, color, density, and mood Studio OS extracted" },
  { num: "3", text: "Generate an editable site", desc: "turn the brief into real sections you can select, drag, resize, and restyle" },
  { num: "4", text: "Refine one section", desc: "tighten spacing, make it more premium, or push it closer to a reference" },
  { num: "5", text: "Export or connect via MCP", desc: "publish a clean link, copy React + Tailwind code, or connect your coding agent via MCP" },
];

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useWelcomeOverlay() {
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const seen = window.localStorage.getItem(ONBOARDING_KEY);
    if (!seen) {
      setVisible(true);
    }
  }, []);

  const dismiss = React.useCallback(() => {
    setVisible(false);
    try {
      window.localStorage.setItem(ONBOARDING_KEY, "true");
    } catch {
      // Full storage must not trap people behind this dialog. It shows again next visit.
    }
  }, []);

  const show = React.useCallback(() => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(ONBOARDING_KEY);
    }
    setVisible(true);
  }, []);

  return { visible, dismiss, show };
}

// ── Component ────────────────────────────────────────────────────────────────

type WelcomeOverlayProps = {
  visible: boolean;
  onDismiss: () => void;
  projectId?: string;
};

export function WelcomeOverlay({ visible, onDismiss, projectId }: WelcomeOverlayProps) {
  const isStarter = projectId === STARTER_CANVAS_PROJECT_ID;
  const [saveFailed, setSaveFailed] = React.useState(false);
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const primaryRef = React.useRef<HTMLButtonElement>(null);

  React.useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!visible || !dialog) return;
    dialog.showModal();
    primaryRef.current?.focus({ preventScroll: true });
    return () => dialog.close();
  }, [visible]);

  if (!visible) return null;

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onDismiss();
    }
  };

  const handlePrimary = () => {
    if (isStarter) {
      onDismiss();
      return;
    }
    const starterId = persistStarterCanvas();
    if (!starterId) {
      setSaveFailed(true);
      return;
    }
    onDismiss();
    // Navigate to the starter canvas
    window.location.href = `/canvas?project=${encodeURIComponent(starterId)}`;
  };

  const handleStartScratch = () => {
    onDismiss();
    // New projects are created through the dashboard's modal, so on the
    // starter canvas this button routes back to the projects list.
    if (isStarter) window.location.href = "/home";
  };

  return (
    <dialog
      ref={dialogRef}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none border-0 bg-transparent p-4 backdrop:bg-black/45 open:flex open:items-center open:justify-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      onClick={handleBackdropClick}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <div
        className="flex max-h-full w-full max-w-[480px] flex-col overflow-hidden editor-dialog"
      >
        {/* Content */}
        <div className="min-h-0 overflow-y-auto overscroll-contain px-7 pt-7 pb-5">
          <p className="mb-1.5 text-[12px] text-[var(--text-muted)]">
            Studio OS
          </p>
          <h2
            id="welcome-title"
            className="mb-2 text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
          >
            Turn references into an editable site
          </h2>
          <p className="mb-5 text-[13px] leading-[1.55] text-[var(--text-secondary)]">
            {isStarter
              ? "This starter canvas shows the loop end to end. Look around, then try the steps below with your own references."
              : "Studio OS learns your taste first, generates an editable direction, and syncs live with your coding agent over MCP."}
          </p>

          {/* Steps */}
          <ol className="m-0 list-none space-y-3 p-0">
            {STEPS.map((step) => (
              <li key={step.num} className="flex items-baseline gap-2.5">
                <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[var(--accent-text)]">
                  0{step.num}
                </span>
                <span className="text-[13px] leading-[1.45] text-[var(--text-primary)]">
                  <span className="font-medium">{step.text}</span>
                  <span className="text-[var(--text-secondary)]"> — {step.desc}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>

        {saveFailed ? (
          <p role="alert" className="px-7 text-[13px] leading-[1.45] text-[var(--text-primary)]">
            {LOCAL_PROJECT_SAVE_ERROR}
          </p>
        ) : null}

        {/* CTAs */}
        <div className="flex shrink-0 gap-2.5 px-4 py-4 sm:px-7">
          <button
            ref={primaryRef}
            type="button"
            onClick={handlePrimary}
            className="h-9 flex-1 cursor-pointer rounded-[4px] border-none bg-[var(--accent)] text-[13px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
          >
            {isStarter ? "Explore the canvas" : "Open starter canvas"}
          </button>
          <button
            type="button"
            onClick={handleStartScratch}
            className="h-9 flex-1 cursor-pointer rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] text-[13px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
          >
            {isStarter ? "Back to projects" : "Start from scratch"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
