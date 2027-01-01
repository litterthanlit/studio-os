/**
 * Proof gate — Sprint B, Task B3: Product Shell, Convex `/projects` Sync,
 * Cascade Delete, Profile/Session Hygiene & Route Cleanup.
 *
 * Covers:
 *  1. Convex `projects.deleteProject` + `purgeDeletedProjectBatch` + `inspirationAdmin.viewerAccess`
 *     (owner check, 13-table cascade, project-scoped token/grant revocation, shared `_storage`
 *     blob preservation, multi-tick >120-row purge + same-slug recreation isolation)
 *  2. `deleteProject` (`canvas-v3` keys) & `clearUserSessionStorage` (preserves `editor-theme-preference`)
 *  3. `mergeStudioProjects` deleted-project reconciliation, `resolveStudioProjectTitle`, &
 *     `resolveDisplayProfile` / `readStoredProfile` fallback order (zero "Nick"/"NG")
 *  4. `isPermanentCanvasSaveError` classification (permanent auth/forbidden vs transient)
 *  5. Source, route, dependency & dead-code assertions across `/projects`, `/home`, `/settings`,
 *     `/onboarding`, `/admin/inspiration`, `/share/[id]`, `/privacy`, marketing nav, and X-21
 *
 * Run: npm run proof:shell-b3
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-shell-b3-secret";

const SECRET = "proof-shell-b3-secret";
const root = process.cwd();

function readSource(relPath: string): string {
  return readFileSync(join(root, relPath), "utf8");
}

function collectFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }

  keys(): string[] {
    return Array.from(this.map.keys());
  }
}

async function proof1ConvexCascadeDeleteAndViewerAccess() {
  const projects = await import("../convex/projects");
  const inspirationAdmin = await import("../convex/inspirationAdmin");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  // Give Alice a second project to prove sibling isolation + shared storage blob preservation
  db.as(alice.userId);
  const aliceProject2Id = await db.run<string>(projects.upsertBySlug, {
    slug: "alice-second",
    name: "Alice Second",
    color: "#0D9488",
  });

  // Seed _storage blobs: one exclusive to Project 1, one shared between Project 1 and Project 2
  const exclusiveStorageId = "_storage:exclusive-blob-1";
  const sharedStorageId = "_storage:shared-blob-1";
  db.storage.set(exclusiveStorageId, {
    contentType: "image/png",
    size: 1024,
    url: "https://fake.convex/storage/exclusive-1",
  });
  db.storage.set(sharedStorageId, {
    contentType: "image/png",
    size: 2048,
    url: "https://fake.convex/storage/shared-1",
  });

  // Seed rows across all 13 project-indexed tables for alice.projectId AND aliceProject2Id
  const seedAllProjectChildren = (ownerId: string, projectId: string, tag: string) => {
    const docId = db.insertRaw("canvasDocuments", {
      ownerId,
      projectId,
      schemaVersion: 4,
      documentVersion: 1,
      revision: 1,
      state: "{}",
      status: "active",
      lastSavedAt: db.now(),
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("canvasSnapshots", {
      ownerId,
      projectId,
      canvasDocumentId: docId,
      revision: 1,
      state: "{}",
      createdAt: db.now(),
    });
    db.insertRaw("projectDesignState", {
      ownerId,
      projectId,
      tasteProfile: { summary: tag },
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("generationRuns", {
      ownerId,
      projectId,
      kind: "screen",
      inputHash: `hash-${tag}`,
      status: "complete",
      input: {},
      steps: [],
      progress: [],
      outputs: [],
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("designBriefs", {
      ownerId,
      projectId,
      version: 1,
      brief: { goal: tag },
      createdAt: db.now(),
    });
    db.insertRaw("tasteLayers", {
      ownerId,
      projectId,
      kind: "derived",
      data: {},
      provenance: [],
      updatedAt: db.now(),
    });
    db.insertRaw("preferences", {
      ownerId,
      projectId,
      dimension: "density",
      rule: "compact",
      value: 0.3,
      scope: { level: "project", targetId: projectId },
      evidence: { eventIds: ["e1"], count: 1 },
      confidence: 0.9,
      status: "accepted",
      origin: "human-edit",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("tokenSets", {
      ownerId,
      projectId,
      name: "default",
      tokens: {},
      updatedAt: db.now(),
    });
    db.insertRaw("boards", {
      ownerId,
      projectId,
      name: "Main",
      type: "all",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("references", {
      ownerId,
      projectId,
      imageUrl: "https://example.com/ref.jpg",
      source: "upload",
      tags: [],
      colors: [],
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("shareLinks", {
      ownerId,
      projectId,
      shareId: `share-${tag}`,
      projectName: tag,
      snapshot: [],
      isActive: true,
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("canvasPresence", {
      projectId,
      actor: "designer",
      updatedAt: db.now(),
      expiresAt: db.now() + 60_000,
    });
  };

  seedAllProjectChildren(alice.userId, alice.projectId, "p1");
  seedAllProjectChildren(alice.userId, aliceProject2Id, "p2");

  // Assets: Project 1 has exclusive + shared; Project 2 has shared
  db.insertRaw("assets", {
    ownerId: alice.userId,
    projectId: alice.projectId,
    storageId: exclusiveStorageId,
    url: "https://fake.convex/storage/exclusive-1",
    hash: "h-excl",
    mime: "image/png",
    byteSize: 1024,
    source: "upload",
    createdAt: db.now(),
  });
  db.insertRaw("assets", {
    ownerId: alice.userId,
    projectId: alice.projectId,
    storageId: sharedStorageId,
    url: "https://fake.convex/storage/shared-1",
    hash: "h-shared",
    mime: "image/png",
    byteSize: 2048,
    source: "upload",
    createdAt: db.now(),
  });
  db.insertRaw("assets", {
    ownerId: alice.userId,
    projectId: aliceProject2Id,
    storageId: sharedStorageId,
    url: "https://fake.convex/storage/shared-1",
    hash: "h-shared",
    mime: "image/png",
    byteSize: 2048,
    source: "upload",
    createdAt: db.now(),
  });

  // Agent tokens & OAuth grants: one bound to Project 1, one bound to Project 2, one unscoped
  const tokP1 = db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "P1 Token",
    tokenHash: "th-p1",
    prefix: "sos_live_p1",
    projectId: alice.projectId,
    createdAt: db.now(),
  });
  const tokP2 = db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "P2 Token",
    tokenHash: "th-p2",
    prefix: "sos_live_p2",
    projectId: aliceProject2Id,
    createdAt: db.now(),
  });
  const tokGlobal = db.insertRaw("agentTokens", {
    userId: alice.userId,
    name: "Global Token",
    tokenHash: "th-global",
    prefix: "sos_live_gl",
    createdAt: db.now(),
  });

  const grantP1 = db.insertRaw("oauthGrants", {
    userId: alice.userId,
    clientId: "client-1",
    clientName: "Cursor",
    projectId: alice.projectId,
    accessTokenHash: "ath-p1",
    accessExpiresAt: db.now() + 3600_000,
    refreshTokenHash: "rth-p1",
    refreshExpiresAt: db.now() + 86400_000,
    createdAt: db.now(),
  });
  const spentP1 = db.insertRaw("oauthSpentRefreshTokens", {
    tokenHash: "spent-p1",
    grantId: grantP1,
    spentAt: db.now(),
  });
  const grantP2 = db.insertRaw("oauthGrants", {
    userId: alice.userId,
    clientId: "client-1",
    clientName: "Cursor",
    projectId: aliceProject2Id,
    accessTokenHash: "ath-p2",
    accessExpiresAt: db.now() + 3600_000,
    refreshTokenHash: "rth-p2",
    refreshExpiresAt: db.now() + 86400_000,
    createdAt: db.now(),
  });

  // 1a. Unauthenticated and non-owner rejected
  db.as(null);
  assert.match(
    await db.fails(projects.deleteProject, { projectId: alice.projectId }),
    /UNAUTHENTICATED/,
  );
  db.as(bob.userId);
  assert.match(
    await db.fails(projects.deleteProject, { projectId: alice.projectId }),
    /PROJECT_FORBIDDEN/,
  );

  // 1b. Owner deletes Project 1 -> cascades all 13 child tables, revokes P1 tokens/grants, preserves shared blob & P2
  db.as(alice.userId);
  const delRes = await db.run<{ deleted: boolean }>(projects.deleteProject, {
    projectId: alice.projectId,
  });
  assert.deepEqual(delRes, { deleted: true });

  // Deleting again is an idempotent no-op
  const delAgain = await db.run<{ deleted: boolean }>(projects.deleteProject, {
    projectId: alice.projectId,
  });
  assert.deepEqual(delAgain, { deleted: false });

  // Project 1 row is completely removed (<= 120 child rows drained in-transaction)
  assert.equal(db.table("projects").get(alice.projectId), undefined);

  const childTables = [
    "canvasDocuments",
    "canvasSnapshots",
    "projectDesignState",
    "generationRuns",
    "designBriefs",
    "tasteLayers",
    "preferences",
    "tokenSets",
    "boards",
    "references",
    "shareLinks",
    "canvasPresence",
    "assets",
  ] as const;

  for (const table of childTables) {
    assert.equal(
      db.rows(table).filter((r) => r.projectId === alice.projectId).length,
      0,
      `expected 0 rows for deleted project in ${table}`,
    );
    assert.equal(
      db.rows(table).filter((r) => r.projectId === aliceProject2Id).length,
      1,
      `expected sibling project rows in ${table} to remain untouched`,
    );
  }

  // Exclusive storage blob deleted; shared storage blob preserved because Project 2 still references it!
  assert.equal(db.storage.has(exclusiveStorageId), false, "exclusive blob must be deleted");
  assert.equal(db.storage.has(sharedStorageId), true, "shared blob must be preserved while Project 2 references it");

  // Token & OAuth grant revocation scoped strictly to Project 1
  assert.equal(typeof db.table("agentTokens").get(tokP1)?.revokedAt, "number");
  assert.equal(db.table("agentTokens").get(tokP2)?.revokedAt, undefined);
  assert.equal(db.table("agentTokens").get(tokGlobal)?.revokedAt, undefined);

  assert.equal(typeof db.table("oauthGrants").get(grantP1)?.revokedAt, "number");
  assert.equal(db.table("oauthSpentRefreshTokens").get(spentP1), undefined);
  assert.equal(db.table("oauthGrants").get(grantP2)?.revokedAt, undefined);

  // Audit log written
  assert.ok(
    db.rows("auditLogs").some(
      (log) =>
        log.actorId === alice.userId &&
        log.action === "projects.delete" &&
        log.targetId === alice.projectId,
    ),
    "expected projects.delete audit log entry",
  );

  // listMine & agent queries immediately reject/omit deleted project
  const mineAfterP1 = await db.run<any[]>(projects.listMine, {});
  assert.deepEqual(
    mineAfterP1.map((p) => p._id),
    [aliceProject2Id],
  );
  assert.match(
    await db.fails(projects.loadCanvas, { projectId: alice.projectId }),
    /PROJECT_NOT_FOUND/,
  );
  assert.match(
    await db.fails(projects.loadCanvasForUserAgent, {
      projectId: alice.projectId,
      actingUserId: alice.userId,
      serviceSecret: SECRET,
    }),
    /PROJECT_NOT_FOUND/,
  );

  // Deleting Project 2 afterward now deletes the shared storage blob!
  await db.run(projects.deleteProject, { projectId: aliceProject2Id });
  assert.equal(
    db.storage.has(sharedStorageId),
    false,
    "shared blob must be deleted once last referencing asset row is removed",
  );

  // 1c. Multi-tick large-project (> 120 child rows) + same-slug recreation while async purge is pending
  db.autoFlushScheduled = false;
  const bigProjectId = await db.run<string>(projects.upsertBySlug, {
    slug: "big-brand-system",
    name: "Big Brand System",
    color: "#4B57DB",
  });
  const bigDocId = db.insertRaw("canvasDocuments", {
    ownerId: alice.userId,
    projectId: bigProjectId,
    schemaVersion: 4,
    documentVersion: 1,
    revision: 1,
    state: "{}",
    status: "active",
    lastSavedAt: db.now(),
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  for (let rev = 1; rev <= 150; rev += 1) {
    db.insertRaw("canvasSnapshots", {
      ownerId: alice.userId,
      projectId: bigProjectId,
      canvasDocumentId: bigDocId,
      revision: rev,
      state: "{}",
      createdAt: db.now(),
    });
  }
  for (let i = 0; i < 20; i += 1) {
    db.insertRaw("references", {
      ownerId: alice.userId,
      projectId: bigProjectId,
      imageUrl: `https://example.com/ref-${i}.jpg`,
      source: "upload",
      tags: [],
      colors: [],
      createdAt: db.now(),
      updatedAt: db.now(),
    });
  }

  // Trigger deleteProject without auto-flushing scheduled ticks
  await db.run(projects.deleteProject, { projectId: bigProjectId });
  assert.equal(
    db.table("projects").get(bigProjectId)?.status,
    "deleted",
    "huge project is soft-deleted immediately in first transaction",
  );
  assert.equal(
    db.scheduled.some((j) => j.name.endsWith("purgeDeletedProjectBatch")),
    true,
    "purgeDeletedProjectBatch scheduled for remaining >120 child rows",
  );
  assert.equal((await db.run<any[]>(projects.listMine, {})).length, 0);
  assert.equal(await db.run(projects.getBySlug, { slug: "big-brand-system" }), null);

  // Recreate a project with the EXACT same slug BEFORE async purge runs!
  const recreatedProjectId = await db.run<string>(projects.upsertBySlug, {
    slug: "big-brand-system",
    name: "Big Brand System Reborn",
    color: "#2563EB",
  });
  assert.notEqual(
    recreatedProjectId,
    bigProjectId,
    "upsertBySlug creates a fresh project _id instead of colliding with soft-deleted row",
  );
  seedAllProjectChildren(alice.userId, recreatedProjectId, "reborn");

  // Flush scheduled purge ticks and verify old project + all 171 children are purged while reborn is untouched!
  await db.flushScheduled(0);
  assert.equal(db.table("projects").get(bigProjectId), undefined, "old soft-deleted project row deleted after async purge");
  assert.equal(
    db.rows("canvasSnapshots").filter((r) => r.projectId === bigProjectId).length,
    0,
  );
  assert.equal(
    db.rows("references").filter((r) => r.projectId === bigProjectId).length,
    0,
  );
  assert.equal(db.table("projects").get(recreatedProjectId)?.status, "active");
  assert.equal(
    db.rows("canvasDocuments").filter((r) => r.projectId === recreatedProjectId).length,
    1,
    "recreated project children untouched by old project's async purge",
  );
  assert.equal(
    db.rows("references").filter((r) => r.projectId === recreatedProjectId).length,
    1,
  );
  db.autoFlushScheduled = true;

  // 1d. inspirationAdmin.viewerAccess non-throwing access check
  db.as(null);
  assert.deepEqual(await db.run(inspirationAdmin.viewerAccess, {}), {
    signedIn: false,
    isAdmin: false,
  });
  db.as(alice.userId);
  assert.deepEqual(await db.run(inspirationAdmin.viewerAccess, {}), {
    signedIn: true,
    isAdmin: false,
  });
  db.insertRaw("roles", {
    userId: alice.userId,
    role: "admin",
    source: "manual",
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  assert.deepEqual(await db.run(inspirationAdmin.viewerAccess, {}), {
    signedIn: true,
    isAdmin: true,
  });
}

async function proof2LocalProjectStoreAndSessionClear() {
  const prevWindow = (globalThis as any).window;
  const prevLocalStorage = (globalThis as any).localStorage;
  const storage = new MemoryStorage();
  const dispatchedEvents: string[] = [];
  const events = new EventTarget();

  (globalThis as any).localStorage = storage;
  (globalThis as any).window = {
    localStorage: storage,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: (ev: Event) => {
      dispatchedEvents.push(ev.type);
      return events.dispatchEvent(ev);
    },
  };

  try {
    const store = await import("../lib/project-store");
    let updates = 0;
    const unsubscribe = store.subscribeToProjects(() => updates++);
    const storageChange = (key: string | null) =>
      events.dispatchEvent(Object.assign(new Event("storage"), { key }));
    storageChange("studio-os:canvas-v3:p1");
    assert.equal(updates, 0, "Canvas writes in another tab must not reload the project list");
    storageChange("studio-os:projects");
    storageChange(null);
    assert.equal(updates, 2, "Project updates and storage clears must refresh the list");

    store.saveProject({
      id: "p1",
      name: "Project One",
      brief: "",
      color: "#4B57DB",
      createdAt: "2026-11-25T00:00:00.000Z",
      convexProjectId: "projects:c1",
    });
    assert.equal(updates, 3, "Same-tab saves must refresh the list");
    unsubscribe();
    storageChange("studio-os:projects");
    store.saveProject({
      id: "p2",
      name: "Project Two",
      brief: "",
      color: "#0D9488",
      createdAt: "2026-11-25T00:00:00.000Z",
      convexProjectId: "projects:c2",
    });
    assert.equal(updates, 3, "Unsubscribing must detach both listeners");

    storage.setItem("studio-os:canvas-v3:p1", '{"items":[1]}');
    storage.setItem("studio-os:canvas-v3-sync:p1", '{"revision":3}');
    storage.setItem("studio-os:canvas-conflict-backup:p1", '{"conflicts":[]}');
    storage.setItem("studio-os:references:p1", "[]");
    storage.setItem("studio-os:project-state:p1", '{"notes":"hi"}');
    // Keys stored under convexProjectId as well (e.g. second-device / agent link)
    storage.setItem("studio-os:canvas-v3:projects:c1", '{"items":[1]}');
    storage.setItem("studio-os:canvas-v3-sync:projects:c1", '{"revision":3}');
    storage.setItem("studio-os:canvas-conflict-backup:projects:c1", '{"conflicts":[]}');
    storage.setItem("studio-os:references:projects:c1", "[]");
    storage.setItem("studio-os:project-state:projects:c1", '{"notes":"remote"}');
    storage.setItem("studio-os:canvas-v3:p2", '{"items":[2]}');
    storage.setItem("studio-os:profile", '{"name":"Ada"}');
    storage.setItem("studio-os-tasks", JSON.stringify([
      { id: "t1", text: "Task 1", projectId: "p1", createdAt: "", completed: false },
      { id: "t1c", text: "Task 1 convex", projectId: "projects:c1", createdAt: "", completed: false },
      { id: "t2", text: "Task 2", projectId: "p2", createdAt: "", completed: false },
    ]));
    storage.setItem("studio-os:editor-theme-preference", "dark");
    storage.setItem("unrelated-key", "keep-me");

    store.deleteProject("p1");

    assert.equal(storage.getItem("studio-os:canvas-v3:p1"), null);
    assert.equal(storage.getItem("studio-os:canvas-v3-sync:p1"), null);
    assert.equal(storage.getItem("studio-os:canvas-conflict-backup:p1"), null);
    assert.equal(storage.getItem("studio-os:references:p1"), null);
    assert.equal(storage.getItem("studio-os:project-state:p1"), null);
    assert.equal(storage.getItem("studio-os:canvas-v3:projects:c1"), null);
    assert.equal(storage.getItem("studio-os:canvas-v3-sync:projects:c1"), null);
    assert.equal(storage.getItem("studio-os:canvas-conflict-backup:projects:c1"), null);
    assert.equal(storage.getItem("studio-os:references:projects:c1"), null);
    assert.equal(storage.getItem("studio-os:project-state:projects:c1"), null);
    assert.equal(storage.getItem("studio-os:canvas-v3:p2"), '{"items":[2]}');
    assert.deepEqual(
      store.getProjects().map((p) => p.id),
      ["p2"],
    );
    assert.deepEqual(
      store.getAllTasks().map((t) => t.id),
      ["t2"],
    );

    // Deleting by convexProjectId also cleans both convexProjectId and local slug keys
    store.saveProject({
      id: "p3",
      name: "Project Three",
      brief: "",
      color: "#2563EB",
      createdAt: "2026-11-25T00:00:00.000Z",
      convexProjectId: "projects:c3",
    });
    storage.setItem("studio-os:canvas-v3:p3", '{"items":[3]}');
    storage.setItem("studio-os:canvas-v3:projects:c3", '{"items":[3]}');
    store.deleteProject("projects:c3");
    assert.equal(storage.getItem("studio-os:canvas-v3:p3"), null);
    assert.equal(storage.getItem("studio-os:canvas-v3:projects:c3"), null);
    assert.deepEqual(store.getProjects().map((p) => p.id), ["p2"]);

    store.saveProject({
      id: "starter-canvas", name: "Starter Canvas", brief: "", color: "#222222",
      createdAt: "2026-11-25T00:00:00.000Z",
    });
    const sampleRemoved = store.localProjectRemovalCheck("starter-canvas")!;
    assert.equal(sampleRemoved(), false);
    dispatchedEvents.length = 0;
    store.clearUserSessionStorage();

    assert.equal(sampleRemoved(), true, "Sign-out must stop a pending write from an open sample tab");
    assert.equal(storage.getItem("studio-os:projects"), null);
    assert.equal(storage.getItem("studio-os:profile"), null);
    assert.equal(storage.getItem("studio-os:canvas-v3:p2"), null);
    assert.equal(storage.getItem("studio-os-tasks"), null);
    assert.equal(
      storage.getItem("studio-os:editor-theme-preference"),
      "dark",
      "clearUserSessionStorage must preserve studio-os:editor-theme-preference",
    );
    assert.equal(storage.getItem("unrelated-key"), "keep-me");
    assert.ok(dispatchedEvents.includes(store.PROJECTS_UPDATED_EVENT));
    assert.ok(dispatchedEvents.includes("studio-os:profile-updated"));
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
    if (prevLocalStorage === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = prevLocalStorage;
  }
}

async function proof3MergeProjectsAndProfileFallbacks() {
  const { mergeStudioProjects, resolveStudioProjectTitle } = await import("../lib/studio-projects");
  const { readStoredProfile, resolveDisplayProfile } = await import("../lib/profile-store");

  const local = [
    {
      id: "stale-deleted",
      name: "Deleted Remotely",
      brief: "",
      color: "#DC2626",
      createdAt: "2026-03-01T00:00:00.000Z",
      convexProjectId: "projects:deleted123",
    },
    {
      id: "kept-project",
      name: "Kept Local",
      brief: "",
      color: "#4B57DB",
      createdAt: "2026-02-01T00:00:00.000Z",
      convexProjectId: "projects:kept456",
    },
  ];
  const remote = [
    {
      _id: "projects:kept456",
      name: "Kept Remote",
      slug: "kept-project",
      color: "#4B57DB",
      createdAt: Date.parse("2026-02-01T00:00:00.000Z"),
    },
  ];

  // While remote is undefined (initial Convex query in flight), optimistic local convexProjectId items are preserved
  const optimistic = mergeStudioProjects(local, undefined, true);
  assert.equal(optimistic.length, 2);

  // Once remote resolves, local convexProjectId items absent from remote are dropped (not resurrected!)
  const reconciled = mergeStudioProjects(local, remote, true);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0]?.convexProjectId, "projects:kept456");
  assert.equal(reconciled[0]?.name, "Kept Remote");

  // Second-device & agent-link title fallback
  assert.equal(resolveStudioProjectTitle("starter-canvas", null, reconciled), "Studio OS Demo");
  assert.equal(resolveStudioProjectTitle("projects:kept456", null, reconciled), "Kept Remote");
  assert.equal(resolveStudioProjectTitle("kept-project", null, reconciled), "Kept Remote");
  assert.equal(resolveStudioProjectTitle("unknown-id", null, reconciled), "Untitled");

  // Profile resolution order: stored -> user.name -> email prefix -> "Designer" ("D")
  assert.deepEqual(readStoredProfile(), { name: "" });
  assert.deepEqual(
    resolveDisplayProfile("  Maya Lin  ", { name: "Other Name", email: "other@studio.co" }),
    { name: "Maya Lin", initials: "ML" },
  );
  assert.deepEqual(
    resolveDisplayProfile("", { name: "Dieter Rams", email: "dieter@braun.de" }),
    { name: "Dieter Rams", initials: "DR" },
  );
  assert.deepEqual(
    resolveDisplayProfile("   ", { name: "  ", email: "charles.eames@office.com" }),
    { name: "charles.eames", initials: "CE" },
  );
  assert.deepEqual(resolveDisplayProfile("", { name: null, email: null }), {
    name: "Designer",
    initials: "D",
  });
  assert.deepEqual(resolveDisplayProfile("", undefined), {
    name: "Designer",
    initials: "D",
  });
}

async function proof4PermanentSaveErrorGuard() {
  const { isPermanentCanvasSaveError } = await import("../lib/canvas/canvas-context");

  for (const permanentMsg of [
    "PROJECT_FORBIDDEN",
    "[CONVEX M(projects:saveCanvas)] Uncaught Error: PROJECT_FORBIDDEN at handler",
    "Uncaught Error: FORBIDDEN",
    "Uncaught Error: PROJECT_NOT_FOUND",
    "Uncaught Error: UNAUTHENTICATED",
    "UNAUTHORIZED",
  ]) {
    assert.equal(
      isPermanentCanvasSaveError(permanentMsg),
      true,
      `expected permanent save error for: ${permanentMsg}`,
    );
  }

  for (const transientMsg of [
    "Failed to fetch",
    "NetworkError when attempting to fetch resource.",
    "CANVAS_REVISION_CONFLICT",
    "ETIMEDOUT",
    "Server Error: 503 Service Unavailable",
  ]) {
    assert.equal(
      isPermanentCanvasSaveError(transientMsg),
      false,
      `expected transient save error for: ${transientMsg}`,
    );
  }
}

function proof5SourceRouteAndDeadCodeHygiene() {
  // 5a. Zero Acme Rebrand / picsum.photos anywhere in app/(dashboard)/projects/ or app/(dashboard)/home/
  for (const dir of ["app/(dashboard)/projects", "app/(dashboard)/home"]) {
    const files = collectFilesRecursive(join(root, dir));
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      assert.doesNotMatch(content, /Acme Rebrand/, `unexpected Acme Rebrand in ${file}`);
      assert.doesNotMatch(content, /picsum\.photos/, `unexpected picsum.photos in ${file}`);
    }
  }
  const projectsPage = readSource("app/(dashboard)/projects/page.tsx");
  assert.match(projectsPage, /redirect\(["']\/home["']\)/);
  assert.equal(existsSync(join(root, "app/(dashboard)/projects/projects-client.tsx")), false);

  const homeClient = readSource("app/(dashboard)/home/home-client.tsx");
  assert.match(homeClient, /useStudioProjects/);
  assert.match(homeClient, /api\.projects\.deleteProject/);

  // 5b. Zero "Nick" / "NG" defaults across profile-store, home-client, sidebar, settings
  for (const rel of [
    "lib/profile-store.ts",
    "app/(dashboard)/home/home-client.tsx",
    "components/navigation/sidebar.tsx",
    "app/(dashboard)/settings/page.tsx",
  ]) {
    const src = readSource(rel);
    assert.doesNotMatch(src, /["']Nick["']/, `unexpected hardcoded "Nick" in ${rel}`);
    assert.doesNotMatch(src, /["']NG["']/, `unexpected hardcoded "NG" in ${rel}`);
  }

  // 5c. CanvasProvider remount key={projectId}, /onboarding redirect, Settings Lummi removal, Sign-out clear
  const canvasClient = readSource("app/canvas-v1/canvas-client.tsx");
  assert.match(canvasClient, /<CanvasProvider\s+key=\{projectId\}\s+projectId=\{projectId\}>/);

  const onboardingPage = readSource("app/onboarding/page.tsx");
  assert.match(
    onboardingPage,
    /redirect\(["']\/auth\/login\?next=%2Fcanvas%3Fproject%3Dstarter-canvas["']\)/,
  );
  assert.equal(existsSync(join(root, "app/onboarding/onboarding-client.tsx")), false);

  const settingsPage = readSource("app/(dashboard)/settings/page.tsx");
  assert.doesNotMatch(settingsPage, /lummi-key/i);
  assert.doesNotMatch(settingsPage, /Lummi API/);
  assert.doesNotMatch(settingsPage, /#E5E5E0/);

  const accountAuth = readSource("app/(dashboard)/settings/SettingsAccountAuth.tsx");
  assert.match(accountAuth, /clearUserSessionStorage\(\)/);

  // 5d. Unified /home Projects workspace, Modal palette & radii, Admin viewerAccess, Share/Privacy/Marketing nav
  assert.doesNotMatch(homeClient, /Generate Brief/);
  assert.doesNotMatch(homeClient, /Type Explorer/);
  assert.doesNotMatch(homeClient, /\/component-gallery/);
  // The preview backfill needs a projectId prop. Keep the raw id out of visible JSX.
  const home = ts.createSourceFile("home-client.tsx", homeClient, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function checkProjectId(node: ts.Node) {
    if (ts.isJsxExpression(node) && node.expression?.getText(home) === "project.convexProjectId") {
      assert.ok(ts.isJsxAttribute(node.parent) && node.parent.name.getText(home) === "projectId",
        "Home must not display raw project IDs");
    }
    ts.forEachChild(node, checkProjectId);
  }
  checkProjectId(home);
  assert.match(homeClient, /\/canvas\?project=/);

  const modalSrc = readSource("components/new-project-modal.tsx");
  assert.match(modalSrc, /ACCENT_COLORS\s*=\s*\[\s*["']#4B57DB["']/);
  assert.doesNotMatch(modalSrc, /#FF0080/i);
  assert.doesNotMatch(modalSrc, /\brounded-lg\b/);
  assert.match(modalSrc, /\/canvas\?project=/);

  const adminPage = readSource("app/(dashboard)/admin/inspiration/page.tsx");
  assert.match(adminPage, /api\.inspirationAdmin\.viewerAccess/);
  assert.match(adminPage, /Admin access required/);
  assert.doesNotMatch(adminPage, /\brounded-lg\b/);
  assert.doesNotMatch(adminPage, /\brounded-xl\b/);

  const dialogSrc = readSource("components/ui/dialog.tsx");
  assert.match(dialogSrc, /event\.key\s*===\s*["']Escape["']/);
  assert.match(dialogSrc, /surface-overlay/);
  assert.match(dialogSrc, /rounded-dialog/);
  assert.match(dialogSrc, /text-text-primary/);
  assert.match(dialogSrc, /text-text-secondary/);
  assert.doesNotMatch(dialogSrc, /\brounded-md\b/);
  assert.doesNotMatch(dialogSrc, /\btext-gray-400\b/);

  const studioProjectsHookSrc = readSource("hooks/use-studio-projects.ts");
  assert.doesNotMatch(studioProjectsHookSrc, /setProjectConvexId/, "Reading the list must not relink local projects by slug");
  assert.match(
    studioProjectsHookSrc,
    /currentUser\s*===\s*undefined\s*\|\|\s*\(Boolean\(currentUser\)\s*&&\s*remote\s*===\s*undefined\)/,
    "useStudioProjects must keep loading === true while signed in and remote listMine is still undefined",
  );

  assert.match(
    homeClient,
    /const\s*\{\s*projects,\s*signedIn,\s*loading,\s*ownerId:\s*currentOwner,\s*deletions\s*\}\s*=\s*useStudioProjects\(\)/,
    "Home must read projects, sign-in state, pending reads and queued deletions for the current owner",
  );
  assert.match(homeClient, /ownerId !== currentOwner/, "A stale dialog must recheck the project owner");
  assert.match(
    homeClient,
    /if\s*\(\s*projectPendingDelete\.convexProjectId\s*&&\s*convexReady\s*&&\s*signedIn\s*\)/,
    "home-client.tsx must gate remote deleteProjectMutation on signedIn",
  );
  assert.match(
    homeClient,
    /loading\s*&&\s*projects\.length\s*===\s*0/,
  );

  const sharePage = readSource("app/share/[id]/page.tsx");
  assert.doesNotMatch(sharePage, /studioos\.app/);
  assert.match(sharePage, /https:\/\/studio-os\.io/);
  assert.doesNotMatch(sharePage, /\brounded-lg\b/);

  const privacyPage = readSource("app/(marketing)/privacy/page.tsx");
  assert.doesNotMatch(privacyPage, /studio-os\.app/);
  assert.match(privacyPage, /privacy@studio-os\.io/);
  assert.match(privacyPage, /AI inference via Anthropic, Google, and OpenAI/);
  assert.doesNotMatch(privacyPage, /\brounded-lg\b/);

  const cursorSite = readSource("components/marketing-cursor/cursor-site.tsx");
  assert.match(cursorSite, /href="\/auth\/login"/);
  assert.match(cursorSite, /Sign in/);

  // 5e. 12 prototype/test route dirs + marketing-gemini-v3 + 4 X-21 files absent & unused deps uninstalled
  const deletedPaths = [
    "app/gemini-main",
    "app/gemini-v2",
    "app/gemini-v3",
    "app/gemini-v4",
    "app/test-cards",
    "app/test-forms",
    "app/test-interactions",
    "app/test-loading",
    "app/test-mockup",
    "app/test-typography",
    "app/v5",
    "app/(dashboard)/canvas-home",
    "components/marketing-gemini-v3",
    "app/canvas-v1/components/PromptPanel.tsx",
    "app/canvas-v1/components/FloatingPromptPanel.tsx",
    "app/canvas-v1/components/NodeFormatToolbar.tsx",
    "app/(dashboard)/projects/project-room.tsx",
    "app/(dashboard)/projects/projects-client.tsx",
    "app/(dashboard)/brief/brief-client.tsx",
    "app/(dashboard)/type/type-client.tsx",
    "app/(dashboard)/vision/vision-client.tsx",
    "app/(dashboard)/flow/flow-client.tsx",
  ];
  for (const rel of deletedPaths) {
    assert.equal(existsSync(join(root, rel)), false, `expected deleted path to be absent: ${rel}`);
  }

  const pkg = JSON.parse(readSource("package.json")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  for (const removedDep of [
    "@google/genai",
    "react-dropzone",
    "react-syntax-highlighter",
    "@types/react-syntax-highlighter",
    "agentation",
  ]) {
    assert.equal(pkg.dependencies?.[removedDep], undefined, `${removedDep} must not be in dependencies`);
    assert.equal(pkg.devDependencies?.[removedDep], undefined, `${removedDep} must not be in devDependencies`);
  }
}

async function proof6CascadeBoundsAndSignedOutResilience() {
  const projects = await import("../convex/projects");

  const HEAVY_TABLES = new Set([
    "canvasDocuments",
    "canvasSnapshots",
    "generationRuns",
    "projectDesignState",
    "designBriefs",
    "tasteLayers",
    "tokenSets",
    "shareLinks",
  ]);

  function makeHeavyReadCounterCtx(db: FakeConvex) {
    let heavyDocsRead = 0;
    const base = db.ctx();
    const origQuery = base.db.query.bind(base.db);
    base.db.query = (table: string) => {
      const qb = origQuery(table);
      if (!HEAVY_TABLES.has(table)) return qb;
      const wrapBuilder = (b: any): any => ({
        withIndex: (...args: any[]) => wrapBuilder(b.withIndex(...args)),
        filter: (...args: any[]) => wrapBuilder(b.filter(...args)),
        order: (...args: any[]) => wrapBuilder(b.order(...args)),
        take: async (n: number) => {
          const rows = await b.take(n);
          heavyDocsRead += rows.length;
          return rows;
        },
        first: async () => {
          const row = await b.first();
          if (row) heavyDocsRead += 1;
          return row;
        },
        collect: async () => {
          const rows = await b.collect();
          heavyDocsRead += rows.length;
          return rows;
        },
        unique: async () => {
          const row = await b.unique();
          if (row) heavyDocsRead += 1;
          return row;
        },
      });
      return wrapBuilder(qb);
    };
    return {
      ctx: base,
      getHeavyDocsRead: () => heavyDocsRead,
    };
  }

  // 6a. Heavy-row byte-read cap: 1 canvasDocuments + 20 canvasSnapshots + 10 generationRuns
  {
    const db = new FakeConvex();
    db.autoFlushScheduled = false;
    const alice = seedOwner(db, "heavy-owner");
    db.as(alice.userId);

    const docId = db.insertRaw("canvasDocuments", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      schemaVersion: 4,
      documentVersion: 1,
      revision: 20,
      state: "x".repeat(1024),
      status: "active",
      lastSavedAt: db.now(),
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    for (let rev = 1; rev <= 20; rev += 1) {
      db.insertRaw("canvasSnapshots", {
        ownerId: alice.userId,
        projectId: alice.projectId,
        canvasDocumentId: docId,
        revision: rev,
        state: "x".repeat(1024),
        createdAt: db.now(),
      });
    }
    for (let i = 0; i < 10; i += 1) {
      db.insertRaw("generationRuns", {
        ownerId: alice.userId,
        projectId: alice.projectId,
        kind: "screen",
        inputHash: `h-${i}`,
        status: "complete",
        input: {},
        steps: [],
        progress: [],
        outputs: [],
        createdAt: db.now(),
        updatedAt: db.now(),
      });
    }
    for (let i = 0; i < 5; i += 1) {
      db.insertRaw("references", {
        ownerId: alice.userId,
        projectId: alice.projectId,
        imageUrl: `https://example.com/r-${i}.png`,
        source: "upload",
        tags: [],
        colors: [],
        createdAt: db.now(),
        updatedAt: db.now(),
      });
    }

    const tick1 = makeHeavyReadCounterCtx(db);
    const delRes = await (projects.deleteProject as any)._handler(tick1.ctx, {
      projectId: alice.projectId,
    });
    assert.deepEqual(delRes, { deleted: true });
    assert.ok(
      tick1.getHeavyDocsRead() <= 6,
      `Tick 1 must read <= 6 heavy rows, got ${tick1.getHeavyDocsRead()}`,
    );
    assert.equal(db.table("projects").get(alice.projectId)?.status, "deleted");
    assert.equal(
      db.scheduled.some((j) => j.name.endsWith("purgeDeletedProjectBatch")),
      true,
      "purgeDeletedProjectBatch must be scheduled when heavy budget caps Tick 1",
    );
    // Light rows still drained cleanly in Tick 1
    assert.equal(db.rows("references").length, 0);

    // Drain all scheduled purge ticks, verifying EVERY tick reads <= 6 heavy rows
    db.as(null);
    let ticks = 0;
    while (db.scheduled.length > 0 && ticks < 50) {
      const job = db.scheduled.shift()!;
      const tickCounter = makeHeavyReadCounterCtx(db);
      await (projects.purgeDeletedProjectBatch as any)._handler(tickCounter.ctx, job.args);
      assert.ok(
        tickCounter.getHeavyDocsRead() <= 6,
        `Scheduled tick ${ticks + 2} must read <= 6 heavy rows, got ${tickCounter.getHeavyDocsRead()}`,
      );
      ticks += 1;
    }

    assert.equal(db.table("projects").get(alice.projectId), undefined);
    assert.equal(db.rows("canvasDocuments").length, 0);
    assert.equal(db.rows("canvasSnapshots").length, 0);
    assert.equal(db.rows("generationRuns").length, 0);
  }

  // 6a-boundary. Exact 6-heavy-read boundary before a later heavy table (1 doc + 4 snapshots + 1 run + 1 designState)
  {
    const db = new FakeConvex();
    db.autoFlushScheduled = false;
    const alice = seedOwner(db, "boundary-owner");
    db.as(alice.userId);

    const docId = db.insertRaw("canvasDocuments", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      schemaVersion: 4,
      documentVersion: 1,
      revision: 4,
      state: "{}",
      status: "active",
      lastSavedAt: db.now(),
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    for (let rev = 1; rev <= 4; rev += 1) {
      db.insertRaw("canvasSnapshots", {
        ownerId: alice.userId,
        projectId: alice.projectId,
        canvasDocumentId: docId,
        revision: rev,
        state: "{}",
        createdAt: db.now(),
      });
    }
    db.insertRaw("generationRuns", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      kind: "screen",
      inputHash: "h-1",
      status: "complete",
      input: {},
      steps: [],
      progress: [],
      outputs: [],
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.insertRaw("projectDesignState", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      tasteProfile: { summary: "editorial" },
      createdAt: db.now(),
      updatedAt: db.now(),
    });

    const tick1 = makeHeavyReadCounterCtx(db);
    await (projects.deleteProject as any)._handler(tick1.ctx, {
      projectId: alice.projectId,
    });
    assert.ok(tick1.getHeavyDocsRead() <= 6);
    assert.equal(db.scheduled.length, 1);

    await db.flushScheduled(0);
    assert.equal(db.table("projects").get(alice.projectId), undefined);
    assert.equal(db.rows("projectDesignState").length, 0);
  }

  // 6b. Shared spentDeleteBudget <= 200 across multiple oauthGrants while revoking every matching grant
  {
    const db = new FakeConvex();
    const alice = seedOwner(db, "grant-owner");
    db.as(alice.userId);

    const grantIds: string[] = [];
    for (let g = 0; g < 4; g += 1) {
      const grantId = db.insertRaw("oauthGrants", {
        userId: alice.userId,
        clientId: `client-${g}`,
        clientName: "Antigravity",
        projectId: alice.projectId,
        accessTokenHash: `ath-${g}`,
        accessExpiresAt: db.now() + 3600_000,
        refreshTokenHash: `rth-${g}`,
        refreshExpiresAt: db.now() + 86400_000,
        createdAt: db.now(),
      });
      grantIds.push(grantId);
      for (let s = 0; s < 90; s += 1) {
        db.insertRaw("oauthSpentRefreshTokens", {
          tokenHash: `spent-${g}-${s}`,
          grantId,
          spentAt: db.now(),
        });
      }
    }
    assert.equal(db.rows("oauthSpentRefreshTokens").length, 360);

    await db.run(projects.deleteProject, { projectId: alice.projectId });

    for (const grantId of grantIds) {
      assert.equal(
        typeof db.table("oauthGrants").get(grantId)?.revokedAt,
        "number",
        `expected grant ${grantId} to be revoked even after spentDeleteBudget exhausted`,
      );
    }
    const deletedSpent = 360 - db.rows("oauthSpentRefreshTokens").length;
    assert.equal(deletedSpent, 200, `expected spent-token deletes to be capped at 200, got ${deletedSpent}`);
  }

  // 6b2. Paginated by_project revocation: >220 historical user tokens/grants + >120 active project credentials
  // are all revoked across scheduled ticks (and retrying deleteProject is idempotent).
  {
    const db = new FakeConvex();
    const alice = seedOwner(db, "paginated-creds");
    const survivingProjectId = db.insertRaw("projects", {
      ownerId: alice.userId,
      name: "Surviving",
      slug: "surviving",
      visibility: "private",
      status: "active",
      createdAt: db.now(),
      updatedAt: db.now(),
    });
    db.as(alice.userId);

    // Seed an older active project token & grant FIRST (before 220 newer rows for other projects)
    const oldProjectToken = db.insertRaw("agentTokens", {
      userId: alice.userId,
      name: "Old project token",
      tokenHash: "tok-old-proj",
      prefix: "sos_live_old",
      projectId: alice.projectId,
      createdAt: db.now(),
    });
    const oldProjectGrant = db.insertRaw("oauthGrants", {
      userId: alice.userId,
      clientId: "cid-old",
      clientName: "Old Client",
      projectId: alice.projectId,
      accessTokenHash: "acc-old",
      accessExpiresAt: db.now() + 60_000,
      refreshTokenHash: "ref-old",
      refreshExpiresAt: db.now() + 3600_000,
      createdAt: db.now(),
    });
    // Seed 115 more active project tokens (>100 batch size) + 220 newer tokens/grants on survivingProjectId
    const extraProjectTokens: string[] = [];
    for (let i = 0; i < 115; i += 1) {
      extraProjectTokens.push(
        db.insertRaw("agentTokens", {
          userId: alice.userId,
          name: `Proj token ${i}`,
          tokenHash: `tok-proj-${i}`,
          prefix: "sos_live_p",
          projectId: alice.projectId,
          createdAt: db.now(),
        }),
      );
    }
    const survivingTokens: string[] = [];
    for (let i = 0; i < 220; i += 1) {
      survivingTokens.push(
        db.insertRaw("agentTokens", {
          userId: alice.userId,
          name: `Other token ${i}`,
          tokenHash: `tok-other-${i}`,
          prefix: "sos_live_o",
          projectId: survivingProjectId,
          createdAt: db.now(),
        }),
      );
      db.insertRaw("oauthGrants", {
        userId: alice.userId,
        clientId: `cid-other-${i}`,
        clientName: "Other Client",
        projectId: survivingProjectId,
        accessTokenHash: `acc-other-${i}`,
        accessExpiresAt: db.now() + 60_000,
        refreshTokenHash: `ref-other-${i}`,
        refreshExpiresAt: db.now() + 3600_000,
        createdAt: db.now(),
      });
    }

    // Also seed 250 already-revoked tokens/grants on alice.projectId to prove compound by_project_revoked skips them
    for (let i = 0; i < 250; i += 1) {
      db.insertRaw("agentTokens", {
        userId: alice.userId,
        name: `Already revoked ${i}`,
        tokenHash: `tok-revoked-${i}`,
        prefix: "sos_live_r",
        projectId: alice.projectId,
        createdAt: db.now(),
        revokedAt: db.now(),
      });
      db.insertRaw("oauthGrants", {
        userId: alice.userId,
        clientId: `cid-revoked-${i}`,
        clientName: "Revoked Client",
        projectId: alice.projectId,
        accessTokenHash: `acc-revoked-${i}`,
        accessExpiresAt: db.now() + 60_000,
        refreshTokenHash: `ref-revoked-${i}`,
        refreshExpiresAt: db.now() + 3600_000,
        createdAt: db.now(),
        revokedAt: db.now(),
      });
    }

    const usedIndexes: string[] = [];
    const origCtxFn = db.ctx.bind(db);
    db.ctx = () => {
      const c = origCtxFn();
      const origQuery = c.db.query.bind(c.db);
      c.db.query = (table: string) => {
        const qb = origQuery(table);
        if (table === "agentTokens" || table === "oauthGrants") {
          const origWithIndex = qb.withIndex.bind(qb);
          qb.withIndex = (indexName: string, fn?: unknown) => {
            usedIndexes.push(`${table}.${indexName}`);
            return origWithIndex(indexName, fn);
          };
          qb.filter = () => {
            throw new Error(`Unexpected post-index .filter() on ${table}; must use compound by_project_revoked index`);
          };
        }
        return qb;
      };
      return c;
    };

    const firstDel = await db.run<{ deleted: boolean }>(projects.deleteProject, {
      projectId: alice.projectId,
    });
    assert.equal(firstDel.deleted, true);
    const retryDel = await db.run<{ deleted: boolean }>(projects.deleteProject, {
      projectId: alice.projectId,
    });
    assert.equal(retryDel.deleted, false, "retrying deleteProject is idempotent");
    db.ctx = origCtxFn;

    assert.ok(usedIndexes.includes("agentTokens.by_project_revoked"), "agentTokens revocation uses by_project_revoked");
    assert.ok(usedIndexes.includes("oauthGrants.by_project_revoked"), "oauthGrants revocation uses by_project_revoked");
    assert.equal(typeof db.table("agentTokens").get(oldProjectToken)?.revokedAt, "number", "older project token beyond 200-row user window is revoked");
    assert.equal(typeof db.table("oauthGrants").get(oldProjectGrant)?.revokedAt, "number", "older project grant beyond 200-row user window is revoked");
    for (const tid of extraProjectTokens) {
      assert.equal(typeof db.table("agentTokens").get(tid)?.revokedAt, "number", `paginated token ${tid} revoked`);
    }
    assert.equal(db.table("agentTokens").get(survivingTokens[0]!)?.revokedAt, undefined, "surviving project token stays active");
    assert.equal(db.table("projects").get(alice.projectId), undefined, "project row deleted after all credential batches complete");
  }

  // 6c. Missing _storage blob (both system.get -> null AND storage.delete throwing "Storage id not found") does NOT abort deleteProject
  {
    const db = new FakeConvex();
    const alice = seedOwner(db, "blob-owner");
    db.as(alice.userId);

    const missingInSystemId = "_storage:missing-in-system";
    const throwsOnDeleteId = "_storage:throws-on-delete";
    db.storage.set(throwsOnDeleteId, {
      contentType: "image/png",
      size: 512,
      url: "https://fake.convex/storage/throws-on-delete",
    });

    db.insertRaw("assets", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      storageId: missingInSystemId,
      url: "https://fake.convex/storage/missing-in-system",
      hash: "h-miss-1",
      mime: "image/png",
      byteSize: 512,
      source: "upload",
      createdAt: db.now(),
    });
    db.insertRaw("assets", {
      ownerId: alice.userId,
      projectId: alice.projectId,
      storageId: throwsOnDeleteId,
      url: "https://fake.convex/storage/throws-on-delete",
      hash: "h-miss-2",
      mime: "image/png",
      byteSize: 512,
      source: "upload",
      createdAt: db.now(),
    });

    let storageDeleteThrew = false;
    const customCtx = db.ctx();
    customCtx.storage.delete = async (id: string) => {
      if (id === throwsOnDeleteId) {
        storageDeleteThrew = true;
        throw new Error(`Storage id ${id} not found`);
      }
      db.storage.delete(id);
    };

    const res = await (projects.deleteProject as any)._handler(customCtx, {
      projectId: alice.projectId,
    });
    assert.deepEqual(res, { deleted: true });
    assert.equal(storageDeleteThrew, true, "expected storage.delete to throw and be caught safely");
    assert.equal(db.table("projects").get(alice.projectId), undefined);
    assert.equal(db.rows("assets").length, 0);
  }

  // 6d. All 3 preferences statuses (proposed, accepted, rejected) deleted via by_project_status prefix scan
  {
    const db = new FakeConvex();
    const alice = seedOwner(db, "prefs-owner");
    db.as(alice.userId);
    const siblingProjectId = await db.run<string>(projects.upsertBySlug, {
      slug: "prefs-sibling",
      name: "Prefs Sibling",
    });

    for (const status of ["proposed", "accepted", "rejected"] as const) {
      db.insertRaw("preferences", {
        ownerId: alice.userId,
        projectId: alice.projectId,
        dimension: `dim-${status}`,
        rule: `rule-${status}`,
        value: 0.5,
        scope: { level: "project", targetId: alice.projectId },
        evidence: { eventIds: ["e1"], count: 1 },
        confidence: 0.8,
        status,
        origin: "human-edit",
        createdAt: db.now(),
        updatedAt: db.now(),
      });
    }
    db.insertRaw("preferences", {
      ownerId: alice.userId,
      projectId: siblingProjectId,
      dimension: "dim-sibling",
      rule: "rule-sibling",
      value: 0.5,
      scope: { level: "project", targetId: siblingProjectId },
      evidence: { eventIds: ["e2"], count: 1 },
      confidence: 0.8,
      status: "proposed",
      origin: "human-edit",
      createdAt: db.now(),
      updatedAt: db.now(),
    });

    await db.run(projects.deleteProject, { projectId: alice.projectId });
    assert.equal(
      db.rows("preferences").filter((r) => r.projectId === alice.projectId).length,
      0,
      "expected proposed, accepted, and rejected preferences for deleted project to be purged",
    );
    assert.equal(
      db.rows("preferences").filter((r) => r.projectId === siblingProjectId).length,
      1,
    );
  }

  // 6e. Waterfall loading state evaluation across all (configured, currentUser, remote) states
  const computeLoading = (configured: boolean, currentUser: unknown, remote: unknown) =>
    Boolean(configured && (currentUser === undefined || (Boolean(currentUser) && remote === undefined)));

  assert.equal(computeLoading(false, undefined, undefined), false);
  assert.equal(computeLoading(true, undefined, undefined), true);
  assert.equal(computeLoading(true, null, undefined), false, "signed-out user resolves loading immediately");
  assert.equal(
    computeLoading(true, { _id: "users:1" }, undefined),
    true,
    "signed-in user with remote listMine still in flight stays loading === true",
  );
  assert.equal(computeLoading(true, { _id: "users:1" }, []), false);

  // 6f. Long (>80-char) project slugs resolve via getBySlug and client slugify/uniqueProjectSlug cap at <= 80 chars
  {
    const projects = await import("../convex/projects");
    const { slugify, uniqueProjectSlug, saveProject, MAX_PROJECT_SLUG_LENGTH } = await import("../lib/project-store");
    const db = new FakeConvex();
    const alice = seedOwner(db, "alice-longslug");
    db.as(alice.userId);

    const longSlug89 =
      "my-extremely-descriptive-editorial-product-launch-campaign-and-design-system-workspace-v2";
    assert.equal(longSlug89.length, 89);
    const createdId = await db.run<string>(projects.upsertBySlug, {
      slug: longSlug89,
      name: "Long Slug Project",
    });
    const lookedUp = await db.run<any>(projects.getBySlug, { slug: longSlug89 });
    assert.equal(
      lookedUp?._id,
      createdId,
      "getBySlug must resolve an 89-char slug against Convex's 80-char normalized slug",
    );
    assert.equal(lookedUp?.slug.length, 80);

    const clientSlug = slugify(longSlug89);
    assert.ok(clientSlug.length <= MAX_PROJECT_SLUG_LENGTH, `slugify caps at <=80 chars (got ${clientSlug.length})`);
    const mem = new Map<string, string>();
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => void mem.set(k, v),
        removeItem: (k: string) => void mem.delete(k),
      },
      dispatchEvent: () => true,
    };
    try {
      const unique1 = uniqueProjectSlug(longSlug89);
      assert.ok(unique1.length <= MAX_PROJECT_SLUG_LENGTH, `uniqueProjectSlug caps at <=80 chars (got ${unique1.length})`);
      saveProject({
        id: unique1,
        name: "Long Slug 1",
        brief: "",
        color: "#4B57DB",
        createdAt: new Date().toISOString(),
      });
      const unique2 = uniqueProjectSlug(longSlug89);
      assert.notEqual(unique2, unique1);
      assert.ok(
        unique2.length <= MAX_PROJECT_SLUG_LENGTH,
        `suffixed uniqueProjectSlug still stays <=80 chars (got ${unique2.length})`,
      );
    } finally {
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
    }
  }
}

async function main() {
  await proof1ConvexCascadeDeleteAndViewerAccess();
  console.log("  ok 1. Convex deleteProject + purgeDeletedProjectBatch cascade, shared _storage preservation, >120-row multi-tick + same-slug recreation, & viewerAccess");

  await proof2LocalProjectStoreAndSessionClear();
  console.log("  ok 2. project-store deleteProject (dual slug + convexProjectId canvas-v3 keys) & clearUserSessionStorage (preserving editor-theme-preference)");

  await proof3MergeProjectsAndProfileFallbacks();
  console.log("  ok 3. mergeStudioProjects deleted-project reconciliation, second-device titles, & resolveDisplayProfile fallbacks");

  await proof4PermanentSaveErrorGuard();
  console.log("  ok 4. isPermanentCanvasSaveError permanent vs transient classification");

  proof5SourceRouteAndDeadCodeHygiene();
  console.log("  ok 5. Source, route, dialog Escape/dark-mode, admin radii, dead-code (12 prototype routes + X-21), & unused dependency hygiene");

  await proof6CascadeBoundsAndSignedOutResilience();
  console.log("  ok 6. Heavy <=6 byte-read cap, <=200 spent-token cap across grants, missing _storage tolerance, 3-status preferences purge, & waterfall/signed-out guards");

  console.log("\nproof:shell-b3 passed (6/6)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
