"use client";

/**
 * Lightweight one-time hint tooltip for onboarding cues.
 * Shows once, dismissed on click or when the relevant action is taken.
 * State is persisted per hint key in localStorage.
 */

import { readCanvasPreference, writeCanvasPreference } from "../lib/optional-storage";
import * as React from "react";

const HINT_PREFIX = "studio-os:hint-";

type OnboardingHintProps = {
  hintKey: string;
  text: string;
  className?: string;
};

/**
 * Check if a hint has been seen (useful in parent components to conditionally render).
 */
export function isHintSeen(hintKey: string): boolean {
  if (typeof window === "undefined") return true;
  return readCanvasPreference(`${HINT_PREFIX}${hintKey}`, "true") === "true";
}

/**
 * Mark a hint as seen.
 */
export function markHintSeen(hintKey: string): void {
  if (typeof window === "undefined") return;
  writeCanvasPreference(`${HINT_PREFIX}${hintKey}`, "true");
}

/**
 * A small floating hint that appears once and is dismissed on click.
 */
export function OnboardingHint({ hintKey, text, className }: OnboardingHintProps) {
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    if (!isHintSeen(hintKey)) {
      setVisible(true);
    }
  }, [hintKey]);

  const handleDismiss = React.useCallback(() => {
    markHintSeen(hintKey);
    setVisible(false);
  }, [hintKey]);

  if (!visible) return null;

  return (
    <div
      role="status"
      onClick={handleDismiss}
      className={`cursor-pointer editor-menu px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] ${className ?? ""}`.trim()}
    >
      {text}
    </div>
  );
}
