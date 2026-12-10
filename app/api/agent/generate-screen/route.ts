import { after, NextRequest, NextResponse } from "next/server";
import { agentRunStoreFor, startAgentRun } from "@/lib/agent/agent-runs";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { executeAgentGenerateScreen } from "@/lib/agent/agent-generation";
import { ENGINE_STEPS } from "@/lib/engine/types";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import type { TasteProfile } from "@/types/taste-profile";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { agentRateLimitSubject, consumeAgentDailyCaps } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

/**
 * POST /api/agent/generate-screen
 * Generates a screen from project context and writes it to the canvas.
 * Taste and tokens: request body, else the project's stored design state, else defaults.
 * `async: true` (the MCP default) queues a run and answers { runId, status } at once;
 * the run executes after the response and is polled via /api/agent/runs/:id.
 */
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId: string;
    prompt: string;
    breakpoint?: "desktop" | "mobile";
    name?: string;
    fidelityMode?: FidelityMode;
    tasteProfile?: TasteProfile | null;
    designTokens?: DesignSystemTokens | null;
    async?: boolean;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-generate-screen",
      limit: 20,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, prompt } = guarded.body;
  if (!projectId || !prompt?.trim()) {
    return NextResponse.json({ error: "projectId and prompt are required" }, { status: 400 });
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const dailySubject = agentRateLimitSubject(preAuth);
  if (dailySubject) {
    const daily = await consumeAgentDailyCaps(dailySubject);
    if (!daily.allowed) {
      return NextResponse.json(
        {
          error:
            daily.scope === "user"
              ? "Daily generation limit reached for this account"
              : "Studio OS is at its daily generation capacity",
        },
        { status: 429, headers: { "Retry-After": String(daily.retryAfterSeconds) } },
      );
    }
  }

  const convexAuth = agentConvexAuthFromResult(auth);
  const runAsync = guarded.body.async === true;

  if (runAsync) {
    try {
      const store = agentRunStoreFor(convexAuth);
      const started = await startAgentRun({
        store,
        projectId: auth.projectId!,
        kind: "screen",
        stepKeys: [...ENGINE_STEPS],
        // Compact run input (taste/tokens are resolved at execution; only record whether they were passed).
        input: JSON.parse(JSON.stringify({
          prompt: prompt.trim().slice(0, 2000),
          breakpoint: guarded.body.breakpoint,
          fidelityMode: guarded.body.fidelityMode,
          tasteProfilePassed: Boolean(guarded.body.tasteProfile),
          designTokensPassed: Boolean(guarded.body.designTokens),
        })),
        schedule: (task) => after(task),
        execute: (_progress, { runId }) =>
          executeAgentGenerateScreen({
            auth: convexAuth,
            projectId: auth.projectId!,
            prompt,
            breakpoint: guarded.body.breakpoint,
            name: guarded.body.name,
            fidelityMode: guarded.body.fidelityMode,
            tasteProfile: guarded.body.tasteProfile,
            designTokens: guarded.body.designTokens,
            existingRun: { runId, store },
          }),
      });
      return NextResponse.json({ ...started, pollWith: "get_run" }, { status: 202 });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to start run";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }

  try {
    const outcome = await executeAgentGenerateScreen({
      auth: convexAuth,
      projectId: auth.projectId!,
      prompt,
      breakpoint: guarded.body.breakpoint,
      name: guarded.body.name,
      fidelityMode: guarded.body.fidelityMode,
      tasteProfile: guarded.body.tasteProfile,
      designTokens: guarded.body.designTokens,
    });
    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to generate screen";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
