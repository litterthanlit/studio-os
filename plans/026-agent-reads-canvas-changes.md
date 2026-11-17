# Plan 026 (M2A task A.7): The agent can ask what the designer changed on the canvas, as changes it can apply to code

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat e244cd2..HEAD -- convex/projects.ts lib/agent/convex-agent-client.ts app/api/agent/canvas/route.ts lib/agent/mcp-tool-registry.ts lib/canvas/design-style-to-css.ts lib/canvas/design-node-to-html.ts lib/canvas/canvas-save-policy.ts scripts/agent-platform-proof.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. `lib/agent/mcp-tool-registry.ts` and
> `convex/projects.ts` are hotspot files: plans 017 and 018 add tools to
> the registry, and pull requests #35 and #43 edit one tool description in
> it. Additions elsewhere in those files are expected. A change to an
> excerpt quoted below is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW to MEDIUM. It adds three read-only queries, three
  mutations that store a snapshot without changing the document's revision,
  one route action and one tool. The one existing behaviour that changes:
  `get_canvas` now stores a snapshot of the revision it served.
- **Depends on**: none. It is more useful after 003 (done), 021 and 022,
  because those make it normal for the designer to edit while the agent
  works. It does not need plan 023.
- **Category**: feature (agent platform)
- **Planned at**: commit `e244cd2` on `main`, 2026-11-17

## Why this matters

The owner's goal is designing with a coding agent, with as few steps as
possible between a design decision and shipped code. Today the path from
code to canvas exists (the agent writes a design with `write_canvas`), and
the path from canvas to code exists only as a full re-export
(`get_screen_design` returns the whole screen as HTML or TSX). When the
designer nudges a headline from 64 px to 72 px on the canvas, the agent's
only option is to read the whole screen again and work out by itself what
moved. On a real page that is thousands of tokens to find one number, and
the agent often rewrites code that did not need to change.

Competitors remove this step by making the canvas the code (Paper, Kite)
or by rendering the user's repository (Dessn). Studio OS keeps its own
design model, so it needs the other answer: tell the agent exactly what
changed, in CSS terms, so it can make the same small edit in the user's
code.

After this plan, an agent can call one tool, `get_canvas_changes`, with
the revision it last saw. It gets back a short list such as:

```
Landing > Hero > Headline ("Design with your agent") (desktop): font-size: 64px -> 72px.
Landing > Hero > Headline ("Design with your agent"): text changed from "Design with your agent" to "Design with your agent, live".
Landing > Hero > CTA ("Start") (mobile): width: unset -> 100%.
Moved Landing > Features > Feature 2 ("Safe") from position 2 to 1.
Added frame at Landing > Footer, position 3. Read it with get_node.
```

That output is real: it is what the prototype of the code in Step 1
printed for a test design. The quoted text is the text as the agent last
saw it, which is the text still standing in the agent's source code, so
the agent can search its code for it.

## Current state

Line numbers are for commit `e244cd2`.

**Agent tools.** `lib/agent/mcp-tool-registry.ts` registers tools with
`server.registerTool(name, { description, inputSchema }, handler)`. The
canvas tools call one route. `get_canvas` at lines 87 to 107:

```ts
  server.registerTool(
    "get_canvas",
    {
      description:
        "Load a project canvas. Returns a compact summary plus the project's stored taste profile and design tokens by default. Set includeState true for the full canvas JSON.",
      inputSchema: {
        projectId: z.string().optional(),
        includeState: z.boolean().optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, async (context) => {
        const result = await callStudioApi<JsonRecord>(context, "/api/agent/canvas", {
          action: "get",
          projectId: resolveProjectId(context, args.projectId),
        });
        if (args.includeState) return result;
        const { canvasState: _canvasState, ...rest } = result;
        return rest;
      }),
  );
```

**The route.** `app/api/agent/canvas/route.ts` takes
`action: "get" | "get_node" | "get_code" | "write"` (line 36). Every action
authorizes with `authorizeAgentProjectAccess`, builds `convexAuth` with
`agentConvexAuthFromResult(auth)`, and loads the canvas with
`agentLoadCanvas(convexAuth, auth.projectId!)`. `get` and `write` both
return `revision`. The last line of the handler (line 202) is:

```ts
  return NextResponse.json({ error: "action must be get, get_node, get_code, or write" }, { status: 400 });
```

**Loading for an agent.** `lib/agent/convex-agent-client.ts`,
`agentLoadCanvas` (lines 46 to 74), picks one of three Convex queries:
`api.projects.loadCanvasForUserAgent` (a personal token: `actingUserId` and
`serviceSecret`), `api.projects.loadCanvasForAgent` (service secret only),
or `api.projects.loadCanvas` (a signed-in user's own token). It wraps each
result in `withDecodedCanvasState`, because the stored state can be a JSON
string.

**Snapshots.** `convex/schema.ts` lines 116 to 126 define `canvasSnapshots`
with `canvasDocumentId`, `revision`, `state`, `createdAt` and the index
`by_document_revision` on `["canvasDocumentId", "revision"]`.
`lib/canvas/canvas-save-policy.ts`, `shouldWriteCanvasSnapshot` (lines 62
to 86), writes a snapshot on every agent write
(`if (writer === "agent") return true;`), on every 20th designer revision,
and when 10 minutes have passed since the last one. The newest 20 per
document are kept (`CANVAS_SNAPSHOT_KEEP_PER_DOCUMENT = 20`). So the state
an agent just wrote is stored and can be read back by its revision. No
query reads a snapshot today: `convex/projects.ts` only inserts and prunes
them.

**Authorization helpers in `convex/projects.ts`.** `loadCanvasForAgent`
(lines 331 to 345) checks `assertServiceSecret(args.serviceSecret)` and that
the project exists and is not deleted. `loadCanvasForUserAgent` (lines 412
to 427) checks the secret and
`requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId)`.
`loadCanvas` (lines 94 to 103) is the signed-in user's query; its check is
`await canReadProject(ctx, args.projectId);`.

**Style to CSS.** `lib/canvas/design-style-to-css.ts` exports
`designStyleToCSS(style): CSSProperties`.
`lib/canvas/design-node-to-html.ts` exports
`serializeInlineStyle(css: CSSProperties): string` (line 48), which is how
the exporter writes a value: a number becomes `px` where CSS needs a unit.
`lib/canvas/canvas-item-conversion.ts` exports `getNodeTree(item)`, the
required way to read an item's tree (see "Constraints" in `CLAUDE.md`).

**Conventions.** Proofs are `scripts/*-proof.ts` with `node:assert/strict`,
registered as `proof:<name>` in `package.json`; `npm run proof:all` runs
every `proof:*` script. `scripts/agent-platform-proof.ts` line 404 lists
the canvas tool names it expects in the registry source. Offline Convex
tests use `scripts/lib/fake-convex.ts` (`installConvexAuthStub`,
`FakeConvex`, `seedOwner`, `db.as`, `db.run`, `db.insertRaw`); see
`scripts/canvas-hash-stored-proof.ts` for a proof that drives real
mutations from `convex/projects.ts` through it.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Convex types | `npx tsc -p convex/tsconfig.json --noEmit` | exit 0 |
| Lint | `npx eslint . --ignore-pattern ".claude/**"` | 0 errors |
| This plan's proof | `npm run proof:canvas-changes` | exit 0 |
| Agent proofs | `npm run proof:agent-platform`, `npm run proof:agent-write-rebase` | exit 0 |
| All proofs | `npm run proof:all` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` | `N/N passed` in both |
| Build | `npm run build` | exit 0 |

Proof runs rewrite `docs/proofs/convex-canvas-limits.json`. Restore it with
`git checkout -- docs/proofs/convex-canvas-limits.json` before committing.
`proof:render-parity` fails about one run in ten on unrelated code (finding
T-22); re-run it alone before blaming this change. Do not run
`npx convex dev` or `npx convex deploy`, and do not contact any Convex
deployment.

## Scope

**In scope:**

- `lib/canvas/design-changes.ts` (new)
- `convex/projects.ts`: three read-only queries and three small mutations
  that store a snapshot of the current revision (Step 2b)
- `lib/agent/convex-agent-client.ts`: one function
- `app/api/agent/canvas/route.ts`: one action
- `lib/agent/mcp-tool-registry.ts`: one tool
- `scripts/canvas-changes-proof.ts` (new), `scripts/agent-platform-proof.ts`
  (one name added to a list), `package.json` (one script line)
- `scripts/lib/fake-convex.ts`: honour `.lte` on an index (Step 5)
- A doc entry, only if a doc lists the agent tools. On `e244cd2`,
  `grep -rln "patch_node" docs/ README.md` prints nothing, so there is none

**Out of scope:**

- Mapping a node to a file and line in the user's repository. That needs
  designs imported from code, which plan 023 measures. This plan gives the
  agent the node's name path and the text it last saw, which is enough to
  search with.
- Writing to the user's repository. The agent applies the changes.
- Any change to when snapshots are written or how many are kept.
- The editor. No UI in this plan.
- Component masters (top-level `components`). Report nothing for them.

## Git workflow

Branch from `main`. One commit per step is fine. Commit messages:
`feat(canvas): diff two canvas states as CSS-level design changes`,
`feat(agent): get_canvas_changes tells the agent what the designer changed`.
Open one pull request for this plan. Do not merge it.

## Steps

### Step 1: The diff, as a pure module

Create `lib/canvas/design-changes.ts` with exactly this content. It was
run against a test design before this plan was written; the output is in
"Why this matters".

```ts
import type { CSSProperties } from "react";
import type { DesignNode, DesignNodeContent, DesignNodeStyle } from "./design-node";
import { designStyleToCSS } from "./design-style-to-css";
import { serializeInlineStyle } from "./design-node-to-html";
import { getNodeTree } from "./canvas-item-conversion";
import type { CanvasItem, UnifiedCanvasState } from "./unified-canvas-state";

export type CssChange = { property: string; before: string | null; after: string | null };

export type NodeRef = {
  itemId: string;
  itemName: string | null;
  nodeId: string;
  /** Node names from the item's root down to this node. */
  path: string[];
  type: DesignNode["type"];
  /** The node's own text, shortened: what to search for in source code. */
  text: string | null;
};

export type DesignChange =
  | { kind: "item-added" | "item-removed"; itemId: string; itemKind: CanvasItem["kind"]; itemName: string | null }
  | { kind: "node-added"; node: NodeRef; parentId: string | null; index: number }
  | { kind: "node-removed"; node: NodeRef; parentId: string | null }
  | { kind: "node-moved"; node: NodeRef; fromParentId: string | null; toParentId: string | null; fromIndex: number; toIndex: number }
  | { kind: "content-changed"; node: NodeRef; field: keyof DesignNodeContent; before: string | null; after: string | null }
  | { kind: "style-changed"; node: NodeRef; breakpoint: "desktop" | "mobile"; css: CssChange[] }
  | { kind: "visibility-changed"; node: NodeRef; breakpoint: "desktop" | "mobile"; hidden: boolean }
  | { kind: "renamed"; node: NodeRef; before: string; after: string };

const TEXT_LIMIT = 80;
const CONTENT_FIELDS: Array<keyof DesignNodeContent> = [
  "text", "subtext", "kicker", "label", "href", "src", "alt", "icon", "price", "badge", "meta",
];

function kebab(property: string): string {
  return property.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

/** One CSS property as the exporter writes it: `{ fontSize: 18 }` gives "18px". */
function cssValue(property: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const declaration = serializeInlineStyle({ [property]: value } as CSSProperties);
  const colon = declaration.indexOf(":");
  if (colon < 0) return null;
  return declaration.slice(colon + 1).replace(/;\s*$/, "").trim() || null;
}

function cssOf(style: DesignNodeStyle | undefined): Record<string, string> {
  const css = designStyleToCSS(style ?? ({} as DesignNodeStyle)) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [property, value] of Object.entries(css)) {
    const text = cssValue(property, value);
    if (text !== null) out[kebab(property)] = text;
  }
  return out;
}

function diffCss(before: Record<string, string>, after: Record<string, string>): CssChange[] {
  const changes: CssChange[] = [];
  for (const property of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const a = before[property] ?? null;
    const b = after[property] ?? null;
    if (a !== b) changes.push({ property, before: a, after: b });
  }
  return changes;
}

function mobileStyle(node: DesignNode): DesignNodeStyle {
  return { ...node.style, ...(node.responsiveOverrides?.mobile ?? {}) } as DesignNodeStyle;
}

function shorten(value: string | undefined): string | null {
  if (!value) return null;
  const flat = value.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  return flat.length > TEXT_LIMIT ? `${flat.slice(0, TEXT_LIMIT - 1)}…` : flat;
}

type Located = { node: DesignNode; parentId: string | null; index: number; path: string[] };

function locate(root: DesignNode): Map<string, Located> {
  const map = new Map<string, Located>();
  const visit = (node: DesignNode, parentId: string | null, index: number, path: string[]) => {
    const here = [...path, node.name];
    // A repeated id is kept once (the first); the validator renames duplicates on write.
    if (!map.has(node.id)) map.set(node.id, { node, parentId, index, path: here });
    (node.children ?? []).forEach((child, i) => visit(child, node.id, i, here));
  };
  visit(root, null, 0, []);
  return map;
}

function itemName(item: CanvasItem): string | null {
  const name = (item as { name?: unknown }).name;
  return typeof name === "string" && name ? name : null;
}

/**
 * `textFrom` is the node as the agent last saw it: its text is what still stands in the
 * agent's source code, so that is the text to search for.
 */
function refOf(item: CanvasItem, located: Located, textFrom: DesignNode = located.node): NodeRef {
  const content = textFrom.content;
  return {
    itemId: item.id,
    itemName: itemName(item),
    nodeId: located.node.id,
    path: located.path,
    type: located.node.type,
    text: shorten(content?.text ?? content?.label ?? content?.alt),
  };
}

function diffTrees(item: CanvasItem, beforeRoot: DesignNode, afterRoot: DesignNode): DesignChange[] {
  const before = locate(beforeRoot);
  const after = locate(afterRoot);
  const changes: DesignChange[] = [];
  const removed = new Set<string>();
  const added = new Set<string>();

  for (const [id, was] of before) {
    if (after.has(id)) continue;
    removed.add(id);
    // Report the top of a removed subtree only.
    if (was.parentId !== null && removed.has(was.parentId)) continue;
    if (was.parentId !== null && !after.has(was.parentId)) continue;
    changes.push({ kind: "node-removed", node: refOf(item, was), parentId: was.parentId });
  }

  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was) {
      added.add(id);
      if (now.parentId !== null && !before.has(now.parentId)) continue;
      changes.push({ kind: "node-added", node: refOf(item, now), parentId: now.parentId, index: now.index });
      continue;
    }
    const ref = refOf(item, now, was.node);
    if (was.parentId !== now.parentId) {
      changes.push({ kind: "node-moved", node: ref, fromParentId: was.parentId, toParentId: now.parentId, fromIndex: was.index, toIndex: now.index });
    }
    if (was.node.name !== now.node.name) {
      changes.push({ kind: "renamed", node: ref, before: was.node.name, after: now.node.name });
    }
    for (const field of CONTENT_FIELDS) {
      const a = was.node.content?.[field] ?? null;
      const b = now.node.content?.[field] ?? null;
      if (a !== b) changes.push({ kind: "content-changed", node: ref, field, before: a, after: b });
    }
    const desktop = diffCss(cssOf(was.node.style), cssOf(now.node.style));
    if (desktop.length) changes.push({ kind: "style-changed", node: ref, breakpoint: "desktop", css: desktop });
    // Mobile: what a phone sees, minus what the desktop change already says.
    const desktopKey = new Set(desktop.map((c) => `${c.property}|${c.before}|${c.after}`));
    const mobile = diffCss(cssOf(mobileStyle(was.node)), cssOf(mobileStyle(now.node))).filter(
      (c) => !desktopKey.has(`${c.property}|${c.before}|${c.after}`),
    );
    if (mobile.length) changes.push({ kind: "style-changed", node: ref, breakpoint: "mobile", css: mobile });
    for (const breakpoint of ["desktop", "mobile"] as const) {
      const a = Boolean(was.node.hidden?.[breakpoint]);
      const b = Boolean(now.node.hidden?.[breakpoint]);
      if (a !== b) changes.push({ kind: "visibility-changed", node: ref, breakpoint, hidden: b });
    }
  }

  // A reorder inside one parent: report children whose order among the kept siblings changed.
  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was || was.parentId !== now.parentId) continue;
    const keptBefore = (was.node.children ?? []).map((c) => c.id).filter((c) => after.get(c)?.parentId === id);
    const keptAfter = (now.node.children ?? []).map((c) => c.id).filter((c) => before.get(c)?.parentId === id);
    if (keptBefore.join("\n") === keptAfter.join("\n")) continue;
    for (const childId of keptAfter) {
      const from = keptBefore.indexOf(childId);
      const to = keptAfter.indexOf(childId);
      if (from === to) continue;
      const child = after.get(childId)!;
      changes.push({ kind: "node-moved", node: refOf(item, child, before.get(childId)!.node), fromParentId: id, toParentId: id, fromIndex: before.get(childId)!.index, toIndex: child.index });
    }
  }
  return changes;
}

/** Everything that differs between two canvas states, in terms a coding agent can act on. */
export function diffCanvasDesign(before: UnifiedCanvasState, after: UnifiedCanvasState): DesignChange[] {
  const changes: DesignChange[] = [];
  const beforeItems = new Map(before.items.map((item) => [item.id, item]));
  const afterItems = new Map(after.items.map((item) => [item.id, item]));
  for (const [id, item] of beforeItems) {
    if (!afterItems.has(id) && getNodeTree(item)) {
      changes.push({ kind: "item-removed", itemId: id, itemKind: item.kind, itemName: itemName(item) });
    }
  }
  for (const [id, item] of afterItems) {
    const tree = getNodeTree(item);
    if (!tree) continue;
    const was = beforeItems.get(id);
    const wasTree = was ? getNodeTree(was) : null;
    if (!was || !wasTree) {
      changes.push({ kind: "item-added", itemId: id, itemKind: item.kind, itemName: itemName(item) });
      continue;
    }
    changes.push(...diffTrees(item, wasTree, tree));
  }
  return changes;
}

function where(node: NodeRef): string {
  const label = node.path.join(" > ");
  return node.text ? `${label} ("${node.text}")` : label;
}

/** The change list as short lines an agent can read without parsing JSON. */
export function describeDesignChanges(changes: DesignChange[]): string {
  if (changes.length === 0) return "No design changes.";
  return changes
    .map((change) => {
      switch (change.kind) {
        case "item-added":
          return `Added ${change.itemKind} "${change.itemName ?? change.itemId}". Read it with get_screen_design.`;
        case "item-removed":
          return `Removed ${change.itemKind} "${change.itemName ?? change.itemId}".`;
        case "node-added":
          return `Added ${change.node.type} at ${where(change.node)}, position ${change.index + 1}. Read it with get_node.`;
        case "node-removed":
          return `Removed ${change.node.type} at ${where(change.node)}.`;
        case "node-moved":
          return change.fromParentId === change.toParentId
            ? `Moved ${where(change.node)} from position ${change.fromIndex + 1} to ${change.toIndex + 1}.`
            : `Moved ${where(change.node)} to a different parent, position ${change.toIndex + 1}.`;
        case "content-changed":
          return `${where(change.node)}: ${change.field} changed from ${JSON.stringify(change.before)} to ${JSON.stringify(change.after)}.`;
        case "renamed":
          return `Renamed layer "${change.before}" to "${change.after}".`;
        case "visibility-changed":
          return `${where(change.node)}: ${change.hidden ? "hidden" : "shown"} on ${change.breakpoint}.`;
        case "style-changed":
          return `${where(change.node)} (${change.breakpoint}): ${change.css
            .map((c) => `${c.property}: ${c.before ?? "unset"} -> ${c.after ?? "unset"}`)
            .join("; ")}.`;
      }
    })
    .join("\n");
}
```

Rules this code follows, so you can review it:

- Nodes are matched by id. A node that changed parent is "moved", never
  "removed and added".
- Only the top of an added or removed subtree is reported.
- A style change is reported as CSS declarations, formatted by the same
  function the exporter uses, so `fontSize: 72` reads `font-size: 72px`.
- The mobile entry lists what a phone sees differently, minus anything the
  desktop entry already says.
- `NodeRef.text` is the text before the change.
- Canvas position (`x`, `y` of an item), selection, viewport, notes, arrows
  and code items produce no change: they are not part of the built page.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Read a snapshot by revision

In `convex/projects.ts`, add one helper and three queries next to the
existing load queries. Each returns the newest snapshot whose revision is
at or below the requested one, or `null`.

```ts
async function snapshotAtOrBefore(ctx: QueryCtx, projectId: Id<"projects">, revision: number) {
  const doc = await ctx.db
    .query("canvasDocuments")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .unique();
  if (!doc) return null;
  const snapshot = await ctx.db
    .query("canvasSnapshots")
    .withIndex("by_document_revision", (q) =>
      q.eq("canvasDocumentId", doc._id).lte("revision", revision),
    )
    .order("desc")
    .first();
  return snapshot ? { revision: snapshot.revision, state: snapshot.state, createdAt: snapshot.createdAt } : null;
}
```

- `loadCanvasSnapshotForAgent`: args `projectId`, `revision: v.number()`,
  `serviceSecret`. Same checks as `loadCanvasForAgent`.
- `loadCanvasSnapshotForUserAgent`: args `projectId`, `revision`,
  `actingUserId`, `serviceSecret`. Same checks as `loadCanvasForUserAgent`.
- `loadCanvasSnapshot`: args `projectId`, `revision`. Same access check as
  `loadCanvas`.

Copy the checks from the query each one mirrors; do not write a new access
rule. Import `QueryCtx` from `./_generated/server` if the file does not
already.

In `lib/agent/convex-agent-client.ts`, add
`agentLoadCanvasSnapshot(auth, projectId, revision)` with the same three
branches as `agentLoadCanvas`, each wrapped in `withDecodedCanvasState`
(`lib/canvas/canvas-state-codec.ts:22`: it decodes the `state` field of
any object that has one, so the snapshot result can be passed to it as is).

**Verify**: `npm run typecheck` and
`npx tsc -p convex/tsconfig.json --noEmit` exit 0.

### Step 2b: Make sure the revision an agent was given is stored

Without this step the tool is exact only after an agent write. The common
flow is the other one: the designer generates or edits in the editor, and
the agent reads the design. Designer saves store a snapshot only every
20th revision or every 10 minutes, so the revision the agent read usually
has no snapshot, and every answer would be `exact: false` and include
changes the agent already has.

In `convex/projects.ts`, add a helper and three mutations that mirror the
three save mutations' access checks (`saveCanvasForAgent`,
`saveCanvasForUserAgent`, `saveCanvas`; copy the checks, do not write new
ones):

- `ensureCanvasSnapshotForAgent`, `ensureCanvasSnapshotForUserAgent`,
  `ensureCanvasSnapshot`. Each takes `projectId` (plus the same auth
  arguments as the save mutation it mirrors) and returns
  `{ revision: number | null, created: boolean }`.
- The helper loads the project's `canvasDocuments` row. With no row it
  returns `{ revision: null, created: false }`. If a `canvasSnapshots` row
  exists for that document with `revision` equal to the document's current
  revision (index `by_document_revision`, `.eq("canvasDocumentId", id).eq("revision", revision)`,
  `.first()`), it returns `created: false`. Otherwise it inserts one with
  the document's current `state`, patches the document's `lastSnapshotAt`
  and `lastSnapshotRevision`, runs `pruneCanvasSnapshotsForDocument` the
  way `persistCanvasState` does (lines 216 to 230), and returns
  `created: true`.
- It must not change `revision`, `contentHash`, `lastWriter`, `updatedAt`
  or `lastSavedAt`. The editor watches the document; a change to any of
  those would look like a remote edit.

In `lib/agent/convex-agent-client.ts`, add
`agentEnsureCanvasSnapshot(auth, projectId)` with the same three branches.

In the route (Step 3), call it in two places, and never fail the request
if it throws (log and continue):

1. In the existing `get` action, after the canvas is loaded.
2. At the end of the new `changes` action, before returning. The revision
   returned by a `changes` call is then always a valid `sinceRevision` for
   the next call.

`app/api/agent/screen-design/route.ts` (the `get_screen_design` tool) does
not return a revision on `e244cd2` (`grep -n "revision" app/api/agent/screen-design/route.ts`
prints nothing). Leave it alone. The tool description in Step 4 tells the
agent to take its revision from `get_canvas`, a write, or the previous
`get_canvas_changes` call.

Proof cases to add in Step 5 (through the fake Convex):

- 17. Designer saves revisions 1, 2 and 3 quickly (only revision 1 has a
  snapshot). `ensureCanvasSnapshotForAgent` creates one for revision 3 and
  returns `created: true`; a second call returns `created: false` and
  inserts nothing.
- 18. After it, the document's `revision`, `contentHash`, `lastWriter`,
  `updatedAt` and `lastSavedAt` are unchanged.
- 19. With 20 snapshots already stored, it still leaves at most 20.
- 20. Wrong service secret throws; another user's project throws.

**Verify**: `npm run typecheck` and
`npx tsc -p convex/tsconfig.json --noEmit` exit 0.

### Step 3: The route action

In `app/api/agent/canvas/route.ts`:

1. Add `"changes"` to the `action` union and `sinceRevision?: number` to
   the body type, and destructure it.
2. Before the final `return`, add the action:

```ts
  if (action === "changes") {
    if (typeof sinceRevision !== "number" || !Number.isInteger(sinceRevision) || sinceRevision < 0) {
      return NextResponse.json({ error: "sinceRevision must be a revision number" }, { status: 400 });
    }
    try {
      const [doc, snapshot] = await Promise.all([
        agentLoadCanvas(convexAuth, auth.projectId!),
        agentLoadCanvasSnapshot(convexAuth, auth.projectId!, sinceRevision),
      ]);
      const revision = doc?.revision ?? null;
      if (revision === null || revision <= sinceRevision) {
        return NextResponse.json({ projectId, revision, sinceRevision, baseRevision: sinceRevision, exact: true, changes: [], text: "No design changes." });
      }
      if (!snapshot) {
        return NextResponse.json({
          projectId, revision, sinceRevision, baseRevision: null, exact: false, changes: null,
          text: "The canvas as it stood at that revision is no longer stored. Read the current design with get_screen_design.",
        });
      }
      const changes = diffCanvasDesign(
        normalizeRemoteCanvasState(snapshot.state),
        normalizeRemoteCanvasState(doc!.state),
      );
      const exact = snapshot.revision === sinceRevision;
      return NextResponse.json({
        projectId,
        revision,
        sinceRevision,
        baseRevision: snapshot.revision,
        exact,
        lastWriter: doc!.lastWriter ?? null,
        changes,
        text:
          (exact ? "" : `Compared with revision ${snapshot.revision}, the nearest stored state before ${sinceRevision}; it may include changes you already have.\n`) +
          describeDesignChanges(changes),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load canvas changes";
      return NextResponse.json({ error: message }, { status: 502 });
    }
  }
```

3. Update the final error message to list `changes`.

**Verify**: `npm run typecheck` exits 0.

### Step 4: The tool

In `lib/agent/mcp-tool-registry.ts`, register `get_canvas_changes` directly
after `get_node`, in the same style:

- description: `"What changed on the canvas since a revision you were given (by get_canvas, a write, or the last get_canvas_changes call), as a short list of CSS-level changes with each node's name path and the text it had. Use it after the designer edits, to make the same change in code without re-reading the whole design. If exact is false, the comparison started from an older stored state."`
- inputSchema: `projectId: z.string().optional()`,
  `sinceRevision: z.number().int().nonnegative()`,
  `includeJson: z.boolean().optional()`
- handler: call `/api/agent/canvas` with `action: "changes"`. Return the
  result without `changes` unless `includeJson` is true, so the default
  answer is the short text.

Add `"get_canvas_changes"` to the name list at
`scripts/agent-platform-proof.ts:404`. If any doc or proof asserts a tool
count, update it (find with
`grep -rn "tools" scripts/agent-platform-proof.ts docs/ | grep -n "[0-9][0-9]"`).

**Verify**: `npm run proof:agent-platform` exits 0.

### Step 5: Prove it

Create `scripts/canvas-changes-proof.ts` and register
`"proof:canvas-changes": "npx tsx scripts/canvas-changes-proof.ts"` in
`package.json`. Cases:

Pure diff (build trees with a small helper, artboard items as in
`scripts/canvas-merge-proof.ts` lines 59 to 75):

1. Two equal states give `[]` and the text `No design changes.`.
2. A font size change gives one `style-changed` on `desktop` with exactly
   `{ property: "font-size", before: "64px", after: "72px" }`.
3. A text change gives `content-changed` with field `text`, and the node
   ref's `text` is the old text.
4. A mobile override added gives one `style-changed` on `mobile` and none
   on `desktop`.
5. A change to the base style of a node with no override gives a `desktop`
   entry and no `mobile` entry.
6. Two children swapped give `node-moved` entries with the same parent and
   no added or removed entries.
7. A node moved to another parent gives one `node-moved` with different
   parents and no added or removed entries.
8. A subtree added gives one `node-added` (the top), and a subtree removed
   gives one `node-removed`.
9. A node hidden on mobile gives `visibility-changed`.
10. An artboard added gives `item-added`; an artboard removed gives
    `item-removed`.
11. Moving an artboard on the canvas, changing the selection or viewport,
    and adding a note or a code item each give `[]`.
12. A frame item and a text item (canvas-level, fields inlined) with a
    style change each give a `style-changed`.
13. `describeDesignChanges` on case 2's output contains
    `font-size: 64px -> 72px` and the node's name path.

Snapshot query, through `scripts/lib/fake-convex.ts` with real functions
from `convex/projects.ts`:

14. Save as the designer (revision 1), save as an agent (revision 2), save
    as the designer (revision 3). `loadCanvasSnapshotForAgent` with
    revision 2 returns the agent's state at revision 2.
15. With a revision that has no snapshot of its own, it returns the
    nearest one below, and never one above.
16. With a wrong service secret it throws; `loadCanvasSnapshotForUserAgent`
    for a project another user owns throws.

`scripts/lib/fake-convex.ts` accepts `.lte` on an index and ignores it
(line 41, `lte: () => builder`), so case 15 would pass for the wrong
reason. Make the fake honour `lte` (and `gte`, `lt`, `gt` if it is the same
few lines) as a range constraint on the named field, and add one assertion
that proves it: a snapshot above the requested revision is never returned.
That file is in scope for this change only. If honouring it needs more
than about 20 lines, STOP and report.

**Verify**: `npm run proof:canvas-changes` exits 0 and prints one line per
case.

### Step 6: Document and run the gate

If a doc now lists the agent tools (`grep -rln "patch_node" docs/ README.md`),
add `get_canvas_changes` to it with the example output from "Why this
matters" and one sentence on `exact`. If none does, add nothing.

**Verify**: every command in "Commands you will need" gives its expected
result.

## Test plan

- New: `scripts/canvas-changes-proof.ts`, 20 cases (16 in Step 5, 4 in Step 2b).
- Regression: `proof:agent-platform`, `proof:agent-write-rebase`,
  `proof:canvas-merge`, `proof:canvas-hash-stored`.
- Not testable offline: the tool called by a real agent against a real
  project. Say so in the pull request.

## Done criteria

- [ ] `lib/canvas/design-changes.ts` exists and matches Step 1
- [ ] `npm run proof:canvas-changes` exits 0 with 20 cases
- [ ] `grep -c "get_canvas_changes" lib/agent/mcp-tool-registry.ts` prints 1 or more
- [ ] `grep -c '"changes"' app/api/agent/canvas/route.ts` prints 1 or more
- [ ] `npm run proof:all` exits 0 in both modes
- [ ] `npm run build` exits 0
- [ ] No existing tool's name, input or output changed

## STOP conditions

- An excerpt in "Current state" does not match the live code.
- `serializeInlineStyle` or `designStyleToCSS` no longer has the signature
  quoted here.
- `canvasSnapshots` no longer has the `by_document_revision` index, or an
  agent write no longer always writes a snapshot. The feature depends on
  both.
- A Convex query in this plan would need a schema change.
- The proof for case 14 shows the snapshot written for an agent write is
  not the state the agent saved.

## Maintenance notes

- **The base is a stored snapshot.** Agent writes always store one, and
  Step 2b stores one whenever an agent reads with `get_canvas` or
  `get_canvas_changes`. A revision the agent learned any other way may have
  no snapshot; the answer then starts from the nearest older one and says
  `exact: false`.
- **Reads now write.** Each agent read of a new revision adds a snapshot,
  so frequent agent reads push older snapshots out of the 20 kept. If
  restore-from-history ever depends on those, give agent-read snapshots
  their own small quota.
- **Only the newest 20 snapshots are kept.** After 20 further agent writes
  the base is gone and the tool says so.
- **Where this leads.** When plan 023 decides that designs can be imported
  from code, each node can carry where it came from (file, selector). Add
  that to `NodeRef` then; the change list becomes a set of edits with
  addresses, and the agent no longer has to search.
- **Reviewer attention.** The three new queries read canvas content. Check
  each has exactly the access rule of the load query it mirrors.
