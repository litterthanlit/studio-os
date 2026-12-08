/**
 * Proof gate 1.1 — Design Memory tables and access paths.
 *
 * Runs the real convex/designMemory.ts, convex/designState.ts and
 * convex/generationRuns.ts handlers against an in-memory Convex (scripts/lib/fake-convex.ts).
 *
 * 1. Owner isolation: another user (or no user) cannot read or write a project's
 *    briefs, taste layers, token sets, preferences or reference analyses.
 * 2. Agent paths: …ForAgent needs the service secret; …ForUserAgent also needs
 *    the acting user to own the project. The server client picks the right variant.
 * 3. Migration from the 0.4 projectDesignState row is idempotent, and the 0.4
 *    designState API reads the same taste profile / tokens before and after it.
 * 4. Briefs are versioned (≤ 3 questions); preference proposals merge evidence;
 *    snapshots carry only accepted preferences; generation runs checkpoint steps.
 *
 * Run: npm run proof:design-memory
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { ConvexError, convexToJson } from "convex/values";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret";

const taste = {
  summary: "Editorial restraint",
  adjectives: ["editorial"],
  archetypeMatch: "editorial-brand",
  confidence: 0.8,
  userOverrides: { palette: ["#101010", "#f5f0e8"], knobs: { components: { cardGridLikelihood: 0.05 } } },
};
const tokens = { colors: { accent: "#8A6F4D", background: "#FAF9F6" }, typography: { fontFamily: "Bespoke Serif" } };

async function main() {
  const dm = await import("../convex/designMemory");
  const ds = await import("../convex/designState");
  const runs = await import("../convex/generationRuns");
  const { resolveDesignMemoryFunction } = await import("../lib/design-memory/client");

  const db = new FakeConvex();
  const ana = seedOwner(db, "ana");
  const bob = seedOwner(db, "bob");

  // ── 1. Owner isolation ─────────────────────────────────────────────────
  db.as(ana.userId);
  await db.run(dm.saveTasteLayer, { projectId: ana.projectId, kind: "explicit", data: { userOverrides: { density: "dense" } }, provenance: [{ source: "explicit", confidence: 1 }] });
  await db.run(dm.saveTokenSet, { projectId: ana.projectId, tokens });
  await db.run(dm.saveReferenceAnalysis, { projectId: ana.projectId, assetHash: "a".repeat(64), analyzerVersion: "v1", measured: { palette: ["#fff"] }, perceived: {}, confidence: 0.9 });
  const { preferenceId } = await db.run(dm.proposePreference, {
    projectId: ana.projectId, dimension: "ctaStyle", rule: "Prefer text-link CTAs", value: "text-link",
    scope: { level: "project" }, eventIds: ["e1"], confidence: 0.6, origin: "human-edit",
  });

  db.as(bob.userId);
  assert.match(await db.fails(dm.getSnapshot, { projectId: ana.projectId }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(dm.saveBrief, { projectId: ana.projectId, brief: { goal: "hijack" } }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(dm.saveTasteLayer, { projectId: ana.projectId, kind: "derived", data: {}, provenance: [] }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(dm.listPreferences, { projectId: ana.projectId }), /PROJECT_FORBIDDEN/);
  assert.match(await db.fails(dm.setPreferenceStatus, { projectId: bob.projectId, preferenceId, status: "accepted" }), /PREFERENCE_NOT_FOUND/, "cannot reach another project's preference through your own project");
  assert.match(await db.fails(ds.get, { projectId: ana.projectId }), /PROJECT_FORBIDDEN/);
  const bobCache = await db.run(dm.getReferenceAnalysis, { projectId: bob.projectId, assetHash: "a".repeat(64), analyzerVersion: "v1" });
  assert.equal(bobCache, null, "reference-analysis cache is per owner");
  db.as(null);
  assert.match(await db.fails(dm.getSnapshot, { projectId: ana.projectId }), /UNAUTHENTICATED/);
  console.log("[proof] 1. owner isolation: other users and signed-out callers are refused; analysis cache is per owner");

  // ── 2. Agent paths ─────────────────────────────────────────────────────
  process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";
  const viaAgent = await db.run(dm.getSnapshotForAgent, { projectId: ana.projectId, serviceSecret: "proof-secret" });
  assert.equal(viaAgent.tokenSets[0].tokens.typography.fontFamily, "Bespoke Serif");
  assert.match(await db.fails(dm.getSnapshotForAgent, { projectId: ana.projectId, serviceSecret: "wrong" }), /FORBIDDEN/);
  const viaUserAgent = await db.run(dm.getSnapshotForUserAgent, { projectId: ana.projectId, actingUserId: ana.userId, serviceSecret: "proof-secret" });
  assert.equal(viaUserAgent.projectId, ana.projectId);
  assert.match(await db.fails(dm.getSnapshotForUserAgent, { projectId: ana.projectId, actingUserId: bob.userId, serviceSecret: "proof-secret" }), /PROJECT_FORBIDDEN/);
  await db.run(dm.saveBriefForUserAgent, { projectId: ana.projectId, actingUserId: ana.userId, serviceSecret: "proof-secret", brief: { goal: "agent brief" } });

  assert.deepEqual(resolveDesignMemoryFunction({ serviceSecret: "s", actingUserId: "u" }, "saveBrief"), { name: "saveBriefForUserAgent", args: { serviceSecret: "s", actingUserId: "u" } });
  assert.deepEqual(resolveDesignMemoryFunction({ serviceSecret: "s" }, "getSnapshot"), { name: "getSnapshotForAgent", args: { serviceSecret: "s" } });
  assert.deepEqual(resolveDesignMemoryFunction({ bearerToken: "jwt" }, "getSnapshot"), { name: "getSnapshot", args: {} });
  for (const name of Object.keys(dm).filter((key) => !/ForAgent$|ForUserAgent$/.test(key) && (dm as any)[key]?._handler)) {
    assert.ok((dm as any)[`${name}ForAgent`]?._handler && (dm as any)[`${name}ForUserAgent`]?._handler, `${name} has agent variants`);
  }
  console.log("[proof] 2. agent paths: service secret required; user-agent must own the project; every function has both variants");

  // ── 3. Migration from projectDesignState (0.4) ─────────────────────────
  const carol = seedOwner(db, "carol");
  db.insertRaw("projectDesignState", {
    ownerId: carol.userId, projectId: carol.projectId, tasteProfile: taste, designTokens: tokens,
    tasteUpdatedAt: 100, tokensUpdatedAt: 100, createdAt: 100, updatedAt: 100,
  });
  db.as(carol.userId);
  const before = await db.run(ds.get, { projectId: carol.projectId });
  assert.deepEqual(before.tasteProfile, taste, "legacy row is readable before migration");

  const first = await db.run(dm.migrateProjectDesignState, { projectId: carol.projectId });
  assert.deepEqual(first, { migrated: true, layers: 2, tokenSet: true });
  const layersAfterFirst = JSON.stringify(db.rows("tasteLayers").filter((r) => r.projectId === carol.projectId));
  const second = await db.run(dm.migrateProjectDesignState, { projectId: carol.projectId });
  assert.deepEqual(second, { migrated: false, layers: 0, tokenSet: false }, "second migration is a no-op");
  assert.equal(JSON.stringify(db.rows("tasteLayers").filter((r) => r.projectId === carol.projectId)), layersAfterFirst);
  assert.equal(db.rows("tokenSets").filter((r) => r.projectId === carol.projectId).length, 1);

  const kinds = db.rows("tasteLayers").filter((r) => r.projectId === carol.projectId).map((r) => r.kind).sort();
  assert.deepEqual(kinds, ["derived", "explicit"], "userOverrides become the explicit layer");
  const after = await db.run(ds.get, { projectId: carol.projectId });
  assert.deepEqual(after.tasteProfile, taste, "designState.get reads the same profile from layers");
  assert.deepEqual(after.designTokens, tokens);

  await db.run(ds.save, { projectId: carol.projectId, tasteProfile: { ...taste, userOverrides: undefined, summary: "Refreshed" } });
  const saved = await db.run(ds.get, { projectId: carol.projectId });
  assert.equal(saved.tasteProfile.summary, "Refreshed");
  assert.equal(saved.tasteProfile.userOverrides, undefined, "saving without overrides clears the explicit layer");
  const third = await db.run(dm.migrateProjectDesignState, { projectId: carol.projectId });
  assert.equal(third.migrated, false, "migration never overwrites newer Design Memory rows");
  assert.equal((await db.run(ds.get, { projectId: carol.projectId })).tasteProfile.summary, "Refreshed");
  const viaAgentState = await db.run(ds.getForAgent, { projectId: carol.projectId, serviceSecret: "proof-secret" });
  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  assert.equal(viaAgentState.tasteProfile.summary, "Refreshed", "agents read the migrated state");
  console.log("[proof] 3. migration idempotent (2 layers + token set, then no-ops); 0.4 designState API reads the same data");

  // ── 4. Briefs, preferences, runs ───────────────────────────────────────
  db.as(ana.userId);
  const v2 = await db.run(dm.saveBrief, { projectId: ana.projectId, brief: { goal: "Landing page", questions: [1, 2, 3, 4, 5].map((n) => ({ id: `q${n}`, prompt: "?", options: [] })) } });
  assert.equal(v2.version, 2, "briefs are versioned");
  const snap = await db.run(dm.getSnapshot, { projectId: ana.projectId });
  assert.equal(snap.brief.version, 2);
  assert.equal(snap.brief.questions.length, 3, "at most 3 questions");
  assert.equal(snap.preferences.length, 0, "proposed preferences are not in the snapshot");

  const merged = await db.run(dm.proposePreference, {
    projectId: ana.projectId, dimension: "ctaStyle", rule: "Prefer text-link CTAs", value: "text-link",
    scope: { level: "project" }, eventIds: ["e2"], confidence: 0.7, origin: "human-edit",
  });
  assert.deepEqual(merged, { preferenceId, merged: true });
  const [pref] = await db.run(dm.listPreferences, { projectId: ana.projectId, status: "proposed" });
  assert.equal(pref.evidence.count, 2, "evidence accumulates");
  await db.run(dm.setPreferenceStatus, { projectId: ana.projectId, preferenceId, status: "accepted" });
  assert.equal((await db.run(dm.getSnapshot, { projectId: ana.projectId })).preferences.length, 1, "accepted preference reaches the snapshot");

  const runId = await db.run(runs.create, { projectId: ana.projectId, kind: "screen", input: { prompt: "x" }, inputHash: "h1", stepKeys: ["brief", "generate"] });
  await db.run(runs.update, { runId, stepKey: "brief", stepStatus: "done", checkpoint: { briefId: "b1" } });
  await db.run(runs.update, { runId, status: "complete", output: { kind: "tree", ref: "artboard-1" } });
  const run = await db.run(runs.get, { runId });
  assert.equal(run.steps.find((s: any) => s.key === "brief").status, "done");
  assert.deepEqual(run.steps.find((s: any) => s.key === "brief").checkpoint, { briefId: "b1" });
  assert.equal(run.outputs[0].ref, "artboard-1");
  assert.deepEqual(run.missingScreenIds, [], "get_run shape preserved");
  db.as(bob.userId);
  assert.match(await db.fails(runs.get, { runId }), /PROJECT_FORBIDDEN/);
  console.log("[proof] 4. briefs versioned (≤3 questions); preferences merge evidence; runs checkpoint steps");

  // ── 5. sanitizeConvexValue hardening (validated with real convexToJson) ──
  const { sanitizeConvexValue, serializeDtcgForConvex } = await import("../lib/convex/sanitize-value");

  // Copy-on-write identity preservation for already-clean values
  const clean = { a: 1, b: ["ok", null, 2], nested: { flag: true } };
  assert.equal(sanitizeConvexValue(clean), clean, "clean objects preserve identity");
  assert.doesNotThrow(() => convexToJson(clean as never));

  // Reserved "$"-keys, >1024-char keys, non-ASCII & control-char keys, and collision dedup
  const overlongA = "x".repeat(1030) + "a";
  const overlongB = "x".repeat(1030) + "b";
  const dirtyKeys = sanitizeConvexValue({
    $type: "color",
    $$ref: "tokens.accent",
    _type: "safe-sibling",
    "café": "#fff",
    "bad\x00key\n\x7f": "ctrl",
    [overlongA]: 1,
    [overlongB]: 2,
  } as Record<string, unknown>);
  assert.equal(dirtyKeys._type, "safe-sibling", "safe sibling key is preserved");
  assert.equal(dirtyKeys._type_2, "color", "colliding $-key is deduplicated");
  assert.equal(dirtyKeys.__ref, "tokens.accent");
  assert.equal(dirtyKeys.caf_, "#fff");
  assert.equal(dirtyKeys["bad_key__"], "ctrl");
  assert.equal(dirtyKeys["x".repeat(1024)], 1, "overlong key truncated to 1024 chars");
  assert.equal(dirtyKeys[`${"x".repeat(1022)}_2`], 2, "colliding overlong key deduplicated within 1024 chars");
  assert.doesNotThrow(() => convexToJson(dirtyKeys as never), "sanitized dirty keys pass real convexToJson");

  // undefined elements in arrays + sparse arrays
  const sparse = [1, undefined, 3] as unknown[];
  const withHole = [10, , 30] as unknown[];
  assert.throws(() => convexToJson(sparse as never), /undefined is not a valid Convex value/);
  const cleanSparse = sanitizeConvexValue(sparse);
  const cleanHole = sanitizeConvexValue(withHole);
  assert.deepEqual(cleanSparse, [1, null, 3], "undefined array elements normalized to null");
  assert.deepEqual(cleanHole, [10, null, 30], "sparse array holes normalized to null");
  assert.doesNotThrow(() => convexToJson(cleanSparse as never));
  assert.doesNotThrow(() => convexToJson(cleanHole as never));

  // Non-finite numbers, -0, bigint, functions, symbols, Date, Set, Map, RegExp, Error, Uint8Array, custom class
  const validDate = new Date("2026-04-01T12:00:00.000Z");
  const invalidDate = new Date(Number.NaN);
  class CustomWidget {
    $secret = "x";
    label = "Card";
  }
  const complexInput = {
    nan: Number.NaN,
    posInf: Number.POSITIVE_INFINITY,
    negInf: Number.NEGATIVE_INFINITY,
    negZero: -0,
    big: BigInt("900719925474099312345"),
    fn: () => "drop-me",
    sym: Symbol("drop-me"),
    arrWithFnAndSym: [1, () => {}, Symbol("s"), Number.NaN, Number.POSITIVE_INFINITY, undefined],
    validDate,
    invalidDate,
    regex: /foo-\d+/gi,
    setVal: new Set(["a", undefined, Number.NaN, validDate]),
    mapVal: new Map<unknown, unknown>([
      ["$dollar", 1],
      ["_dollar", 2],
      ["café", undefined],
      ["nested", new Set([1, 2])],
    ]),
    err: new Error("boom"),
    bytes: new Uint8Array([1, 2, 3]),
    url: new URL("https://studio-os.dev/test"),
    widget: new CustomWidget(),
  };
  const sanitizedComplex = sanitizeConvexValue(complexInput) as Record<string, unknown>;
  assert.equal(sanitizedComplex.nan, null);
  assert.equal(sanitizedComplex.posInf, null);
  assert.equal(sanitizedComplex.negInf, null);
  assert.ok(Object.is(sanitizedComplex.negZero, 0));
  assert.equal(sanitizedComplex.big, "900719925474099312345");
  assert.equal("fn" in sanitizedComplex, false, "functions dropped from objects");
  assert.equal("sym" in sanitizedComplex, false, "symbols dropped from objects");
  assert.deepEqual(sanitizedComplex.arrWithFnAndSym, [1, null, null, null, null, null]);
  assert.equal(sanitizedComplex.validDate, "2026-04-01T12:00:00.000Z");
  assert.equal(sanitizedComplex.invalidDate, null);
  assert.equal(sanitizedComplex.regex, "/foo-\\d+/gi");
  assert.deepEqual(sanitizedComplex.setVal, ["a", null, null, "2026-04-01T12:00:00.000Z"]);
  assert.deepEqual(sanitizedComplex.mapVal, { _dollar: 2, _dollar_2: 1, nested: [1, 2] });
  assert.deepEqual(sanitizedComplex.err, { name: "Error", message: "boom" });
  assert.deepEqual(sanitizedComplex.bytes, [1, 2, 3]);
  assert.equal(sanitizedComplex.url, "https://studio-os.dev/test");
  assert.deepEqual(sanitizedComplex.widget, { _secret: "x", label: "Card" });
  assert.doesNotThrow(() => convexToJson(sanitizedComplex as never), "complex sanitized value passes real convexToJson");
  assert.doesNotThrow(() => JSON.stringify(sanitizedComplex), "complex sanitized value passes JSON.stringify");

  // Circular references broken safely while shared DAG references stay intact
  const sharedLeaf = { color: "#111" };
  const cyclic: Record<string, unknown> = { a: sharedLeaf, b: sharedLeaf, arr: [] as unknown[] };
  cyclic.self = cyclic;
  (cyclic.arr as unknown[]).push(cyclic);
  const sanitizedCyclic = sanitizeConvexValue(cyclic);
  assert.deepEqual(sanitizedCyclic.a, { color: "#111" });
  assert.deepEqual(sanitizedCyclic.b, { color: "#111" }, "shared DAG references preserved");
  assert.equal(sanitizedCyclic.self, null, "direct circular reference broken with null");
  assert.deepEqual(sanitizedCyclic.arr, [null], "circular reference inside array broken with null");
  assert.doesNotThrow(() => convexToJson(sanitizedCyclic as never), "cyclic sanitized value passes real convexToJson");
  assert.doesNotThrow(() => JSON.stringify(sanitizedCyclic));

  // ── 6. Client v.any() boundary sanitization (Design Memory, RunStore, DesignState) ──
  const { createDesignMemoryClient } = await import("../lib/design-memory/client");
  const { createConvexRunStore } = await import("../lib/engine/run-store");
  const { sanitizeDesignStatePatch } = await import("../lib/canvas/use-project-design-state");

  const capturedPayloads: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const validatingClientFactory = (() => ({
    query: async (_fn: unknown, payload: Record<string, unknown>) => {
      convexToJson(payload as never);
      capturedPayloads.push({ kind: "query", payload });
      return null;
    },
    mutation: async (_fn: unknown, payload: Record<string, unknown>) => {
      convexToJson(payload as never);
      capturedPayloads.push({ kind: "mutation", payload });
      return "ok";
    },
    clearAuth: () => {},
  })) as never;

  const dmClient = createDesignMemoryClient({ serviceSecret: "proof-secret" }, { createClient: validatingClientFactory });
  await dmClient.saveBrief(ana.projectId, {
    goal: "Hero",
    questions: [undefined as never, { id: "q1", prompt: "?", options: [] }],
    extra: { $bad: new Date("2026-04-01T00:00:00.000Z"), badNum: Number.NaN },
  } as never);
  await dmClient.saveTasteLayer(ana.projectId, {
    kind: "derived",
    data: { $mode: "dark", tags: ["minimal", undefined] },
    provenance: [{ source: "perceived", confidence: 0.9, $meta: new Set(["a", undefined]) } as never],
  });
  await dmClient.saveTokenSet(ana.projectId, {
    tokens: { $accent: "#111", scale: [4, undefined, 8] },
    dtcg: { color: { accent: { $type: "color", $value: "#111" } } },
    modes: { dark: new Map([["$bg", "#000"]]) },
  });
  await dmClient.saveReferenceAnalysis(ana.projectId, {
    assetHash: "b".repeat(64),
    analyzerVersion: "v1",
    measured: { $histogram: [1, undefined, Number.POSITIVE_INFINITY] },
    perceived: { mood: new Set(["editorial"]), at: validDate },
    confidence: 0.85,
  });
  await dmClient.proposePreference(ana.projectId, {
    dimension: "radius",
    rule: "Sharp corners",
    value: { $token: "0px", samples: [0, undefined] },
    scope: { level: "project" },
    eventIds: ["e1"],
    confidence: 0.8,
    origin: "human-edit",
  });
  // Verify DTCG stayed intact as a JSON string with "$type" preserved
  const tokenSetCall = capturedPayloads.find((p) => "dtcg" in p.payload);
  assert.ok(tokenSetCall && typeof tokenSetCall.payload.dtcg === "string", "DTCG serialized as string");
  assert.equal(
    (JSON.parse(tokenSetCall!.payload.dtcg as string) as { color: { accent: { $type: string } } }).color.accent.$type,
    "color",
    "DTCG $type key preserved losslessly",
  );
  assert.equal(serializeDtcgForConvex(undefined), undefined);

  const runStore = createConvexRunStore({ serviceSecret: "proof-secret" }, { createClient: validatingClientFactory });
  await runStore.create({
    projectId: ana.projectId,
    kind: "screen",
    input: { $prompt: "Build hero", refs: ["r1", undefined], at: validDate, score: Number.NaN },
  });
  await runStore.update("generationRuns:1", {
    stepKey: "brief",
    stepStatus: "done",
    checkpoint: { $state: new Map([["café", 1]]), items: [undefined, "x"] },
    output: { kind: "tree", ref: "ab-1", data: { $node: true, children: [undefined] } },
    result: { $ok: true, finishedAt: validDate, scores: [Number.POSITIVE_INFINITY, 1] },
  });

  const cleanDesignPatch = sanitizeDesignStatePatch({
    tasteProfile: { $summary: "Clean", adjectives: ["bold", undefined] } as never,
    designTokens: { $colors: { primary: "#111" }, updatedAt: validDate } as never,
  });
  assert.doesNotThrow(() => convexToJson(cleanDesignPatch as never), "sanitized designState patch passes convexToJson");
  assert.deepEqual(sanitizeDesignStatePatch({ tasteProfile: null, designTokens: null }), {
    tasteProfile: null,
    designTokens: null,
  });
  console.log("[proof] 5-6. sanitizeConvexValue and all v.any() client boundaries pass real convexToJson");

  // ── 7. Combined { tokens, dtcg, modes } byte-size validation in upsertTokenSet ──
  db.as(ana.userId);
  const expectTokenSetTooLarge = async (args: Record<string, unknown>, label: string) => {
    let caught: unknown;
    try {
      await db.run(dm.saveTokenSet, { projectId: ana.projectId, ...args });
    } catch (error) {
      caught = error;
    }
    assert.ok(
      caught instanceof ConvexError && (caught.data as { code?: string })?.code === "TOKEN_SET_TOO_LARGE",
      `${label} throws ConvexError({ code: "TOKEN_SET_TOO_LARGE" })`,
    );
  };

  // Oversized tokens alone
  await expectTokenSetTooLarge({ tokens: { blob: "a".repeat(260 * 1024) } }, "oversized tokens");
  // Small tokens + oversized dtcg
  await expectTokenSetTooLarge({ tokens: { a: 1 }, dtcg: "b".repeat(260 * 1024) }, "oversized dtcg");
  // Small tokens + oversized modes
  await expectTokenSetTooLarge({ tokens: { a: 1 }, modes: { blob: "c".repeat(260 * 1024) } }, "oversized modes");
  // Each under 256 KiB individually, but combined > 256 KiB (100 KiB + 100 KiB + 100 KiB = 300 KiB)
  await expectTokenSetTooLarge(
    {
      tokens: { blob: "a".repeat(100 * 1024) },
      dtcg: "b".repeat(100 * 1024),
      modes: { blob: "c".repeat(100 * 1024) },
    },
    "combined { tokens, dtcg, modes } over 256 KiB",
  );
  // Multibyte UTF-8 exceeding 256 KiB bytes even with fewer than 256k UTF-16 code units
  await expectTokenSetTooLarge(
    {
      tokens: { a: 1 },
      dtcg: "é".repeat(140 * 1024), // 140k chars, 280 KiB UTF-8
    },
    "multibyte UTF-8 dtcg over 256 KiB bytes",
  );
  // Combined under 256 KiB succeeds
  await db.run(dm.saveTokenSet, {
    projectId: ana.projectId,
    tokens: { colors: { accent: "#111" } },
    dtcg: JSON.stringify({ color: { accent: { $type: "color", $value: "#111" } } }),
    modes: { activeModeId: "light", modes: [{ id: "light", name: "Light" }], variables: [] },
  });
  console.log("[proof] 7. upsertTokenSet enforces combined { tokens, dtcg, modes } UTF-8 byte cap with ConvexError");

  console.log("design-memory proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
