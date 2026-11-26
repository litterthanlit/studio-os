import { after, NextRequest, NextResponse } from "next/server";
import { createEngineDeps } from "@/lib/engine/deps";
import { continuationFor } from "@/lib/engine/continuation";
import { executePipeline, pendingContinuation } from "@/lib/engine/pipeline";
import { CONTINUATION_STALE_MS } from "@/lib/engine/continuation-token";
import { engineAuthFor } from "@/lib/engine/request";
import { runStoreFor } from "@/lib/engine/run-store";
import type { EngineInput } from "@/lib/engine/types";
import { guardRequest, readGuardedJson } from "@/lib/security/api-guard";

const RUN_ID = /^[A-Za-z0-9_-]{6,64}$/;
const POST_MAX_BYTES = 16 * 1024;
const RUN_TIMEOUT_MS = 310_000;
const RUN_TIMEOUT_ERROR = "Run timed out after 300s";
export const maxDuration = 300;

async function recoverTimedOutRun(
  store: ReturnType<typeof runStoreFor>,
  id: string,
  run: NonNullable<Awaited<ReturnType<ReturnType<typeof runStoreFor>["get"]>>>,
) {
  const staleCutoff = Date.now() - RUN_TIMEOUT_MS;
  if ((run.status !== "running" && run.status !== "queued") || run.updatedAt > staleCutoff) {
    return run;
  }
  const runningStep = run.steps?.find((step) => step.status === "running");
  let updateFailed = false;
  await store
    .update(id, {
      ...(runningStep ? { stepKey: runningStep.key, stepStatus: "failed" } : {}),
      status: "failed",
      step: "failed",
      error: RUN_TIMEOUT_ERROR,
      ifRunningStaleBefore: staleCutoff,
    })
    .catch(() => {
      updateFailed = true;
    });
  const refreshed = await store.get(id).catch(() => null);
  if (refreshed) return refreshed;
  return updateFailed
    ? run
    : {
        ...run,
        status: "failed" as const,
        step: "failed",
        error: RUN_TIMEOUT_ERROR,
      };
}

async function getContext(req: NextRequest, params: Promise<{ id: string }>) {
  const guarded = await guardRequest(req, {
    requireAuth: true,
    rateLimit: { namespace: "engine-runs", limit: 2400, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return { error: guarded.response } as const;
  const { id } = await params;
  if (!RUN_ID.test(id)) return { error: NextResponse.json({ error: "Invalid run id" }, { status: 400 }) } as const;
  const projectId = req.nextUrl.searchParams.get("projectId") ?? "";
  const auth = engineAuthFor(guarded.userId, projectId);
  return { id, auth, projectId } as const;
}

/** GET /api/engine/runs/:id?projectId= — run status, steps, progress and result. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext(req, params);
  if ("error" in ctx) return ctx.error;
  try {
    const store = runStoreFor(ctx.auth);
    const run = await store.get(ctx.id);
    if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });
    const pending = pendingContinuation(run);
    const continuationCutoff = Date.now() - CONTINUATION_STALE_MS;
    if (pending && run.updatedAt < continuationCutoff) {
      // Nobody continued it: report it as failed so the editor can resume from the saved progress.
      const error = "The run stopped between screens and nobody continued it; resume to finish the remaining screens";
      await store
        .update(ctx.id, {
          stepKey: pending.stepKey,
          stepStatus: "failed",
          status: "failed",
          step: "failed",
          error,
          ifRunningStaleBefore: continuationCutoff,
        })
        .catch(() => undefined);
      return NextResponse.json((await store.get(ctx.id)) ?? run);
    }
    const recovered = await recoverTimedOutRun(store, ctx.id, run);
    return NextResponse.json(recovered);
  } catch {
    return NextResponse.json({ error: "Run not found" }, { status: 404 });
  }
}

/**
 * POST /api/engine/runs/:id?projectId=
 * - { action: "resume" }: resume a failed run from its last checkpoint.
 * - { action: "continue", token }: the run's previous invocation handing over the rest of a
 *   step (one screen per invocation). The one-time token makes a duplicate hand-off a 409.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guarded = await readGuardedJson<{ action?: unknown; token?: unknown }>(req, {
    requireAuth: true,
    maxBytes: POST_MAX_BYTES,
    rateLimit: { namespace: "engine-runs-post", limit: 60, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;
  const { id } = await params;
  if (!RUN_ID.test(id)) return NextResponse.json({ error: "Invalid run id" }, { status: 400 });
  const projectId = req.nextUrl.searchParams.get("projectId") ?? "";
  const auth = engineAuthFor(guarded.userId, projectId);
  const body = (guarded.body && typeof guarded.body === "object" ? guarded.body : {}) as {
    action?: string;
    token?: string;
  };
  const store = runStoreFor(auth);
  let run = await store.get(id).catch(() => null);
  if (!run || !run.input) return NextResponse.json({ error: "Run not found" }, { status: 404 });

  if (body.action === "continue") {
    if (typeof body.token !== "string" || !(await store.claimContinuation(id, body.token))) {
      return NextResponse.json({ error: "No continuation pending for this token" }, { status: 409 });
    }
  } else {
    const pending = pendingContinuation(run);
    const continuationCutoff = Date.now() - CONTINUATION_STALE_MS;
    if (pending && run.updatedAt < continuationCutoff) {
      const error = "The run stopped between screens and nobody continued it; resume to finish the remaining screens";
      await store
        .update(id, {
          stepKey: pending.stepKey,
          stepStatus: "failed",
          status: "failed",
          step: "failed",
          error,
          ifRunningStaleBefore: continuationCutoff,
        })
        .catch(() => undefined);
      const refreshed = await store.get(id).catch(() => null);
      if (refreshed) run = refreshed;
    } else {
      run = await recoverTimedOutRun(store, id, run);
    }
    if (run.status !== "failed") {
      return NextResponse.json({ error: `Run is ${run.status}` }, { status: 409 });
    }
    if (store.claimResume && !(await store.claimResume(id))) {
      const latest = await store.get(id).catch(() => null);
      return NextResponse.json({ error: `Run is ${latest?.status ?? "already resuming"}` }, { status: 409 });
    }
  }

  const input = run.input as unknown as EngineInput;
  const deps = createEngineDeps({ auth, projectId: input.projectId, store });
  const continueRun = continuationFor(req, input.projectId)(id);
  after(async () => {
    await executePipeline({ runId: id, input, deps, continueRun });
  });
  return NextResponse.json({ runId: id, status: body.action === "continue" ? "continuing" : "resuming" }, { status: 202 });
}
