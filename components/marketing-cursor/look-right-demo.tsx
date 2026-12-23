"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SampleApp } from "./sample-app";

const choice = "h-11 flex-1 px-5 text-[15px]";
const quiet = "shell-focus rounded-panel bg-shell-input font-medium text-shell-text transition-opacity hover:opacity-80";

/** The question Studio asks once the agent has built an approved design. */
export function LookRightDemo({ children }: { children: ReactNode }) {
  const [holding, setHolding] = useState(false);
  const [answer, setAnswer] = useState<"fix" | "right" | null>(null);
  const release = () => setHolding(false);
  // A key has no hold, so the approved design can still be showing when someone answers.
  const say = (next: typeof answer) => {
    setHolding(false);
    setAnswer(next);
  };

  return (
    <div role="group" aria-label="Try a sample: compare a result with what you approved" className="grid overflow-hidden rounded-sheet bg-shell-surface shadow-shell-panel lg:grid-cols-[minmax(0,1fr)_340px] min-[1200px]:grid-cols-[minmax(0,1fr)_384px]">
      <div className="flex flex-col p-5 pt-7 lg:order-1 lg:p-8 lg:pt-10 min-[1200px]:p-10 min-[1200px]:pt-12">
        {children}
        <p role="status" className="mb-6 mt-7 min-h-[66px] rounded-panel bg-shell-input px-3 py-2.5 text-[14px] leading-[1.6] text-shell-text">
          {holding
            ? "This is what you approved."
            : answer === "fix"
              ? "Your note and the marked areas go to your agent."
              : answer === "right"
                ? "Studio saves the picture with your answer."
                : "Two areas look different. Hold the picture to see what you approved."}
        </p>
        <div className="mt-auto flex gap-2">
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
      <div className="bg-[color-mix(in_srgb,var(--shell-text)_6%,var(--shell-surface))] pr-3 pt-3 lg:pr-6 lg:pt-6">
        <div className="relative h-full overflow-hidden rounded-tr-dialog bg-[#050509] shadow-[0_0_0_1px_#0d10140d,0_8px_30px_#0d10140d]">
          <div inert className="h-[340px] sm:h-[440px]">
            <SampleApp look="a" still mistakes={!holding} marked={!holding && answer !== "right"} />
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
            onClick={(event) => {
              if (event.detail === 0) setHolding((now) => !now);
            }}
            className="absolute inset-0 cursor-pointer touch-manipulation select-none -outline-offset-4 [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-accent"
          />
        </div>
      </div>
    </div>
  );
}
