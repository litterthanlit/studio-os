/**
 * Proof gate: Phase 3A — Extended AgentDirection Brainstorm Model,
 * `&direction=` Deep-Link, True 3-Way Message Merge, Reducer Actions,
 * Atomic `present_visual_options`, and MCP Tool Dispatch.
 *
 * Run: npm run proof:brainstorm-loop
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
  getSavedBrainstormPick,
  type CanvasAgentOperation,
} from "../lib/agent/canvas-agent-ops";
import { buildCanvasUrl, parseCanvasDeepLink } from "../lib/agent/canvas-url";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import { buildCodePreviewSrcDoc } from "../lib/canvas/code-preview-doc";
import {
  MCP_TOOL_COUNTS,
  registerStudioOsMcpTools,
  STUDIO_OS_MCP_INSTRUCTIONS,
} from "../lib/agent/mcp-tool-registry";
import {
  findActiveBrainstormOptionForItem,
  findBrainstormOptionForItem,
  formatAgentDirectionBrief,
  getRequestedVariation,
  takeNewestIdeaArrival,
  isOpenAgentDirection,
  MAX_AGENT_DIRECTIONS,
  MAX_BRAINSTORM_OPTIONS,
  MAX_DIRECTION_ARTIFACTS,
  MAX_DIRECTION_LINKED_IDS,
  MAX_DIRECTION_MESSAGES,
  MAX_DIRECTION_QUESTION_CHARS,
  MAX_DIRECTION_QUESTIONS,
  MAX_DIRECTION_UNDERSTANDING_CHARS,
  MAX_OPTION_SUMMARY_CHARS,
  MAX_OPTION_TITLE_CHARS,
  resolvePickedBrainstormOption,
  sanitizeAgentDirections,
  sanitizeBrainstormOption,
  sanitizeDirectionMessage,
} from "../lib/canvas/agent-direction";
import { getIdeaLinks, IDEA_ROW_GAP } from "../lib/canvas/idea-tree";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import { applyCanvasDocumentWrite } from "../lib/canvas/canvas-document";
import { mergeAgentDirections } from "../lib/canvas/canvas-merge";
import { canvasReducer, createInitialReducerState } from "../lib/canvas/canvas-reducer";
import type { DesignNode } from "../lib/canvas/design-node";
import { resolveSketchWorldRect } from "../lib/canvas/sketch-path";
import {
  createEmptyCanvas,
  type AgentDirection,
  type CodeItem,
  type DirectionMessage,
  type SketchItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";

function makeValidTree(idPrefix: string, headline: string): DesignNode {
  return {
    id: `${idPrefix}-root`,
    type: "frame",
    name: "Page",
    style: {
      display: "flex",
      flexDirection: "column",
      width: 1440,
      background: "#FAFAF8",
      padding: { top: 64, right: 64, bottom: 64, left: 64 },
      gap: 24,
    },
    children: [
      {
        id: `${idPrefix}-hero`,
        type: "frame",
        name: "Hero",
        style: { display: "flex", flexDirection: "column", gap: 12 },
        children: [
          {
            id: `${idPrefix}-title`,
            type: "text",
            name: "Headline",
            content: { text: headline },
            style: { fontSize: 48, fontWeight: 600, foreground: "#1A1A1A" },
          },
        ],
      },
    ],
  };
}

function testSanitizerCapsAndLegacyCompat() {
  // 1. Legacy direction preserves exact backwards-compatible fields
  const legacy = sanitizeAgentDirections([
    {
      id: "legacy-1",
      prompt: "  Tighten footer spacing  ",
      status: "pending",
      createdAt: "2026-11-29T01:00:00.000Z",
      updatedAt: "2026-11-29T01:00:00.000Z",
    },
  ]);
  assert.equal(legacy?.length, 1);
  assert.equal(legacy?.[0]?.kind, undefined);
  assert.equal(legacy?.[0]?.messages, undefined);
  assert.equal(legacy?.[0]?.sketchItemIds, undefined);
  assert.equal(legacy?.[0]?.pickedOptionId, undefined);

  // 2. Open status semantics include options_ready and picked
  for (const status of ["pending", "in_progress", "options_ready", "picked"] as const) {
    assert.equal(
      isOpenAgentDirection({
        id: "d",
        prompt: "p",
        status,
        createdAt: "2026-11-29T00:00:00.000Z",
        updatedAt: "2026-11-29T00:00:00.000Z",
      }),
      true,
      `${status} should be open`,
    );
  }
  for (const status of ["done", "dismissed"] as const) {
    assert.equal(
      isOpenAgentDirection({
        id: "d",
        prompt: "p",
        status,
        createdAt: "2026-11-29T00:00:00.000Z",
        updatedAt: "2026-11-29T00:00:00.000Z",
      }),
      false,
      `${status} should be closed`,
    );
  }

  // 3. Option & message caps and deduplication
  assert.equal(sanitizeBrainstormOption({ id: "", label: "A", title: "T", summary: "S" }), null);
  const longOption = sanitizeBrainstormOption({
    id: "opt-1",
    label: "Option A",
    title: "X".repeat(MAX_OPTION_TITLE_CHARS + 50),
    summary: "Y".repeat(MAX_OPTION_SUMMARY_CHARS + 50),
    tradeoffs: "Z".repeat(MAX_OPTION_SUMMARY_CHARS + 50),
    targetOutput: "code-preview",
    artifactItemId: "code-1",
  });
  assert.ok(longOption);
  assert.equal(longOption.title.length, MAX_OPTION_TITLE_CHARS);
  assert.equal(longOption.summary.length, MAX_OPTION_SUMMARY_CHARS);
  assert.equal(longOption.tradeoffs?.length, MAX_OPTION_SUMMARY_CHARS);

  const overstuffedMsg = sanitizeDirectionMessage({
    id: "m-1",
    role: "agent",
    text: "Comparing directions",
    understanding: "U".repeat(MAX_DIRECTION_UNDERSTANDING_CHARS + 200),
    questions: [
      "Q1",
      "Q1", // duplicate dropped
      "Q2".repeat(MAX_DIRECTION_QUESTION_CHARS),
      "Q3",
      "Q4-exceeds-cap",
    ],
    options: Array.from({ length: MAX_BRAINSTORM_OPTIONS + 3 }, (_, i) => ({
      id: `opt-${i}`,
      label: `Option ${i + 1}`,
      title: `Title ${i + 1}`,
      summary: `Summary ${i + 1}`,
      artifactItemId: `item-${i}`,
    })),
    artifacts: Array.from({ length: MAX_DIRECTION_ARTIFACTS + 3 }, (_, i) => ({
      itemId: `art-${i}`,
      kind: "code",
      label: `Artifact ${i}`,
    })),
    createdAt: "2026-11-29T05:00:00.000Z",
  });
  assert.ok(overstuffedMsg);
  assert.equal(overstuffedMsg.understanding?.length, MAX_DIRECTION_UNDERSTANDING_CHARS);
  assert.equal(overstuffedMsg.questions?.length, MAX_DIRECTION_QUESTIONS);
  assert.equal(overstuffedMsg.questions?.[1]?.length, MAX_DIRECTION_QUESTION_CHARS);
  assert.equal(overstuffedMsg.options?.length, MAX_BRAINSTORM_OPTIONS);
  assert.equal(overstuffedMsg.artifacts?.length, MAX_DIRECTION_ARTIFACTS);

  // 4. Max 40 most-recent messages & max 16 linked IDs
  const manyMessages = Array.from({ length: MAX_DIRECTION_MESSAGES + 12 }, (_, i) => ({
    id: `msg-${i}`,
    role: i % 2 === 0 ? "user" : "agent",
    text: `Turn ${i}`,
    createdAt: new Date(Date.parse("2026-11-29T00:00:00.000Z") + i * 1000).toISOString(),
  }));
  const sanitized = sanitizeAgentDirections([
    {
      id: "bs-1",
      kind: "brainstorm",
      prompt: "Explore onboarding cards",
      status: "options_ready",
      sketchItemIds: Array.from({ length: MAX_DIRECTION_LINKED_IDS + 5 }, (_, i) => `sk-${i}`),
      referenceItemIds: ["ref-1", "ref-1", "ref-2"],
      pickedOptionId: null,
      messages: manyMessages,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T01:00:00.000Z",
    },
  ]);
  assert.equal(sanitized?.length, 1);
  const bs = sanitized![0]!;
  assert.equal(bs.kind, "brainstorm");
  assert.equal(bs.sketchItemIds?.length, MAX_DIRECTION_LINKED_IDS);
  assert.deepEqual(bs.referenceItemIds, ["ref-1", "ref-2"]);
  assert.equal(bs.messages?.length, MAX_DIRECTION_MESSAGES);
  assert.equal(bs.messages?.[0]?.id, "msg-12", "keeps the 40 most recent messages");
  assert.equal(bs.messages?.at(-1)?.id, `msg-${MAX_DIRECTION_MESSAGES + 11}`);

  // 5. findActiveBrainstormOptionForItem finds latest round match and respects picked state
  const dirWithRounds: AgentDirection = {
    id: "bs-active",
    kind: "brainstorm",
    prompt: "Explore hero layout",
    status: "picked",
    pickedOptionId: "opt-r2-b",
    sketchItemIds: ["sketch-1"],
    referenceItemIds: ["ref-1"],
    createdAt: "2026-11-29T01:00:00.000Z",
    updatedAt: "2026-11-29T02:00:00.000Z",
    messages: [
      {
        id: "r1",
        role: "agent",
        text: "Round 1",
        options: [
          { id: "opt-r1-a", label: "Option A", title: "Old A", summary: "Old", artifactItemId: "old-item" },
        ],
        createdAt: "2026-11-29T01:05:00.000Z",
      },
      {
        id: "r2",
        role: "agent",
        text: "Round 2",
        options: [
          { id: "opt-r2-a", label: "Option A", title: "Editorial Split", summary: "Clean", artifactItemId: "item-a" },
          { id: "opt-r2-b", label: "Option B", title: "Quiet Centered", summary: "Calm", artifactItemId: "item-b" },
        ],
        createdAt: "2026-11-29T01:30:00.000Z",
      },
    ],
  };
  assert.equal(findActiveBrainstormOptionForItem([dirWithRounds], "old-item"), null, "ignores superseded option rounds");
  const foundB = findActiveBrainstormOptionForItem([dirWithRounds], "item-b");
  assert.ok(foundB);
  assert.equal(foundB.option.id, "opt-r2-b");
  assert.equal(foundB.isPicked, true);
  const foundA = findActiveBrainstormOptionForItem([dirWithRounds], "item-a");
  assert.ok(foundA);
  assert.equal(foundA.isPicked, false);

  // 6. formatAgentDirectionBrief includes brainstorm metadata and MCP workflow hints
  const brief = formatAgentDirectionBrief({ direction: dirWithRounds, projectId: "proj-1" });
  assert.ok(brief.includes("Studio OS Brainstorm"));
  assert.ok(brief.includes("sketch-1"));
  assert.ok(brief.includes("ref-1"));
  assert.ok(brief.includes("opt-r2-b"));
  assert.ok(brief.includes("get_render(sketchId)"));
  assert.ok(brief.includes("present_visual_options"));
  assert.ok(brief.includes("update_direction"));

  // A legacy selection with a reused ID needs clarification before handoff.
  const reusedIdDir: AgentDirection = {
    ...dirWithRounds,
    pickedOptionId: "opt-a",
    messages: [
      {
        id: "r1",
        role: "agent",
        text: "Round 1",
        options: [
          { id: "opt-a", label: "Round 1 A", title: "Stale Hero", summary: "Old", artifactItemId: "old-a" },
        ],
        createdAt: "2026-11-29T01:05:00.000Z",
      },
      {
        id: "r2",
        role: "agent",
        text: "Round 2",
        options: [
          { id: "opt-a", label: "Round 2 A", title: "Fresh Editorial", summary: "New", artifactItemId: "new-a" },
        ],
        createdAt: "2026-11-29T01:30:00.000Z",
      },
    ],
  };
  const reusedBrief = formatAgentDirectionBrief({ direction: reusedIdDir });
  assert.match(reusedBrief, /Unresolved selection/);
  assert.doesNotMatch(reusedBrief, /Stale Hero|Fresh Editorial/);
  const pinnedBrief = formatAgentDirectionBrief({ direction: { ...reusedIdDir, pickedOptionMessageId: "r2" } });
  assert.match(pinnedBrief, /Round 2 A — Fresh Editorial .*round `r2`/);

  console.log("  ✓ sanitizer caps, legacy compat, findActiveBrainstormOptionForItem, and brainstorm brief");
}

function testThreeWayMessageMerge() {
  const mBase: DirectionMessage = {
    id: "m-1",
    role: "agent",
    text: "Initial options",
    options: [
      { id: "opt-a", label: "Option A", title: "Split Hero", summary: "Asymmetric", artifactItemId: "item-a" },
      { id: "opt-b", label: "Option B", title: "Stacked Hero", summary: "Editorial", artifactItemId: "item-b" },
    ],
    createdAt: "2026-11-29T01:00:00.000Z",
  };
  const baseDir: AgentDirection = {
    id: "bs-merge",
    kind: "brainstorm",
    prompt: "Brainstorm hero",
    status: "options_ready",
    sketchItemIds: ["sk-1"],
    referenceItemIds: ["ref-1"],
    pickedOptionId: null,
    messages: [mBase],
    createdAt: "2026-11-29T01:00:00.000Z",
    updatedAt: "2026-11-29T01:00:00.000Z",
  };

  // Local: user picks Option A and adds a user message + attaches sketch sk-2
  const mLocalPick: DirectionMessage = {
    id: "m-local-pick",
    role: "user",
    text: "Picked Option A — Split Hero",
    createdAt: "2026-11-29T01:02:00.000Z",
  };
  const localDir: AgentDirection = {
    ...baseDir,
    status: "picked",
    pickedOptionId: "opt-a",
    sketchItemIds: ["sk-1", "sk-2"],
    messages: [mBase, mLocalPick],
    updatedAt: "2026-11-29T01:02:00.000Z",
  };

  // Remote: agent posts a clarifying follow-up later (newer updatedAt) without touching pickedOptionId
  const mRemoteFollowup: DirectionMessage = {
    id: "m-remote-note",
    role: "agent",
    text: "Option A uses the 64px editorial grid from ref-1",
    createdAt: "2026-11-29T01:03:00.000Z",
  };
  const remoteDir: AgentDirection = {
    ...baseDir,
    status: "options_ready",
    pickedOptionId: null,
    referenceItemIds: ["ref-1", "ref-2"],
    messages: [mBase, mRemoteFollowup],
    updatedAt: "2026-11-29T01:03:00.000Z",
  };

  const merged = mergeAgentDirections({
    base: [baseDir],
    local: [localDir],
    remote: [remoteDir],
  });
  assert.equal(merged.directions?.length, 1);
  const out = merged.directions![0]!;
  assert.deepEqual(
    out.messages?.map((m) => m.id),
    ["m-1", "m-local-pick", "m-remote-note"],
    "both local user reply and remote agent reply survive in chronological order",
  );
  assert.equal(out.pickedOptionId, "opt-a", "local pick survives when remote did not touch pickedOptionId");
  assert.equal(out.status, "picked", "local status transition survives when remote status stayed at base");
  assert.deepEqual(new Set(out.sketchItemIds), new Set(["sk-1", "sk-2"]));
  assert.deepEqual(new Set(out.referenceItemIds), new Set(["ref-1", "ref-2"]));
  assert.ok(merged.localKept >= 1);

  // Round 2 presented remotely while local picked Round 1: must stay options_ready + pickedOptionId: null
  // under BOTH remote.updatedAt >= local.updatedAt AND local.updatedAt > remote.updatedAt (clock skew).
  const mRound2: DirectionMessage = {
    id: "m-round-2",
    role: "agent",
    text: "Round 2 options",
    options: [
      { id: "opt-r2-a", label: "Option A", title: "Refined Split", summary: "v2", artifactItemId: "item-r2-a" },
    ],
    createdAt: "2026-11-29T01:04:00.000Z",
  };
  for (const [label, localTs, remoteTs] of [
    ["remote fresher", "2026-11-29T01:02:00.000Z", "2026-11-29T01:04:00.000Z"],
    ["local clock skew fresher", "2026-11-29T01:09:00.000Z", "2026-11-29T01:04:00.000Z"],
  ] as const) {
    const localPickR1: AgentDirection = {
      ...baseDir,
      status: "picked",
      pickedOptionId: "opt-a",
      messages: [mBase, mLocalPick],
      updatedAt: localTs,
    };
    const remoteRound2: AgentDirection = {
      ...baseDir,
      status: "options_ready",
      pickedOptionId: null,
      messages: [mBase, mRound2],
      updatedAt: remoteTs,
    };
    const r2Merged = mergeAgentDirections({
      base: [baseDir],
      local: [localPickR1],
      remote: [remoteRound2],
    });
    const r2Out = r2Merged.directions?.[0];
    assert.ok(r2Out, `${label}: merged direction exists`);
    assert.equal(
      r2Out.status,
      "options_ready",
      `${label}: remote Round 2 keeps status options_ready (never picked with null pickedOptionId)`,
    );
    assert.equal(
      r2Out.pickedOptionId,
      null,
      `${label}: remote Round 2 clears stale Round 1 pick`,
    );
    assert.deepEqual(
      r2Out.messages?.map((m) => m.id),
      ["m-1", "m-local-pick", "m-round-2"],
      `${label}: preserves both messages in chronological order`,
    );
  }

  console.log("  ✓ true 3-way message merge preserves concurrent replies, linked IDs, local pick, and Round 2 precedence");
}

function testDirectionDeepLink() {
  const dirOnly = buildCanvasUrl("https://studio-os.io/", {
    projectId: "acme-studio",
    directionId: "dir-brainstorm-42",
  });
  assert.equal(
    dirOnly,
    "https://studio-os.io/canvas?project=acme-studio&direction=dir-brainstorm-42",
  );
  assert.deepEqual(parseCanvasDeepLink(dirOnly), {
    itemId: null,
    nodeId: null,
    directionId: "dir-brainstorm-42",
  });

  const combined = buildCanvasUrl("https://studio-os.io", {
    projectId: "acme-studio",
    itemId: "artboard-1",
    nodeId: "hero-title",
    directionId: "dir-brainstorm-42",
  });
  assert.equal(
    combined,
    "https://studio-os.io/canvas?project=acme-studio&item=artboard-1&node=hero-title&direction=dir-brainstorm-42",
  );
  assert.deepEqual(parseCanvasDeepLink(combined), {
    itemId: "artboard-1",
    nodeId: "hero-title",
    directionId: "dir-brainstorm-42",
  });

  // Invalid or overlong direction ids are dropped safely
  assert.equal(
    buildCanvasUrl("https://studio-os.io", {
      projectId: "acme",
      directionId: "bad <script>",
    }),
    "https://studio-os.io/canvas?project=acme",
  );
  assert.deepEqual(parseCanvasDeepLink("?project=acme&direction=bad%20id"), {
    itemId: null,
    nodeId: null,
    directionId: null,
  });
  assert.deepEqual(parseCanvasDeepLink(`?direction=${"d".repeat(121)}`), {
    itemId: null,
    nodeId: null,
    directionId: null,
  });

  console.log("  ✓ &direction= deep-link round-trip (with/without item, rejects invalid ids)");
}

function testReducerActionsAndSketchDetach() {
  const codeA: CodeItem = {
    id: "code-opt-a",
    kind: "code",
    name: "Option A · Split",
    language: "html",
    content: "<div>Option A</div>",
    viewMode: "preview",
    x: 120,
    y: 120,
    width: 640,
    height: 460,
    zIndex: 1,
    locked: false,
  };
  const codeB: CodeItem = {
    id: "code-opt-b",
    kind: "code",
    name: "Option B · Editorial",
    language: "html",
    content: "<div>Option B</div>",
    viewMode: "preview",
    x: 832,
    y: 120,
    width: 640,
    height: 460,
    zIndex: 2,
    locked: false,
  };
  // Redline sketch attached to Option B (relative coords 30, 40 -> world 862, 160)
  const redlineOnB: SketchItem = {
    id: "sketch-on-b",
    kind: "sketch",
    name: "Sketch 1",
    targetItemId: codeB.id,
    x: 30,
    y: 40,
    width: 120,
    height: 80,
    zIndex: 3,
    locked: false,
    visible: true,
    strokes: [
      {
        id: "st-1",
        color: "#DC2626",
        strokeWidth: 3,
        style: "pen",
        points: [0, 0, 200, 120],
      },
    ],
  };

  const initialWorldRect = resolveSketchWorldRect(redlineOnB, [codeA, codeB, redlineOnB]);
  assert.equal(initialWorldRect.x, 862);
  assert.equal(initialWorldRect.y, 160);

  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [codeA, codeB, redlineOnB],
    selection: {
      selectedItemIds: [codeB.id],
      activeItemId: codeB.id,
      selectedNodeId: null,
      selectedNodeIds: [],
    },
    agentDirections: [
      {
        id: "dir-bs-1",
        kind: "brainstorm",
        prompt: "Compare hero cards",
        status: "options_ready",
        pickedOptionId: null,
        createdAt: "2026-11-29T01:00:00.000Z",
        updatedAt: "2026-11-29T01:00:00.000Z",
        messages: [
          {
            id: "m-opts",
            role: "agent",
            text: "Two options ready",
            options: [
              { id: "opt-a", label: "Option A", title: "Split", summary: "Left/right", artifactItemId: codeA.id },
              { id: "opt-b", label: "Option B", title: "Editorial", summary: "Centered", artifactItemId: codeB.id },
            ],
            createdAt: "2026-11-29T01:00:00.000Z",
          },
        ],
      },
    ],
  });

  // 1. APPEND_DIRECTION_MESSAGE + idempotency
  const userMsg: DirectionMessage = {
    id: "m-user-1",
    role: "user",
    text: "Make Option A slightly tighter",
    createdAt: "2026-11-29T01:05:00.000Z",
  };
  state = canvasReducer(state, {
    type: "APPEND_DIRECTION_MESSAGE",
    directionId: "dir-bs-1",
    message: userMsg,
    sketchItemIds: [redlineOnB.id],
  });
  assert.equal(state.agentDirections?.[0]?.messages?.length, 2);
  assert.deepEqual(state.agentDirections?.[0]?.sketchItemIds, [redlineOnB.id]);

  const afterDup = canvasReducer(state, {
    type: "APPEND_DIRECTION_MESSAGE",
    directionId: "dir-bs-1",
    message: userMsg,
  });
  assert.equal(afterDup, state, "APPEND_DIRECTION_MESSAGE is idempotent on duplicate message.id");

  // 2. PICK_BRAINSTORM_OPTION rejects unknown optionId and commits valid pick
  const badPick = canvasReducer(state, {
    type: "PICK_BRAINSTORM_OPTION",
    directionId: "dir-bs-1",
    optionId: "does-not-exist",
  });
  assert.equal(badPick, state);

  state = canvasReducer(state, {
    type: "PICK_BRAINSTORM_OPTION",
    directionId: "dir-bs-1",
    optionId: "opt-a",
    messageId: "m-pick-a",
    note: "Ship this direction",
  });
  const pickedDir = state.agentDirections![0]!;
  assert.equal(pickedDir.status, "picked");
  assert.equal(pickedDir.pickedOptionId, "opt-a");
  assert.equal(pickedDir.messages?.at(-1)?.role, "user");
  assert.ok(pickedDir.messages?.at(-1)?.text.includes("Picked Option A — Split"));
  assert.ok(pickedDir.messages?.at(-1)?.text.includes("Ship this direction"));

  // Repeated click on the same option (without note, or with already-logged messageId) is a strict no-op
  const repeatPickPlain = canvasReducer(state, {
    type: "PICK_BRAINSTORM_OPTION",
    directionId: "dir-bs-1",
    optionId: "opt-a",
  });
  assert.equal(repeatPickPlain, state, "repeated PICK_BRAINSTORM_OPTION without new note returns identical state reference");
  const repeatPickSameId = canvasReducer(state, {
    type: "PICK_BRAINSTORM_OPTION",
    directionId: "dir-bs-1",
    optionId: "opt-a",
    messageId: "m-pick-a",
    note: "Ship this direction",
  });
  assert.equal(repeatPickSameId, state, "repeated PICK_BRAINSTORM_OPTION with same messageId returns identical state reference");

  // 3. CLEANUP_UNPICKED_OPTIONS removes Option B, keeps Option A, detaches redline sketch cleanly, cleans selection
  state = canvasReducer(state, {
    type: "CLEANUP_UNPICKED_OPTIONS",
    directionId: "dir-bs-1",
  });
  const itemIds = state.items.map((item) => item.id);
  assert.ok(itemIds.includes(codeA.id), "picked option artifact is kept");
  assert.ok(!itemIds.includes(codeB.id), "unpicked option artifact is removed");
  assert.ok(itemIds.includes(redlineOnB.id), "sketch over removed option survives");
  const detached = state.items.find((item): item is SketchItem => item.id === redlineOnB.id)!;
  assert.equal(detached.targetItemId, null, "sketch over removed option detaches to free-floating");
  assert.equal(detached.x, 862, "detached sketch preserves world X");
  assert.equal(detached.y, 160, "detached sketch preserves world Y");
  assert.deepEqual(state.selection.selectedItemIds, []);
  assert.equal(state.selection.activeItemId, null);

  console.log("  ✓ reducer APPEND_DIRECTION_MESSAGE, PICK_BRAINSTORM_OPTION, CLEANUP_UNPICKED_OPTIONS + sketch detach");
}

function testPresentVisualOptionsAndUpdateReply() {
  // Seed canvas with an existing freehand sketch so we also test anchor placement beside sketch
  const sketch: SketchItem = {
    id: "sketch-wireframe",
    kind: "sketch",
    name: "Sketch 1",
    x: 100,
    y: 200,
    width: 400,
    height: 300,
    zIndex: 1,
    locked: false,
    visible: true,
    strokes: [
      { id: "s1", color: "#1A1A1A", strokeWidth: 2, style: "pen", points: [0, 0, 800, 600] },
    ],
  };
  const baseCanvas = { ...createEmptyCanvas(), items: [sketch] };

  // 1. Atomic failure: 1 invalid option rejects entire batch with ZERO partial items created
  const invalidBatch = applyCanvasAgentOperations(baseCanvas, [
    {
      type: "present_visual_options",
      prompt: "Explore dashboard cards",
      options: [
        {
          title: "Valid Preview",
          summary: "Clean live preview",
          code: { language: "html", content: "<div>Card A</div>" },
        },
        {
          title: "Broken Tree",
          summary: "Invalid tree payload",
          tree: { notAValidTree: true },
        },
      ],
    },
  ]);
  assert.equal(invalidBatch.applied.length, 0);
  assert.ok(invalidBatch.errors[0]?.includes("invalid tree"));
  assert.equal(invalidBatch.state.items.length, 1, "invalid batch leaves zero partial items on canvas");
  assert.equal(invalidBatch.state.agentDirections, undefined, "invalid batch creates no direction");

  // 1b. Capacity guard: when 50 open directions already exist, creating a new brainstorm or
  //     reopening a closed one fails upfront with ZERO items added to state.items.
  const fullOpenDirs: AgentDirection[] = Array.from({ length: MAX_AGENT_DIRECTIONS }, (_, i) => ({
    id: `open-dir-${i}`,
    prompt: `Open task ${i}`,
    status: "pending",
    createdAt: "2026-11-29T01:00:00.000Z",
    updatedAt: "2026-11-29T01:00:00.000Z",
  }));
  const closedDir: AgentDirection = {
    id: "closed-dir-1",
    prompt: "Completed brainstorm",
    kind: "brainstorm",
    status: "done",
    createdAt: "2026-11-29T00:30:00.000Z",
    updatedAt: "2026-11-29T00:40:00.000Z",
  };
  const fullCanvas = {
    ...baseCanvas,
    agentDirections: [...fullOpenDirs, closedDir],
  };
  const rejectedNewAtCap = applyCanvasAgentOperations(fullCanvas, [
    {
      type: "present_visual_options",
      prompt: "Overflow brainstorm",
      options: [
        {
          title: "Overflow A",
          summary: "Should not be placed",
          code: { language: "html", content: "<div>Overflow</div>" },
        },
      ],
    },
  ]);
  assert.equal(rejectedNewAtCap.applied.length, 0);
  assert.match(rejectedNewAtCap.errors[0] ?? "", /maximum open directions \(50\) reached/);
  assert.equal(rejectedNewAtCap.state.items.length, 1, "cap rejection adds zero canvas items");

  const rejectedReopenAtCap = applyCanvasAgentOperations(fullCanvas, [
    {
      type: "present_visual_options",
      directionId: closedDir.id,
      options: [
        {
          title: "Reopen A",
          summary: "Should not reopen closed direction at cap",
          code: { language: "html", content: "<div>Reopen</div>" },
        },
      ],
    },
  ]);
  assert.equal(rejectedReopenAtCap.applied.length, 0);
  assert.match(rejectedReopenAtCap.errors[0] ?? "", /maximum open directions \(50\) reached/);
  assert.equal(rejectedReopenAtCap.state.items.length, 1, "reopen cap rejection adds zero canvas items");

  // 2. Valid mixed batch: 2 live CodeItem previews + 1 DesignNode ArtboardItem
  const validWrite = applyCanvasDocumentWrite(baseCanvas, [
    {
      type: "present_visual_options",
      prompt: "Explore pricing card layouts from sketch",
      understanding: "Designer sketched a 3-tier layout with one highlighted middle tier.",
      summary: "Three directions balancing editorial calm vs conversion clarity.",
      questions: ["Should annual billing toggle be default?", "Keep single accent CTA?"],
      actorLabel: "Claude Code",
      sketchItemIds: [sketch.id],
      options: [
        {
          id: "opt-a",
          label: "Option A",
          title: "Interactive Split",
          summary: "Live toggle between monthly and annual pricing",
          tradeoffs: "Best interactive feel, slightly higher density",
          code: {
            language: "html",
            content: "<section><h1>Pricing A</h1></section>",
            width: 640,
            height: 460,
          },
        },
        {
          id: "opt-b",
          label: "Option B",
          title: "Minimal Cards",
          summary: "Quiet 3-column grid with hairline rules",
          code: {
            language: "tsx",
            content: "export default function PricingB() { return <div />; }",
          },
        },
        {
          id: "opt-c",
          label: "Option C",
          title: "Editable Artboard",
          summary: "Native DesignNode desktop artboard ready for direct editing",
          breakpoint: "desktop",
          tree: makeValidTree("optc", "Transparent Pricing"),
        },
      ],
    },
  ]);

  assert.equal(validWrite.errors.length, 0, validWrite.errors.join("; "));
  assert.ok(validWrite.presentVisualOptionsResult);
  const res = validWrite.presentVisualOptionsResult;
  assert.equal(res.status, "options_ready");
  assert.equal(res.optionItems.length, 3);
  assert.equal(res.optionItems[0]?.kind, "code");
  assert.equal(res.optionItems[1]?.kind, "code");
  assert.equal(res.optionItems[2]?.kind, "artboard");

  // Verify zero horizontal overlap and exact 72px OPTION_GAP, placed to the right of sketch (100+400+120=620)
  assert.equal(res.optionItems[0]!.x, 620);
  assert.equal(res.optionItems[0]!.y, 200);
  assert.equal(res.optionItems[1]!.x, 620 + 640 + 72);
  assert.equal(res.optionItems[2]!.x, 620 + 640 + 72 + 640 + 72);
  assert.equal(res.optionItems[2]!.width, 1440);

  // Verify CodeItems have viewMode: "preview"
  const itemA = validWrite.state.items.find((i) => i.id === res.optionItems[0]!.itemId) as CodeItem;
  assert.equal(itemA.kind, "code");
  assert.equal(itemA.viewMode, "preview");

  // Verify direction created and linked properly
  const dir = validWrite.state.agentDirections?.find((d) => d.id === res.directionId);
  assert.ok(dir);
  assert.equal(dir.kind, "brainstorm");
  assert.equal(dir.status, "options_ready");
  assert.equal(dir.pickedOptionId, null);
  assert.deepEqual(dir.sketchItemIds, [sketch.id]);
  assert.equal(dir.messages?.length, 1);
  assert.equal(res.optionMessageId, dir.messages?.[0]?.id);
  assert.equal(dir.messages?.[0]?.options?.length, 3);
  assert.equal(dir.messages?.[0]?.options?.[2]?.artifactItemId, res.optionItems[2]!.itemId);

  // Verify summary & brief carry brainstorm metadata
  const summary = buildCanvasSummary(validWrite.state);
  assert.equal(summary.pendingDirectionCount, 1);
  assert.equal(summary.pendingDirections[0]?.kind, "brainstorm");
  assert.equal(summary.pendingDirections[0]?.messageCount, 1);
  assert.ok(summary.pendingDirections[0]?.latestMessage?.text.includes("Three directions"));
  const brief = buildAgentDesignBrief({
    designTokens: defaultDesignTokens(),
    pendingDirections: summary.pendingDirections,
  });
  assert.equal(brief.pendingDirections[0]?.kind, "brainstorm");

  const brainstormOnly = getCanvasDirections(validWrite.state, { kind: "brainstorm" });
  assert.equal(brainstormOnly.directions.length, 1);
  assert.equal(brainstormOnly.counts.optionsReady, 1);
  assert.equal(getCanvasDirections(validWrite.state, { kind: "direction" }).directions.length, 0);

  // 3. Updating an existing direction with a second round via directionId
  const round2 = applyCanvasAgentOperations(validWrite.state, [
    {
      type: "present_visual_options",
      directionId: res.directionId,
      summary: "Refined single mobile option",
      options: [
        {
          title: "Mobile Compact",
          summary: "390px mobile artboard",
          breakpoint: "mobile",
          tree: makeValidTree("mob", "Mobile Pricing"),
        },
      ],
    },
  ]);
  assert.equal(round2.errors.length, 0, round2.errors.join("; "));
  assert.equal(round2.presentVisualOptionsResult?.directionId, res.directionId);
  assert.equal(round2.presentVisualOptionsResult?.optionItems[0]?.width, 390);
  const updatedDir = round2.state.agentDirections?.find((d) => d.id === res.directionId);
  assert.ok(updatedDir);
  assert.equal(updatedDir.messages?.length, 2);
  assert.equal(round2.presentVisualOptionsResult?.optionMessageId, updatedDir.messages?.[1]?.id);
  assert.notEqual(round2.presentVisualOptionsResult?.optionMessageId, res.optionMessageId);

  // 4. update_direction reply appending + idempotency on repeated reply.id
  const replyOp = {
    type: "update_direction" as const,
    directionId: res.directionId,
    status: "in_progress" as const,
    actorLabel: "Claude Code",
    reply: {
      id: "reply-fixed-1",
      text: "Refining spacing tokens on Option A",
      understanding: "Keeping 64px top padding",
      questions: ["Keep hairline border?"],
      artifacts: [{ itemId: itemA.id, kind: "code" as const, label: "Option A · Interactive Split" }],
    },
  };
  const withReply = applyCanvasAgentOperations(round2.state, [replyOp]);
  assert.equal(withReply.errors.length, 0, withReply.errors.join("; "));
  const dirAfterReply = withReply.state.agentDirections?.find((d) => d.id === res.directionId);
  assert.ok(dirAfterReply);
  assert.equal(dirAfterReply.messages?.length, 3);
  assert.equal(dirAfterReply.messages?.[2]?.id, "reply-fixed-1");
  assert.equal(dirAfterReply.messages?.[2]?.questions?.[0], "Keep hairline border?");

  const fixedTimestampState = {
    ...withReply.state,
    agentDirections: withReply.state.agentDirections?.map((d) => ({
      ...d,
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
  const repeatedReply = applyCanvasAgentOperations(fixedTimestampState, [replyOp]);
  assert.equal(repeatedReply.errors.length, 0);
  assert.equal(repeatedReply.applied.length, 1);
  assert.equal(
    repeatedReply.state.agentDirections?.find((d) => d.id === res.directionId)?.messages?.length,
    3,
    "repeated reply.id does not duplicate message",
  );
  assert.equal(
    hashCanvasPersistState(repeatedReply.state),
    hashCanvasPersistState(fixedTimestampState),
    "exact reply retry preserves canvas persist hash",
  );

  console.log("  ✓ present_visual_options atomic op, zero-overlap placement, and update_direction reply idempotency");
}

async function testMcpRegistryAndDispatch() {
  type Handler = (args: Record<string, unknown>, extra: Record<string, unknown>) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const fakeServer = {
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      handlers.set(name, handler);
    },
  } as unknown as McpServer;

  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  registerStudioOsMcpTools(fakeServer, () => ({
    apiBase: "https://studio-os.io",
    headers: { Authorization: "Bearer test" },
    defaultProjectId: "proj-brainstorm",
    dispatch: async (path, init) => {
      const body = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
      calls.push({ path, body });
      return new Response(
        JSON.stringify({
          ok: true,
          revision: 5,
          directionId: "dir-99",
          status: "options_ready",
          optionItems: [],
          canvasUrl: "https://studio-os.io/canvas?project=proj-brainstorm&direction=dir-99",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  }));

  assert.equal(
    handlers.size,
    MCP_TOOL_COUNTS.total,
    `MCP registry registers all ${MCP_TOOL_COUNTS.total} tools (${MCP_TOOL_COUNTS.modelFacing} model-facing + ${MCP_TOOL_COUNTS.appOnly} app-only)`,
  );
  assert.ok(handlers.has("present_visual_options"), "MCP registry exposes present_visual_options");
  assert.ok(handlers.has("open_canvas"), "MCP registry exposes open_canvas");
  assert.ok(STUDIO_OS_MCP_INSTRUCTIONS.includes("present_visual_options"));
  assert.ok(STUDIO_OS_MCP_INSTRUCTIONS.includes("open_canvas"));
  assert.ok(STUDIO_OS_MCP_INSTRUCTIONS.includes("canvasUrl"));

  // Dispatch present_visual_options
  const pvoRes = (await handlers.get("present_visual_options")!(
    {
      prompt: "Explore hero options",
      options: [
        { title: "Option 1", summary: "Calm layout", code: { language: "html", content: "<div>1</div>" } },
      ],
    },
    {},
  )) as { isError?: boolean; content: Array<{ text: string }> };
  assert.notEqual(pvoRes.isError, true);
  assert.equal(calls[0]?.path, "/api/agent/canvas");
  assert.equal(calls[0]?.body.action, "present_visual_options");
  assert.equal(calls[0]?.body.projectId, "proj-brainstorm");

  // Dispatch update_direction with reply + options_ready
  const updRes = (await handlers.get("update_direction")!(
    {
      directionId: "dir-99",
      status: "options_ready",
      reply: { text: "Updated option A", questions: ["Prefer serif or sans?"] },
    },
    {},
  )) as { isError?: boolean };
  assert.notEqual(updRes.isError, true);
  assert.equal(calls[1]?.path, "/api/agent/canvas");
  assert.equal(calls[1]?.body.action, "write");
  const ops = calls[1]?.body.operations as Array<Record<string, unknown>>;
  assert.equal(ops[0]?.type, "update_direction");
  assert.equal(ops[0]?.status, "options_ready");
  assert.deepEqual(ops[0]?.reply, { text: "Updated option A", questions: ["Prefer serif or sans?"] });

  console.log(
    `  ✓ MCP registry exposes ${MCP_TOOL_COUNTS.total} tools (${MCP_TOOL_COUNTS.modelFacing} model-facing + ${MCP_TOOL_COUNTS.appOnly} app-only) and dispatches present_visual_options + update_direction`,
  );
}

function testPhase3bEyesTokensAndUiContracts() {
  const root = path.resolve(__dirname, "..");

  // 1. Omitting designTokens keeps legacy output 100% unchanged (no Eyes token block)
  const legacyHtml = buildCodePreviewSrcDoc({
    content: "<section>Hero</section>",
    language: "html",
    theme: "light",
  });
  const nullTokensHtml = buildCodePreviewSrcDoc({
    content: "<section>Hero</section>",
    language: "html",
    theme: "light",
    designTokens: null,
  });
  assert.equal(legacyHtml.html, nullTokensHtml.html);
  assert.ok(!legacyHtml.html.includes("__studio_eyes_tokens__"));
  assert.ok(!legacyHtml.html.includes("--studio-accent"));

  // 2. Providing designTokens injects sanitized :root CSS variables & font links
  const baseTokens = defaultDesignTokens();
  const styledTokens = {
    ...baseTokens,
    colors: {
      ...baseTokens.colors,
      background: "#FAFAF8",
      text: "#1A1A1A",
      accent: "#4B57DB",
      surface: "#FFFFFF",
      textMuted: "#6B6B6B",
      border: "#E5E5E0",
    },
    typography: {
      ...baseTokens.typography,
      fontFamily: "'Instrument Serif', 'Inter', sans-serif",
    },
  };
  const withTokensHtml = buildCodePreviewSrcDoc({
    content: "<section>Hero</section>",
    language: "html",
    theme: "light",
    designTokens: styledTokens,
  });
  assert.ok(withTokensHtml.html.includes('id="__studio_eyes_tokens__"'));
  assert.ok(withTokensHtml.html.includes("--studio-bg: #FAFAF8;"));
  assert.ok(withTokensHtml.html.includes("--studio-fg: #1A1A1A;"));
  assert.ok(withTokensHtml.html.includes("--studio-accent: #4B57DB;"));
  assert.ok(withTokensHtml.html.includes("--studio-surface: #FFFFFF;"));
  assert.ok(withTokensHtml.html.includes("--studio-muted: #6B6B6B;"));
  assert.ok(withTokensHtml.html.includes("--studio-border: #E5E5E0;"));
  assert.ok(
    withTokensHtml.html.includes("--studio-font-display: 'Instrument Serif', Inter, sans-serif;"),
  );
  assert.ok(
    withTokensHtml.html.includes("fonts.googleapis.com/css2?family=Instrument+Serif"),
    "injects web-font stylesheet link for Instrument Serif",
  );

  const withTokensTsx = buildCodePreviewSrcDoc({
    content: "export default function Demo() { return <div />; }",
    language: "tsx",
    designTokens: styledTokens,
  });
  assert.equal(withTokensTsx.kind, "module");
  assert.ok(withTokensTsx.html.includes("--studio-accent: #4B57DB;"));

  // 3. Malicious CSS injection attempts in colors or font names are strictly stripped
  const evilTokens = {
    ...styledTokens,
    colors: {
      ...styledTokens.colors,
      background: "#FFFFFF; } body { background: url(https://evil.test/x) }",
      accent: "</style><script>alert(1)</script>",
      text: "rgb(20, 20, 20)",
      surface: "rgba(0, 0, 0, 0)",
      border: "hsla(220, 50%, 50%, 0)",
    },
    typography: {
      ...styledTokens.typography,
      fontFamily: "Inter'; } body { display: none } /*, 'Space Grotesk', sans-serif",
    },
  };
  const sanitizedDoc = buildCodePreviewSrcDoc({
    content: "<div>Safe</div>",
    language: "html",
    designTokens: evilTokens,
  });
  assert.ok(!sanitizedDoc.html.includes("evil.test"), "strips URL CSS breakout");
  assert.ok(!sanitizedDoc.html.includes("alert(1)"), "strips </style><script> breakout");
  assert.ok(!sanitizedDoc.html.includes("display: none"), "strips malicious font stack payload");
  assert.ok(sanitizedDoc.html.includes("--studio-fg: rgb(20, 20, 20);"), "keeps safe rgb() color");
  assert.ok(sanitizedDoc.html.includes("--studio-surface: rgba(0, 0, 0, 0);"), "keeps integer 0 alpha in rgba()");
  assert.ok(sanitizedDoc.html.includes("--studio-border: hsla(220, 50%, 50%, 0);"), "keeps integer 0 alpha in hsla()");
  assert.ok(
    sanitizedDoc.html.includes("--studio-font-body: 'Space Grotesk', sans-serif;"),
    "keeps only safe font segments",
  );

  // 4. Phase 3B UI structural contracts
  const pageSrc = readFileSync(path.join(root, "app/(canvas-view)/canvas/page.tsx"), "utf8");
  assert.ok(pageSrc.includes("direction?: string | string[]"), "canvas/page.tsx accepts direction query param");
  assert.ok(pageSrc.includes("initialFocusDirectionId"), "canvas/page.tsx forwards initialFocusDirectionId");
  assert.ok(
    pageSrc.includes('cleanParams.set("direction", initialFocusDirectionId)'),
    "canvas/page.tsx preserves direction across legacy step redirect",
  );

  const badgeSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/BrainstormOptionBadge.tsx"),
    "utf8",
  );
  assert.ok(badgeSrc.includes('type: "PICK_BRAINSTORM_OPTION"'));
  assert.ok(badgeSrc.includes("Sketch over"));
  assert.ok(badgeSrc.includes("IconSketchBrush"));
  assert.ok(badgeSrc.includes('transformOrigin: "bottom left"'));
  assert.equal(/\brounded-(?:xl|lg)\b/.test(badgeSrc), false, "BrainstormOptionBadge avoids rounded-xl/lg");
  assert.equal(/\bbackdrop-blur/.test(badgeSrc), false, "BrainstormOptionBadge avoids backdrop-blur");

  const panelSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/BrainstormPanel.tsx"),
    "utf8",
  );
  assert.ok(panelSrc.includes('type: "ADD_AGENT_DIRECTION"'));
  assert.ok(panelSrc.includes('type: "APPEND_DIRECTION_MESSAGE"'));
  assert.ok(panelSrc.includes('type: "PICK_BRAINSTORM_OPTION"'));
  assert.ok(panelSrc.includes('type: "CLEANUP_UNPICKED_OPTIONS"'));
  assert.ok(panelSrc.includes('type: "PUSH_HISTORY"'));
  assert.ok(panelSrc.includes("buildSmoothSketchPathD"));
  assert.ok(panelSrc.includes("formatAgentDirectionBrief"));
  assert.equal(/\brounded-(?:xl|lg)\b/.test(panelSrc), false, "BrainstormPanel avoids rounded-xl/lg");
  assert.equal(/\bbackdrop-blur/.test(panelSrc), false, "BrainstormPanel avoids backdrop-blur");

  const composerSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/PromptComposerV2.tsx"),
    "utf8",
  );
  assert.ok(composerSrc.includes('"Options ready"'), "PromptComposerV2 maps options_ready status label");
  assert.ok(composerSrc.includes('"Picked"'), "PromptComposerV2 maps picked status label");
  assert.ok(composerSrc.includes("BrainstormPanel"), "PromptComposerV2 mounts BrainstormPanel");

  const canvasCodeSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/CanvasCode.tsx"),
    "utf8",
  );
  assert.ok(canvasCodeSrc.includes("designTokens"), "CanvasCode forwards designTokens to preview doc");
  assert.ok(canvasCodeSrc.includes("BrainstormOptionBadge"), "CanvasCode mounts BrainstormOptionBadge");
  assert.ok(canvasCodeSrc.includes("<BrainstormOptionNameAbove"), "CanvasCode names the idea it shows");

  const canvasArtboardSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/CanvasArtboard.tsx"),
    "utf8",
  );
  assert.ok(canvasArtboardSrc.includes("BrainstormOptionBadge"), "CanvasArtboard mounts BrainstormOptionBadge");
  assert.ok(canvasArtboardSrc.includes("<BrainstormOptionName"), "CanvasArtboard names the idea it shows");
  assert.ok(canvasArtboardSrc.includes("opacity-55"), "CanvasArtboard dims unpicked options in picked round");

  // PR #113 Finding #1 & #4 UI contracts
  assert.ok(
    panelSrc.includes("handlePickOption(activeDirection.id, opt.id, msg.id)"),
    "BrainstormPanel passes round msg.id when picking an option card",
  );
  assert.ok(
    panelSrc.includes("pickedRound.messageId === msg.id"),
    "BrainstormPanel scopes isPicked state to the owning round message",
  );
  const unifiedCanvasSrc = readFileSync(
    path.join(root, "app/canvas-v1/components/UnifiedCanvasView.tsx"),
    "utf8",
  );
  assert.ok(unifiedCanvasSrc.includes("<IdeaActions"), "UnifiedCanvasView mounts the actions for the selected idea");
  assert.match(
    unifiedCanvasSrc,
    /const handleSketchOver = React\.useCallback\(\s*\(itemId: string[\s\S]*?focusCanvasItems\(\[itemId\]\)/,
    "handleSketchOver focuses the chosen option item before entering Sketch mode",
  );

  console.log("  ✓ Phase 3B Eyes token injection, CSS sanitization, ?direction= forwarding, and UI contracts");
}

function testMoreLikeThis() {
  const page = (id: string, x: number, y: number, height = 900): CodeItem => ({
    id, kind: "code", name: id, x, y, width: 1000, height, zIndex: 1, locked: false,
    content: `<main>${id}</main>`, language: "html", viewMode: "preview",
  });
  const options = (names: string[]) => names.map((name) => ({
    id: `opt-${name}`, title: name, summary: `${name} idea`,
    code: { language: "html", content: `<main>${name}</main>`, width: 1000, height: 900 },
  }));
  const at = "2026-12-22T01:00:00.000Z";
  const thread: AgentDirection = {
    id: "dir-tree", kind: "brainstorm", prompt: "Make overdue invoices stand out", status: "pending",
    targetItemId: "today", createdAt: at, updatedAt: at,
  };
  const start: UnifiedCanvasState = { ...createEmptyCanvas(), items: [page("today", 0, 0)], agentDirections: [thread] };
  const present = (state: UnifiedCanvasState, names: string[], extra: Record<string, unknown> = {}) =>
    applyCanvasDocumentWrite(state, [
      { type: "present_visual_options", directionId: thread.id, options: options(names), ...extra } as CanvasAgentOperation,
    ]);
  const itemFor = (state: UnifiedCanvasState, name: string) => {
    const option = state.agentDirections![0]!.messages!
      .flatMap((message) => message.options ?? []).find((entry) => entry.title === name)!;
    return state.items.find((item) => item.id === option.artifactItemId)!;
  };
  const linkNames = (state: UnifiedCanvasState) => getIdeaLinks(state.agentDirections, state.items)
    .map(({ from, to }) => [from, to].map((item) => ("name" in item ? item.name : item.id)).join(" > "));

  // The first ideas sit in a centred row under the screen they came from.
  const first = present(start, ["List", "Cards", "Number"]);
  assert.deepEqual(first.errors, []);
  const cards = itemFor(first.state, "Cards");
  assert.equal(cards.x, 0, "the middle idea lines up with the screen above it");
  assert.equal(cards.y, 900 + IDEA_ROW_GAP);
  assert.deepEqual(linkNames(first.state), [
    "today > Option A · List", "today > Option B · Cards", "today > Option C · Number",
  ]);

  // Asking for more names one idea in one round, and survives a save.
  const round = first.state.agentDirections![0]!.messages![0]!.id;
  const asked = canvasReducer(createInitialReducerState(first.state), {
    type: "REQUEST_MORE_LIKE_OPTION", directionId: thread.id, optionId: "opt-Cards", optionMessageId: round, nextRowY: 5000,
  });
  const askedDirection = sanitizeAgentDirections(JSON.parse(JSON.stringify(asked.agentDirections)))![0]!;
  assert.equal(askedDirection.status, "pending");
  assert.deepEqual(askedDirection.messages!.at(-1)!.basedOn, { optionMessageId: round, optionId: "opt-Cards" });
  assert.equal(getRequestedVariation(askedDirection)?.option.title, "Cards");
  assert.match(formatAgentDirectionBrief({ direction: askedDirection }), /Wanted next:.*Cards.*`opt-Cards`/);
  const [read] = getCanvasDirections(asked).directions;
  assert.equal(read!.requestedVariation?.itemId, cards.id, "the agent can look at the idea it should vary");
  assert.equal(canvasReducer(asked, {
    type: "REQUEST_MORE_LIKE_OPTION", directionId: thread.id, optionId: "opt-Cards", optionMessageId: round,
  }), asked, "asking twice is one request");
  for (const [optionId, optionMessageId] of [["opt-Cards", "unknown"], ["unknown", round]] as const) {
    assert.equal(canvasReducer(asked, {
      type: "REQUEST_MORE_LIKE_OPTION", directionId: thread.id, optionId, optionMessageId,
    }), asked, "an unknown idea changes nothing");
  }
  const pickedInstead = canvasReducer(asked, {
    type: "PICK_BRAINSTORM_OPTION", directionId: thread.id, optionId: "opt-List", optionMessageId: round,
  });
  const pickedDirection = pickedInstead.agentDirections![0]!;
  for (const status of ["picked", "pending", "in_progress"] as const) {
    assert.equal(getRequestedVariation({ ...pickedDirection, status }), null, `a pick replaces the request while ${status}`);
  }
  const askedAgain = canvasReducer(pickedInstead, {
    type: "REQUEST_MORE_LIKE_OPTION", directionId: thread.id, optionId: "opt-List", optionMessageId: round,
  }).agentDirections![0]!;
  assert.equal(askedAgain.pickedOptionId, null, "asking for more reopens the choice");
  assert.equal(getRequestedVariation(askedAgain)?.option.title, "List");

  // Only a round the builder has not seen is news. A pick that reopens is not.
  const seen = new Set<string>();
  assert.equal(takeNewestIdeaArrival([pickedDirection], seen), null);
  assert.equal(takeNewestIdeaArrival([askedAgain], seen), null);

  // The agent's answer attaches itself and lands under its parent.
  const doc = { ...first.state, agentDirections: [askedDirection] };
  const second = present(doc, ["Calmer", "Bolder"]);
  assert.deepEqual(second.errors, []);
  const answered = second.state.agentDirections![0]!;
  assert.deepEqual(answered.messages!.at(-1)!.basedOn, { optionMessageId: round, optionId: "opt-Cards" });
  assert.equal(getRequestedVariation(answered), null);
  assert.equal(takeNewestIdeaArrival([answered], seen), answered);
  assert.equal(takeNewestIdeaArrival([answered], seen), null);
  const calmer = itemFor(second.state, "Calmer");
  assert.equal(calmer.y, 5000, "a long page drawn past its stored height keeps its space");
  assert.equal(calmer.x, cards.x + 500 - (1000 * 2 + 72) / 2);
  assert.deepEqual(linkNames(second.state).slice(3), [
    "Option B · Cards > Option A · Calmer", "Option B · Cards > Option B · Bolder",
  ]);

  // An agent can name another idea. The next row clears the one already there.
  const other = present(second.state, ["Dense"], { basedOn: { optionMessageId: round, optionId: "opt-List" } });
  assert.deepEqual(other.errors, []);
  assert.equal(linkNames(other.state).at(-1), "Option A · List > Option A · Dense");
  const again = present(second.state, ["Softer"], { basedOn: { optionMessageId: round, optionId: "opt-Cards" } });
  assert.equal(itemFor(again.state, "Softer").y, 5000 + 900 + IDEA_ROW_GAP);
  for (const basedOn of [{ optionMessageId: "unknown", optionId: "opt-List" }, { optionId: "opt-List" }, "opt-List"]) {
    const rejected = present(doc, ["Lost"], { basedOn });
    assert.equal(rejected.errors.length, 1);
    assert.deepEqual(rejected.applied, []);
    assert.equal(rejected.state.items.length, doc.items.length, "a wrong parent places nothing");
  }

  // Ideas from earlier rounds can be reopened, and a deleted parent leaves no dangling line.
  assert.equal(findActiveBrainstormOptionForItem(second.state.agentDirections, cards.id), null);
  assert.equal(findBrainstormOptionForItem(second.state.agentDirections, cards.id)?.messageId, round);
  assert.equal(findBrainstormOptionForItem(second.state.agentDirections, "today"), null);
  const withoutCards = { ...second.state, items: second.state.items.filter((item) => item.id !== cards.id) };
  assert.deepEqual(linkNames(withoutCards), ["today > Option A · List", "today > Option C · Number"]);
  const beside = { ...first.state, items: first.state.items.map((item) => item.id === cards.id ? { ...item, x: 3000, y: 0 } : item) };
  assert.deepEqual(linkNames(beside), ["today > Option A · List", "today > Option C · Number"], "no line to an idea beside its screen");

  // The builder asks while the agent replies. Both survive the merge.
  const base = first.state.agentDirections!;
  const replied = [{ ...base[0]!, updatedAt: "2026-12-22T03:00:00.000Z", messages: [
    ...base[0]!.messages!, { id: "note", role: "agent" as const, text: "One more thought", createdAt: at },
  ] }];
  const merged = mergeAgentDirections({ base, local: asked.agentDirections, remote: replied }).directions![0]!;
  assert.equal(getRequestedVariation({ ...merged, status: "pending" })?.option.title, "Cards");
  assert.ok(merged.messages!.some((message) => message.id === "note"));

  // A round sent before the agent saw the request does not answer it.
  for (const status of ["options_ready", "pending"] as const) {
    const before = [{ ...base[0]!, status }];
    const crossed = mergeAgentDirections({
      base: before, local: asked.agentDirections,
      remote: present({ ...first.state, agentDirections: before }, ["Unrelated"]).state.agentDirections,
    }).directions![0]!;
    assert.equal(crossed.messages!.at(-1)!.options?.[0]?.title, "Unrelated");
    assert.equal(getRequestedVariation(crossed)?.option.title, "Cards", `a thread that was ${status} keeps the request`);
  }
  const pickCrossed = mergeAgentDirections({
    base, local: [pickedDirection], remote: present(first.state, ["Unrelated"]).state.agentDirections,
  }).directions![0]!;
  assert.deepEqual([pickCrossed.status, pickCrossed.pickedOptionId ?? null], ["options_ready", null], "never picked without a pick");

  console.log("  ✓ more like this (request, agent brief, placement, lines, earlier ideas, merge)");
}

function testMultiRoundReusedOptionIdDisambiguation() {
  const makeOptionCode = (id: string, x: number): CodeItem => ({
    id,
    kind: "code",
    name: id,
    x,
    y: 120,
    width: 420,
    height: 300,
    zIndex: 2,
    locked: false,
    content: `<div>${id}</div>`,
    language: "html",
    viewMode: "preview",
  });

  const r1a = makeOptionCode("item-r1-a", 100);
  const r1b = makeOptionCode("item-r1-b", 560);
  const r2a = makeOptionCode("item-r2-a", 1020);
  const r2b = makeOptionCode("item-r2-b", 1480);

  const direction: AgentDirection = {
    id: "dir-reuse",
    kind: "brainstorm",
    prompt: "Explore pricing card",
    status: "options_ready",
    pickedOptionId: null,
    pickedOptionMessageId: null,
    createdAt: "2026-11-29T01:00:00.000Z",
    updatedAt: "2026-11-29T02:00:00.000Z",
    messages: [
      {
        id: "msg-r1",
        role: "agent",
        text: "Round 1",
        options: [
          { id: "opt-a", label: "Option A", title: "Round 1 Split", summary: "R1 A", artifactItemId: r1a.id },
          { id: "opt-b", label: "Option B", title: "Round 1 Grid", summary: "R1 B", artifactItemId: r1b.id },
        ],
        createdAt: "2026-11-29T01:05:00.000Z",
      },
      {
        id: "msg-r2",
        role: "agent",
        text: "Round 2",
        options: [
          { id: "opt-a", label: "Option A", title: "Round 2 Editorial", summary: "R2 A", artifactItemId: r2a.id },
          { id: "opt-b", label: "Option B", title: "Round 2 Minimal", summary: "R2 B", artifactItemId: r2b.id },
        ],
        createdAt: "2026-11-29T01:30:00.000Z",
      },
    ],
  };

  let state = createInitialReducerState({
    ...createEmptyCanvas(),
    items: [r1a, r1b, r2a, r2b],
    agentDirections: [direction],
  });

  const pick = {
    type: "update_direction" as const,
    directionId: direction.id,
    status: "picked" as const,
    pickedOptionId: "opt-b",
  };
  const doc = { ...createEmptyCanvas(), agentDirections: [direction] };
  const pinned = { ...pick, pickedOptionMessageId: "msg-r1" };
  const expected = { directionId: direction.id, optionId: "opt-b", pickedOptionMessageId: "msg-r1" };
  const saved = applyCanvasDocumentWrite(doc, [pinned]);
  assert.deepEqual(saved.errors, []);
  assert.deepEqual(getSavedBrainstormPick(saved.state, [pinned]), expected);
  assert.equal(resolvePickedBrainstormOption(saved.state.agentDirections![0]!)?.option.artifactItemId, r1b.id);
  const retry = applyCanvasDocumentWrite(saved.state, [pinned]);
  assert.equal(retry.contentHash, saved.contentHash, "retry is an idempotent save");
  assert.deepEqual(getSavedBrainstormPick(retry.state, [pinned]), expected);
  assert.equal(getSavedBrainstormPick(saved.state, [{ ...pick, pickedOptionMessageId: "msg-r2" }]), null);
  assert.equal(getSavedBrainstormPick(saved.state, [pinned, pinned]), null);
  assert.equal(getSavedBrainstormPick(doc, [pinned]), null);
  assert.equal(resolvePickedBrainstormOption({ ...direction, pickedOptionId: "opt-b" }), null);

  for (const optionMessageId of [undefined, "unknown", " "]) {
    const invalid = { ...pick, pickedOptionMessageId: optionMessageId };
    const rejected = applyCanvasDocumentWrite(doc, [invalid]);
    assert.equal(rejected.errors.length, 1);
    assert.deepEqual(rejected.applied, []);
    assert.deepEqual(rejected.state.agentDirections, doc.agentDirections);
    assert.equal(canvasReducer(state, {
      type: "PICK_BRAINSTORM_OPTION", directionId: direction.id, optionId: "opt-b", optionMessageId,
    }), state);
  }
  for (const pickedOptionMessageId of ["msg-r2", null]) {
    const retarget = applyCanvasDocumentWrite(saved.state, [{
      ...pick, pickedOptionId: undefined, pickedOptionMessageId,
    }]);
    assert.equal(retarget.errors.length, 1, "cannot change or unpin a saved pick via round alone");
    assert.equal(retarget.contentHash, saved.contentHash);
    const picked = createInitialReducerState(saved.state);
    assert.equal(canvasReducer(picked, {
      type: "UPDATE_AGENT_DIRECTION", directionId: direction.id, changes: { pickedOptionMessageId },
    }), picked);
  }
  const oneRound = { ...direction, messages: direction.messages!.slice(0, 1) };
  const legacy = applyCanvasDocumentWrite({ ...doc, agentDirections: [oneRound] }, [pick]);
  assert.deepEqual(getSavedBrainstormPick(legacy.state, [pick]), expected);
  const fullThread = {
    ...direction,
    messages: [
      ...direction.messages!,
      ...Array.from({ length: MAX_DIRECTION_MESSAGES - 2 }, (_, index) => ({
        id: `note-${index}`, role: "user" as const, text: "Follow-up", createdAt: direction.updatedAt,
      })),
    ],
  };
  const fullPick = canvasReducer(createInitialReducerState({ ...doc, agentDirections: [fullThread] }), {
    type: "PICK_BRAINSTORM_OPTION", directionId: direction.id, optionId: "opt-b", optionMessageId: "msg-r1",
  });
  const retained = fullPick.agentDirections![0]!;
  assert.equal(retained.messages?.length, MAX_DIRECTION_MESSAGES);
  assert.equal(resolvePickedBrainstormOption(retained)?.option.artifactItemId, r1b.id);
  const expired = applyCanvasDocumentWrite({ ...doc, agentDirections: [{ ...direction, messages: [] }] }, [pinned]);
  assert.equal(expired.applied.length, 0, "an expired message cannot be picked");

  // Picking Round 1's opt-a must record Round 1, NOT Round 2's opt-a
  state = canvasReducer(state, {
    type: "PICK_BRAINSTORM_OPTION",
    directionId: direction.id,
    optionId: "opt-a",
    optionMessageId: "msg-r1",
  });
  const pickedDir = state.agentDirections![0]!;
  assert.equal(pickedDir.status, "picked");
  assert.equal(pickedDir.pickedOptionId, "opt-a");
  assert.equal(pickedDir.pickedOptionMessageId, "msg-r1");
  assert.ok(
    pickedDir.messages?.at(-1)?.text.includes("Picked Option A — Round 1 Split"),
    "logs Round 1 title rather than Round 2 title",
  );

  // Badges and brief must match Round 1, never falsely marking Round 2's opt-a as picked
  const matchR1A = findActiveBrainstormOptionForItem([pickedDir], r1a.id);
  const matchR2A = findActiveBrainstormOptionForItem([pickedDir], r2a.id);
  assert.equal(matchR1A?.isPicked, true, "Round 1 picked item reports isPicked: true");
  assert.equal(matchR1A?.messageId, "msg-r1");
  assert.equal(matchR2A?.isPicked, false, "Round 2 option reusing opt-a must NOT report isPicked: true");
  assert.equal(matchR2A?.isInPickedRound, false, "Round 2 is not the picked round");
  const brief = formatAgentDirectionBrief({ direction: pickedDir });
  assert.ok(brief.includes("Round 1 Split"), "handoff brief names the Round 1 option");
  assert.equal(brief.includes("Round 2 Editorial"), false, "handoff brief does not confuse Round 2 title");

  // Keep only picked must remove ONLY Round 1's unpicked option (r1b) and leave Round 2 untouched
  state = canvasReducer(state, {
    type: "CLEANUP_UNPICKED_OPTIONS",
    directionId: direction.id,
  });
  const remainingIds = state.items.map((item) => item.id);
  assert.ok(remainingIds.includes(r1a.id), "keeps picked Round 1 Option A");
  assert.equal(remainingIds.includes(r1b.id), false, "removes unpicked Round 1 Option B");
  assert.ok(remainingIds.includes(r2a.id), "leaves Round 2 Option A untouched");
  assert.ok(remainingIds.includes(r2b.id), "leaves Round 2 Option B untouched");

  console.log("  ✓ multi-round reused option ID disambiguation (pick, badges, brief, cleanup)");
}

async function main() {
  testSanitizerCapsAndLegacyCompat();
  testThreeWayMessageMerge();
  testDirectionDeepLink();
  testReducerActionsAndSketchDetach();
  testMultiRoundReusedOptionIdDisambiguation();
  testMoreLikeThis();
  testPresentVisualOptionsAndUpdateReply();
  await testMcpRegistryAndDispatch();
  testPhase3bEyesTokensAndUiContracts();
  console.log("proof:brainstorm-loop passed (8/8)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
