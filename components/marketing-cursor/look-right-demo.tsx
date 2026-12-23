"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import pictures from "./pictures.json";

type Size = (typeof pictures.difference)["wide" | "phone"];

/** Where Studio's own comparison found the two pictures to differ. */
function Marks({ of, className }: { of: Size; className: string }) {
  return (
    <span aria-hidden className={cn("absolute inset-0", className)}>
      {of.areas.map((area) => (
        <span
          key={`${area.x}-${area.y}`}
          className="absolute rounded-[8px] border-2 border-accent shadow-[0_0_0_1px_#fff,inset_0_0_0_1px_#fff]"
          style={{
            left: `${((area.x - 5) / of.width) * 100}%`,
            top: `${((area.y - 4) / of.height) * 100}%`,
            width: `${((area.width + 10) / of.width) * 100}%`,
            height: `${((area.height + 8) / of.height) * 100}%`,
          }}
        />
      ))}
    </span>
  );
}

function Shot({ name, className }: { name: "approved" | "built"; className?: string }) {
  return (
    <picture>
      <source media="(width < 40rem)" srcSet={`/landing/phone-${name}.webp`} />
      <img src={`/landing/${name}.webp`} alt="" width={1160} height={620} loading="lazy" draggable={false} className={cn("absolute inset-0 h-full w-full", className)} />
    </picture>
  );
}

const choice = "h-11 flex-1 px-5 text-[15px] sm:flex-none";
const quiet = "shell-focus rounded-panel bg-shell-input font-medium text-shell-text transition-opacity hover:opacity-80";

/** The question Studio asks once the agent has built an approved design. */
export function LookRightDemo() {
  const [holding, setHolding] = useState(false);
  const [answer, setAnswer] = useState<"fix" | "right" | null>(null);
  const { wide, phone } = pictures.difference;
  const release = () => setHolding(false);
  // The picture goes back to what was built, which is what the answer is about.
  const say = (next: typeof answer) => { release(); setAnswer(next); };
  const hint = " Hold the picture to see what you approved.";

  return (
    <div role="group" aria-label="Try a sample: compare a result with what you approved" className="overflow-hidden rounded-sheet bg-shell-surface shadow-shell-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 p-5 sm:px-6">
        <p role="status" className="min-h-[3em] flex-[1_1_300px] content-center text-[15px] leading-normal text-shell-text sm:min-h-0">
          {answer === "fix" ? (
            "Your note and the marked areas go to your agent."
          ) : answer === "right" ? (
            "Studio saves the picture with your answer."
          ) : holding ? (
            "This is what you approved."
          ) : (
            <>
              <span className="hidden sm:inline">{wide.sentence}</span>
              <span className="sm:hidden">{phone.sentence}</span>
              {hint}
            </>
          )}
        </p>
        <div className="flex w-full gap-2 sm:w-auto">
          {answer ? (
            <button type="button" onClick={() => say(null)} className={cn(quiet, choice)}>
              Ask me again
            </button>
          ) : (
            <>
              <button type="button" onClick={() => say("fix")} className={cn(quiet, choice)}>
                Fix it
              </button>
              <button type="button" onClick={() => say("right")} className={cn("shell-button-primary shell-focus", choice)}>
                Looks right
              </button>
            </>
          )}
        </div>
      </div>
      <button
        type="button"
        aria-label="Show what you approved instead of what was built"
        aria-pressed={holding}
        onPointerDown={() => setHolding(true)}
        onPointerUp={release}
        onPointerLeave={release}
        onPointerCancel={release}
        onContextMenu={(event) => event.preventDefault()}
        // A key has no hold, so it switches between the two.
        onClick={(event) => { if (event.detail === 0) setHolding((now) => !now); }}
        className="relative block aspect-[390/660] w-full cursor-pointer touch-manipulation select-none bg-[#f1f1f2] -outline-offset-4 [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-accent sm:aspect-[1160/620]"
      >
        <Shot name="built" />
        <Shot name="approved" className={cn("transition-opacity duration-(--duration-fast) ease-out", holding ? "opacity-100" : "opacity-0")} />
        <Marks of={wide} className="hidden sm:block" />
        <Marks of={phone} className="sm:hidden" />
      </button>
    </div>
  );
}
