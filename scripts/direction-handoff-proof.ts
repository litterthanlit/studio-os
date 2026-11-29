/**
 * Proof gate: Direction (K) <-> Connected MCP Agent Handoff
 *
 * Verifies:
 * 1. Reducer lifecycle (`ADD_AGENT_DIRECTION`, `UPDATE_AGENT_DIRECTION`, `REMOVE_AGENT_DIRECTION`,
 *    `CLEAR_RESOLVED_AGENT_DIRECTIONS`, and `MAX_AGENT_DIRECTIONS` cap).
 * 2. Persistence (`stripCanvasForPersistence`, `normalizeRemoteCanvasState`) and content hash
 *    invalidation (`hashCanvasPersistState`) when directions are added or updated while leaving
 *    legacy states without `agentDirections` untouched.
 * 3. Three-way merge (`mergeCanvasStates`) preserving locally queued directions when an agent
 *    edits an artboard remotely, and adopting remote agent status + `agentNote` updates.
 * 4. Agent summary + brief exposure (`buildCanvasSummary`, `buildAgentDesignBrief`),
 *    `getCanvasDirections` comment enrichment, and `applyCanvasAgentOperations` (`update_direction`
 *    with status transitions, `agentNote`, `actorLabel`, and `resolveComments: true`).
 * 5. MCP tool registry exposes `get_directions` and `update_direction` alongside extension docs.
 * 6. `formatAgentDirectionBrief` produces copyable Markdown handoff output.
 *
 * Run: npm run proof:direction-handoff
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildAgentDesignBrief } from "../lib/agent/agent-design-brief";
import {
  applyCanvasAgentOperations,
  buildCanvasSummary,
  getCanvasDirections,
} from "../lib/agent/canvas-agent-ops";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import {
  formatAgentDirectionBrief,
  isOpenAgentDirection,
} from "../lib/canvas/agent-direction";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import { normalizeRemoteCanvasState, stripCanvasForPersistence } from "../lib/canvas/canvas-convex-sync";
import { mergeCanvasStates } from "../lib/canvas/canvas-merge";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import {
  createEmptyCanvas,
  MAX_AGENT_DIRECTIONS,
  type AgentDirection,
  type NoteItem,
} from "../lib/canvas/unified-canvas-state";

const ROOT = path.resolve(__dirname, "..");

function makeDirection(overrides: Partial<AgentDirection> = {}): AgentDirection {
  const now = new Date("2026-11-29T03:00:00.000Z").toISOString();
  return {
    id: overrides.id ?? "dir-1",
    prompt: overrides.prompt ?? "Tighten hero spacing to 96px and bump headline tracking",
    status: overrides.status ?? "pending",
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

function testReducerLifecycle() {
  let state = createInitialReducerState(createEmptyCanvas());
  const d1 = makeDirection({ id: "dir-1", prompt: "Refine hero spacing" });
  const d2 = makeDirection({ id: "dir-2", prompt: "Fix mobile nav padding" });

  state = canvasReducer(state, { type: "ADD_AGENT_DIRECTION", direction: d1 });
  state = canvasReducer(state, { type: "ADD_AGENT_DIRECTION", direction: d2 });
  assert.equal(state.agentDirections?.length, 2);
  assert.equal(state.agentDirections?.[0]?.id, "dir-2");

  state = canvasReducer(state, {
    type: "UPDATE_AGENT_DIRECTION",
    directionId: "dir-1",
    changes: { status: "done", agentNote: "Updated spacing to 96px" },
  });
  const updated1 = state.agentDirections?.find((d) => d.id === "dir-1");
  assert.equal(updated1?.status, "done");
  assert.equal(updated1?.agentNote, "Updated spacing to 96px");

  // Clear resolved removes done/dismissed while keeping pending/in_progress
  state = canvasReducer(state, { type: "CLEAR_RESOLVED_AGENT_DIRECTIONS" });
  assert.deepEqual(
    state.agentDirections?.map((d) => d.id),
    ["dir-2"],
  );

  // Explicit remove clears last entry cleanly
  state = canvasReducer(state, { type: "REMOVE_AGENT_DIRECTION", directionId: "dir-2" });
  assert.equal(state.agentDirections, undefined);

  // Enforce MAX_AGENT_DIRECTIONS cap
  for (let i = 0; i < MAX_AGENT_DIRECTIONS + 10; i += 1) {
    state = canvasReducer(state, {
      type: "ADD_AGENT_DIRECTION",
      direction: makeDirection({ id: `dir-cap-${i}`, prompt: `Task ${i}` }),
    });
  }
  assert.equal(state.agentDirections?.length, MAX_AGENT_DIRECTIONS);
}

function testPersistenceAndHash() {
  const base = createEmptyCanvas();
  const baseHash = hashCanvasPersistState(base);

  const d1 = makeDirection({ id: "dir-hash-1" });
  const withDirection = { ...base, agentDirections: [d1] };
  const addedHash = hashCanvasPersistState(withDirection);
  assert.notEqual(addedHash, baseHash, "adding a direction must bump persist hash");

  const updatedDirection = {
    ...base,
    agentDirections: [{ ...d1, status: "in_progress" as const, agentNote: "Working on it" }],
  };
  const updatedHash = hashCanvasPersistState(updatedDirection);
  assert.notEqual(updatedHash, addedHash, "updating direction status/note must bump persist hash");

  const stripped = stripCanvasForPersistence(updatedDirection);
  assert.equal(stripped.agentDirections?.[0]?.status, "in_progress");
  const normalized = normalizeRemoteCanvasState(stripped);
  assert.equal(normalized.agentDirections?.[0]?.agentNote, "Working on it");

  // Malformed remote entries are stripped safely
  const sanitizedMalformed = normalizeRemoteCanvasState({
    ...base,
    agentDirections: [{ bad: true }, { id: "valid-1", prompt: "Fix contrast", status: "pending" }],
  });
  assert.equal(sanitizedMalformed.agentDirections?.length, 1);
  assert.equal(sanitizedMalformed.agentDirections?.[0]?.id, "valid-1");
}

function testThreeWayMerge() {
  const dBase = makeDirection({
    id: "dir-shared",
    prompt: "Refine card border radius",
    status: "pending",
    updatedAt: "2026-11-29T01:00:00.000Z",
  });
  const base = { ...createEmptyCanvas(), agentDirections: [dBase] };

  // Designer queues a new local direction while agent updates dBase remotely and moves an item
  const dLocalNew = makeDirection({
    id: "dir-local-new",
    prompt: "Tighten footer spacing",
    updatedAt: "2026-11-29T02:00:00.000Z",
  });
  const local = {
    ...base,
    agentDirections: [dLocalNew, dBase],
  };

  const remote = {
    ...base,
    agentDirections: [
      {
        ...dBase,
        status: "done" as const,
        agentNote: "Set radius to 8px",
        actorLabel: "Cursor",
        updatedAt: "2026-11-29T02:05:00.000Z",
      },
    ],
  };

  const merged = mergeCanvasStates({ base, local, remote });
  const ids = merged.state.agentDirections?.map((d) => d.id) ?? [];
  assert.deepEqual(ids, ["dir-local-new", "dir-shared"]);
  assert.equal(merged.state.agentDirections?.[1]?.status, "done");
  assert.equal(merged.state.agentDirections?.[1]?.agentNote, "Set radius to 8px");
  assert.ok(merged.localChangesKept >= 1, "local queued direction counts as local change kept");
}

function testAgentOpsBriefAndComments() {
  const comment: NoteItem = {
    id: "comment-1",
    kind: "note",
    variant: "comment",
    text: "Header CTA feels too low contrast on dark background",
    color: "#4B57DB",
    x: 120,
    y: 80,
    width: 24,
    height: 24,
    zIndex: 10,
    locked: false,
    author: "Nick",
    resolved: false,
    targetItemId: "frame-hero",
  };

  const dPending = makeDirection({
    id: "dir-cta",
    prompt: "Increase hero CTA contrast and resolve comment",
    targetItemId: "frame-hero",
    targetName: "Hero Frame",
    commentIds: ["comment-1"],
  });

  const canvas = {
    ...createEmptyCanvas(),
    items: [comment],
    agentDirections: [dPending],
  };

  const summary = buildCanvasSummary(canvas);
  assert.equal(summary.pendingDirectionCount, 1);
  assert.equal(summary.pendingDirections[0]?.id, "dir-cta");

  const brief = buildAgentDesignBrief({
    designTokens: defaultDesignTokens(),
    pendingDirections: summary.pendingDirections,
  });
  assert.equal(brief.pendingDirections?.length, 1);
  assert.equal(brief.pendingDirections?.[0]?.prompt, dPending.prompt);

  const briefText = formatAgentDirectionBrief({
    direction: dPending,
    projectId: "proj-123",
    comments: [{ id: comment.id, text: comment.text, author: comment.author }],
  });
  assert.ok(briefText.includes("dir-cta"));
  assert.ok(briefText.includes("Hero Frame"));
  assert.ok(briefText.includes("Header CTA feels too low contrast"));

  const openList = getCanvasDirections(canvas, { status: "open" });
  assert.equal(openList.counts.open, 1);
  assert.equal(openList.directions[0]?.comments.length, 1);
  assert.equal(openList.directions[0]?.comments[0]?.text, comment.text);

  // Agent marks in_progress
  const step1 = applyCanvasAgentOperations(canvas, [
    {
      type: "update_direction",
      directionId: "dir-cta",
      status: "in_progress",
      actorLabel: "Claude Code",
      agentNote: "Inspecting hero button token",
    },
  ]);
  assert.equal(step1.errors.length, 0);
  assert.equal(step1.state.agentDirections?.[0]?.status, "in_progress");
  assert.equal(isOpenAgentDirection(step1.state.agentDirections![0]!), true);

  // Agent marks done + resolves linked comment pins
  const step2 = applyCanvasAgentOperations(step1.state, [
    {
      type: "update_direction",
      directionId: "dir-cta",
      status: "done",
      agentNote: "Switched CTA text to #FFFFFF on #4B57DB",
      resolveComments: true,
    },
  ]);
  assert.equal(step2.errors.length, 0);
  assert.equal(step2.state.agentDirections?.[0]?.status, "done");
  assert.equal(isOpenAgentDirection(step2.state.agentDirections![0]!), false);
  const resolvedComment = step2.state.items.find((i) => i.id === "comment-1") as NoteItem;
  assert.equal(resolvedComment.resolved, true, "resolveComments marks linked pin resolved");
  assert.equal(buildCanvasSummary(step2.state).pendingDirectionCount, 0);

  // Missing direction produces explicit error
  const bad = applyCanvasAgentOperations(step2.state, [
    { type: "update_direction", directionId: "does-not-exist", status: "done" },
  ]);
  assert.equal(bad.applied.length, 0);
  assert.match(bad.errors[0] ?? "", /not found/);
}

function testMcpRegistryAndDocs() {
  const registered = new Set<string>();
  const fakeServer = {
    registerTool: (name: string) => {
      registered.add(name);
    },
  } as unknown as McpServer;

  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.io",
    headers: { Authorization: "Bearer test" },
  }));

  assert.ok(registered.has("get_directions"), "MCP registry exposes get_directions");
  assert.ok(registered.has("update_direction"), "MCP registry exposes update_direction");

  const antigravityReadme = readFileSync(path.join(ROOT, "extensions/antigravity/README.md"), "utf8");
  assert.ok(antigravityReadme.includes("`get_directions`"));
  assert.ok(antigravityReadme.includes("`update_direction`"));

  const composer = readFileSync(
    path.join(ROOT, "app/canvas-v1/components/PromptComposerV2.tsx"),
    "utf8",
  );
  assert.ok(composer.includes("ADD_AGENT_DIRECTION"));
  assert.ok(composer.includes("Send to agent"));
  assert.ok(composer.includes("Copy brief"));
}

testReducerLifecycle();
testPersistenceAndHash();
testThreeWayMerge();
testAgentOpsBriefAndComments();
testMcpRegistryAndDocs();
console.log("proof:direction-handoff passed (5/5)");
