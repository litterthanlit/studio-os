import type { AgentAuthResult } from "@/lib/agent/agent-api-auth";
import { BUSY_MESSAGE, consumeServerRouteLimit } from "@/lib/convex/server";

type OkAuth = Extract<AgentAuthResult, { ok: true }>;

/** Rate-limit subject for an authenticated agent caller. Null means "fall back to IP". */
export function agentRateLimitSubject(auth: OkAuth): string | null {
  if (auth.userId) return `user:${auth.userId}`;
  if (auth.serviceSecret) return "service:internal";
  return null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function positiveIntFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** `busy` means the call could not be counted. No limit was reached, and it is worth trying again soon. */
type DailyRefusal = "user" | "global" | "busy";
type DailyResult = { allowed: true } | { allowed: false; retryAfterSeconds: number; scope: DailyRefusal };

export function dailyLimitMessage(scope: DailyRefusal, what: "generation" | "visual critique" | "Claude panel"): string {
  if (scope === "busy") return BUSY_MESSAGE;
  return scope === "user" ? `Daily ${what} limit reached for this account` : `Studio OS is at its daily ${what} capacity`;
}

async function consumeDaily(
  namespace: string,
  caps: { perUser: number; global: number },
  subjectKey: string,
  limiter: typeof consumeServerRouteLimit,
): Promise<DailyResult> {
  const counters = [
    { scope: "user" as const, namespace, subjectKey, limit: caps.perUser },
    { scope: "global" as const, namespace: `${namespace}-global`, subjectKey: "global", limit: caps.global },
  ];
  for (const { scope, ...counter } of counters) {
    const result = await limiter({
      ...counter,
      route: counter.namespace,
      windowMs: DAY_MS,
      provider: "internal",
      costCategory: "free",
      costUnits: 0,
    });
    if (!result.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(result.retryAfterMs / 1000),
        scope: result.unavailable ? "busy" : scope,
      };
    }
  }
  return { allowed: true };
}

export function agentDailyCaps() {
  return {
    perUser: positiveIntFromEnv("STUDIO_OS_AGENT_DAILY_GENERATIONS", 100),
    global: positiveIntFromEnv("STUDIO_OS_GLOBAL_DAILY_GENERATIONS", 2000),
  };
}

/**
 * Daily caps for routes that spend model budget. Call after the hourly guard passed.
 * Returns the seconds to wait when a cap is reached.
 */
export async function consumeAgentDailyCaps(
  subjectKey: string,
  limiter: typeof consumeServerRouteLimit = consumeServerRouteLimit,
): Promise<DailyResult> {
  return consumeDaily("agent-generation-day", agentDailyCaps(), subjectKey, limiter);
}

export function agentDailyCritiqueCaps() {
  return {
    perUser: positiveIntFromEnv("STUDIO_OS_AGENT_DAILY_CRITIQUES", 100),
    global: positiveIntFromEnv("STUDIO_OS_GLOBAL_DAILY_CRITIQUES", 2000),
  };
}

/**
 * Separate daily caps for cross-family visual critique calls so design review loops
 * do not eat into generation quota. Called only when the LLM judge actually runs.
 */
export async function consumeAgentDailyCritiqueCaps(
  subjectKey: string,
  limiter: typeof consumeServerRouteLimit = consumeServerRouteLimit,
): Promise<DailyResult> {
  return consumeDaily("agent-critique-day", agentDailyCritiqueCaps(), subjectKey, limiter);
}

export function claudePanelDailyCaps() {
  return {
    perUser: positiveIntFromEnv("STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS", 60),
    global: positiveIntFromEnv("STUDIO_OS_GLOBAL_CLAUDE_PANEL_DAILY_TURNS", 600),
  };
}

/**
 * Daily caps for Claude Panel turns (up to 25 Opus steps per turn).
 * Call after the hourly guard and input validation pass.
 */
export async function consumeClaudePanelDailyCaps(
  subjectKey: string,
  limiter: typeof consumeServerRouteLimit = consumeServerRouteLimit,
): Promise<DailyResult> {
  return consumeDaily("claude-panel-day", claudePanelDailyCaps(), subjectKey, limiter);
}
