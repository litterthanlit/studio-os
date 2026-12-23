"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { SampleApp } from "./sample-app";

const choice = "h-11 flex-1 px-5 text-[15px] sm:flex-none";
const quiet = "shell-focus rounded-panel bg-shell-input font-medium text-shell-text transition-opacity hover:opacity-80";

/** The question Studio asks once the agent has built an approved design. */
export function LookRightDemo() {
  const [holding, setHolding] = useState(false);
  const [answer, setAnswer] = useState<"fix" | "right" | null>(null);
  const release = () => setHolding(false);
  // A key has no hold, so the approved design can still be showing when someone answers.
  const say = (next: typeof answer) => {
    setHolding(false);
    setAnswer(next);
  };

  return (
    <div role="group" aria-label="Try a sample: compare a result with what you approved" className="overflow-hidden rounded-sheet bg-shell-surface shadow-shell-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 p-4 sm:px-6">
        <p role="status" className="flex-[1_1_300px] text-[15px] leading-normal text-shell-text">
          {holding
            ? "This is what you approved."
            : answer === "fix"
              ? "Your note and the marked areas go to your agent."
              : answer === "right"
                ? "Studio saves the picture with your answer."
                : "Two areas look different. Hold the picture to see what you approved."}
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
      <div className="relative bg-[#f1f1f2] pb-5 sm:pb-7">
        <div inert>
          <SampleApp look="a" corners={14} mistakes={!holding} marked={!holding && answer !== "right"} />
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
  );
}
