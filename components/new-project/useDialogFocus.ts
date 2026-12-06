"use client";

import * as React from "react";

const TABBABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]';

/**
 * Focus management for the New Project dialog.
 * - On open, remembers the element that had focus and returns focus to it once the dialog leaves the DOM.
 * - When `view` changes and the focused element went with the old view, focuses the new view's heading
 *   (`headingRef`, tabIndex -1). A view whose field takes focus itself (autoFocus) keeps it.
 * - Returns a Tab handler that keeps focus inside the dialog, including when focus has fallen to <body>.
 */
export function useDialogFocus(
  dialogRef: React.RefObject<HTMLElement | null>,
  headingRef: React.RefObject<HTMLElement | null>,
  view: string,
) {
  // Read during the first render, before autoFocus moves focus into the dialog.
  const [opener] = React.useState(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  React.useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      // Deferred so a Strict Mode re-mount (dialog still in the DOM) does not pull focus out.
      window.setTimeout(() => {
        if (dialog?.isConnected) return;
        if (opener?.isConnected && document.activeElement !== opener) opener.focus();
      }, 0);
    };
  }, [dialogRef, opener]);

  React.useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.contains(document.activeElement)) return;
    headingRef.current?.focus();
  }, [dialogRef, headingRef, view]);

  return React.useCallback(
    (e: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.tabIndex >= 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [dialogRef],
  );
}
