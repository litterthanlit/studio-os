/**
 * Proof gate — Convex Backend Security, Schema Indexes, Crons & Snapshot Prune (Task A1a).
 *
 * Covers all 6 invariants offline against FakeConvex + real Convex handlers:
 *  1. Centralized constant-time `assertServiceSecret` + `ALLOW_SERVICE_AGENT_ACCESS` gate
 *  2. Cross-tenant `_storage` deletion & URL disclosure prevention in `assets.register`
 *  3. Cross-tenant & cross-project `designMemory` isolation on shared/published projects
 *  4. Public `publishExport` CSPRNG ID, 768 KiB cap, 20/hr rate limit & `unpublishExport`
 *  5. O(1)-read `snapshotRevisions` tracking + async `pruneCanvasSnapshots` + legacy fallback
 *  6. Scheduled maintenance crons (`purgeExpiredOAuthAndPresence`, `purgeExpiredRateLimitBuckets`) & bounded queries
 *
 * Run: npm run proof:convex-security
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";
import { createEmptyCanvas } from "../lib/canvas/unified-canvas-state";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import { encodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-convex-sec-secret";

const SECRET = "proof-convex-sec-secret";
const root = process.cwd();

function readSource(relPath: string): string {
  return readFileSync(join(root, relPath), "utf8");
}

function wireState(label: string) {
  const empty = createEmptyCanvas();
  const state = {
    ...empty,
    items: [
      {
        id: `note-${label}`,
        kind: "note" as const,
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        zIndex: 1,
        locked: false,
        text: label,
        color: "#FFFFFF",
      },
    ],
  };
  const prepared = prepareCanvasDocumentSave(state);
  return {
    state: encodeStoredCanvasState(prepared.state),
    schemaVersion: prepared.schemaVersion,
  };
}

async function proof1ServiceSecretAndAgentGate() {
  const { assertServiceSecret, constantTimeEqual } = await import("../convex/authHelpers");
  const projects = await import("../convex/projects");
  const dm = await import("../convex/designMemory");
  const ds = await import("../convex/designState");
  const cp = await import("../convex/canvasPresence");
  const gr = await import("../convex/generationRuns");
  const waitlist = await import("../convex/waitlist");

  // constantTimeEqual edge cases
  assert.equal(constantTimeEqual("alpha-secret-99", "alpha-secret-99"), true);
  assert.equal(constantTimeEqual("🔒-utf8-é", "🔒-utf8-é"), true);
  assert.equal(constantTimeEqual("", ""), true);
  assert.equal(constantTimeEqual("", "alpha"), false);
  assert.equal(constantTimeEqual("alpha", ""), false);
  assert.equal(constantTimeEqual("a", "aaaaaa"), false, "repeating char length mismatch must be false");
  assert.equal(constantTimeEqual("aaaaaa", "a"), false, "longer candidate repeating char must be false");
  assert.equal(constantTimeEqual("alpha-secret-99", "alpha-secret-98"), false);
  assert.equal(constantTimeEqual("é", "e\u0301"), false, "different UTF-8 byte sequences must be false");

  // assertServiceSecret basic checks
  assertServiceSecret(SECRET);
  assert.throws(() => assertServiceSecret(""), /FORBIDDEN/);
  assert.throws(() => assertServiceSecret("wrong"), /FORBIDDEN/);
  assert.throws(() => assertServiceSecret(SECRET.slice(0, -1)), /FORBIDDEN/);
  assert.throws(() => assertServiceSecret(`${SECRET}x`), /FORBIDDEN/);

  // Bug #24: CONVEX_INTERNAL_API_SECRET is consistently trimmed and empty-after-trim is rejected.
  {
    const { getConvexInternalApiSecret } = await import("../lib/convex/server");
    const { readdirSync, statSync } = await import("node:fs");
    const prevSecret = process.env.CONVEX_INTERNAL_API_SECRET;
    try {
      process.env.CONVEX_INTERNAL_API_SECRET = `  ${SECRET}\n`;
      assertServiceSecret(SECRET);
      assert.equal(getConvexInternalApiSecret(), SECRET, "getConvexInternalApiSecret trims trailing newline");
      assert.throws(() => assertServiceSecret(`  ${SECRET}\n`), /FORBIDDEN/);

      process.env.CONVEX_INTERNAL_API_SECRET = "   \n\t  ";
      assert.equal(getConvexInternalApiSecret(), null, "whitespace-only secret treated as unconfigured");
      assert.throws(() => assertServiceSecret(""), /FORBIDDEN/);
      assert.throws(() => assertServiceSecret("   \n\t  "), /FORBIDDEN/);
    } finally {
      if (prevSecret === undefined) delete process.env.CONVEX_INTERNAL_API_SECRET;
      else process.env.CONVEX_INTERNAL_API_SECRET = prevSecret;
    }

    const collectTsFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === ".next" || entry === "_generated") continue;
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) out.push(...collectTsFiles(full));
        else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
      }
      return out;
    };
    const untrimmed: string[] = [];
    for (const dir of ["app", "lib", "convex"]) {
      for (const file of collectTsFiles(join(root, dir))) {
        const src = readFileSync(file, "utf8");
        const lines = src.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]!;
          if (/^\s*(\/\/|\*)/.test(line)) continue;
          if (
            line.includes("process.env.CONVEX_INTERNAL_API_SECRET") &&
            !line.includes("CONVEX_INTERNAL_API_SECRET?.trim()") &&
            !line.includes("CONVEX_INTERNAL_API_SECRET.trim()")
          ) {
            untrimmed.push(`${file.slice(root.length + 1)}:${i + 1}`);
          }
        }
      }
    }
    assert.deepEqual(
      untrimmed,
      [],
      `All runtime readers of CONVEX_INTERNAL_API_SECRET must call .trim(); untrimmed: ${untrimmed.join(", ")}`,
    );
  }

  // ALLOW_SERVICE_AGENT_ACCESS gate on userless *ForAgent vs *ForUserAgent / server mutations
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  db.as(alice.userId);
  await db.run(projects.saveCanvas, { projectId: alice.projectId, ...wireState("init") });

  // Explicit opt-in ("true") enables legacy userless *ForAgent paths for dev/migration
  process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";
  let seededRunId: string;
  try {
    assert.ok(await db.run(projects.loadCanvasForAgent, { projectId: alice.projectId, serviceSecret: SECRET }));
    assert.ok(await db.run(dm.getSnapshotForAgent, { projectId: alice.projectId, serviceSecret: SECRET }));
    await db.run(ds.getForAgent, { projectId: alice.projectId, serviceSecret: SECRET });
    assert.ok(await db.run(cp.getForAgent, { projectId: alice.projectId, serviceSecret: SECRET }));
    seededRunId = await db.run(gr.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Seed run" },
      stepKeys: ["generate"],
      serviceSecret: SECRET,
    });
  } finally {
    delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  }

  // Fail-closed by default: BOTH unset (undefined) and "false" reject userless *ForAgent access
  for (const gateMode of [undefined, "false"] as const) {
    if (gateMode === undefined) delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
    else process.env.ALLOW_SERVICE_AGENT_ACCESS = gateMode;
    assert.match(
      await db.fails(projects.assertProjectAccessForAgent, { projectId: alice.projectId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(projects.loadCanvasForAgent, { projectId: alice.projectId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(projects.saveCanvasForAgent, {
        projectId: alice.projectId,
        ...wireState("blocked"),
        serviceSecret: SECRET,
      }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(dm.getSnapshotForAgent, { projectId: alice.projectId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(ds.getForAgent, { projectId: alice.projectId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(cp.getForAgent, { projectId: alice.projectId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(cp.upsertAgentSelectionForAgent, {
        projectId: alice.projectId,
        serviceSecret: SECRET,
        activeItemId: "note-init",
      }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(gr.create, {
        projectId: alice.projectId,
        kind: "screen",
        input: { prompt: "Blocked userless" },
        serviceSecret: SECRET,
      }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(gr.get, { runId: seededRunId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(gr.update, { runId: seededRunId, status: "running", serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(gr.claimContinuation, { runId: seededRunId, token: "tok-1", serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
    assert.match(
      await db.fails(gr.claimResume, { runId: seededRunId, serviceSecret: SECRET }),
      /FORBIDDEN/,
    );
  }

  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  try {

    // User-scoped *ForUserAgent, generationRuns with actingUserId, and non-agent service routes remain allowed
    assert.ok(
      await db.run(projects.loadCanvasForUserAgent, {
        projectId: alice.projectId,
        actingUserId: alice.userId,
        serviceSecret: SECRET,
      }),
    );
    assert.ok(
      await db.run(dm.getSnapshotForUserAgent, {
        projectId: alice.projectId,
        actingUserId: alice.userId,
        serviceSecret: SECRET,
      }),
    );
    await db.run(ds.getForUserAgent, {
      projectId: alice.projectId,
      actingUserId: alice.userId,
      serviceSecret: SECRET,
    });
    assert.ok(
      await db.run(cp.getForUserAgent, {
        projectId: alice.projectId,
        actingUserId: alice.userId,
        serviceSecret: SECRET,
      }),
    );
    const actingRunId = await db.run(gr.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Allowed actingUserId" },
      stepKeys: ["generate"],
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    await db.run(gr.update, {
      runId: actingRunId,
      status: "running",
      stepKey: "generate",
      stepStatus: "running",
      checkpoint: { token: "cont-tok-1" },
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const actingRun = await db.run(gr.get, {
      runId: actingRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(actingRun?.runId, actingRunId);
    const claimed = await db.run(gr.claimContinuation, {
      runId: actingRunId,
      token: "cont-tok-1",
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(claimed, true);

    const wl = await db.run(waitlist.add, {
      serviceSecret: SECRET,
      email: "user@example.com",
    });
    assert.equal(wl.ok, true);

    // Atomic ifRunningStaleBefore guard on generationRuns.update prevents TOCTOU clobbering
    const raceRunId = await db.run(gr.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "TOCTOU check" },
      stepKeys: ["generate"],
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    await db.run(gr.update, {
      runId: raceRunId,
      status: "running",
      stepKey: "generate",
      stepStatus: "running",
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const freshRunning = await db.run(gr.get, {
      runId: raceRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    await db.run(gr.update, {
      runId: raceRunId,
      status: "failed",
      stepKey: "generate",
      stepStatus: "failed",
      error: "Run timed out after 300s",
      ifRunningStaleBefore: freshRunning.updatedAt - 1,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const afterFreshNoop = await db.run(gr.get, {
      runId: raceRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(afterFreshNoop.status, "running", "fresh running run untouched when updatedAt > ifRunningStaleBefore");
    assert.equal(afterFreshNoop.error, null);

    await db.run(gr.update, {
      runId: raceRunId,
      status: "complete",
      stepKey: "generate",
      stepStatus: "done",
      result: { ok: true },
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    await db.run(gr.update, {
      runId: raceRunId,
      status: "failed",
      error: "Run timed out after 300s",
      ifRunningStaleBefore: Date.now() + 60_000,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const afterCompleteNoop = await db.run(gr.get, {
      runId: raceRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(afterCompleteNoop.status, "complete", "completed run untouched even when ifRunningStaleBefore is in the future");
    assert.equal(afterCompleteNoop.error, null);

    const staleRunId = await db.run(gr.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Stale running" },
      stepKeys: ["generate"],
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    await db.run(gr.update, {
      runId: staleRunId,
      status: "running",
      stepKey: "generate",
      stepStatus: "running",
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const staleCutoff = Date.now() - 310_000;
    await db.ctx().db.patch(staleRunId, { updatedAt: staleCutoff - 5_000 });
    await db.run(gr.update, {
      runId: staleRunId,
      status: "failed",
      stepKey: "generate",
      stepStatus: "failed",
      error: "Run timed out after 300s",
      ifRunningStaleBefore: staleCutoff,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const afterStaleTimeout = await db.run(gr.get, {
      runId: staleRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(afterStaleTimeout.status, "failed", "genuinely stale running run transitions to failed");
    assert.equal(afterStaleTimeout.error, "Run timed out after 300s");

    // Atomic claimResume: first caller transitions failed -> running; concurrent second caller gets false
    const claimed1 = await db.run(gr.claimResume, {
      runId: staleRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const claimed2 = await db.run(gr.claimResume, {
      runId: staleRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(claimed1, true, "first claimResume atomically claims failed run");
    assert.equal(claimed2, false, "second concurrent claimResume is rejected");

    // Stale queued run also recovers to failed under ifRunningStaleBefore
    const queuedRunId = await db.run(gr.create, {
      projectId: alice.projectId,
      kind: "screen",
      input: { prompt: "Queued run" },
      stepKeys: ["generate"],
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    await db.ctx().db.patch(queuedRunId, { updatedAt: staleCutoff - 5_000 });
    await db.run(gr.update, {
      runId: queuedRunId,
      status: "failed",
      step: "failed",
      error: "Run timed out after 300s",
      ifRunningStaleBefore: staleCutoff,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    const afterQueuedTimeout = await db.run(gr.get, {
      runId: queuedRunId,
      serviceSecret: SECRET,
      actingUserId: alice.userId,
    });
    assert.equal(afterQueuedTimeout.status, "failed", "stale queued run recovers to failed");
  } finally {
    delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  }

  // Static check: all 11 modules import assertServiceSecret from ./authHelpers with zero local copies
  const modules = [
    "oauth",
    "canvasPresence",
    "projects",
    "designMemory",
    "designState",
    "generationRuns",
    "evals",
    "agentTokens",
    "providerSecurity",
    "modelCalls",
    "waitlist",
  ];
  for (const modName of modules) {
    const src = readSource(`convex/${modName}.ts`);
    assert.doesNotMatch(src, /function\s+assertServiceSecret\b/, `convex/${modName}.ts must not define local assertServiceSecret`);
    assert.match(src, /assertServiceSecret/, `convex/${modName}.ts must use centralized assertServiceSecret`);
    assert.match(src, /from "\.\/authHelpers"/, `convex/${modName}.ts must import from ./authHelpers`);
  }
  console.log("[proof:convex-security] 1. centralized constant-time assertServiceSecret + ALLOW_SERVICE_AGENT_ACCESS verified");
}

async function proof2AssetStorageIsolation() {
  const assets = await import("../convex/assets");
  const projects = await import("../convex/projects");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);
  const hashC = "c".repeat(64);

  db.storage.set("_storage:alice1", {
    contentType: "image/png",
    size: 4096,
    url: "https://fake.convex/storage/alice-secret-1",
  });
  db.storage.set("_storage:bob1", {
    contentType: "image/png",
    size: 4096,
    url: "https://fake.convex/storage/bob-own-1",
  });

  // Alice registers her upload
  db.as(alice.userId);
  const reg1 = await db.run(assets.register, {
    projectId: alice.projectId,
    storageId: "_storage:alice1",
    contentHash: hashA,
  });
  assert.equal(reg1.deduped, false);
  assert.equal(reg1.url, "https://fake.convex/storage/alice-secret-1");

  // Re-registering same storageId in same project returns deduped: true with stored hash
  const regSame = await db.run(assets.register, {
    projectId: alice.projectId,
    storageId: "_storage:alice1",
    contentHash: hashB,
  });
  assert.deepEqual(regSame, {
    url: "https://fake.convex/storage/alice-secret-1",
    storageId: "_storage:alice1",
    contentHash: hashA,
    deduped: true,
  });

  // Bob registers his own asset with hashC, then attempts to pass Alice's storageId:
  // must throw FORBIDDEN without disclosing URL and without deleting Alice's _storage blob!
  db.as(bob.userId);
  await db.run(assets.register, {
    projectId: bob.projectId,
    storageId: "_storage:bob1",
    contentHash: hashC,
  });

  assert.match(
    await db.fails(assets.register, {
      projectId: bob.projectId,
      storageId: "_storage:alice1",
      contentHash: hashB,
    }),
    /FORBIDDEN/,
  );
  assert.match(
    await db.fails(assets.register, {
      projectId: bob.projectId,
      storageId: "_storage:alice1",
      contentHash: hashC,
    }),
    /FORBIDDEN/,
  );
  assert.equal(db.storage.has("_storage:alice1"), true, "Alice's _storage blob must never be deleted by Bob");

  // Same owner across two projects: hash dedupe in project 2 must NOT delete _storage:alice1 while referenced by project 1
  db.as(alice.userId);
  const aliceProj2 = await db.run(projects.upsertBySlug, { slug: "alice-two", name: "Alice Two" });
  db.storage.set("_storage:alice2", {
    contentType: "image/png",
    size: 2048,
    url: "https://fake.convex/storage/alice-2",
  });
  await db.run(assets.register, {
    projectId: aliceProj2,
    storageId: "_storage:alice2",
    contentHash: hashA,
  });
  const dedupedCrossProj = await db.run(assets.register, {
    projectId: aliceProj2,
    storageId: "_storage:alice1",
    contentHash: hashA,
  });
  assert.equal(dedupedCrossProj.deduped, true);
  assert.equal(dedupedCrossProj.storageId, "_storage:alice2");
  assert.equal(db.storage.has("_storage:alice1"), true, "referenced storageId in project 1 must not be deleted");

  // Unreferenced invalid upload IS cleaned up from _storage
  db.storage.set("_storage:bad-mime", {
    contentType: "text/html",
    size: 512,
    url: "https://fake.convex/storage/bad",
  });
  assert.match(
    await db.fails(assets.register, {
      projectId: alice.projectId,
      storageId: "_storage:bad-mime",
      contentHash: "d".repeat(64),
    }),
    /UNSUPPORTED_UPLOAD/,
  );
  assert.equal(db.storage.has("_storage:bad-mime"), false, "unreferenced invalid upload is deleted");
  console.log("[proof:convex-security] 2. cross-tenant _storage deletion & URL disclosure blocked");
}

async function proof3DesignMemoryIsolation() {
  const dm = await import("../convex/designMemory");
  const assets = await import("../convex/assets");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  const aliceSharedProj = db.insertRaw("projects", {
    ownerId: alice.userId,
    name: "Alice Shared",
    slug: "alice-shared",
    color: "#4B57DB",
    visibility: "shared",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });

  const privHash = "1".repeat(64);
  const sharedHash = "2".repeat(64);

  db.as(alice.userId);
  // Private project: analysis + project & user preferences
  await db.run(dm.saveReferenceAnalysis, {
    projectId: alice.projectId,
    assetHash: privHash,
    analyzerVersion: "v1",
    measured: { palette: ["#111111"] },
    perceived: { mood: "private-secret" },
    confidence: 0.95,
  });
  const privPref = await db.run(dm.proposePreference, {
    projectId: alice.projectId,
    dimension: "density",
    rule: "Private project rule",
    value: "compact",
    scope: { level: "project" },
    eventIds: ["e1"],
    confidence: 0.9,
    origin: "human-edit",
  });
  await db.run(dm.setPreferenceStatus, {
    projectId: alice.projectId,
    preferenceId: privPref.preferenceId,
    status: "accepted",
  });
  const privUserPref = await db.run(dm.proposePreference, {
    projectId: alice.projectId,
    dimension: "fontFamily",
    rule: "Alice global user rule from private project",
    value: "Geist",
    scope: { level: "user" },
    eventIds: ["e2"],
    confidence: 0.9,
    origin: "human-edit",
  });
  await db.run(dm.setPreferenceStatus, {
    projectId: alice.projectId,
    preferenceId: privUserPref.preferenceId,
    status: "accepted",
  });

  // Shared project: registered asset + analysis + project & user preferences
  db.storage.set("_storage:shared-ref", {
    contentType: "image/png",
    size: 1024,
    url: "https://fake.convex/storage/shared-ref",
  });
  await db.run(assets.register, {
    projectId: aliceSharedProj,
    storageId: "_storage:shared-ref",
    contentHash: sharedHash,
  });
  await db.run(dm.saveReferenceAnalysis, {
    projectId: aliceSharedProj,
    assetHash: sharedHash,
    analyzerVersion: "v1",
    measured: { palette: ["#FAFAFA"] },
    perceived: { mood: "shared-ok" },
    confidence: 0.85,
  });
  const sharedProjPref = await db.run(dm.proposePreference, {
    projectId: aliceSharedProj,
    dimension: "radius",
    rule: "Shared project rule",
    value: 4,
    scope: { level: "project" },
    eventIds: ["e3"],
    confidence: 0.8,
    origin: "human-edit",
  });
  await db.run(dm.setPreferenceStatus, {
    projectId: aliceSharedProj,
    preferenceId: sharedProjPref.preferenceId,
    status: "accepted",
  });
  const sharedUserPref = await db.run(dm.proposePreference, {
    projectId: aliceSharedProj,
    dimension: "accent",
    rule: "Alice user-scoped rule created inside shared project",
    value: "#4B57DB",
    scope: { level: "user" },
    eventIds: ["e4"],
    confidence: 0.85,
    origin: "human-edit",
  });
  await db.run(dm.setPreferenceStatus, {
    projectId: aliceSharedProj,
    preferenceId: sharedUserPref.preferenceId,
    status: "accepted",
  });

  // Legacy brief (without `.directives`) triggers referenceAnalyses in getSnapshot, which must
  // still filter out private cross-project analyses for non-owner viewers.
  await db.run(dm.saveBrief, {
    projectId: aliceSharedProj,
    brief: {
      goal: "Shared legacy brief",
      outputType: "marketing-site",
      outputTypeConfidence: 0.9,
      references: [],
      constraints: [],
      conflicts: [],
      questions: [],
    },
  });

  // Owner Alice sees all 4 preferences with includeOwnerEvidence: true, sees both shared-project
  // accepted preferences in getSnapshot (including user-scoped), and can read privHash analysis
  const alicePrefs = await db.run(dm.listPreferences, {
    projectId: aliceSharedProj,
    includeUserScope: true,
    includeOwnerEvidence: true,
  });
  assert.equal(alicePrefs.length, 4);
  const aliceSnap = await db.run(dm.getSnapshot, { projectId: aliceSharedProj });
  assert.equal(aliceSnap.preferences.length, 2, "owner getSnapshot includes both project- and user-scoped preferences");
  assert.ok(aliceSnap.preferences.some((p: any) => p.scope?.level === "user"));
  assert.ok(
    aliceSnap.referenceAnalyses?.some((a: any) => a.assetHash === privHash),
    "owner getSnapshot includes owner's referenceAnalyses for legacy brief reconstruction",
  );
  const alicePrivAnalysis = await db.run(dm.getReferenceAnalysis, {
    projectId: aliceSharedProj,
    assetHash: privHash,
    analyzerVersion: "v1",
  });
  assert.equal(alicePrivAnalysis?.perceived?.mood, "private-secret");

  // Non-owner Bob viewing shared (and published) project:
  for (const visibility of ["shared", "published"] as const) {
    await db.ctx().db.patch(aliceSharedProj, { visibility });
    db.as(bob.userId);

    const bobPrefs = await db.run(dm.listPreferences, {
      projectId: aliceSharedProj,
      includeUserScope: true,
      includeOwnerEvidence: true,
    });
    assert.equal(bobPrefs.length, 1, `non-owner on ${visibility} project must only see project-scoped preference`);
    assert.equal(bobPrefs[0].dimension, "radius");
    assert.ok(!bobPrefs.some((p: any) => p.scope?.level === "user"), "never leak user-scoped preferences");
    assert.ok(!bobPrefs.some((p: any) => p.projectId !== aliceSharedProj), "never leak cross-project preferences");

    const bobSnap = await db.run(dm.getSnapshot, { projectId: aliceSharedProj });
    assert.equal(bobSnap.preferences.length, 1, `non-owner getSnapshot on ${visibility} project must exclude user-scoped preferences`);
    assert.equal(bobSnap.preferences[0].dimension, "radius");
    assert.ok(!bobSnap.preferences.some((p: any) => p.scope?.level === "user"), "getSnapshot never leaks user-scoped preferences");
    assert.deepEqual(
      (bobSnap.referenceAnalyses ?? []).map((a: any) => a.assetHash),
      [sharedHash],
      `non-owner getSnapshot on ${visibility} project must only expose project-registered referenceAnalyses`,
    );

    // Non-owner write mutations fail with PROJECT_FORBIDDEN even when project is shared/published
    assert.match(
      await db.fails(dm.saveBrief, { projectId: aliceSharedProj, brief: { summary: "Bob tamper" } }),
      /PROJECT_FORBIDDEN/,
    );
    assert.match(
      await db.fails(dm.proposePreference, {
        projectId: aliceSharedProj,
        dimension: "gap",
        rule: "Bob tamper",
        value: 8,
        scope: { level: "project" },
        eventIds: ["tamper"],
        confidence: 0.9,
        origin: "human-edit",
      }),
      /PROJECT_FORBIDDEN/,
    );
    assert.match(
      await db.fails(dm.setPreferenceStatus, {
        projectId: aliceSharedProj,
        preferenceId: sharedProjPref.preferenceId,
        status: "rejected",
      }),
      /PROJECT_FORBIDDEN/,
    );
    assert.match(
      await db.fails(dm.saveReferenceAnalysis, {
        projectId: aliceSharedProj,
        assetHash: sharedHash,
        analyzerVersion: "v1",
        measured: {},
        perceived: { mood: "tampered" },
        confidence: 0.5,
      }),
      /PROJECT_FORBIDDEN/,
    );

    const leakedAnalysis = await db.run(dm.getReferenceAnalysis, {
      projectId: aliceSharedProj,
      assetHash: privHash,
      analyzerVersion: "v1",
    });
    assert.equal(leakedAnalysis, null, `non-owner on ${visibility} project must not read unassociated assetHash`);

    const allowedAnalysis = await db.run(dm.getReferenceAnalysis, {
      projectId: aliceSharedProj,
      assetHash: sharedHash,
      analyzerVersion: "v1",
    });
    assert.equal(allowedAnalysis?.perceived?.mood, "shared-ok");
  }
  console.log("[proof:convex-security] 3. designMemory cross-tenant & cross-project isolation verified");
}

async function proof4PublishExportHardening() {
  const pub = await import("../convex/publicContent");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");
  const admin = seedOwner(db, "admin");
  db.insertRaw("roles", {
    userId: admin.userId,
    role: "admin",
    source: "manual",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  db.as(alice.userId);
  // Caller-supplied publicId is ignored; 16-char CSPRNG ID is generated
  const first = await db.run(pub.publishExport, {
    publicId: "attacker-chosen-id",
    html: "<!doctype html><html><body>Hello</body></html>",
  });
  assert.notEqual(first.publicId, "attacker-chosen-id");
  assert.match(first.publicId, /^[0-9A-Za-z]{16}$/);

  // 768 KiB size cap
  const maxOkHtml = `<html>${"a".repeat(768 * 1024 - 13)}</html>`;
  assert.equal(new TextEncoder().encode(maxOkHtml).length, 768 * 1024);
  const exactCap = await db.run(pub.publishExport, { html: maxOkHtml });
  assert.match(exactCap.publicId, /^[0-9A-Za-z]{16}$/);

  const overCapHtml = `${maxOkHtml}x`;
  assert.match(await db.fails(pub.publishExport, { html: overCapHtml }), /HTML_TOO_LARGE/);

  // Rate limit: 20 publishes per rolling hour (2 already created above -> 18 more succeed, 21st fails)
  for (let i = 0; i < 18; i++) {
    await db.run(pub.publishExport, { html: `<p>Export ${i}</p>` });
  }
  assert.match(await db.fails(pub.publishExport, { html: "<p>21st</p>" }), /RATE_LIMITED/);

  // Aging one row past 1 hour frees a slot in the rolling window
  await db.ctx().db.patch(first.id, { createdAt: Date.now() - 3_600_001 });
  const firstMeta = db
    .rows("publishedExportMeta")
    .find((row) => row.publicId === first.publicId);
  assert.ok(firstMeta, "publishExport inserts matching publishedExportMeta row");
  await db.ctx().db.patch(firstMeta._id, { createdAt: Date.now() - 3_600_001 });
  const afterWindow = await db.run(pub.publishExport, { html: "<p>After rolling window</p>" });
  assert.match(afterWindow.publicId, /^[0-9A-Za-z]{16}$/);

  // unpublishExport: non-owner fails, owner succeeds, admin succeeds on another user's export
  db.as(bob.userId);
  assert.match(await db.fails(pub.unpublishExport, { publicId: first.publicId }), /FORBIDDEN/);
  assert.ok(await db.run(pub.getPublishedExport, { publicId: first.publicId }));

  db.as(alice.userId);
  const unpubOwner = await db.run(pub.unpublishExport, { publicId: first.publicId });
  assert.deepEqual(unpubOwner, { ok: true });
  assert.equal(await db.run(pub.getPublishedExport, { publicId: first.publicId }), null);

  db.as(admin.userId);
  const unpubAdmin = await db.run(pub.unpublishExport, { publicId: afterWindow.publicId });
  assert.deepEqual(unpubAdmin, { ok: true });
  assert.equal(await db.run(pub.getPublishedExport, { publicId: afterWindow.publicId }), null);

  const unpubAudits = db
    .rows("auditLogs")
    .filter((row) => row.action === "publishedExports.unpublish");
  assert.equal(unpubAudits.length, 2);

  // listOwnerExports reads ONLY publishedExportMeta (zero HTML payload reads), ignores unpublished rows, and paginates
  db.as(null);
  assert.deepEqual(
    await db.run(pub.listOwnerExports, {}),
    { items: [], hasMore: false, nextCursor: null },
    "signed-out listOwnerExports returns empty page",
  );

  // Seed 45 newer unpublished metadata rows ahead of Alice's active links to verify they never crowd out active links
  const baseTs = Date.now() + 10_000;
  for (let i = 0; i < 45; i++) {
    db.insertRaw("publishedExportMeta", {
      ownerId: alice.userId,
      publicId: `UnpubMeta${String(i).padStart(7, "0")}`,
      isActive: false,
      createdAt: baseTs + i,
      updatedAt: baseTs + i,
    });
  }

  db.as(alice.userId);
  let htmlRowsRead = 0;
  const origCtxFn = db.ctx.bind(db);
  db.ctx = () => {
    const c = origCtxFn();
    const origQuery = c.db.query.bind(c.db);
    c.db.query = (table: string) => {
      const q = origQuery(table);
      if (table !== "publishedExports") return q;
      const origTake = q.take.bind(q);
      const origCollect = q.collect.bind(q);
      q.take = async (n: number) => {
        const res = await origTake(n);
        htmlRowsRead += res.length;
        return res;
      };
      q.collect = async () => {
        const res = await origCollect();
        htmlRowsRead += res.length;
        return res;
      };
      return q;
    };
    return c;
  };
  try {
    type ExportPage = {
      items: Array<{ publicId: string; createdAt: number }>;
      hasMore: boolean;
      nextCursor: { createdAt: number; publicId: string } | null;
    };

    const page1 = await db.run<ExportPage>(pub.listOwnerExports, { limit: 10 });
    assert.equal(htmlRowsRead, 0, "post-migration listOwnerExports reads 0 rows from publishedExports");
    assert.equal(page1.items.length, 10, "page 1 returns requested 10 active items despite 45 newer unpublished rows");
    assert.equal(page1.hasMore, true, "page 1 indicates more active links exist");
    assert.ok(page1.nextCursor && typeof page1.nextCursor.createdAt === "number" && typeof page1.nextCursor.publicId === "string");
    assert.ok(!page1.items.some((row) => row.publicId === first.publicId), "listOwnerExports omits unpublished export");

    const page2 = await db.run<ExportPage>(pub.listOwnerExports, {
      limit: 20,
      beforeCreatedAt: page1.nextCursor.createdAt,
      beforePublicId: page1.nextCursor.publicId,
    });
    assert.equal(htmlRowsRead, 0, "paginated post-migration listOwnerExports reads 0 rows from publishedExports");
    const allActiveIds = new Set([...page1.items, ...page2.items].map((row) => row.publicId));
    assert.ok(allActiveIds.has(exactCap.publicId), "older active export remains reachable via pagination");
    assert.ok(!allActiveIds.has(first.publicId), "unpublished export never appears");

    // Identical createdAt timestamps must NEVER be skipped across pages (composite cursor tie-break).
    const tieTs = Date.now() + 50_000;
    const tieIds = [
      "TieExport0000001",
      "TieExport0000002",
      "TieExport0000003",
      "TieExport0000004",
      "TieExport0000005",
    ];
    for (const pid of tieIds) {
      db.insertRaw("publishedExportMeta", {
        ownerId: alice.userId,
        publicId: pid,
        isActive: true,
        createdAt: tieTs,
        updatedAt: tieTs,
      });
    }
    const collectedTies: string[] = [];
    let cursor: { createdAt: number; publicId: string } | null = null;
    for (let guard = 0; guard < 5; guard++) {
      const p: ExportPage = await db.run<ExportPage>(pub.listOwnerExports, {
        limit: 2,
        ...(cursor ? { beforeCreatedAt: cursor.createdAt, beforePublicId: cursor.publicId } : {}),
      });
      for (const item of p.items) {
        if (item.createdAt === tieTs) collectedTies.push(item.publicId);
      }
      if (!p.hasMore || !p.nextCursor || p.nextCursor.createdAt < tieTs) break;
      cursor = p.nextCursor;
    }
    assert.deepEqual(
      collectedTies,
      [...tieIds].reverse(),
      "all 5 active exports sharing identical createdAt paginate cleanly in desc publicId order with zero skipped rows",
    );

    // Pre-existing legacy active exports (no publishedExportMeta row, hasMeta absent) still surface
    // in listOwnerExports and stay bounded (<= 8 publishedExports reads per page, well under 16 MiB).
    const legacyBaseTs = Date.now() + 90_000;
    const legacyIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const pid = `LegacyExp00000${String(i).padStart(2, "0")}`;
      legacyIds.push(pid);
      db.insertRaw("publishedExports", {
        ownerId: alice.userId,
        publicId: pid,
        html: `<html>Legacy ${i}</html>`,
        isActive: true,
        createdAt: legacyBaseTs + i,
        updatedAt: legacyBaseTs + i,
      });
    }
    htmlRowsRead = 0;
    const legPage1 = await db.run<ExportPage>(pub.listOwnerExports, { limit: 20 });
    assert.ok(htmlRowsRead > 0 && htmlRowsRead <= 8, `legacy page 1 caps publishedExports reads at <=8 (got ${htmlRowsRead})`);
    assert.equal(legPage1.hasMore, true, "legacy page 1 signals hasMore when >7 legacy rows exist");
    htmlRowsRead = 0;
    const legPage2 = await db.run<ExportPage>(pub.listOwnerExports, {
      limit: 20,
      beforeCreatedAt: legPage1.nextCursor!.createdAt,
      beforePublicId: legPage1.nextCursor!.publicId,
    });
    assert.ok(htmlRowsRead <= 8, `legacy page 2 caps publishedExports reads at <=8 (got ${htmlRowsRead})`);
    const seenLegacy = new Set([...legPage1.items, ...legPage2.items].map((row) => row.publicId));
    for (const pid of legacyIds) {
      assert.ok(seenLegacy.has(pid), `pre-migration legacy export ${pid} surfaces in listOwnerExports`);
    }
    // Unpublishing a legacy export works and removes it from subsequent queries
    await db.run(pub.unpublishExport, { publicId: legacyIds[9]! });
    assert.equal(await db.run(pub.getPublishedExport, { publicId: legacyIds[9]! }), null);
    const afterUnpubLegacy = await db.run<ExportPage>(pub.listOwnerExports, { limit: 20 });
    assert.ok(
      !afterUnpubLegacy.items.some((row) => row.publicId === legacyIds[9]),
      "unpublished legacy export disappears from listOwnerExports",
    );
  } finally {
    db.ctx = origCtxFn;
  }

  db.as(bob.userId);
  assert.deepEqual(
    await db.run(pub.listOwnerExports, {}),
    { items: [], hasMore: false, nextCursor: null },
    "other users cannot see Alice's active published exports",
  );

  // Route & ExportTab static checks
  const routeSrc = readSource("app/published/[id]/route.ts");
  assert.match(routeSrc, /ID_RE = \/\^\[a-zA-Z0-9_-\]\{8,32\}\$\//);
  const exportTabSrc = readSource("app/canvas-v1/components/inspector/ExportTab.tsx");
  assert.match(exportTabSrc, /publishExport\(\{\s*html:\s*publishHtml\s*\}\)/);
  assert.match(exportTabSrc, /listOwnerExports/);
  assert.match(exportTabSrc, /unpublishExport/);
  assert.match(exportTabSrc, /Unpublish/);
  assert.match(
    exportTabSrc,
    /\?next=\$\{encodeURIComponent\(window\.location\.pathname \+ window\.location\.search\)\}/,
  );
  console.log("[proof:convex-security] 4. publishExport CSPRNG ID, 768 KiB cap, 20/hr rate limit & unpublishExport verified");
}

async function proof5AsyncSnapshotPruning() {
  const projects = await import("../convex/projects");

  const db = new FakeConvex();
  db.autoFlushScheduled = false;
  const alice = seedOwner(db, "alice");

  let snapshotQueriesInWrite = 0;
  const origCtx = db.ctx.bind(db);
  db.ctx = () => {
    const c = origCtx();
    const origQuery = c.db.query;
    c.db.query = (table: string) => {
      if (table === "canvasSnapshots") snapshotQueriesInWrite++;
      return origQuery(table);
    };
    return c;
  };

  // Revisions 1..20 via saveCanvasForUserAgent: zero canvasSnapshots reads, zero scheduled jobs
  for (let rev = 1; rev <= 20; rev++) {
    snapshotQueriesInWrite = 0;
    await db.run(projects.saveCanvasForUserAgent, {
      projectId: alice.projectId,
      actingUserId: alice.userId,
      ...wireState(`r-${rev}`),
      expectedRevision: rev === 1 ? undefined : rev - 1,
      serviceSecret: SECRET,
    });
    assert.equal(snapshotQueriesInWrite, 0, `rev ${rev}: persistCanvasState must not query canvasSnapshots inline`);
    assert.equal(db.scheduled.length, 0);
  }

  // Revision 21: still zero inline canvasSnapshots queries; queues async prune for evictedRevisions: [1]
  snapshotQueriesInWrite = 0;
  await db.run(projects.saveCanvasForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    ...wireState("r-21"),
    expectedRevision: 20,
    serviceSecret: SECRET,
  });
  assert.equal(snapshotQueriesInWrite, 0, "rev 21: zero inline canvasSnapshots queries inside write transaction");
  assert.equal(db.scheduled.length, 1);
  assert.equal(db.scheduled[0]!.name, "projects:pruneCanvasSnapshots");
  assert.deepEqual(db.scheduled[0]!.args.evictedRevisions, [1]);

  const doc21 = db.rows("canvasDocuments")[0]!;
  assert.equal(doc21.snapshotRevisions.length, 20);
  assert.equal(doc21.snapshotRevisions[0], 2);
  assert.equal(doc21.snapshotRevisions[19], 21);
  assert.equal(db.rows("canvasSnapshots").length, 21, "before scheduler flush, 21 rows exist");

  await db.flushScheduled(0);
  assert.equal(db.rows("canvasSnapshots").length, 20, "after async prune flush, 20 newest snapshots remain");
  assert.equal(
    db.rows("canvasSnapshots").some((s) => s.revision === 1),
    false,
  );

  // Untracked snapshot inserted via ensureCanvasSnapshotForUserAgent below the keep watermark IS swept
  // once newer snapshots advance maxEvicted past its revision.
  {
    const dbWatermark = new FakeConvex();
    const carol = seedOwner(dbWatermark, "carol");
    dbWatermark.as(carol.userId);
    for (let rev = 1; rev <= 5; rev++) {
      await dbWatermark.run(projects.saveCanvas, {
        projectId: carol.projectId,
        ...wireState(`u-${rev}`),
        expectedRevision: rev === 1 ? undefined : rev - 1,
      });
    }
    const ensured = await dbWatermark.run(projects.ensureCanvasSnapshotForUserAgent, {
      projectId: carol.projectId,
      actingUserId: carol.userId,
      revision: 5,
      serviceSecret: SECRET,
    });
    assert.deepEqual(ensured, { revision: 5, created: true });
    assert.deepEqual(
      dbWatermark.rows("canvasSnapshots").map((s) => s.revision).sort((a, b) => a - b),
      [1, 5],
      "rev 5 is an untracked snapshot alongside tracked rev 1",
    );

    // Advance 21 agent snapshots (revisions 6..26): rev 25 evicts 1, rev 26 evicts 6 (maxEvicted = 6 >= 5).
    for (let rev = 6; rev <= 26; rev++) {
      await dbWatermark.run(projects.saveCanvasForUserAgent, {
        projectId: carol.projectId,
        actingUserId: carol.userId,
        ...wireState(`a-${rev}`),
        expectedRevision: rev - 1,
        serviceSecret: SECRET,
      });
    }
    const remainingRevs = dbWatermark
      .rows("canvasSnapshots")
      .map((s) => s.revision)
      .sort((a, b) => a - b);
    assert.equal(
      remainingRevs.includes(5),
      false,
      "untracked snapshot at rev 5 below keep watermark is swept once maxEvicted reaches 6",
    );
    assert.deepEqual(
      remainingRevs,
      Array.from({ length: 20 }, (_, i) => i + 7),
      "exact 20 newest snapshots (7..26) remain",
    );
  }

  // Legacy / full-scan fallback (snapshotRevisions omitted, 27 snapshots):
  // Every single pruneCanvasSnapshots tick reads <= 8 (and <= 10) canvasSnapshots rows!
  const dbLegacy = new FakeConvex();
  dbLegacy.autoFlushScheduled = false;
  const bob = seedOwner(dbLegacy, "bob");
  const legacyDocId = dbLegacy.insertRaw("canvasDocuments", {
    ownerId: bob.userId,
    projectId: bob.projectId,
    schemaVersion: 4,
    documentVersion: 27,
    revision: 27,
    state: "{}",
    status: "active",
    lastSavedAt: dbLegacy.now(),
    createdAt: dbLegacy.now(),
    updatedAt: dbLegacy.now(),
    lastSnapshotRevision: 27,
  });
  for (let rev = 1; rev <= 27; rev++) {
    dbLegacy.insertRaw("canvasSnapshots", {
      ownerId: bob.userId,
      projectId: bob.projectId,
      canvasDocumentId: legacyDocId,
      revision: rev,
      state: "{}",
      createdAt: dbLegacy.now(),
    });
  }

  const snapshotReadsPerTick: number[] = [];
  const origLegacyCtx = dbLegacy.ctx.bind(dbLegacy);
  dbLegacy.ctx = () => {
    const tickIdx = snapshotReadsPerTick.length;
    snapshotReadsPerTick.push(0);
    const c = origLegacyCtx();
    const origQuery = c.db.query;
    c.db.query = (table: string) => {
      const qb = origQuery(table);
      if (table !== "canvasSnapshots") return qb;
      const wrapBuilder = (b: any): any => ({
        ...b,
        withIndex: (...args: any[]) => wrapBuilder(b.withIndex(...args)),
        filter: (...args: any[]) => wrapBuilder(b.filter(...args)),
        order: (...args: any[]) => wrapBuilder(b.order(...args)),
        take: async (n: number) => {
          const rows = await b.take(n);
          snapshotReadsPerTick[tickIdx]! += rows.length;
          return rows;
        },
        collect: async () => {
          const rows = await b.collect();
          snapshotReadsPerTick[tickIdx]! += rows.length;
          return rows;
        },
        first: async () => {
          const row = await b.first();
          if (row) snapshotReadsPerTick[tickIdx]! += 1;
          return row;
        },
        unique: async () => {
          const row = await b.unique();
          if (row) snapshotReadsPerTick[tickIdx]! += 1;
          return row;
        },
      });
      return wrapBuilder(qb);
    };
    return c;
  };

  await dbLegacy.run(projects.pruneCanvasSnapshots, { canvasDocumentId: legacyDocId });
  assert.equal(dbLegacy.scheduled.length, 1, "first scan batch schedules continuation");
  assert.ok(
    snapshotReadsPerTick[0]! <= 8,
    `first tick must read <= 8 snapshots, read ${snapshotReadsPerTick[0]}`,
  );

  await dbLegacy.flushScheduled(0);
  assert.ok(snapshotReadsPerTick.length >= 4, "walks across scheduled scan + delete continuations");
  for (const [idx, count] of snapshotReadsPerTick.entries()) {
    assert.ok(count <= 10, `pruneCanvasSnapshots tick ${idx + 1} read ${count} snapshots (cap is 10)`);
  }
  assert.equal(dbLegacy.rows("canvasSnapshots").length, 20, "continuations finish pruning to 20 newest");
  assert.deepEqual(
    dbLegacy.rows("canvasSnapshots").map((s) => s.revision).sort((a, b) => a - b),
    Array.from({ length: 20 }, (_, i) => i + 8),
  );
  assert.deepEqual(
    dbLegacy.rows("canvasDocuments")[0]!.snapshotRevisions,
    Array.from({ length: 20 }, (_, i) => i + 8),
    "legacy document backfills snapshotRevisions once scan reaches 20",
  );
  console.log("[proof:convex-security] 5. O(1)-read snapshotRevisions, <=10-read scan ticks, and untracked watermark sweep verified");
}

async function proof6MaintenanceCronsAndBoundedQueries() {
  const maintenance = await import("../convex/maintenance");
  const waitlist = await import("../convex/waitlist");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const time = Date.now();
  const HOUR = 3_600_000;
  const DAY = 86_400_000;

  // Seed expired vs live OAuth codes, grants + spent tokens, orphan spent tokens, clients, presence
  const expCode = db.insertRaw("oauthCodes", {
    codeHash: "exp-code",
    clientId: "c1",
    userId: alice.userId,
    redirectUri: "http://localhost/cb",
    codeChallenge: "ch",
    expiresAt: time - HOUR - 1_000,
  });
  const liveCode = db.insertRaw("oauthCodes", {
    codeHash: "live-code",
    clientId: "c1",
    userId: alice.userId,
    redirectUri: "http://localhost/cb",
    codeChallenge: "ch",
    expiresAt: time + 60_000,
  });

  const expGrant = db.insertRaw("oauthGrants", {
    userId: alice.userId,
    clientId: "c1",
    clientName: "Client",
    accessTokenHash: "ah1",
    accessExpiresAt: time - 2 * DAY,
    refreshTokenHash: "rh1",
    refreshExpiresAt: time - DAY - 1_000,
    createdAt: time - 32 * DAY,
  });
  const expGrantSpent = db.insertRaw("oauthSpentRefreshTokens", {
    tokenHash: "spent-of-exp-grant",
    grantId: expGrant,
    spentAt: time - 2 * DAY,
  });
  const liveGrant = db.insertRaw("oauthGrants", {
    userId: alice.userId,
    clientId: "c1",
    clientName: "Client",
    accessTokenHash: "ah2",
    accessExpiresAt: time + HOUR,
    refreshTokenHash: "rh2",
    refreshExpiresAt: time + 10 * DAY,
    createdAt: time - DAY,
  });
  const liveGrantRecentSpent = db.insertRaw("oauthSpentRefreshTokens", {
    tokenHash: "recent-spent",
    grantId: liveGrant,
    spentAt: time - DAY,
  });
  const orphanSpent = db.insertRaw("oauthSpentRefreshTokens", {
    tokenHash: "orphan-old-spent",
    grantId: "oauthGrants:nonexistent",
    spentAt: time - 31 * DAY - 5_000,
  });

  const unusedOldClient = db.insertRaw("oauthClients", {
    clientId: "unused-old",
    clientName: "Unused",
    redirectUris: ["http://localhost/cb"],
    createdAt: time - 30 * DAY - 5_000,
  });
  const usedOldClient = db.insertRaw("oauthClients", {
    clientId: "used-old",
    clientName: "Used",
    redirectUris: ["http://localhost/cb"],
    createdAt: time - 60 * DAY,
    lastUsedAt: time - 5 * DAY,
  });
  const unusedFreshClient = db.insertRaw("oauthClients", {
    clientId: "unused-fresh",
    clientName: "Fresh",
    redirectUris: ["http://localhost/cb"],
    createdAt: time - 2 * DAY,
  });

  const expPresence = db.insertRaw("canvasPresence", {
    projectId: alice.projectId,
    actor: "agent",
    updatedAt: time - 20 * 60_000,
    expiresAt: time - 600_001,
  });
  const livePresence = db.insertRaw("canvasPresence", {
    projectId: alice.projectId,
    actor: "designer",
    updatedAt: time,
    expiresAt: time + 60_000,
  });

  const purgeRes = await db.run(maintenance.purgeExpiredOAuthAndPresence, {});
  assert.deepEqual(purgeRes, {
    deletedCodes: 1,
    deletedGrants: 1,
    deletedSpentTokens: 2,
    deletedClients: 1,
    deletedPresence: 1,
  });

  assert.equal(db.table("oauthCodes").has(expCode), false);
  assert.equal(db.table("oauthCodes").has(liveCode), true);
  assert.equal(db.table("oauthGrants").has(expGrant), false);
  assert.equal(db.table("oauthGrants").has(liveGrant), true);
  assert.equal(db.table("oauthSpentRefreshTokens").has(expGrantSpent), false);
  assert.equal(db.table("oauthSpentRefreshTokens").has(orphanSpent), false);
  assert.equal(db.table("oauthSpentRefreshTokens").has(liveGrantRecentSpent), true);
  assert.equal(db.table("oauthClients").has(unusedOldClient), false);
  assert.equal(db.table("oauthClients").has(usedOldClient), true);
  assert.equal(db.table("oauthClients").has(unusedFreshClient), true);
  assert.equal(db.table("canvasPresence").has(expPresence), false);
  assert.equal(db.table("canvasPresence").has(livePresence), true);

  // Batch cap check (230 expired codes -> deletes exactly 200)
  for (let i = 0; i < 230; i++) {
    db.insertRaw("oauthCodes", {
      codeHash: `bulk-${i}`,
      clientId: "c1",
      userId: alice.userId,
      redirectUri: "http://localhost/cb",
      codeChallenge: "ch",
      expiresAt: time - 2 * HOUR,
    });
  }
  const bulkRes = await db.run(maintenance.purgeExpiredOAuthAndPresence, {});
  assert.equal(bulkRes.deletedCodes, 200);
  // Drain remaining 30 codes
  await db.run(maintenance.purgeExpiredOAuthAndPresence, {});

  // Shared 200-delete budget across expiredGrants + oauthSpentRefreshTokens:
  // 5 expired grants * 60 spent refresh tokens (2 days old, so step 3 orphan sweep does not touch them) = 305 rows.
  const heavyGrantIds: string[] = [];
  for (let g = 0; g < 5; g++) {
    const gId = db.insertRaw("oauthGrants", {
      userId: alice.userId,
      clientId: "c1",
      clientName: "Heavy",
      accessTokenHash: `heavy-ah-${g}`,
      accessExpiresAt: time - 2 * DAY,
      refreshTokenHash: `heavy-rh-${g}`,
      refreshExpiresAt: time - DAY - 5_000,
      createdAt: time - 5 * DAY,
    });
    heavyGrantIds.push(gId);
    for (let s = 0; s < 60; s++) {
      db.insertRaw("oauthSpentRefreshTokens", {
        tokenHash: `heavy-spent-${g}-${s}`,
        grantId: gId,
        spentAt: time - 2 * DAY,
      });
    }
  }
  const budgetTick1 = await db.run(maintenance.purgeExpiredOAuthAndPresence, {});
  assert.equal(
    budgetTick1.deletedGrants + budgetTick1.deletedSpentTokens,
    200,
    "shared delete budget caps expiredGrants + spentRefreshTokens at 200 per tick",
  );
  // Every deleted grant must have 0 remaining spent tokens (never delete a partially cleaned grant).
  for (const gId of heavyGrantIds) {
    if (!db.table("oauthGrants").has(gId)) {
      const leftover = db.rows("oauthSpentRefreshTokens").filter((r) => r.grantId === gId);
      assert.equal(leftover.length, 0, "deleted grant must have all spent refresh tokens deleted first");
    }
  }
  const budgetTick2 = await db.run(maintenance.purgeExpiredOAuthAndPresence, {});
  assert.equal(budgetTick1.deletedGrants + budgetTick2.deletedGrants, 5, "second tick finishes cleaning remaining heavy grants");

  // Starvation-free oauthClients cleanup via by_last_used_created_at:
  // 205 active old clients (lastUsedAt set) + 5 unused old clients (lastUsedAt undefined).
  const activeOldClientIds: string[] = [];
  for (let i = 0; i < 205; i++) {
    activeOldClientIds.push(
      db.insertRaw("oauthClients", {
        clientId: `active-old-${i}`,
        clientName: "Active Old",
        redirectUris: ["http://localhost/cb"],
        createdAt: time - 90 * DAY,
        lastUsedAt: time - 2 * DAY,
      }),
    );
  }
  const targetUnusedClientIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    targetUnusedClientIds.push(
      db.insertRaw("oauthClients", {
        clientId: `unused-starve-test-${i}`,
        clientName: "Unused Old",
        redirectUris: ["http://localhost/cb"],
        createdAt: time - 45 * DAY,
      }),
    );
  }
  const clientPurgeRes = await db.run(maintenance.purgeExpiredOAuthAndPresence, {});
  assert.equal(clientPurgeRes.deletedClients, 5, "all 5 unused old clients are purged despite 205 older active clients");
  for (const id of targetUnusedClientIds) {
    assert.equal(db.table("oauthClients").has(id), false);
  }
  for (const id of activeOldClientIds) {
    assert.equal(db.table("oauthClients").has(id), true);
  }

  // Rate limit bucket purge via by_window_end across ALL namespaces (including admin/ad-hoc namespaces)
  const allNamespaces = [
    "api",
    "mcp",
    "oauth",
    "agent",
    "publish",
    "waitlist",
    "admin-pinterest-import",
    "engine-runs-post",
    "render-probe",
  ];
  for (const ns of allNamespaces) {
    db.insertRaw("rateLimitBuckets", {
      bucketKey: `${ns}:old`,
      namespace: ns,
      subjectKey: "u1",
      windowStart: time - 2 * DAY,
      windowEnd: time - DAY - 1_000,
      count: 5,
      updatedAt: time - 2 * DAY,
    });
    db.insertRaw("rateLimitBuckets", {
      bucketKey: `${ns}:fresh`,
      namespace: ns,
      subjectKey: "u1",
      windowStart: time - 60_000,
      windowEnd: time + 60_000,
      count: 1,
      updatedAt: time,
    });
  }
  const bucketRes = await db.run(maintenance.purgeExpiredRateLimitBuckets, {});
  assert.equal(bucketRes.deletedBuckets, allNamespaces.length);
  assert.equal(db.rows("rateLimitBuckets").length, allNamespaces.length);
  assert.ok(db.rows("rateLimitBuckets").every((b) => b.bucketKey.endsWith(":fresh")));

  // A busy day leaves more rows than one batch. The job keeps going until none is left.
  for (let i = 0; i < 2 * maintenance.PURGE_BATCH_LIMIT + 1; i++) {
    db.insertRaw("rateLimitBuckets", {
      bucketKey: `mcp:backlog:${i}`,
      namespace: "mcp",
      subjectKey: `user:${i}`,
      windowStart: time - 2 * 60 * 60 * 1000,
      windowEnd: time - 60 * 60 * 1000,
      count: 1,
      updatedAt: time,
    });
  }
  await db.run(maintenance.purgeExpiredRateLimitBuckets, {});
  assert.equal(db.rows("rateLimitBuckets").length, allNamespaces.length, "one run clears a backlog of finished windows");

  // Waitlist count works & static query bounds check
  await db.run(waitlist.add, { serviceSecret: SECRET, email: "a@example.com" });
  assert.equal(await db.run(waitlist.count, {}), 1);

  const cronsSrc = readSource("convex/crons.ts");
  assert.match(cronsSrc, /hours:\s*1[\s\S]*purgeExpiredOAuthAndPresence/);
  assert.match(cronsSrc, /hours:\s*6[\s\S]*purgeExpiredRateLimitBuckets/);
  assert.match(readSource("convex/maintenance.ts"), /withIndex\("by_last_used_created_at"/);
  assert.match(readSource("convex/maintenance.ts"), /withIndex\("by_window_end"/);
  assert.match(readSource("convex/waitlist.ts"), /\.take\(10_000\)/);
  assert.doesNotMatch(readSource("convex/waitlist.ts"), /\.collect\(\)/);
  assert.match(readSource("convex/oauth.ts"), /\.take\(500\)/);
  assert.match(readSource("convex/oauth.ts"), /\.take\(200\)/);
  assert.doesNotMatch(readSource("convex/oauth.ts"), /\.collect\(\)/);
  assert.doesNotMatch(readSource("convex/agentTokens.ts"), /\.collect\(\)/);
  console.log("[proof:convex-security] 6. maintenance crons, shared grant delete budget, & starvation-free indexes verified");
}

async function proof7GenerationRunsDocumentBudget() {
  const gr = await import("../convex/generationRuns");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  db.as(alice.userId);

  // 1. Multi-variant / 4-6 screen run where checkpoint (~380 KiB) + streamed sections (~320 KiB)
  //    + terminal result (~420 KiB) would total > 1.1 MiB unpruned, yet completes cleanly under 900 KiB.
  const runId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen-set",
    input: { prompt: "6-screen SaaS suite" },
    stepKeys: ["buildBrief", "generate", "verify", "persist"],
  });
  await db.run(gr.update, {
    runId,
    status: "running",
    stepKey: "buildBrief",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ brief: "b".repeat(40 * 1024) }) },
  });
  for (let i = 0; i < 4; i++) {
    await db.run(gr.update, {
      runId,
      output: { kind: "section", ref: `section-${i}`, data: JSON.stringify({ index: i, blob: "s".repeat(80 * 1024) }) },
      step: "section-ready",
    });
  }
  await db.run(gr.update, {
    runId,
    stepKey: "generate",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ screens: "g".repeat(380 * 1024) }) },
  });
  await db.run(gr.update, {
    runId,
    output: { kind: "screen", ref: "overview", data: { index: 0 } },
  });
  await db.run(gr.update, {
    runId,
    status: "complete",
    step: "complete",
    result: { target: "editor", kind: "screen-set", json: "r".repeat(420 * 1024) },
  });
  const completed = await db.run(gr.get, { runId });
  assert.equal(completed.status, "complete");
  const completedDoc = db.rows("generationRuns").find((r) => r._id === runId)!;
  const completedBytes = Buffer.byteLength(JSON.stringify(completedDoc), "utf8");
  assert.ok(completedBytes <= 900 * 1024, `completed run doc must stay <= 900 KiB, got ${completedBytes}`);
  assert.ok(
    completed.steps.every((s: any) => s.checkpoint === undefined),
    "terminal complete result strips heavy step checkpoints",
  );
  const genStep = completed.steps.find((s: any) => s.key === "generate");
  assert.equal(genStep.status, "done");
  assert.equal(typeof genStep.endedAt, "number", "compact step metadata/timestamps preserved");
  assert.deepEqual(
    completed.outputs.map((o: any) => o.kind),
    ["screen"],
    "streamed section previews stripped while compact final outputs remain",
  );

  // 2. Complete run with large inline data: reference in input (600 KiB) + 400 KiB result trims inline URLs from input.
  const inlineRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen",
    input: {
      prompt: "Editorial landing",
      references: [{ id: "ref-1", url: `data:image/png;base64,${"A".repeat(600 * 1024)}` }],
    },
    stepKeys: ["generate"],
  });
  await db.run(gr.update, {
    runId: inlineRunId,
    status: "complete",
    result: { target: "editor", kind: "screen", json: "v".repeat(400 * 1024) },
  });
  const inlineDoc = db.rows("generationRuns").find((r) => r._id === inlineRunId)!;
  assert.ok(
    Buffer.byteLength(JSON.stringify(inlineDoc), "utf8") <= 900 * 1024,
    "completed run trims inline data: reference URLs when combined doc exceeds 900 KiB",
  );
  assert.equal(inlineDoc.input.references[0].url, "");

  // 3. Failed run under budget preserves step checkpoints (for resume) while dropping streamed section previews.
  const failedRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen",
    input: { prompt: "Resumable run" },
    stepKeys: ["compileTaste", "generate"],
  });
  await db.run(gr.update, {
    runId: failedRunId,
    stepKey: "compileTaste",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ taste: "saved-taste" }) },
  });
  await db.run(gr.update, {
    runId: failedRunId,
    output: { kind: "section", ref: "section-0", data: JSON.stringify({ index: 0, blob: "p".repeat(60 * 1024) }) },
  });
  await db.run(gr.update, {
    runId: failedRunId,
    status: "failed",
    step: "failed",
    error: "Model overloaded",
    result: { error: "Model overloaded", failedStep: "generate", generationResult: "v6-failed" },
  });
  const failed = await db.run(gr.get, { runId: failedRunId });
  assert.equal(failed.status, "failed");
  assert.equal(failed.outputs.length, 0, "failed run strips streamed section previews");
  assert.ok(
    failed.steps.find((s: any) => s.key === "compileTaste")?.checkpoint?.json?.includes("saved-taste"),
    "failed run under budget preserves done step checkpoints for resume",
  );

  // 4. Oversized result (> 4 MiB) throws RUN_RESULT_TOO_LARGE with zero orphan rows;
  //    genuinely unprunable combined doc (> 900 KiB, e.g. large input + non-section output) throws RUN_DOCUMENT_TOO_LARGE.
  assert.match(
    await db.fails(gr.update, {
      runId: failedRunId,
      status: "complete",
      result: { json: "x".repeat(4 * 1024 * 1024 + 64 * 1024) },
    }),
    /RUN_RESULT_TOO_LARGE/,
  );
  assert.equal(
    db.rows("generationRunCheckpoints").filter((r) => r.runId === failedRunId).length,
    0,
    "rejected > 4 MiB result leaves zero orphan rows in generationRunCheckpoints",
  );
  const unprunableRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen",
    input: { prompt: "z".repeat(700 * 1024) },
    stepKeys: ["generate"],
  });
  assert.match(
    await db.fails(gr.update, {
      runId: unprunableRunId,
      output: { kind: "screen", ref: "oversized-screen", data: "w".repeat(250 * 1024) },
    }),
    /RUN_DOCUMENT_TOO_LARGE/,
  );

  // 4b. Codex P2 round-2 regression: 6 validator-accepted screen trees producing a ~534 KiB
  //     editor result must complete cleanly (stored inline under 750 KiB after checkpoint cleanup)
  //     AND succeed through the Resume path (`claimResume` -> `complete`) + read back via `get`.
  const sixScreens = Array.from({ length: 6 }, (_, idx) => ({
    id: `screen-${idx + 1}`,
    name: `Screen ${idx + 1}`,
    screenRole: idx === 0 ? "overview" : `detail-${idx}`,
    screenPurpose: `Screen ${idx + 1} purpose`,
    pageTree: {
      id: `root-${idx + 1}`,
      type: "frame",
      name: `Root ${idx + 1}`,
      style: { width: 1440, height: 900, background: "#0F172A" },
      children: [
        {
          id: `body-${idx + 1}`,
          type: "text",
          name: "Content",
          content: { text: `screen-${idx + 1}-`.concat("T".repeat(88 * 1024)) },
        },
      ],
    },
  }));
  const sixScreenEditorResult = {
    target: "editor",
    kind: "screen-set",
    json: JSON.stringify({
      kind: "screen-set",
      siteName: "SixScreenSuite",
      variants: sixScreens,
      generationResult: "v6-screens",
      warnings: [],
    }),
  };
  const sixScreenResultBytes = Buffer.byteLength(JSON.stringify(sixScreenEditorResult), "utf8");
  assert.ok(
    sixScreenResultBytes >= 530 * 1024 && sixScreenResultBytes <= 750 * 1024,
    `6-screen editor result fixture should be ~534 KiB (got ${sixScreenResultBytes} bytes)`,
  );

  const sixScreenRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen-set",
    input: { prompt: "6-screen SaaS product suite" },
    stepKeys: ["buildBrief", "compileTaste", "generate", "verify", "persist"],
  });
  await db.run(gr.update, {
    runId: sixScreenRunId,
    status: "running",
    stepKey: "generate",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ kind: "screen-set", screens: sixScreens }) },
  });
  // Simulate a transient failure after checkpointing, then Resume (`claimResume`) -> complete!
  await db.run(gr.update, {
    runId: sixScreenRunId,
    status: "failed",
    step: "failed",
    error: "Transient interruption before finalize",
    result: { error: "Transient interruption before finalize", failedStep: "persist", generationResult: "v6-failed" },
  });
  assert.equal(await db.run(gr.claimResume, { runId: sixScreenRunId }), true, "claimResume claims failed 6-screen run");
  const resumedBeforeComplete = await db.run(gr.get, { runId: sixScreenRunId });
  assert.equal(resumedBeforeComplete.status, "running");
  assert.ok(
    resumedBeforeComplete.steps.find((s: any) => s.key === "generate")?.checkpoint?.json?.includes("screen-6"),
    "resumed 6-screen run retains all 6 checkpointed screens",
  );
  await db.run(gr.update, {
    runId: sixScreenRunId,
    status: "complete",
    step: "complete",
    result: sixScreenEditorResult,
  });
  const sixScreenCompleted = await db.run(gr.get, { runId: sixScreenRunId });
  assert.equal(sixScreenCompleted.status, "complete");
  assert.deepEqual(
    sixScreenCompleted.result,
    sixScreenEditorResult,
    "6-screen ~534 KiB editor result completes and reads back faithfully via generationRuns.get",
  );
  const sixScreenDoc = db.rows("generationRuns").find((r) => r._id === sixScreenRunId)!;
  assert.ok(
    Buffer.byteLength(JSON.stringify(sixScreenDoc), "utf8") <= 900 * 1024,
    "6-screen ~534 KiB completed run doc stays inline and <= 900 KiB",
  );
  assert.equal(sixScreenDoc.resultOffloaded, undefined, "534 KiB result fits inline without offloading");
  assert.equal(
    db.rows("generationRunCheckpoints").filter((r) => r.runId === sixScreenRunId).length,
    0,
    "completed 6-screen run cleans up all step checkpoint rows",
  );

  // 4c. > 900 KiB (~1.05 MiB) multi-screen editor result offloads transparently under `__result__`,
  //     cleans up prior step-checkpoint overflow rows, rehydrates faithfully (including surrogate pairs),
  //     and cleans up `__result__` chunks if later replaced by a small inline result.
  const hugeResultRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen-set",
    input: { prompt: "10-screen enterprise suite" },
    stepKeys: ["buildBrief", "generate", "verify", "persist"],
  });
  // First create an offloaded step checkpoint so we verify terminal completion cleans it up.
  await db.run(gr.update, {
    runId: hugeResultRunId,
    status: "running",
    stepKey: "generate",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ screens: "c".repeat(950 * 1024) }) },
  });
  assert.ok(
    db.rows("generationRunCheckpoints").some((r) => r.runId === hugeResultRunId && r.stepKey === "generate"),
    "precondition: generate step checkpoint is offloaded before completion",
  );
  const hugeEditorResult = {
    target: "editor",
    kind: "screen-set",
    json: JSON.stringify({
      kind: "screen-set",
      siteName: "HugeSuite🎨",
      variants: Array.from({ length: 6 }, (_, i) => ({
        id: `huge-${i}`,
        name: `Huge ${i} ✨`,
        body: "H".repeat(175 * 1024),
      })),
    }),
  };
  assert.ok(
    Buffer.byteLength(JSON.stringify(hugeEditorResult), "utf8") > 1000 * 1024,
    "huge multi-screen editor result fixture exceeds 1 MiB",
  );
  await db.run(gr.update, {
    runId: hugeResultRunId,
    status: "complete",
    step: "complete",
    result: hugeEditorResult,
  });
  const hugeRunDoc = db.rows("generationRuns").find((r) => r._id === hugeResultRunId)!;
  assert.ok(
    Buffer.byteLength(JSON.stringify(hugeRunDoc), "utf8") <= 900 * 1024,
    "offloaded >1 MiB result keeps generationRuns row small (<= 900 KiB)",
  );
  assert.equal(hugeRunDoc.result, undefined, "offloaded result is omitted inline on generationRuns row");
  assert.equal(hugeRunDoc.resultOffloaded, true, "generationRuns row marks resultOffloaded: true");
  const hugeOffloadRows = db.rows("generationRunCheckpoints").filter((r) => r.runId === hugeResultRunId);
  assert.ok(hugeOffloadRows.length >= 2, `>1 MiB result splits into >= 2 __result__ chunks (got ${hugeOffloadRows.length})`);
  assert.ok(
    hugeOffloadRows.every((r) => r.stepKey === "__result__"),
    "terminal completion cleans up step checkpoint overflow rows, leaving ONLY __result__ chunks",
  );
  for (const row of hugeOffloadRows) {
    assert.ok(
      Buffer.byteLength(JSON.stringify(row), "utf8") <= 900 * 1024,
      "each __result__ chunk row stays safely under 900 KiB",
    );
  }
  const hydratedHuge = await db.run(gr.get, { runId: hugeResultRunId });
  assert.equal(hydratedHuge.status, "complete");
  assert.deepEqual(
    hydratedHuge.result,
    hugeEditorResult,
    "generationRuns.get transparently rehydrates >1 MiB offloaded __result__ (with UTF-8 surrogate pairs)",
  );
  assert.equal(
    (hydratedHuge as Record<string, unknown>).resultOffloaded,
    undefined,
    "internal resultOffloaded flag is never exposed on public RunRecord",
  );

  // Replacing an offloaded result with a small inline result removes all prior __result__ rows.
  const compactResult = { target: "editor", kind: "screen-set", json: JSON.stringify({ compact: true }) };
  await db.run(gr.update, {
    runId: hugeResultRunId,
    status: "complete",
    result: compactResult,
  });
  assert.equal(
    db.rows("generationRunCheckpoints").filter((r) => r.runId === hugeResultRunId).length,
    0,
    "writing a small inline result cleans up prior __result__ overflow chunks",
  );
  assert.deepEqual((await db.run(gr.get, { runId: hugeResultRunId })).result, compactResult);

  // 5. Codex P1 regression: ~940 KiB in-progress checkpoint + ~41 KiB final result (~981 KiB on main)
  //    must NOT fail mid-run; heavy checkpoint offloads into chunked `generationRunCheckpoints`,
  //    round-trips faithfully via `get`, and is cleaned up on terminal completion.
  const largeCkptRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen-set",
    input: { prompt: "Large checkpoint editorial suite" },
    stepKeys: ["buildBrief", "compileTaste", "generate", "verify", "persist"],
  });
  const largeCheckpointPayload = {
    json: JSON.stringify({ screens: "s".repeat(938 * 1024), emoji: "🎨✨" }),
  };
  await db.run(gr.update, {
    runId: largeCkptRunId,
    status: "running",
    stepKey: "generate",
    stepStatus: "done",
    checkpoint: largeCheckpointPayload,
  });
  const largeRunRow = db.rows("generationRuns").find((r) => r._id === largeCkptRunId)!;
  const largeRunRowBytes = Buffer.byteLength(JSON.stringify(largeRunRow), "utf8");
  assert.ok(
    largeRunRowBytes <= 900 * 1024,
    `in-progress run doc with ~940 KiB checkpoint must stay <= 900 KiB via offloading, got ${largeRunRowBytes}`,
  );
  const offloadedRows = db.rows("generationRunCheckpoints").filter((r) => r.runId === largeCkptRunId);
  assert.ok(offloadedRows.length >= 2, `940 KiB checkpoint splits into >= 2 chunk rows, got ${offloadedRows.length}`);
  for (const row of offloadedRows) {
    const chunkBytes = Buffer.byteLength(JSON.stringify(row), "utf8");
    assert.ok(chunkBytes <= 900 * 1024, `each generationRunCheckpoints row must stay <= 900 KiB, got ${chunkBytes}`);
  }
  const hydratedInProgress = await db.run(gr.get, { runId: largeCkptRunId });
  assert.deepEqual(
    hydratedInProgress.steps.find((s: any) => s.key === "generate")?.checkpoint,
    largeCheckpointPayload,
    "generationRuns.get transparently rehydrates chunked ~940 KiB checkpoint (including UTF-8 surrogate pairs)",
  );
  assert.equal(
    hydratedInProgress.steps.find((s: any) => s.key === "generate")?.checkpointOffloaded,
    undefined,
    "internal checkpointOffloaded flag is stripped from public RunRecord",
  );
  const finalResultPayload = { target: "editor", kind: "screen-set", json: "r".repeat(41 * 1024) };
  await db.run(gr.update, {
    runId: largeCkptRunId,
    status: "complete",
    step: "complete",
    result: finalResultPayload,
  });
  const largeCompleted = await db.run(gr.get, { runId: largeCkptRunId });
  assert.equal(largeCompleted.status, "complete");
  assert.deepEqual(largeCompleted.result, finalResultPayload);
  assert.equal(
    db.rows("generationRunCheckpoints").filter((r) => r.runId === largeCkptRunId).length,
    0,
    "terminal complete result cleans up all generationRunCheckpoints rows for the run",
  );

  // 6. > 1 MiB combined in-progress outputs + continuable checkpoint:
  //    strips superseded section outputs, offloads checkpoint while preserving atomic claimContinuation,
  //    keeps offloaded checkpoint resumable on failure, re-inlines when replaced by a small checkpoint,
  //    and rejects truly excessive checkpoints (> 4 MiB) without leaving orphan rows.
  const contRunId = await db.run(gr.create, {
    projectId: alice.projectId,
    kind: "screen-set",
    input: { prompt: "6-screen continuable run" },
    stepKeys: ["buildBrief", "generate"],
  });
  await db.run(gr.update, {
    runId: contRunId,
    status: "running",
    stepKey: "buildBrief",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ brief: "b".repeat(220 * 1024) }) },
  });
  for (let i = 0; i < 4; i++) {
    await db.run(gr.update, {
      runId: contRunId,
      output: { kind: "section", ref: `section-${i}`, data: "p".repeat(80 * 1024) },
    });
  }
  const contCheckpoint = {
    json: JSON.stringify({ partialScreens: "m".repeat(780 * 1024) }),
    continuations: 2,
    token: "cont-large-tok-1",
  };
  await db.run(gr.update, {
    runId: contRunId,
    stepKey: "generate",
    stepStatus: "running",
    checkpoint: contCheckpoint,
  });
  const contRowAfterSave = db.rows("generationRuns").find((r) => r._id === contRunId)!;
  assert.ok(
    Buffer.byteLength(JSON.stringify(contRowAfterSave), "utf8") <= 900 * 1024,
    "continuable > 1 MiB run stays <= 900 KiB via section pruning + checkpoint offloading",
  );
  assert.equal(
    await db.run(gr.claimContinuation, { runId: contRunId, token: "cont-large-tok-1" }),
    true,
    "claimContinuation atomically claims token on offloaded checkpoint",
  );
  assert.equal(
    await db.run(gr.claimContinuation, { runId: contRunId, token: "cont-large-tok-1" }),
    false,
    "replaying claimed continuation token returns false",
  );
  const afterClaim = await db.run(gr.get, { runId: contRunId });
  const afterClaimCkpt = afterClaim.steps.find((s: any) => s.key === "generate")?.checkpoint;
  assert.equal(afterClaimCkpt?.json, contCheckpoint.json, "claimed offloaded checkpoint retains full partial JSON");
  assert.equal(afterClaimCkpt?.continuations, 2, "claimed offloaded checkpoint retains continuations count");
  assert.equal(afterClaimCkpt?.token, undefined, "consumed continuation token never resurrects on rehydration");

  // Failure still preserves offloaded checkpoint for resume
  await db.run(gr.update, {
    runId: contRunId,
    status: "failed",
    step: "failed",
    error: "Upstream 529",
    result: { error: "Upstream 529", failedStep: "generate", generationResult: "v6-failed" },
  });
  const failedOffloaded = await db.run(gr.get, { runId: contRunId });
  assert.equal(failedOffloaded.status, "failed");
  assert.equal(
    failedOffloaded.steps.find((s: any) => s.key === "generate")?.checkpoint?.json,
    contCheckpoint.json,
    "failed run preserves offloaded checkpoint so resume can continue",
  );

  // Replacing an offloaded step checkpoint with a small checkpoint cleans up old overflow rows
  await db.run(gr.update, {
    runId: contRunId,
    status: "running",
    stepKey: "generate",
    stepStatus: "done",
    checkpoint: { json: JSON.stringify({ compact: true }) },
  });
  assert.equal(
    db.rows("generationRunCheckpoints").filter((r) => r.runId === contRunId).length,
    0,
    "replacing an offloaded checkpoint with a small inline one removes stale overflow rows",
  );

  // Genuinely unprunable / oversized (> 4 MiB) checkpoint still throws RUN_DOCUMENT_TOO_LARGE with zero orphan rows
  assert.match(
    await db.fails(gr.update, {
      runId: contRunId,
      stepKey: "generate",
      stepStatus: "running",
      checkpoint: { json: "x".repeat(4 * 1024 * 1024 + 64 * 1024) },
    }),
    /RUN_DOCUMENT_TOO_LARGE/,
  );
  assert.equal(
    db.rows("generationRunCheckpoints").filter((r) => r.runId === contRunId).length,
    0,
    "rejected oversized checkpoint leaves zero orphan rows in generationRunCheckpoints",
  );

  console.log("[proof:convex-security] 7. generationRuns terminal pruning, overflow checkpoint offloading & 1 MiB cap verified");
}

async function proof8AuthUserIdResolutionAndFallback() {
  const authorization = await import("../convex/authorization");
  const providerTokens = await import("../convex/providerTokens");

  const db = new FakeConvex();
  const prevAdminEmails = process.env.CONVEX_ADMIN_EMAILS;
  const prevEncKey = process.env.PROVIDER_TOKEN_ENCRYPTION_KEY;
  process.env.CONVEX_ADMIN_EMAILS = "allowadmin@example.com";
  process.env.PROVIDER_TOKEN_ENCRYPTION_KEY = "proof-provider-encryption-key";

  try {
    // Seed an admin user whose stored tokenIdentifier was rotated by another device/tab ("device-b|...").
    const adminUserId = db.insertRaw("users", {
      name: "Admin",
      email: "admin-role@example.com",
      tokenIdentifier: "device-b|admin-role",
      status: "active",
    });
    db.insertRaw("roles", {
      userId: adminUserId,
      role: "admin",
      source: "manual",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    const memberUserId = db.insertRaw("users", {
      name: "Member",
      email: "member@example.com",
      tokenIdentifier: "device-b|member",
      status: "active",
    });
    const disabledAdminId = db.insertRaw("users", {
      name: "DisabledAdmin",
      email: "allowadmin@example.com",
      emailVerificationTime: db.now(),
      tokenIdentifier: "device-b|disabled-admin",
      status: "disabled",
    });

    // 1. assertAdminIdentity resolves via getAuthUserId(ctx) even when tokenIdentifier rotated.
    db.identity = {
      subject: `${adminUserId}|session-tab-a`,
      tokenIdentifier: "device-a|stale-token",
      email: "admin-role@example.com",
    };
    const resolvedAdmin = await db.run(authorization.assertAdminIdentity, {
      tokenIdentifier: "device-a|stale-token",
      email: "admin-role@example.com",
    });
    assert.deepEqual(resolvedAdmin, { userId: adminUserId });

    // Non-admin user resolved via getAuthUserId still fails with ADMIN_REQUIRED.
    db.identity = {
      subject: `${memberUserId}|session-tab-a`,
      tokenIdentifier: "device-a|stale-member",
      email: "member@example.com",
    };
    assert.match(
      await db.fails(authorization.assertAdminIdentity, {
        tokenIdentifier: "device-a|stale-member",
        email: "member@example.com",
      }),
      /ADMIN_REQUIRED/,
    );

    // Disabled admin user fails with UNAUTHORIZED (never falls back to by_token or grants access).
    db.identity = {
      subject: `${disabledAdminId}|session-tab-a`,
      tokenIdentifier: "device-b|disabled-admin",
      email: "allowadmin@example.com",
    };
    assert.match(
      await db.fails(authorization.assertAdminIdentity, {
        tokenIdentifier: "device-b|disabled-admin",
        email: "allowadmin@example.com",
      }),
      /UNAUTHORIZED/,
    );

    // Project-scoped embed session cannot pass assertAdminIdentity.
    const adminProject = db.insertRaw("projects", {
      ownerId: adminUserId,
      name: "Admin Proj",
      slug: "admin-proj",
      color: "#4B57DB",
      visibility: "private",
      status: "active",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("embedSessionScopes", {
      sessionId: "embed-sess-1",
      userId: adminUserId,
      projectId: adminProject,
      hostKind: "vscode",
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    db.identity = {
      subject: `${adminUserId}|embed-sess-1`,
      tokenIdentifier: "device-a|stale-token",
      email: "admin-role@example.com",
    };
    assert.match(
      await db.fails(authorization.assertAdminIdentity, {
        tokenIdentifier: "device-a|stale-token",
        email: "admin-role@example.com",
      }),
      /ADMIN_REQUIRED/,
    );

    // Legacy by_token fallback still works when ctx.auth has no identity.
    db.identity = null;
    const legacyAdmin = await db.run(authorization.assertAdminIdentity, {
      tokenIdentifier: "device-b|admin-role",
      email: "admin-role@example.com",
    });
    assert.deepEqual(legacyAdmin, { userId: adminUserId });

    // 2. providerTokens.upsertEncrypted & getEncryptedForIdentity resolve via getAuthUserId with rotated tokenIdentifier.
    db.identity = {
      subject: `${memberUserId}|session-tab-a`,
      tokenIdentifier: "device-a|rotated-token",
    };
    await db.run(providerTokens.upsertEncrypted, {
      tokenIdentifier: "device-a|rotated-token",
      provider: "github",
      encryptedAccessToken: "v1:iv:cipher",
      scopes: ["read:user"],
    });
    const fetchedRotated = await db.run(providerTokens.getEncryptedForIdentity, {
      tokenIdentifier: "device-a|rotated-token",
      provider: "github",
    });
    assert.equal(fetchedRotated?.userId, memberUserId);
    assert.equal(fetchedRotated?.encryptedAccessToken, "v1:iv:cipher");

    // Legacy by_token fallback works when ctx.auth has no identity.
    db.identity = null;
    const fetchedLegacy = await db.run(providerTokens.getEncryptedForIdentity, {
      tokenIdentifier: "device-b|member",
      provider: "github",
    });
    assert.equal(fetchedLegacy?.userId, memberUserId);
    assert.equal(fetchedLegacy?.encryptedAccessToken, "v1:iv:cipher");

    // Project-scoped embed session cannot overwrite provider tokens via upsertEncrypted.
    db.identity = {
      subject: `${adminUserId}|embed-sess-1`,
      tokenIdentifier: "device-a|stale-token",
    };
    assert.match(
      await db.fails(providerTokens.upsertEncrypted, {
        tokenIdentifier: "device-a|stale-token",
        provider: "github",
        encryptedAccessToken: "v1:iv:tamper",
        scopes: [],
      }),
      /FORBIDDEN/,
    );

    // Disabled user is rejected by providerTokens.
    db.identity = {
      subject: `${disabledAdminId}|session-tab-a`,
      tokenIdentifier: "device-b|disabled-admin",
    };
    assert.match(
      await db.fails(providerTokens.upsertEncrypted, {
        tokenIdentifier: "device-b|disabled-admin",
        provider: "github",
        encryptedAccessToken: "v1:iv:disabled",
        scopes: [],
      }),
      /USER_NOT_FOUND/,
    );
    assert.equal(
      await db.run(providerTokens.getEncryptedForIdentity, {
        tokenIdentifier: "device-b|disabled-admin",
        provider: "github",
      }),
      null,
    );
  } finally {
    if (prevAdminEmails === undefined) delete process.env.CONVEX_ADMIN_EMAILS;
    else process.env.CONVEX_ADMIN_EMAILS = prevAdminEmails;
    if (prevEncKey === undefined) delete process.env.PROVIDER_TOKEN_ENCRYPTION_KEY;
    else process.env.PROVIDER_TOKEN_ENCRYPTION_KEY = prevEncKey;
  }

  console.log("[proof:convex-security] 8. assertAdminIdentity & providerTokens getAuthUserId + by_token fallback verified");
}

async function main() {
  await proof1ServiceSecretAndAgentGate();
  await proof2AssetStorageIsolation();
  await proof3DesignMemoryIsolation();
  await proof4PublishExportHardening();
  await proof5AsyncSnapshotPruning();
  await proof6MaintenanceCronsAndBoundedQueries();
  await proof7GenerationRunsDocumentBudget();
  await proof8AuthUserIdResolutionAndFallback();
  console.log("proof:convex-security passed (8/8)");
}

main().catch((error) => {
  console.error("proof:convex-security FAILED", error);
  process.exit(1);
});
