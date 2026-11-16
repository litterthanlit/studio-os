// lib/engine/continuation-token.ts
// The hand-off token a screen-set run waits on between serverless invocations.
// Client-safe and dependency-free: the editor reads it to continue a run whose
// server-side hand-off did not go through, and the Convex run mutation claims it.

/**
 * The server hands a run to its next invocation itself, but Vercel refuses a function calling
 * its own deployment more than ~5 hops deep (508 INFINITE_LOOP_DETECTED). When that happens the
 * run waits with its token, and the editor following it posts the continuation after this long.
 */
export const CONTINUATION_PICKUP_MS = 20_000;
/** A run waiting this long with nobody to continue it is marked failed (resumable). */
export const CONTINUATION_STALE_MS = 15 * 60_000;

type StoredProgress = { json?: string; token?: string };
type ContinuableStep = { key: string; status: string; startedAt?: number; checkpoint?: unknown };
type ContinuableRun<S extends ContinuableStep> = { status: string; steps?: S[] };

/** The step a run is waiting to continue, when its next invocation must present `token`. */
export function pendingContinuation(run: ContinuableRun<ContinuableStep>): { stepKey: string; token: string } | null {
  if (run.status !== "running") return null;
  for (const step of run.steps ?? []) {
    const stored = step.checkpoint as StoredProgress | undefined;
    if (step.status === "running" && typeof stored?.token === "string") return { stepKey: step.key, token: stored.token };
  }
  return null;
}

/**
 * The run's steps with `token` consumed (the step stays running, its saved progress kept), or
 * null when the run is not waiting on that token. Run stores apply it inside one atomic write
 * (`RunStore.claimContinuation`), so of two invocations presenting the same token one wins.
 */
export function stepsWithTokenClaimed<S extends ContinuableStep>(run: ContinuableRun<S>, token: string, time: number): S[] | null {
  const pending = pendingContinuation(run);
  if (!pending || pending.token !== token) return null;
  return (run.steps ?? []).map((step) => {
    if (step.key !== pending.stepKey) return step;
    const { token: _used, ...rest } = step.checkpoint as StoredProgress;
    void _used;
    return { ...step, status: "running", startedAt: time, checkpoint: rest };
  });
}
