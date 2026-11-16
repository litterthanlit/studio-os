# Plan 017 (M2A task A.1): The agent can read what the designer has selected, and the designer can see what the agent is pointing at

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- convex/schema.ts convex/projects.ts lib/agent/mcp-tool-registry.ts lib/agent/convex-agent-client.ts lib/agent/canvas-agent-ops.ts app/canvas-v1/canvas-client.tsx app/api/agent/screen-design/route.ts extensions/cursor/skills/studio-canvas/SKILL.md package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. `convex/schema.ts` and
> `lib/agent/mcp-tool-registry.ts` are hotspot files, and open pull requests
> #35 and #43 add lines to the registry. Additions elsewhere in those files
> are expected. A change to an excerpt quoted below is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (adds a Convex table, an MCP tool and an editor overlay)
- **Depends on**: none to build. Reads better after plan 005 (per-user rate limits); see Step 5.
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

Working with an agent on a design feels fluent when you can say "make this
bigger" and the agent knows what "this" is, and when you can see where the
agent is working. Today neither works.

- The designer's selection lives in the browser. It reaches the server only
  as a side effect of a canvas save, and a selection change alone never
  triggers a save. An agent cannot ask what is selected.
- The agent's `select_on_canvas` tool changes nothing the designer sees. Its
  own description says so: "Not delivered to the open editor yet".

This plan adds a small presence channel beside the canvas document. The
editor publishes the designer's selection to it while an agent is
connected. The agent reads it with a new `get_selection` tool. The agent's
own selection travels the other way and is drawn on the canvas as an
outline with a label. None of this goes through the canvas document, so no
selection change ever creates a canvas revision.

This is task A.1 of milestone M2A in the master plan, which extends task 3.4.

## Current state

Line numbers are for commit `25127c3`.

- **The selection in editor state**
  (`lib/canvas/unified-canvas-state.ts:80-85`):

  ```ts
  selection: {
    selectedItemIds: string[];
    activeItemId: string | null;
    selectedNodeId: string | null;
    selectedNodeIds: string[];
  };
  ```

  Selection is excluded from the fingerprint that decides whether the editor
  saves (`lib/canvas/canvas-content-hash.ts:4-6`).

- **The agent's selection tool** (`lib/agent/mcp-tool-registry.ts:306-333`):

  ```ts
  server.registerTool(
    "select_on_canvas",
    {
      description:
        "Request an editor selection (active item and node ids). Not delivered to the open editor yet: the result reports selection.persisted: false until live presence ships.",
      inputSchema: {
        projectId: z.string().optional(),
        activeItemId: z.string().nullable().optional(),
        selectedNodeId: z.string().nullable().optional(),
        selectedNodeIds: z.array(z.string()).optional(),
      },
    },
    async (args, extra) =>
      withContext(extra, (context) =>
        callStudioApi(context, "/api/agent/canvas", {
          action: "write",
          projectId: resolveProjectId(context, args.projectId),
          operations: [
            {
              type: "set_selection",
              activeItemId: args.activeItemId,
              selectedNodeId: args.selectedNodeId,
              selectedNodeIds: args.selectedNodeIds,
            },
          ],
        }),
      ),
  );
  ```

  Every tool in this file is registered the same way: a name, a description
  and a zod `inputSchema`, then a handler that calls `callStudioApi(context, "<route>", body)`
  inside `withContext`. `resolveProjectId(context, args.projectId)` (lines
  51-60) returns the project id or throws.

- **A simple agent route to copy**, `app/api/agent/screen-design/route.ts`:

  ```ts
  // :20-40
  export async function POST(req: NextRequest) {
    const guarded = await readGuardedJson<{
      projectId: string;
      artboardId: string;
      format?: "designnode" | "html" | "tsx";
    }>(req, {
      requireAuth: false,
      maxBytes: API_LIMITS.aiRequestBytes,
      rateLimit: { namespace: "agent-screen-design", limit: 120, windowMs: 60 * 60 * 1000 },
    });
    if (!guarded.ok) return guarded.response;

    const { projectId, artboardId, format = "designnode" } = guarded.body;
    if (!projectId || !artboardId) {
      return NextResponse.json({ error: "projectId and artboardId are required" }, { status: 400 });
    }

    const auth = await authorizeAgentProjectAccess(req, projectId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
  ```

  followed by
  `const doc = await agentLoadCanvas(agentConvexAuthFromResult(auth), auth.projectId!);`
  and
  `const canvasState = doc?.state ? normalizeRemoteCanvasState(doc.state) : normalizeRemoteCanvasState(null);`.

- **How agent routes call Convex**, `lib/agent/convex-agent-client.ts`:

  ```ts
  // :7-15
  export type AgentConvexAuth = {
    bearerToken?: string | null;
    serviceSecret?: string | null;
    actingUserId?: string | null;
  };

  function usesOwnerScopedAgentAuth(auth: AgentConvexAuth): boolean {
    return Boolean(auth.actingUserId && auth.serviceSecret);
  }
  ```

  A request made with a personal access token has both `actingUserId` and
  `serviceSecret`. The client then calls the `...ForUserAgent` Convex
  functions (see `agentLoadCanvas`, lines 46-60).

- **The matching Convex pattern**, `convex/projects.ts`:

  ```ts
  // :133-136
  function assertServiceSecret(value: string) {
    const expected = process.env.CONVEX_INTERNAL_API_SECRET;
    if (!expected || value !== expected) throw new Error("FORBIDDEN");
  }
  ```

  ```ts
  // :307-316
  async function requireOwnedProjectForUserAgent(
    ctx: QueryCtx | MutationCtx,
    projectId: Id<"projects">,
    actingUserId: Id<"users">,
  ) {
    const project = await ctx.db.get(projectId);
    if (!project || project.status === "deleted") throw new Error("PROJECT_NOT_FOUND");
    if (project.ownerId !== actingUserId) throw new Error("PROJECT_FORBIDDEN");
    return project;
  }
  ```

  ```ts
  // :412-427
  export const loadCanvasForUserAgent = query({
    args: {
      projectId: v.id("projects"),
      actingUserId: v.id("users"),
      serviceSecret: v.string(),
    },
    returns: v.union(v.null(), v.any()),
    handler: async (ctx, args) => {
      assertServiceSecret(args.serviceSecret);
      await requireOwnedProjectForUserAgent(ctx, args.projectId, args.actingUserId);
      ...
  ```

  Neither helper is exported. For signed-in editor calls, `convex/auth.ts`
  re-exports `canReadProject(ctx, projectId)` and
  `canWriteProject(ctx, projectId)`, which return `{ user, project }` or
  throw (`convex/authHelpers.ts:84-103`).

- **The schema** (`convex/schema.ts`) declares tables with
  `defineTable({...}).index(...)`. Line 5 defines
  `const timestamp = v.number();`. The last table, `agentTokens`, ends the
  file at lines 534-546. The master plan's Appendix B sketches the table
  this plan adds: `presence (3.4) | projectId, actor, kind, selection, cursor, expiresAt | by_project`.

- **Reading a node for an agent**, `lib/agent/canvas-agent-ops.ts:222-237`:

  ```ts
  export function getCanvasNode(
    state: UnifiedCanvasState,
    itemId: string,
    nodeId: string,
  ): { item: { id: string; kind: CanvasItem["kind"]; name: string | null }; node: DesignNode } | null {
  ```

- **Where a headless editor helper is mounted**,
  `app/canvas-v1/canvas-client.tsx`:

  ```tsx
  // :12-18
  return (
    <CanvasProvider projectId={projectId}>
      <PreferenceLearning projectId={projectId} />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-hidden">
        <UnifiedCanvasView projectId={projectId} />
      </div>
    </CanvasProvider>
  );
  ```

  `lib/taste/use-preference-learning.tsx` is the model: a component that
  renders nothing, reads canvas state with `useCanvas()`, resolves the Convex
  project id with `useConvexProjectId(projectId, enabled)`, and calls Convex
  with `useQuery` / `useMutation`.

- **Nodes carry their id in the editor's DOM.** The V6 renderer sets
  `data-node-id={node.id}` on every node element
  (`app/canvas-v1/components/ComposeDocumentViewV6.tsx:792`, `:828`, `:883`,
  `:920`). A desktop and a mobile artboard of the same site share node ids.

- **The existing presence chip**, `app/canvas-v1/components/AgentCanvasPresence.tsx`,
  shows "Agent updated canvas" from the canvas document's authorship fields.
  It is driven from `lib/canvas/canvas-context.tsx`, a hotspot file. This
  plan does not touch either.

- **Design system rules that apply** (`CLAUDE.md`): the only accent colour is
  `#4B57DB`; an active border is `1.5px` in that colour; labels use the
  `.mono-kicker` pattern (IBM Plex Mono, 10px, uppercase); radius is 2 to
  6px; no blur, no new colours.

- **Proofs can run Convex functions offline.** `scripts/lib/fake-convex.ts`
  exports `installConvexAuthStub`, `FakeConvex` and `seedOwner`.
  `scripts/preferences-proof.ts` lines 21-37 show the pattern: install the
  stub, import the Convex module dynamically inside `main()`, create a
  `FakeConvex`, seed an owner, call `db.as(userId)`.

- `scripts/agent-platform-proof.ts:404` asserts the MCP server lists a fixed
  set of tool names that includes `select_on_canvas`.

- If plan 014 has landed, `scripts/session-continuity-proof.ts` fails unless
  every registered tool name appears in
  `extensions/cursor/skills/studio-canvas/SKILL.md`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:presence` | exit 0 |
| Agent proofs | `npm run proof:agent-platform`, `npm run proof:agent-presence`, `npm run proof:agent-write-rebase` | all pass |
| Continuity | `npm run proof:session-continuity` | exit 0 |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `docs/superpowers/specs/2026-11-14-presence-and-selection.md` (create)
- `convex/schema.ts` (one new table)
- `convex/presence.ts` (create)
- `convex/projects.ts` (add the word `export` to two helpers)
- `lib/canvas/live-presence.ts` (create; pure helpers)
- `lib/agent/convex-agent-client.ts` (two new functions)
- `app/api/agent/presence/route.ts` (create)
- `lib/agent/mcp-tool-registry.ts` (one new tool; `select_on_canvas` re-pointed)
- `app/canvas-v1/components/CanvasLivePresence.tsx` (create)
- `app/canvas-v1/canvas-client.tsx` (mount it)
- `extensions/cursor/skills/studio-canvas/SKILL.md` (tool list and one usage line)
- `scripts/presence-proof.ts` (create)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- `lib/canvas/canvas-context.tsx`, `lib/canvas/canvas-reducer.ts` and
  `app/canvas-v1/components/ComposeDocumentViewV6.tsx`. All are hotspot
  files. The overlay reads the DOM instead of changing the renderer.
- `lib/canvas/agent-presence.ts` and `AgentCanvasPresence.tsx`. The
  "Agent updated canvas" chip stays as it is.
- The `set_selection` operation inside `write_canvas`. It keeps its current
  behaviour.
- Cursors, live typing indicators, and more than one designer. The table can
  hold them later.
- A cleanup job for expired rows. Rows are upserted per actor, so the table
  holds at most a few rows per project.
- Any Convex deploy. The new table reaches production when `main` builds.

## Git workflow

- Branch: `advisor/017-presence-and-selection`, from `main`.
- Commits: `docs(spec): presence and selection, both ways`,
  `feat(presence): presence table and functions`,
  `feat(agent): get_selection, and select_on_canvas reaches the editor`,
  `feat(editor): publish the designer's selection and show the agent's`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Write the short spec

The master plan requires a short spec before a task starts. Create
`docs/superpowers/specs/2026-11-14-presence-and-selection.md` with a status
line `Status: Approved as part of M2A (2026-11-14). Built by plans/017.` and
these sections, each a few sentences taken from this plan: what it is; the
`presence` table; who writes and reads it; when the editor publishes; the
two MCP tools and their results; what the designer sees; what it does not do
(cursors, several designers, cleanup).

**Verify**: the file exists and `npm run proof:session-continuity` exits 0.

### Step 2: The table and its functions

In `convex/schema.ts`, add after the `agentTokens` table:

```ts
  // Live presence beside the canvas document (master plan 3.4 / M2A A.1). One row per actor per project.
  presence: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    /** "designer:<userId>" or "agent:<userId>". */
    actorKey: v.string(),
    actorKind: v.union(v.literal("designer"), v.literal("agent")),
    selection: v.optional(
      v.object({
        activeItemId: v.union(v.null(), v.string()),
        itemIds: v.array(v.string()),
        nodeIds: v.array(v.string()),
      }),
    ),
    /** Short text the agent attaches, e.g. what it is about to change. */
    note: v.optional(v.string()),
    updatedAt: timestamp,
    expiresAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_project_actor", ["projectId", "actorKey"]),
```

In `convex/projects.ts`, add `export` in front of
`function assertServiceSecret` (line 133) and
`async function requireOwnedProjectForUserAgent` (line 307). Change nothing
else in that file.

Create `convex/presence.ts`. Model its imports on `convex/projects.ts` lines
2-7. It exports four functions:

```ts
const selection = v.object({
  activeItemId: v.union(v.null(), v.string()),
  itemIds: v.array(v.string()),
  nodeIds: v.array(v.string()),
});

/** How long each kind of row counts as live after its last write. */
export const DESIGNER_TTL_MS = 45_000;
export const AGENT_TTL_MS = 5 * 60_000;
```

In every mutation, read the clock once (`const time = now();`) and use
`time` for both `updatedAt` and `expiresAt`. Two separate `now()` calls can
differ by a millisecond.

- `publish` (mutation): args `{ projectId, selection }`. Calls
  `canWriteProject(ctx, args.projectId)`, then upserts the row with
  `actorKey: \`designer:${user._id}\``, `actorKind: "designer"`,
  `ownerId: project.ownerId`, `updatedAt: time`,
  `expiresAt: time + DESIGNER_TTL_MS`.
- `listForProject` (query): args `{ projectId }`. Calls
  `canReadProject(ctx, args.projectId)` and returns every row for the
  project through the `by_project` index, as
  `{ actorKey, actorKind, selection, note, updatedAt, expiresAt }`. It does
  not filter by time: a Convex query is cached until its data changes, so the
  caller compares `expiresAt` with its own clock.
- `publishForUserAgent` (mutation): args
  `{ projectId, actingUserId, serviceSecret, selection: v.optional(selection), note: v.optional(v.string()) }`.
  Calls `assertServiceSecret` then `requireOwnedProjectForUserAgent`, then
  upserts the row with `actorKey: \`agent:${args.actingUserId}\``,
  `actorKind: "agent"`, `expiresAt: time + AGENT_TTL_MS`. When `selection`
  is omitted, keep the row's existing selection: build the patch object
  without a `selection` key. Patching a field with `undefined` deletes it.
  The same applies to `note`. Cap `note` at 200 characters. Cap `itemIds` and `nodeIds` at 50 entries each.
- `listForUserAgent` (query): args `{ projectId, actingUserId, serviceSecret }`,
  same checks, same return shape as `listForProject`.

The upsert reads the row with
`.withIndex("by_project_actor", (q) => q.eq("projectId", args.projectId).eq("actorKey", actorKey)).unique()`
and patches it, or inserts when there is none. Apply the same 50-entry caps
in `publish`.

**Verify**: `npm run typecheck` exits 0. `convex/_generated/api.ts` types
`api` as `any`, so no code generation is needed. If the typecheck complains
that the module or table is unknown, see the STOP conditions.

### Step 3: Pure helpers

Create `lib/canvas/live-presence.ts` with no React and no Convex imports:

```ts
import type { CanvasItem, UnifiedCanvasState } from "./unified-canvas-state";
import { getCanvasNode } from "@/lib/agent/canvas-agent-ops";

export type PresenceSelection = { activeItemId: string | null; itemIds: string[]; nodeIds: string[] };
export type PresenceRow = {
  actorKey: string;
  actorKind: "designer" | "agent";
  selection?: PresenceSelection;
  note?: string;
  updatedAt: number;
  expiresAt: number;
};

/** The live row of one kind, newest first, or null. */
export function livePresence(rows: PresenceRow[] | null | undefined, kind: PresenceRow["actorKind"], nowMs: number): PresenceRow | null

/** The editor's selection in the shape presence stores. */
export function selectionFromCanvasState(selection: UnifiedCanvasState["selection"]): PresenceSelection

/** True when two selections name the same items and nodes in the same order. */
export function sameSelection(a: PresenceSelection | undefined, b: PresenceSelection | undefined): boolean

/** What an agent is told about each selected node: enough to act on, small enough to read. */
export type SelectedNodeSummary = {
  nodeId: string;
  found: boolean;
  name?: string;
  type?: string;
  text?: string;
  childCount?: number;
};

export function describeSelection(
  state: UnifiedCanvasState,
  selection: PresenceSelection,
): { item: { id: string; kind: CanvasItem["kind"]; name: string | null } | null; nodes: SelectedNodeSummary[] }
```

Rules:

- `livePresence` keeps rows with `expiresAt > nowMs` and the given kind and
  returns the one with the largest `updatedAt`.
- `selectionFromCanvasState` maps `selectedItemIds` to `itemIds`. For
  `nodeIds` it uses `selectedNodeIds` when that is non-empty, otherwise
  `[selectedNodeId]` when it is set, otherwise `[]`.
- `describeSelection` looks each node up with
  `getCanvasNode(state, selection.activeItemId, nodeId)`. A node that is not
  in the saved canvas gets `{ nodeId, found: false }`: the designer may have
  selected something they have not saved yet. `text` is the node's
  `content.text` or `content.label`, cut to 120 characters. `childCount` is
  `node.children?.length ?? 0`. It reports at most 20 nodes.

If importing `getCanvasNode` from `lib/agent/` into `lib/canvas/` creates an
import cycle that the typecheck or lint reports, move `describeSelection`
into `lib/agent/canvas-agent-ops.ts` and keep the rest here.

**Verify**: `npm run typecheck` exits 0.

### Step 4: Agent client functions

In `lib/agent/convex-agent-client.ts`, add two functions modelled on
`agentLoadCanvas`:

- `agentPublishPresence(auth, projectId, payload: { selection?: PresenceSelection; note?: string })`
- `agentListPresence(auth, projectId): Promise<PresenceRow[]>`

Both require owner-scoped auth (`usesOwnerScopedAgentAuth(auth)`), because
presence is tied to a user. When the request has no acting user (the
internal service header, or the local development bypass), they throw
`new Error("Presence needs a user token")`. Both call `client.clearAuth()`
in a `finally`, as the existing functions do.

**Verify**: `npm run typecheck` exits 0.

### Step 5: The route

Create `app/api/agent/presence/route.ts`, modelled on
`app/api/agent/screen-design/route.ts` as it stands when you run this plan.
If that file already authenticates before rate limiting and passes a
`subjectKey` (plan 005), copy that. Otherwise copy what it does now. Use the
rate limit `{ namespace: "agent-presence", limit: 600, windowMs: 60 * 60 * 1000 }`.

Body: `{ action: "get_selection" | "select", projectId, activeItemId?, selectedNodeId?, selectedNodeIds?, note? }`.

Both actions first call `agentPublishPresence` so the editor learns an agent
is connected. If that throws "Presence needs a user token", respond 200 with
`{ designerOnline: false, selection: null, reason: "Presence needs a personal access token" }`
for `get_selection`, and `{ selection: { persisted: false, reason: "Presence needs a personal access token" } }`
for `select`.

`get_selection`:

1. Publish agent presence with no selection change.
2. Read the rows with `agentListPresence`. Take the live designer row with
   `livePresence(rows, "designer", Date.now())`.
3. If there is none, wait: check again every 500 ms for up to 2,500 ms. The
   editor starts publishing as soon as it sees the agent's row.
4. If there is still none, respond
   `{ designerOnline: false, selection: null, reason: "No editor is open on this project" }`.
5. Otherwise load the canvas (as `screen-design/route.ts` does) and respond:

   ```ts
   const selected = row.selection ?? { activeItemId: null, itemIds: [], nodeIds: [] };
   return NextResponse.json({
     designerOnline: true,
     ageMs: Date.now() - row.updatedAt,
     revision: doc?.revision ?? null,
     selection: {
       activeItemId: selected.activeItemId,
       itemIds: selected.itemIds,
       nodeIds: selected.nodeIds,
       ...describeSelection(canvasState, selected),
     },
   });
   ```

`select`: build the selection from `activeItemId` and
`selectedNodeIds ?? (selectedNodeId ? [selectedNodeId] : [])`, with
`itemIds: activeItemId ? [activeItemId] : []`. Publish it with the optional
`note`. Respond
`{ selection: { persisted: true, deliveredTo: "presence", activeItemId, nodeIds } }`.

Wrap Convex calls in `try`/`catch` and respond 502 with
`{ error: "Presence is unavailable" }` on other failures. Do not put the
caught error's message in the response.

**Verify**: `npm run typecheck` exits 0.

### Step 6: The MCP tools

In `lib/agent/mcp-tool-registry.ts`:

1. Change the `select_on_canvas` handler to post to `/api/agent/presence`:

   ```ts
   callStudioApi(context, "/api/agent/presence", {
     action: "select",
     projectId: resolveProjectId(context, args.projectId),
     activeItemId: args.activeItemId,
     selectedNodeId: args.selectedNodeId,
     selectedNodeIds: args.selectedNodeIds,
     note: args.note,
   }),
   ```

   Add `note: z.string().max(200).optional(),` to its `inputSchema`, and
   replace its description with:
   `"Point at an item and nodes on the designer's open canvas. The editor outlines them with a label. Optional note: a few words on what you are about to do. Does not change the design."`

2. Register a new tool directly before it:

   ```ts
   server.registerTool(
     "get_selection",
     {
       description:
         "What the designer has selected on the open canvas right now: the active item and each selected node's id, name, type and text. Call this when the designer says 'this' or 'the selected one'. designerOnline is false when no editor is open on the project.",
       inputSchema: {
         projectId: z.string().optional(),
       },
     },
     async (args, extra) =>
       withContext(extra, (context) =>
         callStudioApi(context, "/api/agent/presence", {
           action: "get_selection",
           projectId: resolveProjectId(context, args.projectId),
         }),
       ),
   );
   ```

In `extensions/cursor/skills/studio-canvas/SKILL.md`, add `` `get_selection` ``
to the list of registered tools on the line that starts
"Tools already registered on the live server", and add one bullet above it:
`- When the designer says "this" or "the selected one", call \`get_selection\` first. Use \`select_on_canvas\` to show the designer what you are about to change.`

**Verify**: `npm run typecheck` exits 0. `npm run proof:agent-platform`
exits 0. `npm run proof:session-continuity` exits 0.

### Step 7: The editor side

Create `app/canvas-v1/components/CanvasLivePresence.tsx`, a client component
taking `{ projectId: string }`. Model its Convex wiring on
`lib/taste/use-preference-learning.tsx`.

Behaviour:

1. Resolve `convexProjectId` as `use-preference-learning.tsx` does. With no
   Convex project id (signed out, local project), render nothing and do
   nothing.
2. `const rows = useQuery(api.presence.listForProject, convexProjectId ? { projectId: convexProjectId } : "skip");`
3. Keep a `nowMs` state that updates every 10 seconds while the component is
   mounted, and compute `agent = livePresence(rows, "agent", nowMs)`.
4. **Publish only while an agent is live.** When `agent` is non-null:
   - On every change of `state.selection`, wait 500 ms after the last change,
     then call `publish({ projectId, selection: selectionFromCanvasState(state.selection) })`
     if it differs (`sameSelection`) from the last one sent.
   - Re-send the last selection every 20 seconds as a heartbeat.
   - Send once immediately when `agent` first becomes non-null.
   - Ignore a failed publish (`.catch(() => undefined)`).
   When `agent` is null, send nothing and clear the timers.
5. **Show the agent's selection.** When `agent?.selection?.nodeIds` is
   non-empty, find the elements with
   `document.querySelectorAll(\`[data-node-id="${CSS.escape(nodeId)}"]\`)`
   for each node id and read `getBoundingClientRect()`. Recompute in a
   `useLayoutEffect` that depends on the agent's selection, `state.viewport`,
   `state.items`, and a window `resize` listener that you remove on cleanup.
   Render one outline per rectangle:

   ```tsx
   <div
     aria-hidden="true"
     data-agent-selection="true"
     style={{
       position: "fixed",
       left: rect.left, top: rect.top, width: rect.width, height: rect.height,
       border: "1.5px solid #4B57DB",
       borderRadius: 2,
       pointerEvents: "none",
       zIndex: 39,
     }}
   />
   ```

   and, on the first rectangle only, a label above its top-left corner:

   ```tsx
   <div
     role="status"
     aria-live="polite"
     style={{
       position: "fixed",
       left: rect.left, top: Math.max(4, rect.top - 20),
       background: "#4B57DB", color: "#FFFFFF",
       fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, letterSpacing: "1px", textTransform: "uppercase",
       lineHeight: 1, padding: "4px 6px", borderRadius: 2,
       pointerEvents: "none", zIndex: 39, whiteSpace: "nowrap",
     }}
   >
     {agent.note ? `Agent · ${agent.note}` : "Agent"}
   </div>
   ```

   The label carries the meaning in text, so the outline's colour is never
   the only signal. The outline has no animation.
6. When the agent's selected nodes are not in the DOM (for example the
   artboard is scrolled out, or the ids are stale), render nothing.

Mount it in `app/canvas-v1/canvas-client.tsx` directly after
`<PreferenceLearning projectId={projectId} />`:

```tsx
<CanvasLivePresence projectId={projectId} />
```

**Verify**: `npm run typecheck`, `npm run lint` and `npm run build` exit 0.

### Step 8: Prove it

Create `scripts/presence-proof.ts` and register
`"proof:presence": "npx tsx scripts/presence-proof.ts",`. Follow
`scripts/preferences-proof.ts` for the fake Convex setup, and set
`process.env.CONVEX_INTERNAL_API_SECRET = "proof-secret"` before importing
`convex/presence`. Invoke functions the way that proof does: `db.as(userId)`
sets the signed-in user, then `await db.run(presence.publish, { ... })` runs
the function. For the `...ForUserAgent` functions no signed-in user is
needed; pass `actingUserId` and `serviceSecret` in the arguments.

Convex cases:

1. **Designer publish upserts one row.** Call `publish` twice with different
   selections as the owner. The `presence` table has exactly one row for
   that project and actor, holding the second selection, with
   `expiresAt - updatedAt === DESIGNER_TTL_MS`.
2. **It never touches the canvas document.** Insert a `canvasDocuments` row
   with `revision: 7` before the calls. After any number of `publish` and
   `publishForUserAgent` calls, that row is unchanged.
3. **Only the owner can publish.** A second seeded user calling `publish` on
   the first user's project throws.
4. **Agent publish needs the secret and the owner.** With the right secret
   and the owner's id it writes a row with `actorKind: "agent"`. With a
   wrong secret it throws `FORBIDDEN`. With the right secret and another
   user's id it throws `PROJECT_FORBIDDEN`.
5. **Agent publish without a selection keeps the old one.** Publish with a
   selection, then again with only a `note`. The row has the first selection
   and the new note.
6. **Lists.** `listForProject` (as the owner) and `listForUserAgent` both
   return the designer row and the agent row. `listForUserAgent` with a wrong
   secret throws.
7. **Caps.** Publishing 80 node ids stores 50. A 300-character note is
   stored as 200 characters.

Pure cases:

8. `livePresence`: with one expired and one live agent row it returns the
   live one; with only expired rows it returns `null`; it ignores rows of
   the other kind; `null` and `undefined` input return `null`.
9. `selectionFromCanvasState`: uses `selectedNodeIds` when non-empty, falls
   back to `[selectedNodeId]`, and gives `[]` when neither is set.
10. `sameSelection`: equal for identical selections, unequal when a node id
    differs, unequal when one side is `undefined`.
11. `describeSelection`: on a canvas state with one artboard (copy a fixture
    tree from `scripts/agent-platform-proof.ts`), a selection of one real
    node returns its name, type and text with `found: true`; a selection of
    an unknown node id returns `{ nodeId, found: false }`; a selection with
    `activeItemId: null` returns `item: null` and an empty list.

Wiring cases (read files as text):

12. `lib/agent/mcp-tool-registry.ts` registers `"get_selection"`, and the
    `select_on_canvas` handler posts to `/api/agent/presence`.
13. `app/canvas-v1/canvas-client.tsx` mounts `<CanvasLivePresence`.
14. `convex/presence.ts` does not import or reference `canvasDocuments`.

End with `console.log("[proof:presence] ok");`.

**Verify**: `npm run proof:presence` exits 0.

### Step 9: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/presence-proof.ts`, fourteen cases.
- Regression: `proof:agent-platform`, `proof:agent-presence`,
  `proof:agent-write-rebase`, `proof:session-continuity`.
- Not testable offline: the live loop. Give the operator this check, marked
  as not run. On a test copy whose Convex deployment has the new table:
  1. Open a project in the editor and select a text node.
  2. From Claude Code connected with a project token, call `get_selection`.
     Expected: `designerOnline: true` and the node's name and text, within
     about three seconds on the first call.
  3. Call `select_on_canvas` with another node id and the note "tightening
     the heading". Expected: an outline and the label "AGENT · TIGHTENING THE
     HEADING" on that node, within a second or two.
  4. In the Convex dashboard, confirm `canvasDocuments.revision` did not
     change during steps 2 and 3.
  5. Close the agent session. After five minutes the outline is gone and the
     editor has stopped writing to `presence`.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:presence`
- [ ] `grep -c '"get_selection"' lib/agent/mcp-tool-registry.ts` prints `2` (the tool name and the action it posts)
- [ ] `grep -c "/api/agent/presence" lib/agent/mcp-tool-registry.ts` prints `2`
- [ ] `grep -c "canvasDocuments" convex/presence.ts` prints `0`
- [ ] `git diff --stat main -- lib/canvas/canvas-context.tsx lib/canvas/canvas-reducer.ts app/canvas-v1/components/ComposeDocumentViewV6.tsx` is empty
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the live check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- An excerpt under "Current state" does not match the file.
- **The generated Convex types reject the new module.** At `25127c3`,
  `convex/_generated/api.ts` is a hand-written fallback
  (`export const api: any = anyApi;`), so `api.presence.publish` needs no
  code generation. If those files have since been replaced by real generated
  types and the typecheck fails because `api.presence` or the `presence`
  table is unknown, STOP and report. Do not edit the generated files by
  hand, and do not run `npx convex dev` or `npx convex deploy`.
- `scripts/lib/fake-convex.ts` cannot run one of the new functions (for
  example it lacks a query method the function uses). Report the method. Do
  not weaken the function to fit the fake.
- An existing proof asserts that `select_on_canvas` reports
  `persisted: false`.
- You find you need to edit a hotspot file listed under "Out of scope".

## Maintenance notes

- **The outline is a new canvas surface.** The owner approved milestone M2A
  after being told task A.1 adds it. The operator should confirm that before
  merge, because the master plan requires approval for new surfaces.
- **Cost.** The editor writes to `presence` only while an agent row is live
  (five minutes after the agent's last presence call), at most once per 500
  ms on selection changes and once per 20 seconds otherwise. With no agent
  connected it writes nothing. The reactive query costs nothing while idle.
- **First call latency.** The first `get_selection` after a quiet period can
  take up to 2.5 seconds, because the editor starts publishing only once it
  sees the agent. Later calls return at once.
- **Unsaved selections.** The designer may select a node that exists only in
  their unsaved state. The agent then receives `found: false` for it. Plan
  003 and M2A task A.5 shorten that gap.
- **Desktop and mobile artboards share node ids**, so the agent's outline
  appears on both. That is intended: it is the same node at two widths.
- **Service-secret callers** (the local stdio MCP server run with the
  service secret and no user token) get `designerOnline: false` with a
  reason. Presence needs a user.
- Reviewer: check that nothing in the new code writes to `canvasDocuments`,
  and that the editor's timers and the `resize` listener are cleaned up on
  unmount.
