// lib/engine/continuation-token.ts
// The hand-off token a screen-set run waits on between serverless invocations.
// Client-safe (no node imports): the editor reads it to continue a run whose
// server-side hand-off did not go through.

import type { RunRecord } from "./run-store";

/**
 * The server hands a run to its next invocation itself, but Vercel refuses a function calling
 * its own deployment more than ~5 hops deep (508 INFINITE_LOOP_DETECTED). When that happens the
 * run waits with its token, and the editor following it posts the continuation after this long.
 */
export const CONTINUATION_PICKUP_MS = 20_000;
/** A run waiting this long with nobody to continue it is marked failed (resumable). */
export const CONTINUATION_STALE_MS = 15 * 60_000;

type StoredProgress = { json?: string; token?: string };

/** The step a run is waiting to continue, when its next invocation must present `token`. */
export function pendingContinuation(run: Pick<RunRecord, "steps" | "status">): { stepKey: string; token: string } | null {
  if (run.status !== "running") return null;
  for (const step of run.steps ?? []) {
    const stored = step.checkpoint as StoredProgress | undefined;
    if (step.status === "running" && typeof stored?.token === "string") return { stepKey: step.key, token: stored.token };
  }
  return null;
}
