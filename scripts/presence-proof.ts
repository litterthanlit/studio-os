/**
 * Proof gate M2A A.1 (Plan 017) — two-way presence and selection.
 *
 * Covers Convex handlers (on FakeConvex), pure presence helpers, and repo wiring:
 *  1. Designer publish upserts one row with DESIGNER_TTL_MS.
 *  2. Presence mutations never touch canvasDocuments.
 *  3. Only the project owner can publish designer presence.
 *  4. Agent publish enforces serviceSecret and owner access.
 *  5. Agent publish without selection preserves existing selection.
 *  6. listForProject and listForUserAgent return designer + agent rows; wrong secret fails.
 *  7. Caps: 80 nodeIds -> 50; 300-char note -> 200.
 *  8. livePresence filtering and expiry rules.
 *  9. selectionFromCanvasState fallback rules.
 * 10. sameSelection equality rules.
 * 11. describeSelection summaries, missing nodes, and null activeItemId.
 * 12. MCP tool registry registers get_selection and routes select_on_canvas to /api/agent/presence.
 * 13. canvas-client.tsx mounts <CanvasLivePresence.
 * 14. convex/presence.ts does not import or reference canvasDocuments.
 *
 * Run: npm run proof:presence
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret";

const ROOT = path.resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

async function main() {
  const presence = await import("../convex/presence");
  const {
    describeSelection,
    livePresence,
    sameSelection,
    selectionFromCanvasState,
  } = await import("../lib/canvas/live-presence");
  const { applyCanvasAgentOperations } = await import("../lib/agent/canvas-agent-ops");
  const { createEmptyCanvas } = await import("../lib/canvas/unified-canvas-state");

  const db = new FakeConvex();
  const alice = seedOwner(db, "alice");
  const bob = seedOwner(db, "bob");

  // 2 (setup). Seed canvasDocuments row with revision 7 before any presence writes.
  const canvasDocId = db.insertRaw("canvasDocuments", {
    projectId: alice.projectId,
    ownerId: alice.userId,
    schemaVersion: 4,
    revision: 7,
    state: { marker: "unchanged" },
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  const canvasDocBefore = structuredClone(db.table("canvasDocuments").get(canvasDocId));

  // 1. Designer publish upserts one row with DESIGNER_TTL_MS.
  db.as(alice.userId);
  await db.run(presence.publish, {
    projectId: alice.projectId,
    selection: { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-1"] },
  });
  await db.run(presence.publish, {
    projectId: alice.projectId,
    selection: { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-2", "n-3"] },
  });
  const designerRows = db
    .rows("presence")
    .filter((row) => row.projectId === alice.projectId && row.actorKey === `designer:${alice.userId}`);
  assert.equal(designerRows.length, 1, "designer publish upserts exactly one row");
  assert.deepEqual(designerRows[0]?.selection, {
    activeItemId: "art-1",
    itemIds: ["art-1"],
    nodeIds: ["n-2", "n-3"],
  });
  assert.equal(
    designerRows[0]!.expiresAt - designerRows[0]!.updatedAt,
    presence.DESIGNER_TTL_MS,
    "designer row TTL matches DESIGNER_TTL_MS",
  );

  // 3. Only the owner can publish.
  db.as(bob.userId);
  const nonOwnerErr = await db.fails(presence.publish, {
    projectId: alice.projectId,
    selection: { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-1"] },
  });
  assert.match(nonOwnerErr, /PROJECT_FORBIDDEN/);

  // 4. Agent publish needs the secret and the owner.
  db.as(null);
  await db.run(presence.publishForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-secret",
    selection: { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-hero"] },
  });
  const agentRowInitial = db
    .rows("presence")
    .find((row) => row.projectId === alice.projectId && row.actorKey === `agent:${alice.userId}`);
  assert.ok(agentRowInitial, "agent row written");
  assert.equal(agentRowInitial.actorKind, "agent");
  assert.equal(agentRowInitial.expiresAt - agentRowInitial.updatedAt, presence.AGENT_TTL_MS);

  const wrongSecretErr = await db.fails(presence.publishForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "wrong-secret",
  });
  assert.match(wrongSecretErr, /FORBIDDEN/);

  const wrongOwnerErr = await db.fails(presence.publishForUserAgent, {
    projectId: alice.projectId,
    actingUserId: bob.userId,
    serviceSecret: "proof-secret",
  });
  assert.match(wrongOwnerErr, /PROJECT_FORBIDDEN/);

  // 5. Agent publish without a selection keeps the old one.
  await db.run(presence.publishForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-secret",
    note: "tightening the heading",
  });
  const agentRowAfterNote = db
    .rows("presence")
    .find((row) => row.projectId === alice.projectId && row.actorKey === `agent:${alice.userId}`);
  assert.deepEqual(
    agentRowAfterNote?.selection,
    { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-hero"] },
    "omitting selection preserves existing selection",
  );
  assert.equal(agentRowAfterNote?.note, "tightening the heading");

  // 6. Lists.
  db.as(alice.userId);
  const projectList = await db.run(presence.listForProject, { projectId: alice.projectId });
  assert.equal(projectList.length, 2, "listForProject returns designer and agent rows");
  assert.ok(projectList.some((r: { actorKind: string }) => r.actorKind === "designer"));
  assert.ok(projectList.some((r: { actorKind: string }) => r.actorKind === "agent"));

  db.as(null);
  const agentList = await db.run(presence.listForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-secret",
  });
  assert.equal(agentList.length, 2, "listForUserAgent returns designer and agent rows");
  assert.ok(agentList.some((r: { actorKind: string }) => r.actorKind === "designer"));
  assert.ok(agentList.some((r: { actorKind: string }) => r.actorKind === "agent"));

  const listWrongSecretErr = await db.fails(presence.listForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "bad-secret",
  });
  assert.match(listWrongSecretErr, /FORBIDDEN/);

  // 7. Caps (80 nodeIds -> 50; 300-char note -> 200).
  const eightyNodes = Array.from({ length: 80 }, (_, idx) => `node-${idx}`);
  const longNote = "x".repeat(300);
  db.as(alice.userId);
  await db.run(presence.publish, {
    projectId: alice.projectId,
    selection: { activeItemId: "art-1", itemIds: eightyNodes, nodeIds: eightyNodes },
  });
  db.as(null);
  await db.run(presence.publishForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-secret",
    selection: { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: eightyNodes },
    note: longNote,
  });
  const afterCaps = await db.run(presence.listForUserAgent, {
    projectId: alice.projectId,
    actingUserId: alice.userId,
    serviceSecret: "proof-secret",
  });
  const cappedDesigner = afterCaps.find((r: { actorKind: string }) => r.actorKind === "designer");
  const cappedAgent = afterCaps.find((r: { actorKind: string }) => r.actorKind === "agent");
  assert.equal(cappedDesigner.selection.nodeIds.length, 50, "designer nodeIds capped at 50");
  assert.equal(cappedDesigner.selection.itemIds.length, 50, "designer itemIds capped at 50");
  assert.equal(cappedAgent.selection.nodeIds.length, 50, "agent nodeIds capped at 50");
  assert.equal(cappedAgent.note.length, 200, "agent note capped at 200 chars");

  // 2 (assertion). canvasDocuments row is completely untouched after all presence calls.
  const canvasDocAfter = db.table("canvasDocuments").get(canvasDocId);
  assert.deepEqual(canvasDocAfter, canvasDocBefore, "presence never touches canvasDocuments");

  // 8. Pure: livePresence.
  const nowMs = 1_700_000_000_000;
  const expiredAgent = {
    actorKey: "agent:old",
    actorKind: "agent" as const,
    updatedAt: nowMs - 10_000,
    expiresAt: nowMs - 1,
  };
  const liveAgent = {
    actorKey: "agent:live",
    actorKind: "agent" as const,
    updatedAt: nowMs - 5_000,
    expiresAt: nowMs + 60_000,
  };
  const liveDesigner = {
    actorKey: "designer:live",
    actorKind: "designer" as const,
    updatedAt: nowMs - 1_000,
    expiresAt: nowMs + 45_000,
  };
  assert.equal(livePresence([expiredAgent, liveAgent, liveDesigner], "agent", nowMs)?.actorKey, "agent:live");
  assert.equal(livePresence([expiredAgent], "agent", nowMs), null);
  assert.equal(livePresence([liveDesigner], "agent", nowMs), null);
  assert.equal(livePresence(null, "agent", nowMs), null);
  assert.equal(livePresence(undefined, "designer", nowMs), null);

  // 9. Pure: selectionFromCanvasState.
  assert.deepEqual(
    selectionFromCanvasState({
      selectedItemIds: ["art-1"],
      activeItemId: "art-1",
      selectedNodeId: "single",
      selectedNodeIds: ["multi-1", "multi-2"],
    }),
    { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["multi-1", "multi-2"] },
  );
  assert.deepEqual(
    selectionFromCanvasState({
      selectedItemIds: ["art-1"],
      activeItemId: "art-1",
      selectedNodeId: "single",
      selectedNodeIds: [],
    }),
    { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["single"] },
  );
  assert.deepEqual(
    selectionFromCanvasState({
      selectedItemIds: [],
      activeItemId: null,
      selectedNodeId: null,
      selectedNodeIds: [],
    }),
    { activeItemId: null, itemIds: [], nodeIds: [] },
  );

  // 10. Pure: sameSelection.
  const selA = { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-1", "n-2"] };
  const selB = { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-1", "n-2"] };
  const selDiff = { activeItemId: "art-1", itemIds: ["art-1"], nodeIds: ["n-1", "n-3"] };
  assert.equal(sameSelection(selA, selB), true);
  assert.equal(sameSelection(selA, selDiff), false);
  assert.equal(sameSelection(selA, undefined), false);
  assert.equal(sameSelection(undefined, selA), false);

  // 11. Pure: describeSelection.
  const sampleTree = {
    id: "proof-root",
    type: "frame",
    name: "Root",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 24,
      width: 1440,
      height: 900,
      background: "#FAFAF8",
      padding: { top: 48, right: 48, bottom: 48, left: 48 },
    },
    children: [
      {
        id: "proof-hero",
        type: "frame",
        name: "Hero",
        style: { display: "flex", flexDirection: "column", gap: 16 },
        children: [
          {
            id: "proof-title",
            type: "text",
            name: "Title",
            content: { text: "Agent Platform Proof" },
            style: { fontSize: 48, fontWeight: 600 },
          },
        ],
      },
    ],
  };
  const { state: canvasState, errors } = applyCanvasAgentOperations(createEmptyCanvas(), [
    { type: "add_artboard", name: "Proof Screen", breakpoint: "desktop", tree: sampleTree },
  ]);
  assert.equal(errors.length, 0);
  const artboardId = canvasState.items[0]!.id;

  const foundDesc = describeSelection(canvasState, {
    activeItemId: artboardId,
    itemIds: [artboardId],
    nodeIds: ["proof-title"],
  });
  assert.deepEqual(foundDesc.item, { id: artboardId, kind: "artboard", name: "Proof Screen" });
  assert.deepEqual(foundDesc.nodes, [
    {
      nodeId: "proof-title",
      found: true,
      name: "Title",
      type: "text",
      text: "Agent Platform Proof",
      childCount: 0,
    },
  ]);

  const missingDesc = describeSelection(canvasState, {
    activeItemId: artboardId,
    itemIds: [artboardId],
    nodeIds: ["unsaved-node"],
  });
  assert.deepEqual(missingDesc.nodes, [{ nodeId: "unsaved-node", found: false }]);

  const emptyDesc = describeSelection(canvasState, {
    activeItemId: null,
    itemIds: [],
    nodeIds: ["proof-title"],
  });
  assert.deepEqual(emptyDesc, { item: null, nodes: [] });

  // 12. Wiring: MCP tool registry registers get_selection and routes select_on_canvas to /api/agent/presence.
  const registry = readRepoFile("lib/agent/mcp-tool-registry.ts");
  assert.match(registry, /server\.registerTool\(\s*"get_selection"/);
  assert.match(
    registry,
    /server\.registerTool\(\s*"select_on_canvas"[\s\S]*?callStudioApi\(context,\s*"\/api\/agent\/presence"/,
  );

  // 13. Wiring: canvas-client.tsx mounts <CanvasLivePresence.
  const canvasClient = readRepoFile("app/canvas-v1/canvas-client.tsx");
  assert.ok(canvasClient.includes("<CanvasLivePresence"), "canvas-client.tsx mounts <CanvasLivePresence");

  // 14. Wiring: convex/presence.ts does not import or reference canvasDocuments.
  const presenceSource = readRepoFile("convex/presence.ts");
  assert.ok(!presenceSource.includes("canvasDocuments"), "convex/presence.ts must not reference canvasDocuments");

  console.log("[proof:presence] ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
