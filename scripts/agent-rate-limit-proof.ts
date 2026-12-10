/**
 * Proof: agent routes rate-limit per user (not per IP), authenticate before
 * counting, and the generation routes carry per-user and global daily caps.
 *
 * Run: npm run proof:agent-rate-limit
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { guardRequest } from "../lib/security/api-guard";
import {
  AGENT_CANVAS_RATE_LIMITS,
  agentCanvasRateLimitForAction,
  agentDailyCaps,
  agentRateLimitSubject,
  claudePanelDailyCaps,
  consumeAgentDailyCaps,
  consumeAgentDailyCritiqueCaps,
  consumeClaudePanelDailyCaps,
} from "../lib/agent/agent-rate-limit";
import type { consumeServerRouteLimit } from "../lib/convex/server";

type Limiter = typeof consumeServerRouteLimit;
type LimiterInput = Parameters<Limiter>[0];

function fakeLimiter(decide: (call: number) => { allowed: boolean; retryAfterMs?: number } = () => ({ allowed: true })) {
  const calls: LimiterInput[] = [];
  const limiter: Limiter = async (input) => {
    calls.push(input);
    const decision = decide(calls.length);
    return {
      configured: true,
      allowed: decision.allowed,
      retryAfterMs: decision.retryAfterMs ?? 0,
      remaining: decision.allowed ? 1 : 0,
    };
  };
  return { calls, limiter };
}

function request(): NextRequest {
  return new NextRequest("http://localhost/api/agent/projects", {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.9" },
  });
}

const HOUR = { namespace: "agent-projects", limit: 60, windowMs: 60 * 60 * 1000 };
const DAY_MS = 24 * 60 * 60 * 1000;

async function main() {
  // 1. Subject
  assert.equal(agentRateLimitSubject({ ok: true, userId: "u1", devBypass: false }), "user:u1");
  assert.equal(
    agentRateLimitSubject({ ok: true, userId: null, devBypass: false, serviceSecret: "s" }),
    "service:internal",
  );
  assert.equal(agentRateLimitSubject({ ok: true, userId: null, devBypass: true }), null);
  console.log("[proof] 1. subject: user:<id>, service:internal, null for dev bypass");

  // 2. Guard uses the supplied subject
  {
    const fake = fakeLimiter();
    const result = await guardRequest(request(), {
      requireAuth: false,
      rateLimit: { ...HOUR, subjectKey: "user:abc" },
      limiter: fake.limiter,
    });
    assert.equal(result.ok, true);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].subjectKey, "user:abc");
  }
  console.log("[proof] 2. guard counts the supplied subject");

  // 3. Guard falls back to IP
  {
    const fake = fakeLimiter();
    await guardRequest(request(), {
      requireAuth: false,
      rateLimit: { ...HOUR, subjectKey: null },
      limiter: fake.limiter,
    });
    assert.equal(fake.calls[0].subjectKey, "ip:203.0.113.9");
  }
  console.log("[proof] 3. guard falls back to the client IP");

  // 4. Guard returns 429
  {
    const fake = fakeLimiter(() => ({ allowed: false, retryAfterMs: 5000 }));
    const result = await guardRequest(request(), {
      requireAuth: false,
      rateLimit: { ...HOUR, subjectKey: "user:abc" },
      limiter: fake.limiter,
    });
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("unreachable");
    assert.equal(result.response.status, 429);
    assert.equal(result.response.headers.get("Retry-After"), "5");
  }
  console.log("[proof] 4. guard answers 429 with Retry-After");

  // 5. Daily caps: allowed
  {
    const fake = fakeLimiter();
    const result = await consumeAgentDailyCaps("user:abc", fake.limiter);
    assert.deepEqual(result, { allowed: true });
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls[0].namespace, "agent-generation-day");
    assert.equal(fake.calls[0].subjectKey, "user:abc");
    assert.equal(fake.calls[1].namespace, "agent-generation-day-global");
    assert.equal(fake.calls[1].subjectKey, "global");
    for (const call of fake.calls) {
      assert.equal(call.windowMs, DAY_MS);
      assert.equal(call.costUnits, 0);
    }
  }
  console.log("[proof] 5. daily caps count the user, then the global bucket, over 24 hours");

  // 6. Daily caps: user cap reached
  {
    const fake = fakeLimiter(() => ({ allowed: false, retryAfterMs: 1500 }));
    const result = await consumeAgentDailyCaps("user:abc", fake.limiter);
    assert.deepEqual(result, { allowed: false, retryAfterSeconds: 2, scope: "user" });
    assert.equal(fake.calls.length, 1);
  }
  console.log("[proof] 6. user cap reached stops before the global bucket");

  // 7. Daily caps: global cap reached
  {
    const fake = fakeLimiter((call) => (call === 2 ? { allowed: false, retryAfterMs: 60_000 } : { allowed: true }));
    const result = await consumeAgentDailyCaps("user:abc", fake.limiter);
    assert.equal(result.allowed, false);
    if (result.allowed) throw new Error("unreachable");
    assert.equal(result.scope, "global");
    assert.equal(result.retryAfterSeconds, 60);
  }
  console.log("[proof] 7. global cap reached reports scope global");

  // 8. Env override
  {
    const previous = process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS;
    try {
      process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS = "7";
      assert.equal(agentDailyCaps().perUser, 7);
      process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS = "abc";
      assert.equal(agentDailyCaps().perUser, 100);
      process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS = "-1";
      assert.equal(agentDailyCaps().perUser, 100);
    } finally {
      if (previous === undefined) delete process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS;
      else process.env.STUDIO_OS_AGENT_DAILY_GENERATIONS = previous;
    }
  }
  console.log("[proof] 8. STUDIO_OS_AGENT_DAILY_GENERATIONS overrides only with a positive integer");

  // 8b. Claude panel daily caps (user, global, env override)
  {
    const fake = fakeLimiter();
    const result = await consumeClaudePanelDailyCaps("user:abc", fake.limiter);
    assert.deepEqual(result, { allowed: true });
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls[0].namespace, "claude-panel-day");
    assert.equal(fake.calls[0].subjectKey, "user:abc");
    assert.equal(fake.calls[0].limit, 60);
    assert.equal(fake.calls[1].namespace, "claude-panel-day-global");
    assert.equal(fake.calls[1].subjectKey, "global");
    assert.equal(fake.calls[1].limit, 600);
    for (const call of fake.calls) {
      assert.equal(call.windowMs, DAY_MS);
      assert.equal(call.costUnits, 0);
    }

    const userBlocked = fakeLimiter(() => ({ allowed: false, retryAfterMs: 2500 }));
    assert.deepEqual(await consumeClaudePanelDailyCaps("user:abc", userBlocked.limiter), {
      allowed: false,
      retryAfterSeconds: 3,
      scope: "user",
    });
    assert.equal(userBlocked.calls.length, 1);

    const globalBlocked = fakeLimiter((call) =>
      call === 2 ? { allowed: false, retryAfterMs: 30_000 } : { allowed: true },
    );
    assert.deepEqual(await consumeClaudePanelDailyCaps("user:abc", globalBlocked.limiter), {
      allowed: false,
      retryAfterSeconds: 30,
      scope: "global",
    });

    const prevUser = process.env.STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS;
    const prevGlobal = process.env.STUDIO_OS_GLOBAL_CLAUDE_PANEL_DAILY_TURNS;
    try {
      process.env.STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS = "12";
      process.env.STUDIO_OS_GLOBAL_CLAUDE_PANEL_DAILY_TURNS = "120";
      assert.deepEqual(claudePanelDailyCaps(), { perUser: 12, global: 120 });
      process.env.STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS = "0";
      process.env.STUDIO_OS_GLOBAL_CLAUDE_PANEL_DAILY_TURNS = "nope";
      assert.deepEqual(claudePanelDailyCaps(), { perUser: 60, global: 600 });
    } finally {
      if (prevUser === undefined) delete process.env.STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS;
      else process.env.STUDIO_OS_CLAUDE_PANEL_DAILY_TURNS = prevUser;
      if (prevGlobal === undefined) delete process.env.STUDIO_OS_GLOBAL_CLAUDE_PANEL_DAILY_TURNS;
      else process.env.STUDIO_OS_GLOBAL_CLAUDE_PANEL_DAILY_TURNS = prevGlobal;
    }

    const critiqueFake = fakeLimiter();
    assert.deepEqual(await consumeAgentDailyCritiqueCaps("user:abc", critiqueFake.limiter), {
      allowed: true,
    });
    assert.equal(critiqueFake.calls[0].namespace, "agent-critique-day");
    assert.equal(critiqueFake.calls[1].namespace, "agent-critique-day-global");
  }
  console.log("[proof] 8b. claude-panel and critique daily caps enforce user + global limits and env overrides");

  // 9. Wiring: every agent route authenticates before the guard and counts by subject
  const routes = [
    "projects",
    "generate-screen",
    "request-design",
    "review-implementation",
    "design-contract",
    "canvas",
    "generate-screen-set",
    "visual-review",
    "screen-design",
    "runs/[id]",
    "references",
    "critique-design",
  ];
  for (const route of routes) {
    const src = readFileSync(`app/api/agent/${route}/route.ts`, "utf8");
    const authAt = src.search(/authorizeAgentRequest\(req\)/);
    // The call site, not the import line.
    const guardAt = src.search(/readGuardedJson[<(]|guardRequest\(/);
    assert.ok(authAt >= 0, `${route}: authorizeAgentRequest(req) missing`);
    assert.ok(guardAt >= 0, `${route}: guard call missing`);
    assert.ok(authAt < guardAt, `${route}: authenticates after the rate-limit guard`);
    assert.match(
      src,
      /subjectKey:\s*agentRateLimitSubject\(/,
      `${route}: guard rateLimit not keyed by agentRateLimitSubject`,
    );
  }
  console.log(`[proof] 9. all ${routes.length} agent routes authenticate before the guard and count by subject`);

  // 10. [P2 Ineff #10] /api/agent/canvas splits read vs write buckets cleanly below /api/mcp (1200/hr)
  {
    assert.equal(AGENT_CANVAS_RATE_LIMITS.read.namespace, "agent-canvas-read");
    assert.equal(AGENT_CANVAS_RATE_LIMITS.write.namespace, "agent-canvas-write");
    assert.ok(
      AGENT_CANVAS_RATE_LIMITS.read.limit > AGENT_CANVAS_RATE_LIMITS.write.limit,
      "canvas read limit must exceed canvas write limit",
    );
    assert.ok(
      AGENT_CANVAS_RATE_LIMITS.write.limit >= 300,
      "canvas write limit must allow normal surgical co-editing sessions",
    );
    assert.ok(
      AGENT_CANVAS_RATE_LIMITS.read.limit < 1200 && AGENT_CANVAS_RATE_LIMITS.write.limit < 1200,
      "both canvas buckets must stay strictly below /api/mcp 1200/hr so in-process batch coverage never skips them",
    );
    for (const readAction of ["get", "get_node", "get_code", "get_directions", "changes"]) {
      assert.equal(
        agentCanvasRateLimitForAction(readAction).namespace,
        "agent-canvas-read",
        `${readAction} routes to agent-canvas-read`,
      );
    }
    for (const writeOrUnknown of ["write", "present_visual_options", "unknown", "", null, undefined]) {
      assert.equal(
        agentCanvasRateLimitForAction(writeOrUnknown).namespace,
        "agent-canvas-write",
        `${String(writeOrUnknown)} routes to stricter agent-canvas-write`,
      );
    }
    const canvasSrc = readFileSync("app/api/agent/canvas/route.ts", "utf8");
    assert.match(canvasSrc, /agentCanvasRateLimitForAction\(/);
    assert.match(canvasSrc, /AGENT_CANVAS_RATE_LIMITS\.write/);
  }
  console.log("[proof] 10. /api/agent/canvas separates agent-canvas-read (900/hr) and agent-canvas-write (360/hr)");

  console.log("agent-rate-limit proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
