/**
 * Proof gate — Plan 017: Two-way Presence & Selection (`get_selection` + live `select_on_canvas`).
 *
 * Verifies:
 * 1. Pure presence & selection helpers (TTL expiry, selection normalization,
 *    node path lookup, target validation, clear semantics).
 * 2. Real Convex `canvasPresence` queries/mutations on FakeConvex:
 *    - Designer & agent upserts (1 row per project+actor, exact TTLs)
 *    - Zero revision bump on `canvasDocuments`
 *    - Auth & serviceSecret enforcement on every query/mutation
 *    - Expired row filtering
 * 3. `convex/schema.ts` defines `canvasPresence` with `by_project` and `by_project_actor`.
 * 4. `app/api/agent/presence/route.ts` follows the security contract
 *    (`authorizeAgentRequest` → `readGuardedJson` with `agentRateLimitSubject` →
 *    `authorizeAgentProjectAccess(req, projectId, preAuth)`).
 * 5. `lib/agent/mcp-tool-registry.ts` registers `get_selection` and routes
 *    `select_on_canvas` to `/api/agent/presence`; editor wires live two-way presence.
 *
 * Run: npx tsx scripts/agent-selection-presence-proof.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-presence-secret";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string): string {
  return readFileSync(join(root, relative), "utf8");
}

async function main() {
  const cp = await import("../convex/canvasPresence");
  const {
    describeCanvasSelectionTarget,
    findDesignNodePath,
    validateCanvasSelectionTarget,
  } = await import("../lib/agent/convex-agent-client");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");

  // ── 1. Pure presence helpers ─────────────────────────────────────────────
  assert.equal(cp.isPresenceExpired(null, 1000), true);
  assert.equal(cp.isPresenceExpired(undefined, 1000), true);
  assert.equal(cp.isPresenceExpired({ expiresAt: 1000 }, 1000), true, "exact boundary counts as expired");
  assert.equal(cp.isPresenceExpired({ expiresAt: 999 }, 1000), true);
  assert.equal(cp.isPresenceExpired({ expiresAt: 1001 }, 1000), false);

  const manyIds = Array.from({ length: 80 }, (_, i) => `node-${i}`);
  const longLabel = "A".repeat(150);
  const norm = cp.normalizePresenceSelection({
    actorLabel: `  ${longLabel}  `,
    activeItemId: " artboard-1 ",
    selectedNodeId: "hero-title",
    selectedNodeIds: ["hero-title", "hero-sub", ...manyIds],
    selectedItemIds: ["artboard-1", "artboard-1", "frame-2"],
  });
  assert.equal(norm.actorLabel?.length, cp.MAX_PRESENCE_ACTOR_LABEL_LENGTH);
  assert.equal(norm.activeItemId, "artboard-1");
  assert.equal(norm.selectedNodeId, "hero-title");
  assert.equal(norm.selectedNodeIds?.length, cp.MAX_PRESENCE_SELECTION_IDS);
  assert.deepEqual(norm.selectedItemIds, ["artboard-1", "frame-2"]);

  const clearedNorm = cp.normalizePresenceSelection({
    actorLabel: null,
    activeItemId: null,
    selectedNodeId: null,
    selectedNodeIds: [],
    selectedItemIds: [],
  });
  assert.equal(clearedNorm.actorLabel, undefined);
  assert.equal(clearedNorm.activeItemId, undefined);
  assert.equal(clearedNorm.selectedNodeId, undefined);
  assert.equal(clearedNorm.selectedNodeIds, undefined);
  assert.equal(clearedNorm.selectedItemIds, undefined);

  // ── 2. Pure node path lookup, selection description, and target validation
  const sampleState = createEmptyCanvas();
  sampleState.items.push({
    id: "artboard-home",
    kind: "artboard",
    x: 100,
    y: 100,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Home",
    pageTree: {
      id: "page-root",
      type: "frame",
      name: "Page",
      style: { display: "flex", flexDirection: "column" },
      children: [
        {
          id: "sec-hero",
          type: "frame",
          name: "Hero",
          style: { display: "flex", flexDirection: "column" },
          children: [
            {
              id: "hero-h1",
              type: "text",
              name: "Headline",
              style: { fontSize: 64 },
              content: { text: "Design systems that stay alive" },
            },
            {
              id: "hero-cta",
              type: "text",
              name: "Primary CTA",
              style: { fontSize: 16 },
              content: { label: "Start building" },
            },
          ],
        },
      ],
    },
  });

  const path = findDesignNodePath((sampleState.items[0] as any).pageTree, "hero-h1");
  assert.ok(path, "expected hero-h1 path to be found");
  assert.deepEqual(
    path.map((n) => n.name),
    ["Page", "Hero", "Headline"],
  );
  assert.equal(findDesignNodePath((sampleState.items[0] as any).pageTree, "missing"), null);

  const described = describeCanvasSelectionTarget(sampleState, {
    activeItemId: "artboard-home",
    selectedNodeId: "hero-h1",
    selectedNodeIds: ["hero-h1", "hero-cta"],
  });
  assert.ok(described, "expected target context");
  assert.equal(described.item?.id, "artboard-home");
  assert.equal(described.item?.name, "Home");
  assert.equal(described.item?.kind, "artboard");
  assert.equal(described.node?.id, "hero-h1");
  assert.equal(described.node?.name, "Headline");
  assert.equal(described.node?.type, "text");
  assert.equal(described.node?.text, "Design systems that stay alive");
  assert.deepEqual(described.path, ["Page", "Hero", "Headline"]);
  assert.equal(described.nodes?.length, 2);

  // Target validation: valid node without activeItemId auto-resolves activeItemId
  const validNodeOnly = validateCanvasSelectionTarget(sampleState, {
    selectedNodeId: "hero-cta",
  });
  assert.equal(validNodeOnly.ok, true);
  if (validNodeOnly.ok) {
    assert.equal(validNodeOnly.cleared, false);
    assert.equal(validNodeOnly.activeItemId, "artboard-home");
    assert.equal(validNodeOnly.selectedNodeId, "hero-cta");
  }

  // Target validation: missing item / node rejected
  const missingItem = validateCanvasSelectionTarget(sampleState, {
    activeItemId: "artboard-nope",
  });
  assert.equal(missingItem.ok, false);
  const missingNode = validateCanvasSelectionTarget(sampleState, {
    activeItemId: "artboard-home",
    selectedNodeId: "node-nope",
  });
  assert.equal(missingNode.ok, false);

  // Target validation: explicit clear accepted
  const clearedTarget = validateCanvasSelectionTarget(sampleState, {
    activeItemId: null,
    selectedNodeId: null,
    selectedNodeIds: [],
    selectedItemIds: [],
  });
  assert.equal(clearedTarget.ok, true);
  if (clearedTarget.ok) {
    assert.equal(clearedTarget.cleared, true);
  }

  // ── 3. Real Convex `canvasPresence` handlers on FakeConvex ───────────────
  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  // Seed a canvasDocuments row at revision 7 to prove selection NEVER bumps it.
  const canvasDocId = db.insertRaw("canvasDocuments", {
    ownerId: alice.userId,
    projectId: alice.projectId,
    schemaVersion: 4,
    documentVersion: 7,
    revision: 7,
    state: { items: [], viewport: { pan: { x: 0, y: 0 }, zoom: 1 } },
    status: "active",
    lastSavedAt: 1000,
    createdAt: 1000,
    updatedAt: 1000,
  });

  // Unauthenticated calls fail
  db.as(null);
  await db.fails(cp.getForProject, { projectId: alice.projectId });
  await db.fails(cp.upsertDesignerSelection, {
    projectId: alice.projectId,
    activeItemId: "artboard-home",
  });

  // Non-owner calls fail on private project
  db.as(bob.userId);
  await db.fails(cp.getForProject, { projectId: alice.projectId });
  await db.fails(cp.upsertDesignerSelection, {
    projectId: alice.projectId,
    activeItemId: "artboard-home",
  });

  // Owner designer selection upsert + deduped single row
  db.as(alice.userId);
  const designerRow1 = await db.run(cp.upsertDesignerSelection, {
    projectId: alice.projectId,
    activeItemId: "artboard-home",
    selectedNodeId: "hero-h1",
    selectedNodeIds: ["hero-h1"],
    selectedItemIds: ["artboard-home"],
  });
  assert.equal(designerRow1.actor, "designer");
  assert.equal(designerRow1.activeItemId, "artboard-home");
  assert.equal(designerRow1.selectedNodeId, "hero-h1");
  assert.equal(
    designerRow1.expiresAt - designerRow1.updatedAt,
    cp.DESIGNER_PRESENCE_TTL_MS,
  );

  const designerRow2 = await db.run(cp.upsertDesignerSelection, {
    projectId: alice.projectId,
    activeItemId: "artboard-home",
    selectedNodeId: "hero-cta",
    selectedNodeIds: ["hero-cta"],
    selectedItemIds: ["artboard-home"],
  });
  assert.equal(designerRow2.selectedNodeId, "hero-cta");
  assert.equal(
    db.rows("canvasPresence").filter((r) => r.actor === "designer").length,
    1,
    "designer presence must upsert a single row per project",
  );

  // Agent auth checks: wrong secret & wrong user rejected
  const secretErr = await db.fails(cp.upsertAgentSelectionForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "wrong-secret",
    activeItemId: "artboard-home",
  });
  assert.match(secretErr, /FORBIDDEN/);

  const wrongUserErr = await db.fails(cp.upsertAgentSelectionForUserAgent, {
    projectId: alice.projectId,
    actingUserId: bob.userId,
    serviceSecret: "proof-presence-secret",
    activeItemId: "artboard-home",
  });
  assert.match(wrongUserErr, /PROJECT_FORBIDDEN/);

  await db.fails(cp.getForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "wrong-secret",
  });
  await db.fails(cp.getForAgent, {
    projectId: alice.projectId,
    serviceSecret: "wrong-secret",
  });
  await db.fails(cp.upsertAgentSelectionForAgent, {
    projectId: alice.projectId,
    serviceSecret: "wrong-secret",
    activeItemId: "artboard-home",
  });

  // Agent upsert for user-agent + exact 90s TTL
  const agentRow = await db.run(cp.upsertAgentSelectionForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-presence-secret",
    actorLabel: "Gemini · Tightening hero",
    activeItemId: "artboard-home",
    selectedNodeId: "hero-h1",
    selectedNodeIds: ["hero-h1"],
  });
  assert.equal(agentRow.actor, "agent");
  assert.equal(agentRow.actorLabel, "Gemini · Tightening hero");
  assert.equal(agentRow.selectedNodeId, "hero-h1");
  assert.equal(
    agentRow.expiresAt - agentRow.updatedAt,
    cp.AGENT_PRESENCE_TTL_MS,
  );

  // Queries return both live designer & agent rows
  const editorView = await db.run(cp.getForProject, { projectId: alice.projectId });
  assert.equal(editorView.designer?.selectedNodeId, "hero-cta");
  assert.equal(editorView.agent?.selectedNodeId, "hero-h1");
  assert.equal(editorView.agent?.actorLabel, "Gemini · Tightening hero");

  const userAgentView = await db.run(cp.getForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-presence-secret",
  });
  assert.equal(userAgentView.designer?.selectedNodeId, "hero-cta");
  assert.equal(userAgentView.agent?.selectedNodeId, "hero-h1");

  process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";
  try {
    const serviceAgentView = await db.run(cp.getForAgent, {
      projectId: alice.projectId,
      serviceSecret: "proof-presence-secret",
    });
    assert.equal(serviceAgentView.designer?.selectedNodeId, "hero-cta");
    assert.equal(serviceAgentView.agent?.selectedNodeId, "hero-h1");

    // Expired row filtering: force agent row into the past
    const storedAgentRow = db.rows("canvasPresence").find((r) => r.actor === "agent");
    assert.ok(storedAgentRow);
    storedAgentRow.expiresAt = Date.now() - 1000;
    const afterExpiry = await db.run(cp.getForProject, { projectId: alice.projectId });
    assert.equal(afterExpiry.agent, null, "expired agent row must be filtered out");
    assert.equal(afterExpiry.designer?.selectedNodeId, "hero-cta");

    // Clear agent selection removes stale ids
    const clearedAgent = await db.run(cp.upsertAgentSelectionForAgent, {
      projectId: alice.projectId,
      serviceSecret: "proof-presence-secret",
      activeItemId: null,
      selectedNodeId: null,
      selectedNodeIds: [],
      selectedItemIds: [],
    });
    assert.equal(clearedAgent.activeItemId, undefined);
    assert.equal(clearedAgent.selectedNodeId, undefined);
  } finally {
    delete process.env.ALLOW_SERVICE_AGENT_ACCESS;
  }

  // Zero revision bump on canvasDocuments
  const storedCanvasDoc = db.table("canvasDocuments").get(canvasDocId);
  assert.ok(storedCanvasDoc);
  assert.equal(storedCanvasDoc.revision, 7, "presence writes must never bump canvasDocuments.revision");
  assert.equal(storedCanvasDoc.updatedAt, 1000, "presence writes must never touch canvasDocuments");

  // ── 4. Schema & static wiring assertions ─────────────────────────────────
  const schemaSrc = read("convex/schema.ts");
  assert.match(schemaSrc, /canvasPresence:\s*defineTable\(/);
  assert.match(schemaSrc, /\.index\("by_project",\s*\["projectId"\]\)/);
  assert.match(schemaSrc, /\.index\("by_project_actor",\s*\["projectId",\s*"actor"\]\)/);

  const presenceConvexSrc = read("convex/canvasPresence.ts");
  assert.doesNotMatch(
    presenceConvexSrc,
    /canvasDocuments/,
    "convex/canvasPresence.ts must never reference canvasDocuments",
  );
  assert.match(presenceConvexSrc, /canReadProject/);
  assert.match(presenceConvexSrc, /canWriteProject/);
  assert.match(presenceConvexSrc, /assertServiceSecret/);
  assert.match(presenceConvexSrc, /requireOwnedProjectForUserAgent/);

  const routeSrc = read("app/api/agent/presence/route.ts");
  const authIdx = routeSrc.indexOf("authorizeAgentRequest(req)");
  const guardIdx = routeSrc.indexOf("readGuardedJson<");
  const projectAuthIdx = routeSrc.indexOf("authorizeAgentProjectAccess(req, projectId, preAuth)");
  assert.ok(authIdx >= 0 && guardIdx > authIdx, "authorizeAgentRequest must precede readGuardedJson");
  assert.ok(projectAuthIdx > guardIdx, "authorizeAgentProjectAccess(req, projectId, preAuth) must follow readGuardedJson");
  assert.match(routeSrc, /namespace:\s*"agent-presence"/);
  assert.match(routeSrc, /subjectKey:\s*agentRateLimitSubject\(preAuth\)/);
  assert.match(routeSrc, /action === "get_selection"/);
  assert.match(routeSrc, /action === "select_on_canvas"/);
  assert.match(routeSrc, /canvasUrl/);

  const canvasRouteSrc = read("app/api/agent/canvas/route.ts");
  assert.match(canvasRouteSrc, /agentSaveAgentSelection/);

  const registrySrc = read("lib/agent/mcp-tool-registry.ts");
  assert.match(registrySrc, /server\.registerTool\(\s*"get_selection"/);
  assert.match(registrySrc, /server\.registerTool\(\s*"select_on_canvas"/);
  const presenceRouteRefs = registrySrc.match(/\/api\/agent\/presence/g) ?? [];
  assert.equal(
    presenceRouteRefs.length,
    2,
    "both get_selection and select_on_canvas must call /api/agent/presence",
  );

  const contextSrc = read("lib/canvas/canvas-context.tsx");
  assert.match(contextSrc, /api\.canvasPresence\.getForProject/);
  assert.match(contextSrc, /api\.canvasPresence\.upsertDesignerSelection/);
  assert.match(contextSrc, /agentPresence:\s*AgentPresenceSelection \| null/);

  const overlaySrc = read("app/canvas-v1/components/AgentSelectionOverlay.tsx");
  assert.match(overlaySrc, /1\.5px dashed #4B57DB/);
  assert.match(overlaySrc, /pointerEvents:\s*"none"/);
  assert.match(overlaySrc, /data-canvas-item-id/);
  assert.match(overlaySrc, /data-node-id/);

  const viewSrc = read("app/canvas-v1/components/UnifiedCanvasView.tsx");
  assert.match(viewSrc, /<AgentSelectionOverlay/);

  console.log("[proof:agent-selection-presence] ok");
}

main().catch((error) => {
  console.error("[proof:agent-selection-presence] FAILED", error);
  process.exit(1);
});
