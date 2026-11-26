/**
 * Proof gate — agent can read canvas changes as CSS-level design diffs (Plan 026).
 *
 * Covers:
 *  1-15. Pure diff & formatter (`lib/canvas/design-changes.ts`)
 * 16-21. Real Convex snapshot queries & ensureCanvasSnapshot mutations on FakeConvex
 * 22.    MCP `get_canvas_changes` tool registration & request/response filtering
 * 23-24. `data-node-id` attributes in TSX and HTML export across all IR v6/v7 node types
 *
 * Run: npm run proof:canvas-changes
 */
import assert from "node:assert/strict";
import ts from "typescript";
import { describeDesignChanges, diffCanvasDesign } from "../lib/canvas/design-changes";
import { designNodeToTSX } from "../lib/canvas/design-node-to-tsx";
import { designNodeToHTML } from "../lib/canvas/design-node-to-html";
import { encodeStoredCanvasState, withDecodedCanvasState } from "../lib/canvas/canvas-state-codec";
import { normalizeRemoteCanvasState } from "../lib/canvas/canvas-convex-sync";
import { prepareCanvasDocumentSave } from "../lib/canvas/canvas-document";
import { registerStudioOsMcpTools } from "../lib/agent/mcp-tool-registry";
import {
  createEmptyCanvas,
  type ArtboardItem,
  type CanvasItem,
  type CodeItem,
  type FrameItem,
  type NoteItem,
  type TextItem,
  type UnifiedCanvasState,
} from "../lib/canvas/unified-canvas-state";
import type { ComponentMaster, DesignNode } from "../lib/canvas/design-node";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

installConvexAuthStub();
process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret";

// ── Builders ──────────────────────────────────────────────────────────────────

function node(
  id: string,
  type: DesignNode["type"],
  name: string,
  opts: Partial<Omit<DesignNode, "id" | "type" | "name">> = {},
): DesignNode {
  return {
    id,
    type,
    name,
    style: opts.style ?? {},
    ...(opts.content ? { content: opts.content } : {}),
    ...(opts.children ? { children: opts.children } : {}),
    ...(opts.responsiveOverrides ? { responsiveOverrides: opts.responsiveOverrides } : {}),
    ...(opts.hidden ? { hidden: opts.hidden } : {}),
    ...(opts.componentRef ? { componentRef: opts.componentRef } : {}),
  };
}

function artboard(
  id: string,
  name: string,
  pageTree: DesignNode,
  overrides: Partial<ArtboardItem> = {},
): ArtboardItem {
  return {
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name,
    pageTree,
    compiledCode: "/* regenerated */",
    ...overrides,
  };
}

function canvas(
  items: CanvasItem[],
  extras: Partial<UnifiedCanvasState> = {},
): UnifiedCanvasState {
  return { ...createEmptyCanvas(), items, ...extras };
}

function samplePage(overrides: {
  headlineFontSize?: number;
  headlineText?: string;
  headlineMobile?: Partial<DesignNode["style"]>;
  headlineHidden?: DesignNode["hidden"];
  ctaStyle?: DesignNode["style"];
  ctaMobile?: Partial<DesignNode["style"]>;
} = {}): DesignNode {
  return node("root", "frame", "Landing", {
    style: { display: "flex", flexDirection: "column", width: 1440 },
    children: [
      node("hero", "frame", "Hero", {
        style: { display: "flex", flexDirection: "column", gap: 16 },
        children: [
          node("h1", "text", "Headline", {
            style: { fontSize: overrides.headlineFontSize ?? 64, fontWeight: 600 },
            content: { text: overrides.headlineText ?? "Design with your agent" },
            ...(overrides.headlineMobile ? { responsiveOverrides: { mobile: overrides.headlineMobile } } : {}),
            ...(overrides.headlineHidden ? { hidden: overrides.headlineHidden } : {}),
          }),
          node("cta", "button", "CTA", {
            style: overrides.ctaStyle ?? { background: "#4B57DB", foreground: "#FFFFFF" },
            content: { label: "Start" },
            ...(overrides.ctaMobile ? { responsiveOverrides: { mobile: overrides.ctaMobile } } : {}),
          }),
        ],
      }),
    ],
  });
}

function wire(state: UnifiedCanvasState) {
  const prepared = prepareCanvasDocumentSave(state);
  return { state: encodeStoredCanvasState(prepared.state), schemaVersion: prepared.schemaVersion };
}

function decodeAndNormalize(storedRow: { state?: unknown } | null | undefined): UnifiedCanvasState {
  const decoded = withDecodedCanvasState(storedRow);
  assert.ok(decoded, "expected stored row to exist");
  return normalizeRemoteCanvasState(decoded.state);
}

// ── Cases 1–15: Pure diff ─────────────────────────────────────────────────────

function case01EqualStates() {
  const a = canvas([artboard("ab-1", "Home", samplePage())]);
  const b = canvas([artboard("ab-1", "Home", samplePage())]);
  const changes = diffCanvasDesign(a, b);
  assert.deepEqual(changes, []);
  assert.equal(describeDesignChanges(changes), "No design changes.");
  console.log("01. Equal states -> [] and 'No design changes.'");
}

function case02FontSizeChange() {
  const a = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 64 }))]);
  const b = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 72 }))]);
  const changes = diffCanvasDesign(a, b);
  assert.equal(changes.length, 1);
  const c = changes[0]!;
  assert.equal(c.kind, "style-changed");
  assert.equal(c.breakpoint, "desktop");
  assert.deepEqual(c.css, [{ property: "font-size", before: "64px", after: "72px" }]);
  console.log("02. Font size change -> single desktop style-changed 64px -> 72px");
}

function case03TextChange() {
  const a = canvas([artboard("ab-1", "Home", samplePage({ headlineText: "Old headline" }))]);
  const b = canvas([artboard("ab-1", "Home", samplePage({ headlineText: "New headline" }))]);
  const changes = diffCanvasDesign(a, b);
  assert.equal(changes.length, 1);
  const c = changes[0]!;
  assert.equal(c.kind, "content-changed");
  assert.equal(c.field, "text");
  assert.equal(c.before, "Old headline");
  assert.equal(c.after, "New headline");
  assert.equal(c.node.text, "Old headline", "NodeRef.text must be the old text for code search");
  console.log("03. Text change -> content-changed with old text in NodeRef");
}

function case04MobileOverrideAddedAndRemoved() {
  const base = canvas([artboard("ab-1", "Home", samplePage())]);
  const withMobile = canvas([artboard("ab-1", "Home", samplePage({ ctaMobile: { width: "fill" } }))]);

  const added = diffCanvasDesign(base, withMobile);
  assert.equal(added.length, 1);
  assert.equal(added[0]!.kind, "style-changed");
  assert.equal(added[0]!.breakpoint, "mobile");
  assert.deepEqual(added[0]!.css, [{ property: "width", before: null, after: "100%" }]);

  const removed = diffCanvasDesign(withMobile, base);
  assert.equal(removed.length, 1);
  assert.equal(removed[0]!.kind, "style-changed");
  assert.equal(removed[0]!.breakpoint, "mobile");
  assert.deepEqual(removed[0]!.css, [{ property: "width", before: "100%", after: null }]);
  console.log("04. Mobile override added/removed -> mobile-only style-changed");
}

function case05BaseStyleNoMobileDuplicate() {
  const a = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 48 }))]);
  const b = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 56 }))]);
  const changes = diffCanvasDesign(a, b);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]!.kind, "style-changed");
  assert.equal(changes[0]!.breakpoint, "desktop");
  console.log("05. Base style change with no mobile override -> desktop only, no mobile duplicate");
}

function case06SiblingReorders() {
  const makeList = (ids: string[]) =>
    canvas([
      artboard(
        "ab-1",
        "Home",
        node("root", "frame", "Root", {
          children: ids.map((id) => node(id, "text", `Item ${id}`, { content: { text: id } })),
        }),
      ),
    ]);

  const swap = diffCanvasDesign(makeList(["a", "b"]), makeList(["b", "a"]));
  assert.equal(swap.length, 1);
  assert.equal(swap[0]!.kind, "node-moved");
  assert.ok(!swap.some((c) => c.kind === "node-added" || c.kind === "node-removed"));

  const lastToFront = diffCanvasDesign(makeList(["a", "b", "c", "d"]), makeList(["d", "a", "b", "c"]));
  assert.equal(lastToFront.length, 1);
  assert.equal(lastToFront[0]!.kind, "node-moved");
  if (lastToFront[0]!.kind === "node-moved") {
    assert.equal(lastToFront[0]!.node.nodeId, "d");
    assert.equal(lastToFront[0]!.fromIndex, 3);
    assert.equal(lastToFront[0]!.toIndex, 0);
  }
  assert.ok(!lastToFront.some((c) => c.kind === "node-added" || c.kind === "node-removed"));
  console.log("06. Sibling swap and last-to-front -> exactly one node-moved, no add/remove");
}

function case07ReparentAndRestyle() {
  const before = canvas([
    artboard(
      "ab-1",
      "Home",
      node("root", "frame", "Root", {
        children: [
          node("p1", "frame", "P1", { children: [node("n1", "text", "Note", { style: { fontSize: 16 }, content: { text: "Hi" } })] }),
          node("p2", "frame", "P2", { children: [] }),
        ],
      }),
    ),
  ]);
  const after = canvas([
    artboard(
      "ab-1",
      "Home",
      node("root", "frame", "Root", {
        children: [
          node("p1", "frame", "P1", { children: [] }),
          node("p2", "frame", "P2", { children: [node("n1", "text", "Note", { style: { fontSize: 20 }, content: { text: "Hi" } })] }),
        ],
      }),
    ),
  ]);
  const changes = diffCanvasDesign(before, after);
  assert.equal(changes.length, 2);
  const moved = changes.find((c) => c.kind === "node-moved");
  const styled = changes.find((c) => c.kind === "style-changed");
  assert.ok(moved && moved.kind === "node-moved");
  assert.equal(moved.fromParentId, "p1");
  assert.equal(moved.toParentId, "p2");
  assert.ok(styled && styled.kind === "style-changed");
  assert.ok(!changes.some((c) => c.kind === "node-added" || c.kind === "node-removed"));
  console.log("07. Reparent + restyle -> one node-moved (different parents) + one style-changed");
}

function case08SubtreeAddRemoveAndSiblingInsert() {
  const sub = node("sub", "frame", "Footer", {
    children: [node("sub-child", "text", "Copy", { content: { text: "2026" } })],
  });
  const base = canvas([
    artboard("ab-1", "Home", node("root", "frame", "Root", { children: [node("a", "text", "A"), node("b", "text", "B")] })),
  ]);
  const withSub = canvas([
    artboard("ab-1", "Home", node("root", "frame", "Root", { children: [node("a", "text", "A"), sub, node("b", "text", "B")] })),
  ]);

  const added = diffCanvasDesign(base, withSub);
  assert.equal(added.length, 1, "inserting a subtree among kept siblings reports only top node-added, no node-moved");
  assert.equal(added[0]!.kind, "node-added");
  if (added[0]!.kind === "node-added") {
    assert.equal(added[0]!.node.nodeId, "sub");
    assert.equal(added[0]!.index, 1);
  }

  const removed = diffCanvasDesign(withSub, base);
  assert.equal(removed.length, 1, "removing a subtree reports only top node-removed");
  assert.equal(removed[0]!.kind, "node-removed");
  if (removed[0]!.kind === "node-removed") {
    assert.equal(removed[0]!.node.nodeId, "sub");
  }
  console.log("08. Subtree add/remove reports top only; insert among siblings gives no node-moved");
}

function case09MobileVisibility() {
  const a = canvas([artboard("ab-1", "Home", samplePage())]);
  const b = canvas([artboard("ab-1", "Home", samplePage({ headlineHidden: { mobile: true } }))]);
  const changes = diffCanvasDesign(a, b);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]!.kind, "visibility-changed");
  if (changes[0]!.kind === "visibility-changed") {
    assert.equal(changes[0]!.breakpoint, "mobile");
    assert.equal(changes[0]!.hidden, true);
  }
  console.log("09. Mobile hidden -> visibility-changed on mobile");
}

function case10ArtboardAddedAndRemoved() {
  const ab1 = artboard("ab-1", "Home", samplePage());
  const ab2 = artboard("ab-2", "Pricing", samplePage());
  const added = diffCanvasDesign(canvas([ab1]), canvas([ab1, ab2]));
  assert.equal(added.length, 1);
  assert.deepEqual(added[0], { kind: "item-added", itemId: "ab-2", itemKind: "artboard", itemName: "Pricing" });

  const removed = diffCanvasDesign(canvas([ab1, ab2]), canvas([ab1]));
  assert.equal(removed.length, 1);
  assert.deepEqual(removed[0], { kind: "item-removed", itemId: "ab-2", itemKind: "artboard", itemName: "Pricing" });
  console.log("10. Artboard added/removed -> item-added / item-removed");
}

function case11NonDesignNoiseIgnored() {
  const base = canvas([artboard("ab-1", "Home", samplePage())]);
  const movedAb = canvas([artboard("ab-1", "Home", samplePage(), { x: 420, y: -150 })]);
  assert.deepEqual(diffCanvasDesign(base, movedAb), []);

  const changedSelectionAndViewport = canvas([artboard("ab-1", "Home", samplePage())], {
    viewport: { pan: { x: 900, y: 300 }, zoom: 0.5 },
    selection: { selectedItemIds: ["ab-1"], activeItemId: "ab-1", selectedNodeId: "h1", selectedNodeIds: ["h1"] },
  });
  assert.deepEqual(diffCanvasDesign(base, changedSelectionAndViewport), []);

  const note: NoteItem = {
    id: "note-1",
    kind: "note",
    x: 10,
    y: 10,
    width: 200,
    height: 120,
    zIndex: 2,
    locked: false,
    text: "Remember contrast",
    color: "#FFFFFF",
  };
  const code: CodeItem = {
    id: "code-1",
    kind: "code",
    x: 50,
    y: 50,
    width: 400,
    height: 240,
    zIndex: 3,
    locked: false,
    name: "Spec",
    language: "typescript",
    content: "export const x = 1;",
  };
  const withNoteAndCode = canvas([artboard("ab-1", "Home", samplePage()), note, code]);
  assert.deepEqual(diffCanvasDesign(base, withNoteAndCode), []);
  console.log("11. Artboard x/y, selection, viewport, note, and code items -> []");
}

function case12CanvasLevelFrameAndText() {
  const frameA: FrameItem = {
    id: "fr-1",
    kind: "frame",
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    zIndex: 1,
    locked: false,
    name: "Card",
    style: { background: "#FFFFFF", borderRadius: 4 },
    children: [],
  };
  const frameB: FrameItem = { ...frameA, style: { background: "#F5F5F0", borderRadius: 4 } };

  const textA: TextItem = {
    id: "tx-1",
    kind: "text",
    x: 400,
    y: 0,
    width: 200,
    height: 40,
    zIndex: 2,
    locked: false,
    name: "Callout",
    style: { fontSize: 18 },
    content: { text: "Hello" },
  };
  const textB: TextItem = { ...textA, style: { fontSize: 24 } };

  const changes = diffCanvasDesign(canvas([frameA, textA]), canvas([frameB, textB]));
  assert.equal(changes.length, 2);
  assert.ok(changes.every((c) => c.kind === "style-changed"));
  assert.deepEqual(
    changes.map((c) => (c.kind === "style-changed" ? c.node.itemId : null)),
    ["fr-1", "tx-1"],
  );
  console.log("12. Canvas-level frame and text style changes -> style-changed each");
}

function case13DescribeFormat() {
  const a = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 64 }))]);
  const b = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 72 }))]);
  const text = describeDesignChanges(diffCanvasDesign(a, b));
  assert.ok(text.includes("font-size: 64px -> 72px"), `missing css delta: ${text}`);
  assert.ok(text.includes("Home:"), `missing item name: ${text}`);
  assert.ok(text.includes("Landing > Hero > Headline"), `missing node path: ${text}`);
  assert.ok(text.includes("[h1]"), `missing node id: ${text}`);
  console.log("13. describeDesignChanges includes CSS delta, item name, path, and [nodeId]");
}

function case14CoverImageAspectRatioClipPath() {
  const before = canvas([
    artboard(
      "ab-1",
      "Home",
      node("root", "frame", "Root", {
        children: [node("media", "frame", "Media", { style: {} })],
      }),
    ),
  ]);
  const after = canvas([
    artboard(
      "ab-1",
      "Home",
      node("root", "frame", "Root", {
        children: [
          node("media", "frame", "Media", {
            style: {
              coverImage: "https://example.com/bg.jpg",
              aspectRatio: 1.5,
              clipPath: { type: "circle", circle: { radius: 50, cx: 50, cy: 50 } },
            },
          }),
        ],
      }),
    ),
  ]);
  const changes = diffCanvasDesign(before, after);
  assert.equal(changes.length, 1);
  const c = changes[0]!;
  assert.equal(c.kind, "style-changed");
  const byProp = new Map(c.css.map((entry) => [entry.property, entry]));
  assert.deepEqual(byProp.get("cover-image"), {
    property: "cover-image",
    before: null,
    after: "url(https://example.com/bg.jpg)",
  });
  assert.equal(byProp.get("aspect-ratio")?.after, "1.5", "aspect-ratio must stay unitless, not 1.5px");
  assert.ok(byProp.has("clip-path"), "clip-path should be present");
  assert.ok(
    !c.css.some((entry) => entry.property.includes("webkit")),
    `must not emit -webkit- duplicate: ${JSON.stringify(c.css)}`,
  );
  const desc = describeDesignChanges(changes);
  assert.ok(desc.includes("cover-image: unset -> url(https://example.com/bg.jpg)"));
  console.log("14. coverImage, unitless aspectRatio, and single clip-path (no -webkit-)");
}

function case15ComponentInstances() {
  const makeMaster = (fontSize: number): ComponentMaster => ({
    id: "comp-card",
    name: "Feature Card",
    category: "cards",
    source: "user",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    tree: node("m-root", "frame", "CardRoot", {
      style: { display: "flex", flexDirection: "column" },
      children: [node("m-title", "text", "CardTitle", { style: { fontSize }, content: { text: "Fast" } })],
    }),
  });

  const inst = (id: string, titleOverride?: Partial<DesignNode["style"]>) =>
    node(id, "frame", `Instance ${id}`, {
      componentRef: {
        masterId: "comp-card",
        masterVersion: 1,
        overrides: titleOverride ? { "m-title": { style: titleOverride } } : {},
      },
    });

  // Override edit on one instance
  const beforeOverride = canvas(
    [artboard("ab-1", "Home", node("root", "frame", "Root", { children: [inst("inst-1"), inst("inst-2")] }))],
    { components: [makeMaster(20)] },
  );
  const afterOverride = canvas(
    [artboard("ab-1", "Home", node("root", "frame", "Root", { children: [inst("inst-1", { fontSize: 28 }), inst("inst-2")] }))],
    { components: [makeMaster(20)] },
  );
  const overrideDiff = diffCanvasDesign(beforeOverride, afterOverride);
  assert.equal(overrideDiff.length, 1);
  assert.equal(overrideDiff[0]!.kind, "style-changed");
  if (overrideDiff[0]!.kind === "style-changed") {
    assert.equal(overrideDiff[0]!.node.nodeId, "inst-1::m-title");
    assert.deepEqual(overrideDiff[0]!.css, [{ property: "font-size", before: "20px", after: "28px" }]);
  }

  // Master edit reflected at both instances
  const afterMasterEdit = canvas(
    [artboard("ab-1", "Home", node("root", "frame", "Root", { children: [inst("inst-1"), inst("inst-2")] }))],
    { components: [makeMaster(24)] },
  );
  const masterDiff = diffCanvasDesign(beforeOverride, afterMasterEdit);
  assert.equal(masterDiff.length, 2);
  assert.deepEqual(
    masterDiff.map((c) => (c.kind === "style-changed" ? c.node.nodeId : null)),
    ["inst-1::m-title", "inst-2::m-title"],
  );
  console.log("15. Component instance override and master edit both diffed at resolved nodes");
}

// ── Cases 16–21: Convex snapshots via FakeConvex ──────────────────────────────

async function cases16To21Snapshots() {
  const projects = await import("../convex/projects");
  process.env.ALLOW_SERVICE_AGENT_ACCESS = "true";

  // Case 16: loadCanvasSnapshot* exact, fallback to nearest below, never above, auth checks
  {
    const db = new FakeConvex();
    const ana = seedOwner(db, "ana");
    const bo = seedOwner(db, "bo");
    db.as(ana.userId);

    const rev1 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 60 }))]);
    const rev2 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 64 }))]);
    const rev3 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 72 }))]);

    const s1 = await db.run(projects.saveCanvas, { projectId: ana.projectId, ...wire(rev1) });
    assert.equal(s1.revision, 1);
    const s2 = await db.run(projects.saveCanvasForAgent, {
      projectId: ana.projectId,
      ...wire(rev2),
      expectedRevision: 1,
      serviceSecret: "proof-secret",
    });
    assert.equal(s2.revision, 2);
    const s3 = await db.run(projects.saveCanvas, { projectId: ana.projectId, ...wire(rev3), expectedRevision: 2 });
    assert.equal(s3.revision, 3);

    // Revision 2 has its own snapshot (agent write always snapshots).
    const snap2 = await db.run(projects.loadCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 2,
      serviceSecret: "proof-secret",
    });
    assert.equal(snap2?.revision, 2);
    const doc = await db.run(projects.loadCanvasForAgent, {
      projectId: ana.projectId,
      serviceSecret: "proof-secret",
    });
    const diff2to3 = diffCanvasDesign(decodeAndNormalize(snap2), decodeAndNormalize(doc));
    assert.equal(diff2to3.length, 1);
    assert.equal(diff2to3[0]!.kind, "style-changed");
    if (diff2to3[0]!.kind === "style-changed") {
      assert.deepEqual(diff2to3[0]!.css, [{ property: "font-size", before: "64px", after: "72px" }]);
    }

    // Revision 3 has no snapshot of its own -> nearest below is 2.
    const snap3 = await db.run(projects.loadCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 3,
      serviceSecret: "proof-secret",
    });
    assert.equal(snap3?.revision, 2, "must return nearest snapshot below when exact revision is absent");

    // Revision 1 must return 1, never 2 (above).
    const snap1 = await db.run(projects.loadCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 1,
      serviceSecret: "proof-secret",
    });
    assert.equal(snap1?.revision, 1, "must never return a snapshot above the requested revision");

    // Revision 0 has no snapshot at or below -> null.
    const snap0 = await db.run(projects.loadCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 0,
      serviceSecret: "proof-secret",
    });
    assert.equal(snap0, null);

    // Auth checks: wrong secret, wrong actingUserId, signed-in non-owner (even if project is public!).
    await db.fails(projects.loadCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 2,
      serviceSecret: "wrong-secret",
    });
    await db.fails(projects.loadCanvasSnapshotForUserAgent, {
      projectId: ana.projectId,
      revision: 2,
      actingUserId: bo.userId,
      serviceSecret: "proof-secret",
    });
    // Mark Ana's project public so canReadProject would allow Bo, proving loadCanvasSnapshot uses canWriteProject.
    await db.ctx().db.patch(ana.projectId, { visibility: "public" });
    db.as(bo.userId);
    await db.fails(projects.loadCanvasSnapshot, {
      projectId: ana.projectId,
      revision: 2,
    });
    // Owner succeeds.
    db.as(ana.userId);
    const ownerSnap = await db.run(projects.loadCanvasSnapshot, {
      projectId: ana.projectId,
      revision: 2,
    });
    assert.equal(ownerSnap?.revision, 2);
    console.log("16. loadCanvasSnapshot* exact, nearest-below, never-above, and owner-only auth");
  }

  // Cases 17, 18, 19: ensureCanvasSnapshotForAgent creates once, never patches doc, ignores stale rev
  {
    const db = new FakeConvex();
    const ana = seedOwner(db, "ana");
    db.as(ana.userId);

    const r1 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 50 }))]);
    const r2 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 60 }))]);
    const r3 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 70 }))]);

    await db.run(projects.saveCanvas, { projectId: ana.projectId, ...wire(r1) });
    await db.run(projects.saveCanvas, { projectId: ana.projectId, ...wire(r2), expectedRevision: 1 });
    await db.run(projects.saveCanvas, { projectId: ana.projectId, ...wire(r3), expectedRevision: 2 });

    // Only revision 1 was snapshotted by fast designer saves.
    assert.deepEqual(
      db.rows("canvasSnapshots").map((row) => row.revision),
      [1],
    );

    const docBefore = structuredClone(db.rows("canvasDocuments").find((row) => row.projectId === ana.projectId)!);

    // Case 17: first call creates snapshot for rev 3; second call is a no-op.
    const created = await db.run(projects.ensureCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 3,
      serviceSecret: "proof-secret",
    });
    assert.deepEqual(created, { revision: 3, created: true });
    assert.deepEqual(
      db.rows("canvasSnapshots").map((row) => row.revision),
      [1, 3],
    );

    const second = await db.run(projects.ensureCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 3,
      serviceSecret: "proof-secret",
    });
    assert.deepEqual(second, { revision: 3, created: false });
    assert.deepEqual(
      db.rows("canvasSnapshots").map((row) => row.revision),
      [1, 3],
    );
    console.log("17. ensureCanvasSnapshotForAgent creates rev 3 once and dedupes second call");

    // Case 18: canvasDocuments row is completely untouched (including lastSnapshotAt & lastSnapshotRevision).
    const docAfter = db.rows("canvasDocuments").find((row) => row.projectId === ana.projectId)!;
    assert.deepEqual(docAfter, docBefore, "canvasDocuments row must not be patched by ensureCanvasSnapshot");
    assert.equal(docAfter.lastSnapshotRevision, 1);
    assert.equal(docAfter.lastSnapshotAt, docBefore.lastSnapshotAt);
    console.log("18. canvasDocuments row unchanged (including lastSnapshotAt & lastSnapshotRevision)");

    // Case 19: stale revision (2 while doc is at 3) inserts nothing and returns { revision: 3, created: false }.
    const stale = await db.run(projects.ensureCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 2,
      serviceSecret: "proof-secret",
    });
    assert.deepEqual(stale, { revision: 3, created: false });
    assert.deepEqual(
      db.rows("canvasSnapshots").map((row) => row.revision),
      [1, 3],
    );
    console.log("19. Stale revision returns { revision: 3, created: false } and inserts nothing");
  }

  // Case 20: with 20 snapshots already stored, ensureCanvasSnapshotForAgent prunes to <= 20
  {
    const db = new FakeConvex();
    const ana = seedOwner(db, "ana");
    db.as(ana.userId);

    // 20 agent saves -> 20 snapshots (revisions 1..20).
    for (let rev = 1; rev <= 20; rev++) {
      const state = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 20 + rev }))]);
      const res = await db.run(projects.saveCanvasForAgent, {
        projectId: ana.projectId,
        ...wire(state),
        expectedRevision: rev === 1 ? undefined : rev - 1,
        serviceSecret: "proof-secret",
      });
      assert.equal(res.revision, rev);
    }
    assert.equal(db.rows("canvasSnapshots").length, 20);

    // Designer save -> revision 21 (no snapshot yet).
    const rev21 = canvas([artboard("ab-1", "Home", samplePage({ headlineFontSize: 99 }))]);
    const saved21 = await db.run(projects.saveCanvas, {
      projectId: ana.projectId,
      ...wire(rev21),
      expectedRevision: 20,
    });
    assert.equal(saved21.revision, 21);
    assert.equal(db.rows("canvasSnapshots").length, 20);

    const ensured = await db.run(projects.ensureCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 21,
      serviceSecret: "proof-secret",
    });
    assert.deepEqual(ensured, { revision: 21, created: true });
    assert.ok(db.rows("canvasSnapshots").length <= 20, `expected <= 20 snapshots, got ${db.rows("canvasSnapshots").length}`);
    assert.equal(db.rows("canvasSnapshots").length, 20);
    assert.ok(db.rows("canvasSnapshots").some((row) => row.revision === 21));
    console.log("20. With 20 snapshots stored, ensureCanvasSnapshotForAgent prunes to at most 20");
  }

  // Case 21: ensureCanvasSnapshot* auth checks
  {
    const db = new FakeConvex();
    const ana = seedOwner(db, "ana");
    const bo = seedOwner(db, "bo");
    db.as(ana.userId);
    await db.run(projects.saveCanvas, { projectId: ana.projectId, ...wire(canvas([artboard("ab-1", "Home", samplePage())])) });

    await db.fails(projects.ensureCanvasSnapshotForAgent, {
      projectId: ana.projectId,
      revision: 1,
      serviceSecret: "bad-secret",
    });
    await db.fails(projects.ensureCanvasSnapshotForUserAgent, {
      projectId: ana.projectId,
      revision: 1,
      actingUserId: bo.userId,
      serviceSecret: "proof-secret",
    });
    db.as(bo.userId);
    await db.fails(projects.ensureCanvasSnapshot, {
      projectId: ana.projectId,
      revision: 1,
    });
    console.log("21. ensureCanvasSnapshot* rejects wrong secret, wrong actingUserId, and non-owner");
  }
}

// ── Case 22: MCP tool registration & payload shaping ──────────────────────────

async function case22McpTool() {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    requests.push({ path: url.pathname, body });
    return new Response(
      JSON.stringify({
        projectId: body.projectId,
        revision: 5,
        sinceRevision: body.sinceRevision,
        baseRevision: body.sinceRevision,
        exact: true,
        changes: [{ kind: "style-changed", css: [{ property: "font-size", before: "64px", after: "72px" }] }],
        text: 'Home: Landing > Hero > Headline [h1] ("Design"): font-size: 64px -> 72px.',
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const tools: Record<
      string,
      (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>
    > = {};
    registerStudioOsMcpTools(
      { registerTool: (name: string, _config: unknown, handler: never) => { tools[name] = handler; } } as never,
      () => ({ apiBase: "http://proof.local", headers: {}, defaultProjectId: "proj-1" }),
    );

    const handler = tools["get_canvas_changes"];
    assert.ok(handler, "get_canvas_changes must be registered");

    const defaultRes = await handler({ sinceRevision: 3 }, {});
    assert.ok(!defaultRes.isError);
    const defaultPayload = JSON.parse(defaultRes.content[0]!.text);
    assert.equal(requests[0]?.path, "/api/agent/canvas");
    assert.deepEqual(requests[0]?.body, { action: "changes", projectId: "proj-1", sinceRevision: 3 });
    assert.equal("changes" in defaultPayload, false, "default response must omit changes JSON");
    assert.ok(typeof defaultPayload.text === "string" && defaultPayload.text.includes("font-size: 64px -> 72px"));

    const jsonRes = await handler({ sinceRevision: 3, includeJson: true }, {});
    assert.ok(!jsonRes.isError);
    const jsonPayload = JSON.parse(jsonRes.content[0]!.text);
    assert.ok(Array.isArray(jsonPayload.changes) && jsonPayload.changes.length === 1, "includeJson: true must include changes");

    // Also verify get_screen_design forwards nodeIds.
    const screenHandler = tools["get_screen_design"];
    assert.ok(screenHandler, "get_screen_design must be registered");
    await screenHandler({ artboardId: "ab-1", format: "tsx", nodeIds: true }, {});
    assert.equal(requests[2]?.path, "/api/agent/screen-design");
    assert.equal(requests[2]?.body.nodeIds, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("22. get_canvas_changes registered, posts action:'changes', omits/includes changes JSON");
}

// ── Cases 23–24: TSX & HTML data-node-id across all IR v6/v7 node types ───────

function richExportTree(): { tree: DesignNode; allIds: string[]; quotedId: string } {
  const quotedId = 'btn-"quoted"';
  const tree = node("root-frame", "frame", "Page", {
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 16,
      coverImage: "https://example.com/cover.jpg",
    },
    children: [
      node("text-node", "text", "Title", {
        style: { fontSize: 32 },
        content: { kicker: "Intro", text: "Hello", subtext: "Subtitle" },
      }),
      node("img-plain", "image", "Photo", {
        content: { src: "https://example.com/a.jpg", alt: "A" },
      }),
      node("img-linked", "image", "Linked Photo", {
        content: { src: "https://example.com/b.jpg", alt: "B", href: "https://example.com" },
      }),
      node(quotedId, "button", "CTA", {
        content: { label: "Go" },
      }),
      node("btn-link", "button", "Link CTA", {
        content: { label: "Docs", href: "https://example.com/docs" },
      }),
      node("div-1", "divider", "Rule", {}),
      node("ico-1", "icon", "Spark", {
        content: { iconName: "sparkles", label: "Sparkles" },
      }),
      node("inp-text", "input", "Email", {
        content: { inputType: "email", placeholder: "you@example.com" },
      }),
      node("inp-search", "input", "Search", {
        content: { inputType: "search", placeholder: "Search..." },
      }),
      node("inp-select", "input", "Plan", {
        content: { inputType: "select", placeholder: "Choose plan" },
      }),
      node("inp-toggle", "input", "Active", {
        content: { inputType: "toggle", checked: true },
      }),
      node("svg-1", "svg", "Mark", {
        content: {
          svgViewBox: "0 0 24 24",
          svgElements: [{ tag: "circle", attrs: { cx: 12, cy: 12, r: 8 } }],
        },
      }),
    ],
  });
  const allIds = [
    "root-frame",
    "text-node",
    "img-plain",
    "img-linked",
    quotedId,
    "btn-link",
    "div-1",
    "ico-1",
    "inp-text",
    "inp-search",
    "inp-select",
    "inp-toggle",
    "svg-1",
  ];
  return { tree, allIds, quotedId };
}

function case23TsxNodeIds() {
  const { tree, allIds, quotedId } = richExportTree();

  const defaultTsx = designNodeToTSX(tree);
  const explicitFalseTsx = designNodeToTSX(tree, { nodeIdAttributes: false });
  assert.equal(defaultTsx, explicitFalseTsx, "default TSX must be byte-identical to nodeIdAttributes: false");
  assert.equal(defaultTsx.includes("data-node-id"), false, "default TSX must not emit data-node-id");

  const withIds = designNodeToTSX(tree, { nodeIdAttributes: true });
  const totalOccurrences = (withIds.match(/data-node-id=/g) ?? []).length;
  assert.equal(
    totalOccurrences,
    allIds.length,
    `expected exactly ${allIds.length} data-node-id attributes (no duplicates on wrappers), got ${totalOccurrences}`,
  );

  for (const id of allIds) {
    if (id === quotedId) {
      const expectedExpr = `data-node-id={${JSON.stringify(quotedId)}}`;
      assert.ok(withIds.includes(expectedExpr), `expected escaped JSX attribute ${expectedExpr}`);
    } else {
      const expected = `data-node-id="${id}"`;
      const count = withIds.split(expected).length - 1;
      assert.equal(count, 1, `expected ${expected} exactly once, found ${count}`);
    }
  }

  // Verify the emitted TSX parses with zero TypeScript syntax diagnostics (double-quoted id does not break JSX).
  const transpiled = ts.transpileModule(withIds, {
    fileName: "Export.tsx",
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  });
  assert.deepEqual(transpiled.diagnostics ?? [], [], "TSX with nodeIdAttributes (including quoted id) must parse cleanly");
  console.log("23. designNodeToTSX default byte-identical; nodeIdAttributes emits once per node (v6+v7) & escapes quotes");
}

function case24HtmlNodeIds() {
  const { tree, allIds, quotedId } = richExportTree();
  const html = designNodeToHTML(tree, { nodeIdAttributes: true });

  for (const id of allIds) {
    const escaped = id === quotedId ? 'btn-&quot;quoted&quot;' : id;
    const expected = `data-node-id="${escaped}"`;
    const count = html.split(expected).length - 1;
    assert.equal(count, 1, `HTML expected ${expected} exactly once, found ${count}`);
  }
  console.log("24. designNodeToHTML with nodeIdAttributes emits every v6+v7 node id once");
}

async function main() {
  case01EqualStates();
  case02FontSizeChange();
  case03TextChange();
  case04MobileOverrideAddedAndRemoved();
  case05BaseStyleNoMobileDuplicate();
  case06SiblingReorders();
  case07ReparentAndRestyle();
  case08SubtreeAddRemoveAndSiblingInsert();
  case09MobileVisibility();
  case10ArtboardAddedAndRemoved();
  case11NonDesignNoiseIgnored();
  case12CanvasLevelFrameAndText();
  case13DescribeFormat();
  case14CoverImageAspectRatioClipPath();
  case15ComponentInstances();
  await cases16To21Snapshots();
  await case22McpTool();
  case23TsxNodeIds();
  case24HtmlNodeIds();
  console.log("[proof:canvas-changes] 24/24 cases passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
