"use client";

import { useState } from "react";
import { X } from "lucide-react";

const BUTTON =
  "shrink-0 cursor-pointer rounded-[6px] py-1 font-medium text-[var(--ed-text)] outline-none transition-colors hover:bg-[var(--ed-group)] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]";

/**
 * One line for every reference image that could not be analyzed. The status
 * region stays mounted so screen readers announce the line when it appears.
 * On a phone an open panel fills the canvas, so the line waits underneath it.
 */
export function ReferenceAnalysisNotice({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!message && dismissed) setDismissed(null);

  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[68px] z-10 flex justify-center px-3 md:z-40">
      {message && message !== dismissed && (
        <div
          className="pointer-events-auto flex items-center gap-1 editor-menu py-1.5 pl-3.5 pr-1.5 text-[13px] leading-[1.4] text-[var(--ed-text)]"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="mr-2 min-w-0">{message}</span>
          <button type="button" onClick={onRetry} className={`${BUTTON} px-2`}>
            Try again
          </button>
          <button type="button" aria-label="Dismiss" onClick={() => setDismissed(message)} className={`${BUTTON} px-1.5`}>
            <X aria-hidden className="size-4" strokeWidth={1.5} />
          </button>
        </div>
      )}
    </div>
  );
}
