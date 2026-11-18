# Plan 026 (M2A task A.7): The agent can ask what the designer changed on the canvas, as changes it can apply to code

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat e244cd2..HEAD -- convex/projects.ts lib/agent/convex-agent-client.ts app/api/agent/canvas/route.ts app/api/agent/screen-design/route.ts lib/canvas/design-node-to-tsx.ts lib/canvas/component-resolver.ts lib/agent/mcp-tool-registry.ts lib/canvas/design-style-to-css.ts lib/canvas/design-node-to-html.ts lib/canvas/canvas-save-policy.ts scripts/agent-platform-proof.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. `lib/agent/mcp-tool-registry.ts` and
> `convex/projects.ts` are hotspot files: plans 017 and 018 add tools to
> the registry, and pull requests #35 and #43 edit one tool description in
> it. Additions elsewhere in those files are expected. Pull request #47
> (plan 005, merged 2026-11-17, after this plan was written) moves
> authentication ahead of the guard in every agent route,
> including `app/api/agent/canvas/route.ts` and the screen design route:
> the `readGuardedJson` call and the `auth` lines therefore differ from
> the excerpt, which is expected. Pull request #35 (also merged since)
> edits the `review_implementation` description in the registry and the
> measurement code in `lib/render/render.ts`; neither is quoted here.
> For the routes, keep its order and add this plan's
> action after it. A change to any other excerpt quoted below is a STOP
> condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW to MEDIUM. It adds three read-only queries, three
  mutations that insert a snapshot and never touch the document row, one
  route action and one tool. Existing behaviour that changes: `get_canvas`
  and `get_screen_design` now store a snapshot of the revision they served,
  and `get_screen_design` gains one optional input and returns `revision`.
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
Home: Landing > Hero > Headline [h1] ("Design with your agent") (desktop): font-size: 64px -> 72px.
Home: Landing > Hero > Headline [h1] ("Design with your agent"): text changed from "Design with your agent" to "Design with your agent, live".
Home: Landing > Hero > CTA [cta] ("Start") (mobile): width: unset -> 100%.
Moved Home: Landing > Features > Feature 1 [f1] ("Fast") from position 1 to 2.
Added frame at Home: Landing > Footer [foot], position 3. Read it with get_node.
```

That output is real: it is what the prototype of the code in Step 1
printed for a test design. The quoted text is the text as the agent last
saw it, which is the text still standing in the agent's source code, so
the agent can search its code for it. The id in square brackets is the
node id, which Step 4b puts into the exported code as `data-node-id`.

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
- `convex/projects.ts`: three read-only queries, and three mutations that
  store a snapshot of a revision without touching the document (Step 2b)
- `lib/agent/convex-agent-client.ts`: two functions
- `app/api/agent/canvas/route.ts`: one action, and one call in `get`
- `app/api/agent/screen-design/route.ts`: `nodeIds`, `revision` (Step 4b)
- `lib/canvas/design-node-to-tsx.ts`: one option (Step 4b)
- `lib/agent/mcp-tool-registry.ts`: one new tool, one optional input on
  `get_screen_design`
- `scripts/canvas-changes-proof.ts` (new), `scripts/agent-platform-proof.ts`
  (one name added to a list), `scripts/lib/fake-convex.ts` (honour `.lte`),
  `package.json` (one script line)
- `extensions/cursor/skills/studio-canvas/SKILL.md`: one tool name and one
  workflow line

**Out of scope:**

- Mapping a node to a file and line in the user's repository. That needs
  designs imported from code, which plan 023 measures. This plan gives the
  agent the node's name path and the text it last saw, which is enough to
  search with.
- Writing to the user's repository. The agent applies the changes.
- Any change to when snapshots are written or how many are kept.
- The editor. No UI in this plan.
- Giving each change as the Tailwind class the TSX exporter would emit.
  See "Maintenance notes".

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
import { resolveTree } from "./component-resolver";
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
  // serializeInlineStyle adds px to any number it does not know as unitless.
  if (property === "aspectRatio" && typeof value === "number") return String(value);
  const declaration = serializeInlineStyle({ [property]: value } as CSSProperties);
  const colon = declaration.indexOf(":");
  if (colon < 0) return null;
  return declaration.slice(colon + 1).replace(/;\s*$/, "").trim() || null;
}

function cssOf(style: DesignNodeStyle | undefined): Record<string, string> {
  const css = designStyleToCSS(style ?? ({} as DesignNodeStyle)) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [property, value] of Object.entries(css)) {
    // The prefixed copy of a property repeats the unprefixed one.
    if (property.startsWith("Webkit")) continue;
    const text = cssValue(property, value);
    if (text !== null) out[kebab(property)] = text;
  }
  // The cover image is not a CSS property of the node: the exporter renders it as an <img>.
  if (style?.coverImage) out["cover-image"] = `url(${style.coverImage})`;
  if (style?.coverSize) out["cover-size"] = String(style.coverSize);
  if (style?.coverPosition) out["cover-position"] = String(style.coverPosition);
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

/** Indexes of one longest strictly increasing run in `values`. */
function longestIncreasingRun(values: number[]): Set<number> {
  const length = values.map(() => 1);
  const previous = values.map(() => -1);
  let best = values.length ? 0 : -1;
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < i; j++) {
      if (values[j] < values[i] && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        previous[i] = j;
      }
    }
    if (length[i] > length[best]) best = i;
  }
  const run = new Set<number>();
  for (let i = best; i >= 0; i = previous[i]) run.add(i);
  return run;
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

  // A reorder inside one parent: the children that keep their relative order stay put; only
  // the others are reported, so moving one child gives one entry.
  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was || was.parentId !== now.parentId) continue;
    const keptBefore = (was.node.children ?? []).map((c) => c.id).filter((c) => after.get(c)?.parentId === id);
    const keptAfter = (now.node.children ?? []).map((c) => c.id).filter((c) => before.get(c)?.parentId === id);
    if (keptBefore.join("\n") === keptAfter.join("\n")) continue;
    const oldPosition = new Map(keptBefore.map((childId, i) => [childId, i]));
    const stay = longestIncreasingRun(keptAfter.map((childId) => oldPosition.get(childId) ?? -1));
    keptAfter.forEach((childId, i) => {
      if (stay.has(i)) return;
      const child = after.get(childId)!;
      const old = before.get(childId)!;
      changes.push({ kind: "node-moved", node: refOf(item, child, old.node), fromParentId: id, toParentId: id, fromIndex: old.index, toIndex: child.index });
    });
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
  // Component instances are compared as the designer sees them: an edit to a master, or to an
  // instance's overrides, is reported at each instance.
  const resolved = (item: CanvasItem, state: UnifiedCanvasState): DesignNode | null => {
    const tree = getNodeTree(item);
    return tree ? resolveTree(tree, state.components ?? []) : null;
  };
  for (const [id, item] of afterItems) {
    const tree = resolved(item, after);
    if (!tree) continue;
    const was = beforeItems.get(id);
    const wasTree = was ? resolved(was, before) : null;
    if (!was || !wasTree) {
      changes.push({ kind: "item-added", itemId: id, itemKind: item.kind, itemName: itemName(item) });
      continue;
    }
    changes.push(...diffTrees(item, wasTree, tree));
  }
  return changes;
}

function where(node: NodeRef): string {
  const label = `${node.itemName ?? node.itemId}: ${node.path.join(" > ")} [${node.nodeId}]`;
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
- Inside one parent, the children that keep their relative order are not
  reported. Moving one child gives one "moved" entry.
- A style change is reported as CSS declarations, formatted by the same
  function the exporter uses, so `fontSize: 72` reads `font-size: 72px`.
  Three values need care and the code handles them: `aspectRatio` numbers
  get no unit, `Webkit*` copies are skipped, and the cover image (which the
  exporter renders as an `<img>`, not as CSS) is reported as `cover-image`,
  `cover-size` and `cover-position`.
- Component instances are compared after `resolveTree`, so an edit to a
  master or to an instance's overrides is reported at each instance.
- The mobile entry lists what a phone sees differently, minus anything the
  desktop entry already says.
- `NodeRef.text` is the text before the change. Each line also carries the
  item name and the node id in square brackets.
- Canvas position (`x`, `y` of an item), selection, viewport, notes, arrows
  and code items produce no change: they are not part of the built page.

Known gaps, accepted for this plan (list them in the pull request):

- A node id that appears twice in one tree: only the first is compared.
- Resizing a canvas-level frame by its item `width` or `height` (not its
  style) is not reported.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Read a snapshot by revision

`convex/_generated/server.ts` is a hand-written fallback, so the index
builder has no `.lte` and no second `.eq` in its types. Write the index
callback as `(q: any) =>`, as line 41 of `convex/projects.ts` already does
(the file has the eslint disable for it). `convex/_generated/api.ts` is
`anyApi`: typecheck will not catch a wrong function or argument name in
`lib/agent/convex-agent-client.ts`. Only the proof will.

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
    .withIndex("by_document_revision", (q: any) =>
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
- `loadCanvasSnapshot`: args `projectId`, `revision`. Use
  `await canWriteProject(ctx, args.projectId);` (owner only), NOT
  `canReadProject`. A snapshot can hold content the owner deleted before
  sharing the project; someone who can only read the current canvas must
  not read its past.

Copy the checks from the query each one mirrors; do not write a new access
rule. Import `QueryCtx` from `./_generated/server` if the file does not
already.

In `lib/agent/convex-agent-client.ts`, add
`agentLoadCanvasSnapshot(auth, projectId, revision)` with the same three
branches as `agentLoadCanvas`, each wrapped in `withDecodedCanvasState`
(`lib/canvas/canvas-state-codec.ts:22`: it decodes the `state` field of
any object that has one, so the snapshot result can be passed to it as is).
Snapshots copy the document's `state` as stored, which for real clients is
an encoded string, so the decode is required.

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
  `ensureCanvasSnapshot`. Each takes `projectId`, `revision: v.number()`
  and the same auth arguments as the save mutation it mirrors, and returns
  `{ revision: number | null, created: boolean }`.
- The helper loads the project's `canvasDocuments` row.
  - No row: return `{ revision: null, created: false }`.
  - `doc.revision !== args.revision` (the designer saved in between):
    insert nothing and return `{ revision: doc.revision, created: false }`.
    Storing a different revision than the one the agent holds would be
    wrong.
  - A `canvasSnapshots` row already exists for this document and revision
    (index `by_document_revision`,
    `(q: any) => q.eq("canvasDocumentId", doc._id).eq("revision", args.revision)`,
    `.first()`): return `created: false`.
  - Otherwise insert a snapshot with the document's current `state`, run
    `pruneCanvasSnapshotsForDocument` the way `persistCanvasState` does
    (lines 217 to 232), and return `created: true`.
- It must NOT patch the `canvasDocuments` row at all: not `revision`,
  `contentHash`, `lastWriter`, `updatedAt`, `lastSavedAt`, and not
  `lastSnapshotAt` or `lastSnapshotRevision` either. The open editor
  subscribes to that row (`lib/canvas/canvas-context.tsx:135-139`). Any
  patch re-sends the whole document to every open editor, which parses it
  again on the main thread, and moving the two snapshot fields would delay
  the designer's own snapshot cadence. Uniqueness holds without them,
  because `persistCanvasState` only snapshots new revisions.

In `lib/agent/convex-agent-client.ts`, add
`agentEnsureCanvasSnapshot(auth, projectId, revision)` with the same three
branches.

Proof cases to add in Step 5 (through the fake Convex):

- 17. Designer saves revisions 1, 2 and 3 quickly (only revision 1 has a
  snapshot). `ensureCanvasSnapshotForAgent` with revision 3 creates one and
  returns `created: true`; a second call returns `created: false` and
  inserts nothing.
- 18. After it, every field of the `canvasDocuments` row is unchanged,
  including `lastSnapshotAt` and `lastSnapshotRevision`.
- 19. Called with revision 2 while the document is at 3, it inserts
  nothing and returns `{ revision: 3, created: false }`.
- 20. With 20 snapshots already stored, it still leaves at most 20.
- 21. Wrong service secret throws; another user's project throws; the
  signed-in variant throws for a user who is not the owner.

**Verify**: `npm run typecheck` and
`npx tsc -p convex/tsconfig.json --noEmit` exit 0.

### Step 3: The route action

In `app/api/agent/canvas/route.ts`:

1. Add the imports:

```ts
import { agentEnsureCanvasSnapshot, agentLoadCanvasSnapshot } from "@/lib/agent/convex-agent-client";
import { describeDesignChanges, diffCanvasDesign } from "@/lib/canvas/design-changes";
```

   (merge the first into the file's existing import from that module).
2. Add `"changes"` to the `action` union and `sinceRevision?: number` to
   the body type, and destructure it.
3. Add this helper above `POST`. It never fails the request:

```ts
async function rememberRevision(
  convexAuth: Parameters<typeof agentEnsureCanvasSnapshot>[0],
  projectId: Parameters<typeof agentEnsureCanvasSnapshot>[1],
  revision: number | null | undefined,
) {
  if (typeof revision !== "number") return;
  try {
    await agentEnsureCanvasSnapshot(convexAuth, projectId, revision);
  } catch (error) {
    console.warn("[agent-canvas] could not store a snapshot for the served revision", error);
  }
}
```

4. In the existing `get` action, after `doc` is loaded and before the
   response is returned, add
   `await rememberRevision(convexAuth, auth.projectId!, doc?.revision);`.
5. Before the final `return`, add the action:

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
      // The revision returned here is always a valid sinceRevision for the next call.
      await rememberRevision(convexAuth, auth.projectId!, revision);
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

6. Update the final error message to list `changes`.

**Verify**: `npm run typecheck` exits 0.

### Step 4: The tool

In `lib/agent/mcp-tool-registry.ts`, register `get_canvas_changes` directly
after `get_node`, in the same style:

- description: `"What changed on the canvas since a revision you were given by get_canvas, get_screen_design or the last get_canvas_changes call: a short list of CSS-level changes, each with the item name, the node's name path, its node id in square brackets, and the text it had. Use it after the designer edits, to make the same change in code without re-reading the whole design. After your own write, keep passing the revision from your last read (the answer then includes your own change): a write is applied on top of the latest canvas, so its revision can already contain designer edits you have not seen. If exact is false, the comparison started from an older stored state."`
- inputSchema: `projectId: z.string().optional()`,
  `sinceRevision: z.number().int().nonnegative()`,
  `includeJson: z.boolean().optional()`
- handler: call `/api/agent/canvas` with `action: "changes"`. Return the
  result without `changes` unless `includeJson` is true, so the default
  answer is the short text.

Why the description forbids a write's revision as the base:
`lib/agent/canvas-write-rebase.ts` loads the latest document and applies
the agent's operations to it. If the agent read revision 5, the designer
saved 6, and the agent then writes, the write produces 7 with the
designer's edit folded in and `rebased: false`. Asking for changes since 7
would never report that edit.

Add `"get_canvas_changes"` to the name list at
`scripts/agent-platform-proof.ts:404`. That list is only checked against a
live server (the proof skips it when no dev server runs), so it proves
nothing offline; the offline check is case 22 in Step 5.

### Step 4b: The agent can find a node in the code it was given

A change line names a node. The agent's code came from `get_screen_design`,
and neither exporter writes anything the agent could match: the TSX export
has no ids, and the HTML export writes `data-node-id` only when
`nodeIdAttributes` is set, which `app/api/agent/screen-design/route.ts`
never sets. A padding change on a section with no text could not be
located at all.

1. `lib/canvas/design-node-to-tsx.ts`: add `nodeIdAttributes?: boolean` to
   `DesignNodeToTSXOptions` (line 455). When true, every element that
   `renderNode` (line 319) writes for a node carries
   `data-node-id="<id>"`, added through the `attrs` helper (line 304) or
   next to it. Escape the id for a JSX attribute the way the file already
   escapes other attribute values; if it has no such helper, write the
   value as a JSX string expression, `data-node-id={"..."}`, using
   `JSON.stringify(id)`. Wrapper elements that are not nodes (the cover
   wrapper at line 376, the kicker and subtext spans) get no id. Default
   off: the output without the option must be byte-identical to today's.
2. `app/api/agent/screen-design/route.ts`: accept `nodeIds?: boolean` in
   the body. When true, call `designNodeToHTML(tree, { nodeIdAttributes: true })`
   and `designNodeToTSX(tree, { componentName: safeName, nodeIdAttributes: true })`.
   In all three formats, also return `revision: doc?.revision ?? null`, and
   call the same snapshot helper as Step 3 for that revision (move
   `rememberRevision` to `lib/agent/convex-agent-client.ts` or a small
   module both routes import; do not duplicate it).
3. `lib/agent/mcp-tool-registry.ts`, `get_screen_design`: add
   `nodeIds: z.boolean().optional()` to the input schema and extend the
   description with: `" Set nodeIds true to get data-node-id on every element, so changes from get_canvas_changes can be matched to this code. The result carries the revision to pass as sinceRevision."`
   This is the one existing tool whose input and output grow; both
   additions are optional and additive.

Proof cases (Step 5): 23 and 24.

**Verify**: `npm run typecheck` exits 0, and `npm run proof:code-export`
still exits 0 (the default export is unchanged).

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
   on `desktop`; the override removed again gives the reverse.
5. A change to the base style of a node with no override gives a `desktop`
   entry and no `mobile` entry.
6. Two children swapped give exactly one `node-moved`. The last of four
   children moved to the front gives exactly one `node-moved`. No added or
   removed entries in either.
7. A node moved to another parent and restyled gives one `node-moved` with
   different parents and one `style-changed`, and no added or removed
   entries.
8. A subtree added gives one `node-added` (the top), and a subtree removed
   gives one `node-removed`. A child inserted among kept siblings gives no
   `node-moved`.
9. A node hidden on mobile gives `visibility-changed`.
10. An artboard added gives `item-added`; an artboard removed gives
    `item-removed`.
11. Moving an artboard on the canvas, changing the selection or viewport,
    and adding a note or a code item each give `[]`.
12. A frame item and a text item (canvas-level, fields inlined) with a
    style change each give a `style-changed`.
13. `describeDesignChanges` on case 2's output contains
    `font-size: 64px -> 72px`, the item name, the node's name path and
    `[<node id>]`.
14. `coverImage` set gives `cover-image: unset -> url(...)`; `aspectRatio`
    set to `1.5` gives `aspect-ratio` with the value `1.5`, not `1.5px`; a
    `clipPath` change gives one entry, not a second `-webkit-` one.
15. A component instance: changing an override in `componentRef.overrides`
    gives a `style-changed` at the instance's inner node, and changing the
    master in `state.components` gives one at each of two instances. Read
    `lib/canvas/component-resolver.ts` for the shapes.

Snapshot functions, through `scripts/lib/fake-convex.ts` with real
functions from `convex/projects.ts` (import them the way
`scripts/canvas-hash-stored-proof.ts` does). Save states as real clients
do, with `encodeStoredCanvasState(state)`, and compare after
`withDecodedCanvasState` and `normalizeRemoteCanvasState`, so the encoded
path is the one tested:

16. Save as the designer (revision 1), as an agent (2), as the designer
    (3). `loadCanvasSnapshotForAgent` with revision 2 returns the agent's
    state. With a revision that has no snapshot of its own it returns the
    nearest one below, and never one above. Wrong service secret throws;
    `loadCanvasSnapshotForUserAgent` for another user's project throws;
    `loadCanvasSnapshot` throws for a signed-in user who is not the owner.

17 to 21: the cases listed in Step 2b.

`scripts/lib/fake-convex.ts` accepts `.lte` on an index and ignores it
(line 41, `lte: () => builder`), so case 16 would pass for the wrong
reason. Make the fake honour `lte` (and `gte`, `lt`, `gt` if it is the same
few lines) as a range constraint on the named field. The fake orders
results by creation time, not by index fields, so seed snapshots in
revision order. That file is in scope for this change only. If honouring
`lte` needs more than about 20 lines, STOP and report.

Tool and export, offline:

22. In the style of `scripts/agent-runs-proof.ts` lines 170 to 188 (a fake
    `registerTool` and a stubbed `fetch`): `get_canvas_changes` is
    registered; it posts `action: "changes"` and the `sinceRevision` it was
    given to `/api/agent/canvas`; its result has no `changes` key by
    default and has one with `includeJson: true`.
23. `designNodeToTSX(tree)` is byte-identical with and without
    `nodeIdAttributes: false`; with `true`, every node id in the tree
    appears exactly once as a `data-node-id`, and an id containing a double
    quote does not break the attribute.
24. `designNodeToHTML(tree, { nodeIdAttributes: true })` contains every
    node id as `data-node-id`.

**Verify**: `npm run proof:canvas-changes` exits 0 and prints one line per
case.

### Step 6: Document and run the gate

`extensions/cursor/skills/studio-canvas/SKILL.md` line 43 lists every
registered tool; it is the doc agents read. Add `get_canvas_changes` to
that list, and one workflow line: keep the `revision` from `get_canvas` or
`get_screen_design`, and call `get_canvas_changes` with it before editing
code after the designer has worked on the canvas. Change nothing else in
that file. (`CLAUDE.md` says not to start work from `extensions/cursor/`;
this is a one-line doc sync, not a starting point.)

**Verify**: every command in "Commands you will need" gives its expected
result, and `npm run proof:session-continuity` exits 0.

## Test plan

- New: `scripts/canvas-changes-proof.ts`, 24 cases.
- Regression: `proof:agent-platform`, `proof:agent-write-rebase`,
  `proof:canvas-merge`, `proof:canvas-hash-stored`.
- Not testable offline: the tool called by a real agent against a real
  project. Say so in the pull request.

## Done criteria

- [ ] `lib/canvas/design-changes.ts` exists and matches Step 1
- [ ] `npm run proof:canvas-changes` exits 0 with 24 cases
- [ ] `grep -c "get_canvas_changes" lib/agent/mcp-tool-registry.ts` prints 1 or more
- [ ] `grep -c '"changes"' app/api/agent/canvas/route.ts` prints 1 or more
- [ ] `npm run proof:all` exits 0 in both modes
- [ ] `npm run build` exits 0
- [ ] No existing tool's name changed; the only input and output that grew are `get_screen_design`'s optional `nodeIds` and its `revision`
- [ ] `grep -n "db.patch" convex/projects.ts` shows no patch inside the snapshot helper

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

- **The base is a stored snapshot.** `get_canvas`, `get_screen_design` and
  `get_canvas_changes` each store one for the revision they serve. A
  revision the agent learned any other way, including from its own write,
  may not be a safe base; the tool description says so.
- **Reads now write.** Each agent read of a new revision inserts a
  snapshot, so frequent agent reads push older snapshots out of the 20
  kept. Nothing reads snapshots today except this feature. If restore from
  history is ever built on them, give agent-read snapshots their own quota.
- **A race that is handled.** If the designer saves between the route's
  load and the snapshot mutation, the mutation stores nothing. The agent's
  next call then answers `exact: false`.
- **Tailwind.** The TSX export mixes Tailwind classes with a style object,
  so an agent that kept the export's classes has to translate
  `padding-top: 96px` into a class. The next improvement is to add, for
  each CSS change, the class `cssToTailwindAndInline` in
  `lib/canvas/design-node-to-tsx.ts` would emit, before and after.
- **Only the newest 20 snapshots are kept.** After 20 further agent writes
  the base is gone and the tool says so.
- **Where this leads.** When plan 023 decides that designs can be imported
  from code, each node can carry where it came from (file, selector). Add
  that to `NodeRef` then; the change list becomes a set of edits with
  addresses, and the agent no longer has to search.
- **Reviewer attention.** The three new queries read canvas content. Check
  each has exactly the access rule of the load query it mirrors.
