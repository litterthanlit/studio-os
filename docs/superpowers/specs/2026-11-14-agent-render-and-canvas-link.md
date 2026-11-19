# Agent Render and Canvas Deep Links

Status: Approved as part of M2A (2026-11-14). Built by plans/018.

## What it is

Coding agents writing designs to a Studio OS canvas need to see the rendered output and point designers directly to what changed. This feature adds a `get_render` MCP tool (backed by `POST /api/agent/render`) that returns a JPEG rendering of an artboard or a single node inside it, alongside a `canvasUrl` deep link. It also adds `canvasUrl` to canvas read (`get`) and write (`write`) responses, and teaches the canvas editor to honour those links by selecting the target and fitting its artboard in view.

## The `get_render` tool

**Inputs:**
- `projectId` (optional string; omitted when using a project-bound token)
- `artboardId` (required string)
- `nodeId` (optional string; crops the render to that node's measured bounding box)

**Result:**
An MCP multi-part response containing two content blocks:
1. An image block (`{ type: "image", data: <base64>, mimeType: "image/jpeg" }`) so vision-capable coding agents can inspect the rendered design directly.
2. A text JSON block carrying `projectId`, `artboardId`, `nodeId`, `revision`, `document` dimensions, `fonts` checks, `canvasUrl`, and image metadata (`width`, `height`, `truncated`).

When rendering is unavailable on the deployment, the route returns HTTP 503. Missing artboards or missing nodes return HTTP 404. Unexpected render failures return HTTP 502 without leaking internal error strings.

## Image size limits and why

Full-page desktop PNGs can easily reach several megabytes and overwhelm MCP tool-result budgets and model context windows. Before returning the image, `prepareAgentImage` crops to the requested `nodeId` box (clamped to the PNG bounds), caps source height at `6000` CSS pixels (setting `truncated: true` if cut), scales down to at most `1024px` wide without enlarging smaller crops, flattens alpha onto `#FFFFFF`, and encodes as JPEG (`quality: 80`). If the encoded image exceeds `900,000` bytes, it steps down to `768px` (`quality: 65`) and then `512px` (`quality: 50`), returning the first encode that fits or the smallest encode if a very dense page still exceeds the target. Agents facing a truncated tall page should pass `nodeId` to inspect one section at a time.

## The `canvasUrl` format

Canvas deep links use the project slug and optional item and node query parameters:

```
<origin>/canvas?project=<slug>
<origin>/canvas?project=<slug>&item=<itemId>
<origin>/canvas?project=<slug>&item=<itemId>&node=<nodeId>
```

IDs are validated against `/^[A-Za-z0-9_.:-]{1,120}$/`. Invalid IDs are dropped, and `node` is only emitted or parsed when a valid `item` is also present. `POST /api/agent/render` includes `item` (and `node` when given); `POST /api/agent/canvas` `get` and `write` responses include the project-level link without `item` or `node`. When a project's slug cannot be resolved, `canvasUrl` is `null`.

## What the editor does with it

`app/(canvas-view)/canvas/page.tsx` parses `item` and `node` with `parseCanvasTarget` (preserving them across legacy `step` redirects) and passes `focusTarget` through `UnifiedCanvasPage` into `UnifiedCanvasView`. Once the canvas items load and contain `focusTarget.itemId`, an effect runs once per target key (`itemId:nodeId`) to dispatch `SELECT_NODE` (when `nodeId` is present) or `SELECT_ITEM` without pushing a history entry. On the render immediately following that selection update, a second effect calls `zoomToSelectionRef.current?.()` to fit the selected item's artboard in view. Subsequent designer selections are never overridden.

## What it does not do

- Does not change `lib/render/*`; it reuses the locked-down server renderer as-is.
- Does not create public share links; `canvasUrl` opens the signed-in designer's own canvas page.
- Does not change `review_implementation` or `submit_screenshot_for_review` to render server-side.
- Does not add `canvasUrl` to generation routes (`generate_screen`, `get_run`), which remain a follow-up.
- Does not render alternate states, themes, or fixtures (`get_state_render`), and does not raise the MCP endpoint's 60-second duration limit.
