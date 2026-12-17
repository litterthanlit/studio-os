import { NextRequest, NextResponse } from "next/server";
import { agentConvexAuthFromResult, authorizeAgentRequest } from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { agentRunStoreFor } from "@/lib/agent/agent-runs";
import { getConvexErrorCode, isConvexErrorCode } from "@/lib/convex/convex-error";
import { guardRequest } from "@/lib/security/api-guard";

const RUN_ID = /^[A-Za-z0-9_-]{6,64}$/;
const RUN_TIMEOUT_MS = 310_000;
const RUN_TIMEOUT_ERROR = "Run timed out after 300s";
const MAX_RUN_POLL_BODY_BYTES = 8 * 1024;
const MAX_WAIT_SECONDS = 25;
const DEFAULT_LONG_POLL_INTERVAL_MS = 1_500;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseWaitSeconds(raw: unknown): { ok: true; seconds: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, seconds: 0 };
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: `waitSeconds must be a non-negative number (0 to ${MAX_WAIT_SECONDS})` };
  }
  return { ok: true, seconds: Math.min(MAX_WAIT_SECONDS, parsed) };
}

/**
 * GET|POST /api/agent/runs/:id — poll an async agent run (MCP `get_run`).
 * Access is enforced by the run store (project owner / agent token scope)
 * and any caller-supplied or token-bound project scope.
 * Pass `waitSeconds` (0–25) to long-poll server-side until the run reaches a
 * terminal status (`complete`, `partial`, `failed`) instead of polling every turn.
 */
async function handle(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const guarded = await guardRequest(req, {
    requireAuth: false,
    rateLimit: {
      namespace: "agent-runs",
      limit: 1200,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(auth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { id } = await context.params;
  if (!RUN_ID.test(id)) {
    return NextResponse.json({ error: "Invalid run id" }, { status: 400 });
  }

  const rawQueryProjectIds = req.nextUrl.searchParams.getAll("projectId");
  const normalizedQueryProjectIds = new Set<string>();
  for (const raw of rawQueryProjectIds) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      normalizedQueryProjectIds.add(trimmed);
    }
  }
  if (normalizedQueryProjectIds.size > 1) {
    return NextResponse.json({ error: "Conflicting projectId parameters" }, { status: 400 });
  }
  const queryProjectId = [...normalizedQueryProjectIds][0] ?? null;

  const queryWait = parseWaitSeconds(req.nextUrl.searchParams.get("waitSeconds") ?? undefined);
  if (!queryWait.ok) {
    return NextResponse.json({ error: queryWait.error }, { status: 400 });
  }
  let waitSeconds = queryWait.seconds;

  let bodyProjectId: string | null = null;
  if (req.method === "POST") {
    let rawBody = "";
    try {
      rawBody = await req.text();
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    if (new TextEncoder().encode(rawBody).length > MAX_RUN_POLL_BODY_BYTES) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    if (rawBody.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      if (parsed !== null) {
        if (typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
        }
        const record = parsed as Record<string, unknown>;
        const raw = record.projectId;
        if (typeof raw === "string") {
          const trimmed = raw.trim();
          if (trimmed.length > 0) {
            bodyProjectId = trimmed;
          }
        } else if (raw !== undefined && raw !== null) {
          return NextResponse.json({ error: "Invalid projectId" }, { status: 400 });
        }
        if (record.waitSeconds !== undefined && record.waitSeconds !== null) {
          const bodyWait = parseWaitSeconds(record.waitSeconds);
          if (!bodyWait.ok) {
            return NextResponse.json({ error: bodyWait.error }, { status: 400 });
          }
          waitSeconds = bodyWait.seconds;
        }
      }
    }
  }

  if (queryProjectId && bodyProjectId && queryProjectId !== bodyProjectId) {
    return NextResponse.json({ error: "Conflicting projectId parameters" }, { status: 400 });
  }
  const requestedProjectId = queryProjectId ?? bodyProjectId;
  if (auth.boundProjectId && requestedProjectId && auth.boundProjectId !== requestedProjectId) {
    return NextResponse.json({ error: "Token is scoped to a different project" }, { status: 403 });
  }

  try {
    const store = agentRunStoreFor(agentConvexAuthFromResult(auth));
    const waitMs = Math.round(waitSeconds * 1000);
    const deadlineMs = waitMs > 0 ? Date.now() + waitMs : 0;
    const pollIntervalMs =
      waitMs > 0 ? Math.min(DEFAULT_LONG_POLL_INTERVAL_MS, Math.max(50, Math.floor(waitMs / 3))) : 0;

    while (true) {
      const run = await store.get(id);
      if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });
      if (auth.boundProjectId && auth.boundProjectId !== run.projectId) {
        return NextResponse.json({ error: "Token is scoped to a different project" }, { status: 403 });
      }
      if (requestedProjectId && requestedProjectId !== run.projectId) {
        return NextResponse.json({ error: "Run belongs to a different project" }, { status: 403 });
      }

      const staleCutoff = Date.now() - RUN_TIMEOUT_MS;
      if ((run.status === "running" || run.status === "queued") && run.updatedAt < staleCutoff) {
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
        const updated = await store.get(id).catch(() => null);
        if (updated) return NextResponse.json(updated);
        return NextResponse.json(
          updateFailed
            ? run
            : {
                ...run,
                status: "failed" as const,
                step: "failed",
                error: RUN_TIMEOUT_ERROR,
              },
        );
      }

      const isActive = run.status === "queued" || run.status === "running";
      const remainingMs = deadlineMs - Date.now();
      if (!isActive || remainingMs <= 0 || req.signal.aborted) {
        return NextResponse.json(run);
      }

      await sleepWithAbort(Math.min(pollIntervalMs, remainingMs), req.signal);
    }
  } catch (error) {
    const notFound = isConvexErrorCode(
      error,
      "FORBIDDEN",
      "NOT_FOUND",
      "PROJECT_FORBIDDEN",
      "PROJECT_NOT_FOUND",
      "RUN_NOT_FOUND",
    );
    if (notFound) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }
    const message =
      getConvexErrorCode(error) ?? (error instanceof Error ? error.message : "Failed to load run");
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export const GET = handle;
export const POST = handle;
