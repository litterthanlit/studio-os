/**
 * Proof: agent routes rate-limit per user (not per IP), authenticate before
 * counting, and the generation routes carry per-user and global daily caps.
 * The counter itself takes parallel calls without failing them or passing its limit.
 *
 * Run: npm run proof:agent-rate-limit
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName, type FunctionReference } from "convex/server";
import { NextRequest } from "next/server";
import { guardRequest } from "../lib/security/api-guard";
import {
  agentDailyCaps,
  agentRateLimitSubject,
  claudePanelDailyCaps,
  consumeAgentDailyCaps,
  consumeAgentDailyCritiqueCaps,
  consumeClaudePanelDailyCaps,
  dailyLimitMessage,
} from "../lib/agent/agent-rate-limit";
import { consumeServerRouteLimit } from "../lib/convex/server";
import { FakeConvex, installConvexAuthStub } from "./lib/fake-convex";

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

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
type IndexRange = Parameters<ReturnType<ReturnType<FakeConvex["ctx"]>["db"]["query"]>["withIndex"]>[1];

/**
 * Runs a mutation as Convex does: parallel calls all read first, a commit fails when a row it read
 * has changed, and after five tries the caller gets the error Convex sends.
 */
function transactional(db: FakeConvex) {
  let commits: Promise<unknown> = Promise.resolve();
  return async (fn: Handler, args: unknown) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const ctx = db.ctx();
      const { query, insert, patch } = ctx.db;
      const reads: Array<{ again: () => Promise<unknown>; seen: string }> = [];
      const writes: Array<() => Promise<unknown>> = [];
      ctx.db.query = (table: string) => ({
        withIndex: (name: string, range: IndexRange) => {
          const read = (method: "unique" | "collect") => async () => {
            const again = () => query(table).withIndex(name, range)[method]();
            const value = await again();
            reads.push({ again, seen: JSON.stringify(value) });
            return value;
          };
          return { unique: read("unique"), collect: read("collect") };
        },
      });
      ctx.db.insert = async (...call: unknown[]) => void writes.push(() => insert(...call));
      ctx.db.patch = async (...call: unknown[]) => void writes.push(() => patch(...call));
      const result = await fn._handler(ctx, args);
      await new Promise((resolve) => setImmediate(resolve));
      const commit = commits.then(async () => {
        for (const { again, seen } of reads) if (JSON.stringify(await again()) !== seen) return false;
        for (const write of writes) await write();
        return true;
      });
      commits = commit;
      if (await commit) return result;
    }
    throw new Error(JSON.stringify({
      code: "OptimisticConcurrencyControlFailure",
      message: "Documents read from or written to the table changed while this mutation was being run and on every subsequent retry.",
    }));
  };
}

async function testCounterUnderParallelLoad() {
  installConvexAuthStub();
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof.convex.cloud";
  process.env.CONVEX_INTERNAL_API_SECRET = "proof-agent-rate-limit-secret";
  const security = await import("../convex/providerSecurity");
  const maintenance = await import("../convex/maintenance");
  const db = new FakeConvex();
  const mutate = transactional(db);
  let failure: Error | null = null;
  ConvexHttpClient.prototype.mutation = async function (ref: FunctionReference<"mutation">, args: unknown) {
    if (failure) throw failure;
    assert.equal(getFunctionName(ref), "providerSecurity:consumeServerRoute");
    return mutate(security.consumeServerRoute as unknown as Handler, args);
  } as never;
  const count = (subjectKey: string, limit: number, route = "mcp") => consumeServerRouteLimit({
    namespace: route, route, subjectKey, limit, windowMs: 60 * 60 * 1000, provider: "internal", costCategory: "standard", costUnits: 2,
  });
  const burst = (width: number, subjectKey: string, limit: number) =>
    Promise.all(Array.from({ length: width }, () => count(subjectKey, limit)));
  const counted = (subjectKey: string) =>
    db.rows("rateLimitBuckets").filter((row) => row.subjectKey === subjectKey).reduce((sum, row) => sum + row.count, 0);
  const clock = Date.now;
  // Every call below belongs to the same hour, however long the proof takes.
  const hour = Math.floor(clock() / 3_600_000) * 3_600_000;
  Date.now = () => hour + 60_000;
  try {
    for (const width of [8, 16, 32]) {
      const results = await burst(width, `user:${width}`, 1200);
      assert.equal(results.filter((r) => r.allowed).length, width, `${width} parallel calls all pass`);
      assert.equal(counted(`user:${width}`), width, "and each is counted once");
    }
    const strict = await burst(16, "user:strict", 20);
    assert.equal(strict.filter((r) => r.allowed).length, 16, "a costly route takes parallel calls too");
    console.log("[proof] 10. 8, 16 and 32 parallel calls all pass and are counted once");

    for (const limit of [10, 30, 125]) {
      const results = [];
      while (results.length < limit + 40) results.push(...await burst(24, `user:over-${limit}`, limit));
      assert.equal(results.filter((r) => r.allowed).length, limit, `a limit of ${limit} allows exactly ${limit} calls`);
      const refused = results.filter((r) => !r.allowed);
      assert.ok(refused.every((r) => !r.unavailable && r.retryAfterMs === 59 * 60_000), "the rest wait for the next window");
    }
    let allowed = 0;
    for (let i = 0; i < 1250; i++) if ((await count("user:over-1203", 1203)).allowed) allowed++;
    assert.equal(allowed, 1203, "the shares of a split limit add up to the limit");
    db.insertRaw("rateLimitBuckets", {
      bucketKey: `mcp:user:old:${hour}`, namespace: "mcp", subjectKey: "user:old",
      windowStart: hour, windowEnd: hour + 3_600_000, count: 18, updatedAt: hour,
    });
    assert.equal((await burst(10, "user:old", 20)).filter((r) => r.allowed).length, 2, "calls counted before the deploy still count");
    console.log("[proof] 11. a limit is never passed under parallel load, and old counts carry over");

    db.insertRaw("providerUsage", {
      provider: "internal", route: "mcp", subjectKey: "user:32", dayKey: new Date(hour).toISOString().slice(0, 10),
      costCategory: "standard", requestCount: 5, costUnits: 5, createdAt: hour, updatedAt: hour,
    });
    await count("user:32", 1200, "agent-canvas-write");
    Date.now = () => hour + 3_600_001;
    const live = await count("user:next-hour", 1200);
    assert.equal(live.allowed, true);
    await db.run(maintenance.purgeExpiredRateLimitBuckets, {});
    assert.deepEqual(db.rows("rateLimitBuckets").map((row) => row.subjectKey), ["user:next-hour"], "only the running window is left");
    const usage = db.rows("providerUsage").filter((row) => row.subjectKey === "user:32");
    assert.deepEqual(
      usage.map((row) => [row.route, row.requestCount, row.costUnits]).sort(),
      [["agent-canvas-write", 1, 2], ["mcp", 37, 69]],
      "the day's total grows by what the window counted, in one row for each route",
    );
    assert.equal(db.rows("providerUsage").some((row) => row.subjectKey === "user:old" && row.requestCount !== 2), false, "calls recorded before the deploy are not added twice");
    console.log("[proof] 12. usage moves to the daily totals once, for old and new rows");

    const log = console.error;
    console.error = () => {};
    try {
      for (const error of [new Error('{"code":"OptimisticConcurrencyControlFailure"}'), new TypeError("fetch failed")]) {
        failure = error;
        const refused = await count("user:down", 1200);
        assert.deepEqual([refused.allowed, refused.unavailable], [false, true]);
        assert.ok(refused.retryAfterMs > 0, "says when to try again");
        const daily = await consumeAgentDailyCaps("user:down");
        assert.ok(!daily.allowed && daily.scope === "busy" && daily.retryAfterSeconds < 60, "and does not claim a daily limit was reached");
        assert.match(dailyLimitMessage(daily.scope, "generation"), /busy/i);
        const guarded = await guardRequest(request(), { rateLimit: { ...HOUR, subjectKey: "user:down" } });
        assert.ok(!guarded.ok && guarded.response.status === 503 && Number(guarded.response.headers.get("Retry-After")) > 0);
      }
    } finally {
      console.error = log;
    }
    console.log("[proof] 13. a call that cannot be counted is refused with a time to retry, and never throws");
  } finally {
    Date.now = clock;
  }
}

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
    "projects/create",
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
    "workspace",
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

  await testCounterUnderParallelLoad();

  console.log("agent-rate-limit proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
