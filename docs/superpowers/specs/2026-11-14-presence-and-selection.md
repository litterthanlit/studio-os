# Presence and Selection, Both Ways

Status: Approved as part of M2A (2026-11-14). Built by plans/017.

## What it is

Live two-way selection presence between a Studio OS canvas editor and a connected coding agent. Today the designer's selection stays in browser state (excluded from the canvas save fingerprint), and the agent's `select_on_canvas` tool is never delivered to an open editor. This feature adds a lightweight `presence` channel beside `canvasDocuments` so an agent can read what the designer currently has selected (`get_selection`) and highlight nodes on the open canvas (`select_on_canvas`) without ever touching `canvasDocuments` or creating a canvas revision.

## The `presence` table

One row per actor per project in Convex (`presence`), indexed by `by_project` (`["projectId"]`) and `by_project_actor` (`["projectId", "actorKey"]`). Each row stores:

- `projectId`: the project the actor is viewing or targeting.
- `ownerId`: the project owner's user id.
- `actorKey`: `"designer:<userId>"` or `"agent:<userId>"`.
- `actorKind`: `"designer"` or `"agent"`.
- `selection` (optional): `{ activeItemId: string | null, itemIds: string[], nodeIds: string[] }` (capped at 50 `itemIds` and 50 `nodeIds`).
- `note` (optional): short text attached by the agent (capped at 200 characters).
- `updatedAt` and `expiresAt`: timestamps computed from a single clock read per mutation (`45_000` ms TTL for designer rows, `300_000` ms TTL for agent rows).

## Who writes and reads it

- **Signed-in editor:** writes its own designer row through `presence.publish` (requires `canWriteProject`) and subscribes reactively to all rows for the project via `presence.listForProject` (requires `canReadProject`). Queries return raw rows without server-side time filtering so Convex query caching remains valid; callers filter against their own clock using `expiresAt > nowMs`.
- **Coding agent:** writes its own agent row through `presence.publishForUserAgent` and reads rows through `presence.listForUserAgent`, both authenticated with the internal service secret plus `actingUserId` owning the project (`assertServiceSecret` + `requireOwnedProjectForUserAgent`). Omitting `selection` or `note` on an agent write preserves the existing field on that row. Presence requires a user-scoped token; service-secret-only or dev-bypass callers without an acting user receive a graceful HTTP 200 response explaining that a personal access token is required.

## When the editor publishes

To avoid idle write traffic, the editor publishes only while a live agent row exists for the project (`expiresAt > nowMs`, evaluated against a 10-second clock tick):

- Sends immediately when a live agent first appears.
- On `state.selection` changes while an agent is live, debounces 500 ms and publishes only if the selection differs from the last sent value.
- Sends a heartbeat every 20 seconds while an agent stays live.
- Sends nothing and clears all timers when no agent row is live.

## The two MCP tools and their results

- **`get_selection`** (`POST /api/agent/presence` with `action: "get_selection"`): publishes an agent presence heartbeat (preserving any existing agent selection), then checks for a live designer row. If none is present yet, polls every 500 ms for up to 2,500 ms so an open editor can notice the agent and publish. When online, loads the saved canvas and returns `{ designerOnline: true, ageMs, revision, selection: { activeItemId, itemIds, nodeIds, item, nodes } }`, summarizing up to 20 selected nodes (`nodeId`, `found`, `name`, `type`, `text` truncated to 120 chars, `childCount`; unsaved nodes return `{ nodeId, found: false }`). When offline, returns `{ designerOnline: false, selection: null, reason }`.
- **`select_on_canvas`** (`POST /api/agent/presence` with `action: "select"`): accepts `projectId?`, `activeItemId?`, `selectedNodeId?`, `selectedNodeIds?`, and `note?` (max 200 chars), writes the agent's presence row, and returns `{ selection: { persisted: true, deliveredTo: "presence", activeItemId, nodeIds } }`.

## What the designer sees

When the live agent row includes `selection.nodeIds`, `CanvasLivePresence` locates matching `[data-node-id="..."]` elements in the DOM and measures their bounding rectangles (updating on agent selection changes, `state.viewport`, `state.items`, and window `resize`). Each found rectangle gets a non-interactive fixed `1.5px solid #4B57DB` outline (`borderRadius: 2`, no animation), and the first rectangle gets a top-left `#4B57DB` status label in IBM Plex Mono 10px uppercase reading `Agent` or `Agent · <note>` (`role="status"`, `aria-live="polite"`). If no matching nodes are currently in the DOM, nothing is rendered.

## What it does not do

- Does not track cursors, hover coordinates, or live typing indicators.
- Does not support multi-designer collaboration (multiple human editors on one canvas).
- Does not run a background cleanup cron for expired rows; per-actor upserts bound the table to a few rows per project.
- Does not modify `canvasDocuments`, `canvas-context.tsx`, `canvas-reducer.ts`, `ComposeDocumentViewV6.tsx`, the existing `AgentCanvasPresence` authorship chip, or `write_canvas`'s `set_selection` operation.
