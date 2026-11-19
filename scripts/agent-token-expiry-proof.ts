/**
 * Proof gate — agent personal access token expiry (plan 019).
 *
 * Runs the real convex/agentTokens handlers against the offline FakeConvex runtime
 * to verify default and requested lifetimes, resolve behavior for live/expired/legacy/revoked
 * tokens, listMine visibility, token limit accounting, and auth error wiring.
 *
 * Run: npm run proof:agent-token-expiry
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";
import { hashAgentAccessToken } from "../lib/agent/agent-token";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret";

const DAY_MS = 24 * 60 * 60 * 1000;
const SECRET = "proof-secret";

async function main() {
  const tokens = await import("../convex/agentTokens");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  db.as(alice.userId);

  // 1. Default lifetime (90 days).
  const beforeDefault = Date.now();
  const createdDefault = await db.run(tokens.create, { name: "t" });
  const afterDefault = Date.now();
  const expectedDefaultLow = beforeDefault + 90 * DAY_MS - 1000;
  const expectedDefaultHigh = afterDefault + 90 * DAY_MS + 1000;
  assert.ok(
    createdDefault.expiresAt >= expectedDefaultLow && createdDefault.expiresAt <= expectedDefaultHigh,
    `default expiresAt out of 90d window: ${createdDefault.expiresAt}`,
  );
  const storedDefault = db.rows("agentTokens").find((r) => r._id === createdDefault.id);
  assert.ok(storedDefault, "stored row for default token exists");
  assert.equal(storedDefault.expiresAt, createdDefault.expiresAt);

  // 2. Requested lifetime: 7d, 0 -> 1d, 9999 -> 365d, NaN -> 90d finite.
  const checkLifetime = async (expiresInDays: number, expectedDays: number) => {
    const start = Date.now();
    const res = await db.run(tokens.create, { name: `days-${String(expiresInDays)}`, expiresInDays });
    const end = Date.now();
    assert.ok(Number.isFinite(res.expiresAt), `expiresAt must be finite for ${String(expiresInDays)}`);
    assert.ok(
      res.expiresAt >= start + expectedDays * DAY_MS - 1000 &&
        res.expiresAt <= end + expectedDays * DAY_MS + 1000,
      `expected ~${expectedDays}d for input ${String(expiresInDays)}, got delta ${(res.expiresAt - start) / DAY_MS}d`,
    );
    const row = db.rows("agentTokens").find((r) => r._id === res.id);
    assert.ok(row && Number.isFinite(row.expiresAt), "stored row has finite expiresAt");
    assert.equal(row.expiresAt, res.expiresAt);
  };
  await checkLifetime(7, 7);
  await checkLifetime(0, 1);
  await checkLifetime(9999, 365);
  await checkLifetime(Number.NaN, 90);

  // 3. A live token resolves and records lastUsedAt.
  const liveHash = await hashAgentAccessToken(createdDefault.token);
  const liveResolved = await db.run(tokens.resolve, { tokenHash: liveHash, serviceSecret: SECRET });
  assert.deepEqual(liveResolved, { userId: alice.userId, projectId: undefined });
  const liveRowAfter = db.rows("agentTokens").find((r) => r._id === createdDefault.id);
  assert.equal(typeof liveRowAfter?.lastUsedAt, "number", "live token resolve sets lastUsedAt");

  // 4. An expired token is refused and does not update lastUsedAt.
  const expiredPlain = "sos_live_expired_proof_token_000000000000000000000001";
  const expiredHash = await hashAgentAccessToken(expiredPlain);
  const expiredId = db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "expired-token",
    prefix: expiredPlain.slice(0, 16),
    tokenHash: expiredHash,
    createdAt: Date.now() - 10 * DAY_MS,
    expiresAt: Date.now() - 1000,
  });
  const expiredResolved = await db.run(tokens.resolve, { tokenHash: expiredHash, serviceSecret: SECRET });
  assert.deepEqual(expiredResolved, { expired: true });
  const expiredRowAfter = db.rows("agentTokens").find((r) => r._id === expiredId);
  assert.equal(expiredRowAfter?.lastUsedAt, undefined, "expired token must not update lastUsedAt");

  // 5. A legacy token without expiresAt still resolves.
  const legacyPlain = "sos_live_legacy_proof_token_0000000000000000000000002";
  const legacyHash = await hashAgentAccessToken(legacyPlain);
  db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "legacy-token",
    prefix: legacyPlain.slice(0, 16),
    tokenHash: legacyHash,
    createdAt: Date.now() - 200 * DAY_MS,
  });
  const legacyResolved = await db.run(tokens.resolve, { tokenHash: legacyHash, serviceSecret: SECRET });
  assert.deepEqual(legacyResolved, { userId: alice.userId, projectId: undefined });

  // 6. A revoked token is refused with null, whether expired or live.
  const revokedLivePlain = "sos_live_revoked_live_token_0000000000000000000000003";
  const revokedLiveHash = await hashAgentAccessToken(revokedLivePlain);
  db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "revoked-live",
    prefix: revokedLivePlain.slice(0, 16),
    tokenHash: revokedLiveHash,
    createdAt: Date.now() - DAY_MS,
    revokedAt: Date.now() - 5000,
    expiresAt: Date.now() + 30 * DAY_MS,
  });
  assert.equal(await db.run(tokens.resolve, { tokenHash: revokedLiveHash, serviceSecret: SECRET }), null);

  const revokedExpiredPlain = "sos_live_revoked_exp_token_00000000000000000000000004";
  const revokedExpiredHash = await hashAgentAccessToken(revokedExpiredPlain);
  db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "revoked-expired",
    prefix: revokedExpiredPlain.slice(0, 16),
    tokenHash: revokedExpiredHash,
    createdAt: Date.now() - 10 * DAY_MS,
    revokedAt: Date.now() - 5000,
    expiresAt: Date.now() - 1000,
  });
  assert.equal(await db.run(tokens.resolve, { tokenHash: revokedExpiredHash, serviceSecret: SECRET }), null);

  // 7. listMine includes expiresAt for the created token and keeps the expired token visible.
  const listed = await db.run(tokens.listMine, {});
  const listedDefault = listed.find((item: any) => item._id === createdDefault.id);
  assert.ok(listedDefault, "created token is listed");
  assert.equal(listedDefault.expiresAt, createdDefault.expiresAt);
  const listedExpired = listed.find((item: any) => item._id === expiredId);
  assert.ok(listedExpired, "expired token stays visible in listMine");
  assert.equal(typeof listedExpired.expiresAt, "number");

  // 8. Expired tokens do not count against the 20-token limit; active future tokens do.
  const bob = seedOwner(db, "bob");
  db.as(bob.userId);
  for (let i = 0; i < 20; i++) {
    db.insertRaw("agentTokens", {
      userId: bob.userId,
      name: `bob-expired-${i}`,
      prefix: `sos_live_bexp_${i}`,
      tokenHash: await hashAgentAccessToken(`sos_live_bob_expired_${i}`),
      createdAt: Date.now() - (i + 2) * DAY_MS,
      expiresAt: Date.now() - 1000,
    });
  }
  const bobCreated = await db.run(tokens.create, { name: "bob-fresh" });
  assert.ok(bobCreated.id, "user with 20 expired tokens can create a fresh token");

  const carol = seedOwner(db, "carol");
  db.as(carol.userId);
  for (let i = 0; i < 20; i++) {
    db.insertRaw("agentTokens", {
      userId: carol.userId,
      name: `carol-active-${i}`,
      prefix: `sos_live_cact_${i}`,
      tokenHash: await hashAgentAccessToken(`sos_live_carol_active_${i}`),
      createdAt: Date.now() - (i + 1) * 1000,
      expiresAt: Date.now() + 30 * DAY_MS,
    });
  }
  await assert.rejects(
    () => db.run(tokens.create, { name: "carol-21st" }),
    /TOKEN_LIMIT_REACHED/,
    "user with 20 active future tokens hits TOKEN_LIMIT_REACHED",
  );

  // 9. Wiring check in agent-api-auth.ts.
  const authSrc = readFileSync(join(process.cwd(), "lib/agent/agent-api-auth.ts"), "utf8");
  assert.match(authSrc, /Token expired/);

  console.log("[proof:agent-token-expiry] ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
