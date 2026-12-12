import type { AgentAuthResult } from "@/lib/agent/agent-api-auth";
import { consumeServerRouteLimit } from "@/lib/convex/server";

type OkAuth = Extract<AgentAuthResult, { ok: true }>;

/** Rate-limit subject for an authenticated agent caller. Null means "fall back to IP". */
export function agentRateLimitSubject(auth: OkAuth): string | null {
  if (auth.userId) return `user:${auth.userId}`;
  if (auth.serviceSecret) return "service:internal";
  return null;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Read-only `/api/agent/canvas` actions that do not mutate the canvas document. */
export const AGENT_CANVAS_READ_ACTIONS = new Set([
  "get",
  "get_node",
  "get_code",
  "get_directions",
  "changes",
]);

/**
 * Separate hourly rate-limit buckets for `/api/agent/canvas`:
 * - `read` (900/hr): lightweight reads (`get_canvas`, `get_node`, `get_code`, `get_directions`, `get_canvas_changes`)
 * - `write` (360/hr): mutations (`write_canvas`, `patch_node`, `insert_node`, `delete_node`, `move_node`, `present_visual_options`, etc.)
 * Both remain strictly below `/api/mcp`'s 1200/hr outer limit so `consumeInProcessRateLimitCoverage`
 * never skips them (preserving per-call enforcement even on batched JSON-RPC requests).
 */
export const AGENT_CANVAS_RATE_LIMITS = {
  read: {
    namespace: "agent-canvas-read",
    limit: 900,
    windowMs: HOUR_MS,
  },
  write: {
    namespace: "agent-canvas-write",
    limit: 360,
    windowMs: HOUR_MS,
  },
} as const;

export function agentCanvasRateLimitForAction(action: unknown) {
  return typeof action === "string" && AGENT_CANVAS_READ_ACTIONS.has(action)
    ? AGENT_CANVAS_RATE_LIMITS.read
    : AGENT_CANVAS_RATE_LIMITS.write;
}

function positiveIntFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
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
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number; scope: "user" | "global" }> {
  const caps = agentDailyCaps();
  const base = { windowMs: DAY_MS, provider: "internal" as const, costCategory: "free" as const, costUnits: 0 };
  const user = await limiter({
    ...base,
    namespace: "agent-generation-day",
    route: "agent-generation-day",
    subjectKey,
    limit: caps.perUser,
  });
  if (!user.allowed) {
    return { allowed: false, retryAfterSeconds: Math.ceil(user.retryAfterMs / 1000), scope: "user" };
  }
  const global = await limiter({
    ...base,
    namespace: "agent-generation-day-global",
    route: "agent-generation-day-global",
    subjectKey: "global",
    limit: caps.global,
  });
  if (!global.allowed) {
    return { allowed: false, retryAfterSeconds: Math.ceil(global.retryAfterMs / 1000), scope: "global" };
  }
  return { allowed: true };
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
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number; scope: "user" | "global" }> {
  const caps = agentDailyCritiqueCaps();
  const base = { windowMs: DAY_MS, provider: "internal" as const, costCategory: "free" as const, costUnits: 0 };
  const user = await limiter({
    ...base,
    namespace: "agent-critique-day",
    route: "agent-critique-day",
    subjectKey,
    limit: caps.perUser,
  });
  if (!user.allowed) {
    return { allowed: false, retryAfterSeconds: Math.ceil(user.retryAfterMs / 1000), scope: "user" };
  }
  const global = await limiter({
    ...base,
    namespace: "agent-critique-day-global",
    route: "agent-critique-day-global",
    subjectKey: "global",
    limit: caps.global,
  });
  if (!global.allowed) {
    return { allowed: false, retryAfterSeconds: Math.ceil(global.retryAfterMs / 1000), scope: "global" };
  }
  return { allowed: true };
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
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number; scope: "user" | "global" }> {
  const caps = claudePanelDailyCaps();
  const base = { windowMs: DAY_MS, provider: "internal" as const, costCategory: "free" as const, costUnits: 0 };
  const user = await limiter({
    ...base,
    namespace: "claude-panel-day",
    route: "claude-panel-day",
    subjectKey,
    limit: caps.perUser,
  });
  if (!user.allowed) {
    return { allowed: false, retryAfterSeconds: Math.ceil(user.retryAfterMs / 1000), scope: "user" };
  }
  const global = await limiter({
    ...base,
    namespace: "claude-panel-day-global",
    route: "claude-panel-day-global",
    subjectKey: "global",
    limit: caps.global,
  });
  if (!global.allowed) {
    return { allowed: false, retryAfterSeconds: Math.ceil(global.retryAfterMs / 1000), scope: "global" };
  }
  return { allowed: true };
}
