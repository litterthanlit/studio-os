# Plan 018 (M2A task A.2): The agent gets a picture of what is on the canvas, and a link that opens the canvas at that node

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Precondition (run first)**: plan 016 must have landed. It stops the
> server browser from running scripts and from loading private addresses.
> This plan renders trees that agents wrote, so it is unsafe without it.
> Run `grep -c "lockDownPage(page" lib/render/render.ts`. It must print `1`.
> If it prints `0`, STOP.
>
> **Chromium is required** for the last proof cases. Set
> `PUPPETEER_EXECUTABLE_PATH` to a Chromium or Chrome binary. If you cannot,
> STOP.
>
> **Drift check**: `git diff --stat 25127c3..HEAD -- lib/render/render.ts lib/render/types.ts lib/agent/mcp-tool-registry.ts lib/agent/canvas-agent-ops.ts lib/agent/convex-agent-client.ts app/api/agent/canvas/route.ts app/api/agent/screen-design/route.ts "app/(canvas-view)/canvas/page.tsx" app/canvas-v1/canvas-client.tsx app/canvas-v1/components/UnifiedCanvasView.tsx extensions/cursor/skills/studio-canvas/SKILL.md package.json`
> Plans 016 and 017 change some of these files in the ways they describe.
> Open pull requests #35 and #43 add lines to `mcp-tool-registry.ts`. Those
> differences are expected. A change to an excerpt quoted below is a STOP
> condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (a new route that launches Chromium; a new URL parameter on the canvas page)
- **Depends on**: plans/016-lock-down-rendering-of-agent-content.md
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

An agent that writes a design through Studio OS never sees the result. No
tool returns an image. The two review tools ask the agent to supply its own
screenshot. And nothing the agent receives tells the designer where to
look: no tool returns a link to the canvas.

A coding agent works well when it can check its own output. After this
plan, a new tool `get_render` returns a picture of an artboard, or of one
node inside it, small enough for an agent to read. Every canvas read and
write result carries `canvasUrl`, and opening that link in a browser
selects the node and brings its artboard into view.

This is task A.2 of milestone M2A in the master plan. It delivers a slice of
task 5.9 (`get_state_render`, image content) and the deep link from section
6 of the design-files spec.

## Current state

Line numbers are for commit `25127c3`.

- **The server renderer** (`lib/render/render.ts:181`, `:196`):

  ```ts
  export async function renderDesignTree(tree: DesignNode, viewport: Partial<RenderViewport> = {}): Promise<RenderResult>
  export async function tryRenderDesignTree(tree: DesignNode, viewport?: Partial<RenderViewport>): Promise<RenderResult | null>
  ```

  `tryRenderDesignTree` returns `null` when `STUDIO_OS_DISABLE_SCREENSHOT`
  is `"true"` or when no browser is available.

  The result (`lib/render/types.ts:35-46`):

  ```ts
  export type RenderResult = {
    /** `${treeHash}:${width}x${height}@${deviceScaleFactor}`. */
    cacheKey: string;
    treeHash: string;
    viewport: RenderViewport;
    /** Full-page PNG as a data URL. */
    png: string;
    document: { width: number; height: number };
    nodes: Record<string, RenderedNode>;
    fonts: FontCheck[];
    ms: number;
  };
  ```

  Each `RenderedNode` has `box: { x, y, width, height }` in CSS pixels from
  the top-left of the document. The default `deviceScaleFactor` is 1, so one
  CSS pixel is one PNG pixel.

- **Getting an artboard's tree** (`lib/agent/canvas-agent-ops.ts:549-555`):

  ```ts
  export function getArtboardTree(state: UnifiedCanvasState, artboardId: string): DesignNode | null {
    const artboard = state.items.find(
      (item): item is ArtboardItem => item.kind === "artboard" && item.id === artboardId,
    );
    if (!artboard || !isDesignNodeTree(artboard.pageTree)) return null;
    return artboard.pageTree;
  }
  ```

  An artboard has a `breakpoint` of `"desktop"` or `"mobile"`. Their widths
  are 1440 and 375 (`BREAKPOINT_WIDTHS` in `lib/canvas/compose.ts`).

- **A simple agent route to copy**, `app/api/agent/screen-design/route.ts`
  lines 20-50: it reads the body with `readGuardedJson`, checks
  `projectId` and `artboardId`, calls
  `authorizeAgentProjectAccess(req, projectId)`, loads the canvas with
  `agentLoadCanvas(agentConvexAuthFromResult(auth), auth.projectId!)`,
  normalises it with `normalizeRemoteCanvasState`, and reads the tree with
  `getArtboardTree(canvasState, artboardId)`, returning 404 when it is
  missing.

- **MCP tool results are text today.** `lib/agent/mcp-tool-registry.ts`:

  ```ts
  // :17-28
  function textResult(payload: unknown) {
    return {
      content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    };
  }

  function errorResult(message: string) {
    return {
      content: [{ type: "text" as const, text: JSON.stringify({ error: message }, null, 2) }],
      isError: true as const,
    };
  }
  ```

  ```ts
  // :66-76
  const withContext = async <T>(
    extra: McpToolExtra,
    fn: (context: StudioOsMcpContext) => Promise<T>,
  ) => {
    try {
      const result = await fn(resolveContext(extra));
      return textResult(result);
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : "Tool failed");
    }
  };
  ```

  No tool returns image content. `callStudioApi(context, path, body)` (lines
  30-49) posts JSON to an agent route and returns the parsed JSON, or throws
  with the route's `error` text.

- **The MCP endpoint has a 60 second limit**
  (`app/api/mcp/route.ts:11`: `export const maxDuration = 60;`). A tool call
  made through it must finish inside that.

- **The canvas URL.** The canvas page takes the project's slug:

  ```tsx
  // app/(canvas-view)/canvas/page.tsx:8-23
  export default async function Page({
    searchParams,
  }: {
    searchParams: Promise<{ project?: string; step?: string }>;
  }) {
    const params = await Promise.resolve(searchParams);
    if (!params.project) {
      redirect("/home");
    }

    // V3: If URL has legacy `step` param, redirect once to clean URL without it
    if (params.step) {
      redirect(`/canvas?project=${encodeURIComponent(params.project)}`);
    }

    return <UnifiedCanvasPage projectId={params.project} />;
  }
  ```

  `app/canvas-v1/canvas-client.tsx` passes `projectId` (the slug) to
  `CanvasProvider` and `UnifiedCanvasView`.

  Agent routes know the Convex project id, not the slug.
  `agentListProjects(auth)` (`lib/agent/convex-agent-client.ts:26-44`)
  returns the owner's projects, each with `_id` and `slug`.

- **The request origin.** `lib/agent/mcp-tool-registry.ts:532-537` exports
  `originFromRequest(req)`, which builds the origin from the forwarded
  protocol and host headers.

- **Selecting and zooming in the editor.** The reducer has
  `{ type: "SELECT_ITEM"; itemId: string }` and
  `{ type: "SELECT_NODE"; itemId: string; nodeId: string }`
  (`lib/canvas/canvas-reducer.ts:120-121`).
  `app/canvas-v1/components/UnifiedCanvasView.tsx` defines `zoomToSelection`
  (line 590) and keeps it in `zoomToSelectionRef` (lines 260, 645).

- **`sharp` is a dependency** and is already used on the server (for
  example `lib/intent/measure/image.ts`).

- If plan 014 has landed, `scripts/session-continuity-proof.ts` fails unless
  every registered tool name appears in
  `extensions/cursor/skills/studio-canvas/SKILL.md`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:agent-render` | exit 0, no `SKIP` line |
| Agent proofs | `npm run proof:agent-platform`, `npm run proof:visual-loop-mcp` | both pass |
| Continuity | `npm run proof:session-continuity` | exit 0 |
| All proofs | `npm run proof:all` | `N/N passed` |
| Build | `npm run build` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `docs/superpowers/specs/2026-11-14-agent-render-and-canvas-link.md` (create)
- `lib/agent/canvas-url.ts` (create; pure)
- `lib/agent/agent-image.ts` (create; server only)
- `lib/agent/project-slug.ts` (create)
- `app/api/agent/render/route.ts` (create)
- `app/api/agent/canvas/route.ts` (add `canvasUrl` to two responses)
- `lib/agent/mcp-tool-registry.ts` (one new tool)
- `app/(canvas-view)/canvas/page.tsx`
- `app/canvas-v1/canvas-client.tsx`
- `app/canvas-v1/components/UnifiedCanvasView.tsx` (one prop, one effect)
- `extensions/cursor/skills/studio-canvas/SKILL.md`
- `scripts/agent-render-proof.ts` (create)
- `package.json` (one script line)

**Out of scope** (do NOT touch, even though they look related):
- `lib/render/*`. The renderer is used as it is after plan 016.
- `review_implementation` and `submit_screenshot_for_review`. They keep
  asking the agent for its own screenshot.
- The other agent routes. Adding `canvasUrl` to generation results is a
  follow-up.
- `lib/canvas/canvas-context.tsx` and `lib/canvas/canvas-reducer.ts`.
- Rendering states, themes or fixtures (`get_state_render` in the master
  plan). This tool renders what is on the canvas now.
- Raising the MCP endpoint's 60 second limit.

## Git workflow

- Branch: `advisor/018-agent-render-and-canvas-link`, from `main` after plan
  016 has merged.
- Commits: `docs(spec): agent render and canvas link`,
  `feat(agent): canvas deep links`, `feat(agent): get_render returns an image of an artboard or node`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Write the short spec

The master plan requires a short spec before a task starts. Create
`docs/superpowers/specs/2026-11-14-agent-render-and-canvas-link.md` with the
status line `Status: Approved as part of M2A (2026-11-14). Built by plans/018.`
and a few sentences per section, taken from this plan: what it is; the
`get_render` tool's inputs and result; image size limits and why; the
`canvasUrl` format; what the editor does with it; what it does not do.

**Verify**: the file exists and `npm run proof:session-continuity` exits 0.

### Step 2: Canvas links

Create `lib/agent/canvas-url.ts` with no imports:

```ts
// lib/agent/canvas-url.ts
// Deep links into the canvas: /canvas?project=<slug>&item=<itemId>&node=<nodeId>

export type CanvasTarget = { itemId?: string; nodeId?: string };

const ID = /^[A-Za-z0-9_.:-]{1,120}$/;

export function buildCanvasUrl(args: { origin: string; projectSlug: string } & CanvasTarget): string {
  const url = new URL("/canvas", args.origin);
  url.searchParams.set("project", args.projectSlug);
  const itemOk = Boolean(args.itemId) && ID.test(args.itemId!);
  if (itemOk) url.searchParams.set("item", args.itemId!);
  if (itemOk && args.nodeId && ID.test(args.nodeId)) url.searchParams.set("node", args.nodeId);
  return url.toString();
}

/** The item and node a canvas URL points at. Values that do not look like ids are dropped. */
export function parseCanvasTarget(params: { item?: string | string[]; node?: string | string[] }): CanvasTarget {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const itemId = first(params.item);
  const nodeId = first(params.node);
  if (!itemId || !ID.test(itemId)) return {};
  return nodeId && ID.test(nodeId) ? { itemId, nodeId } : { itemId };
}
```

Create `lib/agent/project-slug.ts`:

```ts
import { agentListProjects, type AgentConvexAuth } from "@/lib/agent/convex-agent-client";

const slugs = new Map<string, string>();

/** The project's slug, for building canvas links. Cached per server instance; null when it cannot be found. */
export async function resolveProjectSlug(auth: AgentConvexAuth, projectId: string): Promise<string | null> {
  const cached = slugs.get(projectId);
  if (cached) return cached;
  try {
    const projects = (await agentListProjects(auth)) as Array<{ _id: string; slug: string }>;
    for (const project of projects) slugs.set(String(project._id), project.slug);
  } catch {
    return null;
  }
  return slugs.get(projectId) ?? null;
}
```

**Verify**: `npm run typecheck` exits 0.

### Step 3: The editor honours the link

1. `app/(canvas-view)/canvas/page.tsx`: widen the `searchParams` type to
   `{ project?: string; step?: string; item?: string; node?: string }`,
   compute `const target = parseCanvasTarget(params);` and render
   `<UnifiedCanvasPage projectId={params.project} focusTarget={target} />`.
   In the legacy `step` redirect, keep the target: build the redirect with
   `buildCanvasUrl`'s query part, or append
   `&item=...&node=...` with `encodeURIComponent` when they are present.
2. `app/canvas-v1/canvas-client.tsx`: accept an optional
   `focusTarget?: CanvasTarget` prop and pass it to `UnifiedCanvasView`.
3. `app/canvas-v1/components/UnifiedCanvasView.tsx`: accept an optional
   `focusTarget?: CanvasTarget` prop. Add two effects. Both must be placed
   **after** the existing effect that assigns
   `zoomToSelectionRef.current = zoomToSelection` (line 645). React runs a
   component's effects in the order they are written, so by the time the
   second effect below runs, the ref holds the zoom function for the new
   selection. Calling the ref in the same effect that dispatches would use
   the function for the old selection.

   ```ts
   // A deep link (?item=&node=) selects its target once the canvas has loaded it,
   // then brings the item into view on the render that follows.
   const focusedTargetRef = React.useRef<string | null>(null);
   const pendingFocusZoomRef = React.useRef<string | null>(null);
   React.useEffect(() => {
     const itemId = focusTarget?.itemId;
     if (!itemId) return;
     const key = `${itemId}:${focusTarget?.nodeId ?? ""}`;
     if (focusedTargetRef.current === key) return;
     if (!items.some((item) => item.id === itemId)) return;
     focusedTargetRef.current = key;
     pendingFocusZoomRef.current = itemId;
     if (focusTarget?.nodeId) dispatch({ type: "SELECT_NODE", itemId, nodeId: focusTarget.nodeId });
     else dispatch({ type: "SELECT_ITEM", itemId });
   }, [focusTarget?.itemId, focusTarget?.nodeId, items, dispatch]);

   React.useEffect(() => {
     const itemId = pendingFocusZoomRef.current;
     if (!itemId || state.selection.selectedItemIds[0] !== itemId) return;
     pendingFocusZoomRef.current = null;
     zoomToSelectionRef.current?.();
   }, [state.selection]);
   ```

   `items`, `dispatch` and `state` are the names this component already uses
   (lines 115-120). Selection is view state, so do not push a history entry.

   `zoomToSelection` fits the selected **item** in view. `SELECT_NODE` also
   sets `selectedItemIds` to the node's item, so a link to a node selects
   the node and fits its whole artboard. That is the intended behaviour for
   this plan.

**Verify**: `npm run typecheck`, `npm run lint` and `npm run build` exit 0.

### Step 4: Turn a render into an image an agent can read

Create `lib/agent/agent-image.ts`:

```ts
import sharp from "sharp";
import type { NodeBox } from "@/lib/render/types";

export type AgentImage = {
  mimeType: "image/jpeg";
  dataBase64: string;
  width: number;
  height: number;
  /** True when the picture was cut off at the height limit. */
  truncated: boolean;
};

const MAX_WIDTH = 1024;
const MAX_SOURCE_HEIGHT = 6000;
const MAX_BYTES = 900_000;

/**
 * Crop a full-page PNG to one node (when given), cap its height, scale it to at
 * most 1024px wide, and encode it as JPEG small enough for an MCP tool result.
 */
export async function prepareAgentImage(pngDataUrl: string, box?: NodeBox | null): Promise<AgentImage>
```

Rules:

1. Decode the base64 after the comma of the data URL into a buffer. Read its
   size with `sharp(buffer).metadata()`.
2. Region. With a `box`: `left = clamp(round(box.x), 0, W - 1)`,
   `top = clamp(round(box.y), 0, H - 1)`,
   `width = clamp(round(box.width), 1, W - left)`,
   `height = clamp(round(box.height), 1, H - top)`. Without a box: the whole
   image.
3. Cap the region's height at `MAX_SOURCE_HEIGHT`. Set `truncated` when it
   was cut.
4. `sharp(buffer).extract({ left, top, width, height }).resize({ width: MAX_WIDTH, withoutEnlargement: true }).flatten({ background: "#FFFFFF" }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true })`.
5. If the result is larger than `MAX_BYTES`, encode again at width 768 and
   quality 65. If that is still larger, encode at width 512 and quality 50.
   Return the first result that fits, or the last one when none does.
6. Return the base64 string and the final `info.width` and `info.height`.

**Verify**: `npm run typecheck` exits 0.

### Step 5: The route

Create `app/api/agent/render/route.ts`, modelled on
`app/api/agent/screen-design/route.ts` as it stands when you run this plan
(including its rate-limit pattern). Use
`export const maxDuration = 60;` and the rate limit
`{ namespace: "agent-render", limit: 60, windowMs: 60 * 60 * 1000 }`.

Body: `{ projectId: string; artboardId: string; nodeId?: string }`.

1. Validate and authorize as `screen-design` does. Load the canvas and get
   the tree with `getArtboardTree`. Missing tree: 404
   `{ error: "Artboard not found or not a DesignNode tree" }`.
2. Find the artboard item to read its `breakpoint`. Width is 375 for
   `"mobile"`, otherwise 1440.
3. `const rendered = await tryRenderDesignTree(tree, { width });`. When it is
   `null`, respond 503 `{ error: "Rendering is unavailable on this deployment" }`.
4. With a `nodeId`: `const node = rendered.nodes[nodeId];`. When it is
   missing, respond 404 `{ error: "Node not found in the rendered artboard" }`.
5. `const image = await prepareAgentImage(rendered.png, nodeId ? node.box : null);`
6. Build the link:
   `const slug = await resolveProjectSlug(agentConvexAuthFromResult(auth), auth.projectId!);`
   and, when a slug was found,
   `buildCanvasUrl({ origin: originFromRequest(req), projectSlug: slug, itemId: artboardId, nodeId })`.
7. Respond:

   ```ts
   {
     projectId,
     artboardId,
     nodeId: nodeId ?? null,
     revision: doc?.revision ?? null,
     image,
     document: rendered.document,
     fonts: rendered.fonts,
     canvasUrl: canvasUrl ?? null,
   }
   ```

Catch errors and respond 502 with `{ error: "Render failed" }`. Do not put
the caught error's message in the response.

In `app/api/agent/canvas/route.ts`, add `canvasUrl` to the `get` response
(lines 89-97) and to the `write` response. Compute it once per request with
`resolveProjectSlug` and `buildCanvasUrl`, with no item or node. A missing
slug gives `canvasUrl: null`. Run the slug lookup in parallel with the
existing loads where the code already uses `Promise.all`.

**Verify**: `npm run typecheck` exits 0. `npm run proof:agent-platform`
exits 0.

### Step 6: The MCP tool

In `lib/agent/mcp-tool-registry.ts`, register a new tool after
`get_screen_design`. It returns image content, so it does not use
`withContext`:

```ts
server.registerTool(
  "get_render",
  {
    description:
      "A picture of an artboard as it renders, or of one node inside it. Use it after writing to check your own work. Returns a JPEG (at most 1024px wide) and a canvasUrl the designer can open. Tall pages are cut off and marked truncated; pass nodeId to look at one section.",
    inputSchema: {
      projectId: z.string().optional(),
      artboardId: z.string(),
      nodeId: z.string().optional(),
    },
  },
  async (args, extra) => {
    try {
      const context = resolveContext(extra);
      const result = await callStudioApi<{
        image: { mimeType: string; dataBase64: string; width: number; height: number; truncated: boolean };
        [key: string]: unknown;
      }>(context, "/api/agent/render", {
        projectId: resolveProjectId(context, args.projectId),
        artboardId: args.artboardId,
        nodeId: args.nodeId,
      });
      const { image, ...rest } = result;
      return {
        content: [
          { type: "image" as const, data: image.dataBase64, mimeType: image.mimeType },
          {
            type: "text" as const,
            text: JSON.stringify({ ...rest, image: { width: image.width, height: image.height, truncated: image.truncated } }, null, 2),
          },
        ],
      };
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : "Tool failed");
    }
  },
);
```

In `extensions/cursor/skills/studio-canvas/SKILL.md`, add `` `get_render` ``
to the registered-tools line and one bullet above it:
`- After a write, call \`get_render\` to look at the result, and give the designer the \`canvasUrl\`.`

**Verify**: `npm run typecheck` exits 0. `npm run proof:agent-platform` and
`npm run proof:session-continuity` exit 0.

### Step 7: Prove it

Create `scripts/agent-render-proof.ts` and register
`"proof:agent-render": "npx tsx scripts/agent-render-proof.ts",`.

Pure cases:

1. `buildCanvasUrl({ origin: "https://studio-os.io", projectSlug: "acme", itemId: "artboard-1", nodeId: "hero" })`
   equals `https://studio-os.io/canvas?project=acme&item=artboard-1&node=hero`.
2. Without `itemId` the URL has only `project`. With a `nodeId` and no
   `itemId` the node is dropped.
3. An `itemId` containing a space or `<` is dropped.
4. `parseCanvasTarget({ item: "artboard-1", node: "hero" })` is
   `{ itemId: "artboard-1", nodeId: "hero" }`. `{ node: "hero" }` alone is
   `{}`. An array value uses its first entry. A value over 120 characters is
   dropped.
5. Round trip: parse the query of the URL from case 1 and get the same item
   and node.

Image cases (no browser needed; build PNGs with `sharp`):

   Build the test PNGs as flat colour with a few flat rectangles
   composited on top. Do not use random noise: it does not compress, and
   these cases are about geometry.

6. A 1440 by 3000 PNG with no box gives a JPEG 1024 wide and about 2133
   high (within 2 pixels), `truncated: false`, and under 900,000 bytes of
   base64-decoded data.
7. A 1440 by 9000 PNG gives `truncated: true`, and its height corresponds
   to 6000 source pixels (about 4267 at width 1024, within 2 pixels).
8. With `box: { x: 100, y: 200, width: 400, height: 300 }` the result is 400
   by 300 (no enlargement).
9. A box partly outside the image
   (`{ x: 1400, y: 2950, width: 400, height: 300 }` on the 1440 by 3000
   image) is clamped to 40 by 50 and does not throw.
10. The data decodes as a JPEG: `sharp(Buffer.from(dataBase64, "base64")).metadata()`
    reports `format === "jpeg"`.

Wiring cases (read files as text):

11. `lib/agent/mcp-tool-registry.ts` registers `"get_render"` and contains
    `type: "image" as const`.
12. `app/api/agent/render/route.ts` calls `tryRenderDesignTree`,
    `prepareAgentImage` and `buildCanvasUrl`.
13. `app/canvas-v1/components/UnifiedCanvasView.tsx` contains
    `focusTarget` and `zoomToSelectionRef.current?.()`.

Chromium case (must run; fail the proof if no browser is found):

14. Render `PROBE_TREE` (copy it from `app/api/render/probe/route.ts`) with
    `renderDesignTree(tree, { width: 1440 })`, pass the result's `png` and
    the box of `probe-heading` to `prepareAgentImage`. The heading is a block
    about 1344 pixels wide, so the image is scaled down. Assert it is a JPEG
    whose width is `Math.min(1024, Math.round(box.width))` and whose height is
    `box.height * width / box.width`, each within 2 pixels.

End with `console.log("[proof:agent-render] ok");`.

**Verify**: `npm run proof:agent-render` exits 0 with no `SKIP` line.

### Step 8: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run proof:all` and
`npm run build` exit 0.

## Test plan

- New `scripts/agent-render-proof.ts`, fourteen cases.
- Regression: `proof:agent-platform`, `proof:visual-loop-mcp`,
  `proof:render-lockdown`, `proof:session-continuity`.
- Not testable offline: the tool through the hosted MCP endpoint, and the
  deep link in a browser. Give the operator this check, marked as not run.
  On a test copy:
  1. From Claude Code with a project token, call `get_canvas`, then
     `get_render` with an artboard id. Expected: an image the agent can
     describe, and a `canvasUrl`.
  2. Call `get_render` with a section's node id. Expected: only that section.
  3. Open the `canvasUrl` in a browser where you are signed in. Expected:
     the canvas opens with that node selected and its artboard fitted in
     view.
  4. Note how long the first `get_render` takes on a cold instance. It must
     be well under 60 seconds.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` exit 0
- [ ] `npm run proof:all` exits 0 with Chromium, including `proof:agent-render`
- [ ] `grep -c '"get_render"' lib/agent/mcp-tool-registry.ts` prints `1`
- [ ] `grep -c "canvasUrl" app/api/agent/canvas/route.ts` prints at least `2`
- [ ] `git diff --stat main -- lib/render lib/canvas/canvas-context.tsx lib/canvas/canvas-reducer.ts` is empty
- [ ] `git status --short` lists only the in-scope files
- [ ] The report includes the live check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The precondition fails, or no Chromium binary is available.
- The installed MCP SDK rejects a tool result that contains
  `{ type: "image", data, mimeType }` at typecheck. Report the type error.
- `zoomToSelection` in `UnifiedCanvasView.tsx` no longer exists or no longer
  works from a ref.
- `agentListProjects` does not return a `slug` for the project.
- You find you need to change a file under `lib/render/`.

## Maintenance notes

- **Time limit.** The hosted MCP endpoint allows 60 seconds per call. A cold
  server instance downloads the browser first. If the operator's live check
  shows the first call running long, the fix is a warm-up or a longer limit
  on the MCP route, not a change here.
- **Tall pages are cut at 6000 source pixels.** The result says so with
  `truncated: true`. Agents should pass a `nodeId` to see a section.
- **The slug cache lives in server memory.** A project whose slug changes is
  served the old link until the instance restarts.
- **The link needs a signed-in browser.** It opens the designer's own
  project page. It is not a share link.
- **Follow-ups this plan leaves**: `canvasUrl` on generation results
  (`generate_screen`, `get_run`); rendering states and themes
  (`get_state_render`, master plan task 5.9); typed `structuredContent`
  results.
- **A very dense page can still exceed the byte target** after all three
  encodes. The last, smallest encode is returned. If agents report oversized
  results, lower `MAX_SOURCE_HEIGHT`.
- Reviewer: check that the deep-link effects run once per target and do not
  fight the designer's later selections, and that the second effect sits
  after the one that assigns `zoomToSelectionRef.current`.
