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

  // ALLOW_SERVICE_AGENT_ACCESS gate on userless *ForAgent vs *ForUserAgent / server mutations
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  db.as(alice.userId);
  await db.run(projects.saveCanvas, { projectId: alice.projectId, ...wireState("init") });

  delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  assert.ok(await db.run(projects.loadCanvasForAgent, { projectId: alice.projectId, serviceSecret: SECRET }));
  assert.ok(await db.run(dm.getSnapshotForAgent, { projectId: alice.projectId, serviceSecret: SECRET }));
  await db.run(ds.getForAgent, { projectId: alice.projectId, serviceSecret: SECRET });
  assert.ok(await db.run(cp.getForAgent, { projectId: alice.projectId, serviceSecret: SECRET }));

  process.env.ALLOW_SERVICE_AGENT_ACCESS = "false";
  try {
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

    // User-scoped *ForUserAgent and non-agent service routes remain allowed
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
    const wl = await db.run(waitlist.add, {
      serviceSecret: SECRET,
      email: "user@example.com",
    });
    assert.equal(wl.ok, true);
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

  // Owner Alice sees all 4 preferences with includeOwnerEvidence: true and can read privHash analysis
  const alicePrefs = await db.run(dm.listPreferences, {
    projectId: aliceSharedProj,
    includeUserScope: true,
    includeOwnerEvidence: true,
  });
  assert.equal(alicePrefs.length, 4);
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

  // Route & ExportTab static checks
  const routeSrc = readSource("app/published/[id]/route.ts");
  assert.match(routeSrc, /ID_RE = \/\^\[a-zA-Z0-9_-\]\{8,32\}\$\//);
  const exportTabSrc = readSource("app/canvas-v1/components/inspector/ExportTab.tsx");
  assert.match(exportTabSrc, /publishExport\(\{\s*html:\s*publishHtml\s*\}\)/);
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

  // Revisions 1..20 via saveCanvasForAgent: zero canvasSnapshots reads, zero scheduled jobs
  for (let rev = 1; rev <= 20; rev++) {
    snapshotQueriesInWrite = 0;
    await db.run(projects.saveCanvasForAgent, {
      projectId: alice.projectId,
      ...wireState(`r-${rev}`),
      expectedRevision: rev === 1 ? undefined : rev - 1,
      serviceSecret: SECRET,
    });
    assert.equal(snapshotQueriesInWrite, 0, `rev ${rev}: persistCanvasState must not query canvasSnapshots inline`);
    assert.equal(db.scheduled.length, 0);
  }

  // Revision 21: still zero inline canvasSnapshots queries; queues async prune for evictedRevisions: [1]
  snapshotQueriesInWrite = 0;
  await db.run(projects.saveCanvasForAgent, {
    projectId: alice.projectId,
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

  // Legacy document fallback (snapshotRevisions omitted, 27 snapshots -> bounded 5-row delete per tick)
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
  await dbLegacy.run(projects.pruneCanvasSnapshots, { canvasDocumentId: legacyDocId });
  assert.equal(dbLegacy.rows("canvasSnapshots").length, 22, "first legacy batch deletes bounded 5 oldest rows");
  assert.equal(dbLegacy.scheduled.length, 1, "schedules continuation batch when >= 5 deleted");

  await dbLegacy.flushScheduled(0);
  assert.equal(dbLegacy.rows("canvasSnapshots").length, 20, "continuation finishes pruning to 20 newest");
  assert.deepEqual(
    dbLegacy.rows("canvasSnapshots").map((s) => s.revision).sort((a, b) => a - b),
    Array.from({ length: 20 }, (_, i) => i + 8),
  );
  console.log("[proof:convex-security] 5. O(1)-read snapshotRevisions + async pruneCanvasSnapshots + legacy fallback verified");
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

  // Rate limit bucket purge across active namespaces ("api", "mcp", "oauth", "agent", "publish", "waitlist")
  const coreNamespaces = ["api", "mcp", "oauth", "agent", "publish", "waitlist"];
  for (const ns of coreNamespaces) {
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
  assert.equal(bucketRes.deletedBuckets, coreNamespaces.length);
  assert.equal(db.rows("rateLimitBuckets").length, coreNamespaces.length);
  assert.ok(db.rows("rateLimitBuckets").every((b) => b.bucketKey.endsWith(":fresh")));

  // Waitlist count works & static query bounds check
  await db.run(waitlist.add, { serviceSecret: SECRET, email: "a@example.com" });
  assert.equal(await db.run(waitlist.count, {}), 1);

  const cronsSrc = readSource("convex/crons.ts");
  assert.match(cronsSrc, /hours:\s*1[\s\S]*purgeExpiredOAuthAndPresence/);
  assert.match(cronsSrc, /hours:\s*6[\s\S]*purgeExpiredRateLimitBuckets/);
  assert.match(readSource("convex/waitlist.ts"), /\.take\(10_000\)/);
  assert.doesNotMatch(readSource("convex/waitlist.ts"), /\.collect\(\)/);
  assert.match(readSource("convex/oauth.ts"), /\.take\(500\)/);
  assert.match(readSource("convex/oauth.ts"), /\.take\(200\)/);
  assert.doesNotMatch(readSource("convex/oauth.ts"), /\.collect\(\)/);
  assert.doesNotMatch(readSource("convex/agentTokens.ts"), /\.collect\(\)/);
  console.log("[proof:convex-security] 6. maintenance crons & bounded queries verified");
}

async function main() {
  await proof1ServiceSecretAndAgentGate();
  await proof2AssetStorageIsolation();
  await proof3DesignMemoryIsolation();
  await proof4PublishExportHardening();
  await proof5AsyncSnapshotPruning();
  await proof6MaintenanceCronsAndBoundedQueries();
  console.log("proof:convex-security passed (6/6)");
}

main().catch((error) => {
  console.error("proof:convex-security FAILED", error);
  process.exit(1);
});
