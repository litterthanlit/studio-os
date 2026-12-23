"use client";

import { useEffect, useState } from "react";
import type { SavedCanvasWait } from "@/lib/canvas/canvas-context";

/** Most canvases arrive sooner than this, and then nothing is said. */
const QUIET_MS = 1_000;
const SLOW_MS = 10_000;

/**
 * One line while the saved canvas is on its way, with a way to ask again when that
 * takes long or fails. The status region stays mounted so screen readers announce it.
 */
export function SavedCanvasNotice({ wait }: { wait: SavedCanvasWait | null }) {
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[68px] z-10 flex justify-center px-3 md:z-40">
      {wait && <Message {...wait} />}
    </div>
  );
}

function Message({ failed, retry }: SavedCanvasWait) {
  const [stage, setStage] = useState<"quiet" | "opening" | "slow">("quiet");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (failed) return;
    const opening = window.setTimeout(() => setStage("opening"), QUIET_MS);
    const slow = window.setTimeout(() => setStage("slow"), SLOW_MS);
    return () => {
      window.clearTimeout(opening);
      window.clearTimeout(slow);
    };
  }, [attempt, failed]);

  if (!failed && stage === "quiet") return null;
  const offersRetry = failed || stage === "slow";
  // It stays while asking, so someone on the keyboard keeps their place.
  const showsRetry = offersRetry || attempt > 0;

  return (
    <div
      className={`pointer-events-auto flex min-h-10 items-center gap-1 editor-menu py-1 pl-3.5 text-[13px] leading-[1.4] ${
        showsRetry ? "pr-1.5" : "pr-3.5"
      } ${offersRetry ? "text-[var(--ed-text)]" : "text-[var(--ed-text-secondary)]"
      }`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="min-w-0">
        {failed ? "Your canvas didn’t open." : stage === "slow" ? "Your canvas is taking a while to open." : "Opening your canvas…"}
      </span>
      {showsRetry && (
        <button
          type="button"
          aria-disabled={!offersRetry}
          onClick={() => {
            if (!offersRetry) return;
            setStage("opening");
            setAttempt((n) => n + 1);
            retry();
          }}
          className="ml-1 h-8 shrink-0 cursor-pointer rounded-[6px] px-2 font-medium text-[var(--ed-text)] outline-none transition-colors hover:bg-[var(--ed-group)] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)] aria-disabled:cursor-default aria-disabled:text-[var(--ed-text-secondary)] aria-disabled:hover:bg-transparent"
        >
          Try again
        </button>
      )}
    </div>
  );
}
