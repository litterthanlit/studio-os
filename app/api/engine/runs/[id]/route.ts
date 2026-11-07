import { after, NextRequest, NextResponse } from "next/server";
import { createEngineDeps } from "@/lib/engine/deps";
import { continuationFor } from "@/lib/engine/continuation";
import { claimContinuation, executePipeline, pendingContinuation } from "@/lib/engine/pipeline";
import { CONTINUATION_STALE_MS } from "@/lib/engine/continuation-token";
import { engineAuthFor } from "@/lib/engine/request";
import { runStoreFor } from "@/lib/engine/run-store";
import type { EngineInput } from "@/lib/engine/types";
import { guardRequest } from "@/lib/security/api-guard";

const RUN_ID = /^[A-Za-z0-9_-]{6,64}$/;
export const maxDuration = 300;

async function context(req: NextRequest, params: Promise<{ id: string }>) {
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
  const ctx = await context(req, params);
  if ("error" in ctx) return ctx.error;
  try {
    const store = runStoreFor(ctx.auth);
    const run = await store.get(ctx.id);
    if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });
    const pending = pendingContinuation(run);
    if (pending && Date.now() - run.updatedAt > CONTINUATION_STALE_MS) {
      // Nobody continued it: report it as failed so the editor can resume from the saved progress.
      const error = "The run stopped between screens and nobody continued it; resume to finish the remaining screens";
      await store.update(ctx.id, { stepKey: pending.stepKey, stepStatus: "failed", status: "failed", step: "failed", error }).catch(() => undefined);
      return NextResponse.json((await store.get(ctx.id)) ?? run);
    }
    return NextResponse.json(run);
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
  const ctx = await context(req, params);
  if ("error" in ctx) return ctx.error;
  const body = (await req.json().catch(() => ({}))) as { action?: string; token?: string };
  const store = runStoreFor(ctx.auth);
  const run = await store.get(ctx.id).catch(() => null);
  if (!run || !run.input) return NextResponse.json({ error: "Run not found" }, { status: 404 });

  if (body.action === "continue") {
    if (typeof body.token !== "string" || !(await claimContinuation(store, run, body.token))) {
      return NextResponse.json({ error: "No continuation pending for this token" }, { status: 409 });
    }
  } else if (run.status !== "failed") {
    return NextResponse.json({ error: `Run is ${run.status}` }, { status: 409 });
  }

  const input = run.input as unknown as EngineInput;
  const deps = createEngineDeps({ auth: ctx.auth, projectId: input.projectId, store });
  const continueRun = continuationFor(req, input.projectId)(ctx.id);
  after(async () => {
    await executePipeline({ runId: ctx.id, input, deps, continueRun });
  });
  return NextResponse.json({ runId: ctx.id, status: body.action === "continue" ? "continuing" : "resuming" }, { status: 202 });
}
