"use client";

/**
 * One line for every reference image that could not be analyzed. The status
 * region stays mounted so screen readers announce the line when it appears.
 * On a phone an open panel fills the canvas, so the line waits underneath it.
 */
export function ReferenceAnalysisNotice({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[68px] z-10 flex justify-center px-3 md:z-40">
      {message && (
        <div
          className="pointer-events-auto flex items-center gap-3 editor-menu py-1.5 pl-3.5 pr-1.5 text-[13px] leading-[1.4] text-[var(--ed-text)]"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="min-w-0">{message}</span>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 cursor-pointer rounded-[6px] px-2 py-1 font-medium text-[var(--ed-text)] outline-none transition-colors hover:bg-[var(--ed-group)] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]"
          >
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
