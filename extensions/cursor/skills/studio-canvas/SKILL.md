---
name: studio-canvas
description: Edit a live Studio OS canvas from Cursor. Use when connecting an agent to Studio OS, listing projects, reading canvas state, or patching DesignNodes via the remote MCP.
---

# Studio canvas

Wrap the live Studio OS MCP at `https://studio-os.io/api/mcp`. Do not invent projects, canvas trees, or node ids. Do not reimplement the server.

Coding this repository? Read `SESSION.md` at the repo root first. This skill is live canvas MCP only.

## Data shape

Organize every call around these records. Treat extra fields as opaque; do not fabricate them.

- **Project** `{ id, name, … }` — `list_projects`
- **Canvas** `{ projectId, revision?, summary | canvasState }` — `get_canvas`
- **DesignNode** `{ id, style?, responsiveOverrides?, content?, name? }` — `get_node` / `patch_node`

`get_canvas` is compact by default (`summary`, no full tree). Pass `includeState: true` only when you need `canvasState`. Prefer `get_node` over loading the whole tree.

## When to use

- The user wants an agent connected to Studio OS.
- Editing artboards, frames, or text on a Studio OS canvas from Cursor.
- Reading or writing DesignNodes on a live project.

## Steps

1. **Ensure the token is configured.** The user mints a **project-bound** `sos_live_…` token from canvas **Agent → Connect Cursor** (Convex `agentTokens.create`, name Cursor). Settings → Agent connections is for list/revoke. Set `STUDIO_OS_API_TOKEN` in the environment or paste it into Plugins → Configure. Never invent or commit a token.
2. **Resolve the project.** If the token is unbound, call `list_projects` and use `Project.id`. If the token is bound, skip `projectId` on every tool.
3. **Read compact canvas.** Call `get_canvas` (omit `includeState` unless the full JSON is required). Use `Canvas.summary` item ids / artboard ids; keep `revision` for later writes.
4. **Edit nodes, not guesses.** Call `get_node` with `itemId` + `nodeId` from the summary. Change only returned fields via `patch_node` (`style`, `responsiveOverrides`, `content`, `name`) or `write_canvas` operations (`patch_node`, `move_item`, `select_on_canvas`, `delete_item`, …).
5. **Bound token = omit `projectId`.** The MCP fills it from the token. Unbound tokens must pass `projectId` from step 2.
6. **Generation is async.** `generate_screen` and `generate_screen_set` return `{ runId, status: "queued" }` right away. Poll `get_run` with that `runId` every few seconds until `status` is `complete`, `partial` or `failed`. When it is `partial`, `missingScreenIds` names the screens that did not land. Read `result` for the new artboard ids, then `get_canvas`. The project's stored taste profile and tokens are applied automatically.

## Constraints

- Never invent canvas data, node ids, or project ids.
- Bound tokens skip `projectId`; unbound tokens require it.
- Default to compact `get_canvas`. Full `canvasState` is opt-in.
- Never treat a queued run as finished. Poll `get_run`, and never re-issue a generation that is still running.
- After a write, call `get_render` to look at the result, and give the designer the `canvasUrl`.
- When the designer says "this" or "the selected one", call `get_selection` first. Use `select_on_canvas` to show the designer what you are about to change.
- Tools already registered on the live server (do not add local stubs): `list_projects`, `get_canvas`, `get_node`, `get_canvas_changes`, `get_screen_design`, `get_render`, `generate_screen`, `generate_screen_set`, `get_run`, `review_implementation`, `write_canvas`, `patch_node`, `move_item`, `get_selection`, `select_on_canvas`, `add_code_item`, `patch_code`, `get_code`, `delete_item`, `get_design_contract`, `request_design`, `submit_screenshot_for_review`, `import_html`, `check_taste`, `stress_test_screen`.
- Importing a page you wrote: call `import_html` with `rulesOnly: true` to read the authoring rules, write the page to them, call `import_html` with `html`, fix the page from the losses (and, on a refusal, the regions) and call again until `fidelity` is `exact`, then call once more with `write: true` to add it as an artboard. Desktop width only; it converts pages written to the rules, not arbitrary HTML.
- Checking taste: call `check_taste` with `targetsOnly: true` to read the targets, design, check your page or artboard, apply the returned fixes, and check again with `previousIssueIds` until `verdict` is `on-taste`.
- Stress-testing screens: call `stress_test_screen` with `artboardId` (and optional `recipes`) to run the 14-recipe matrix (states, many items, long text, pseudo-loc, RTL, dark, 200% text, 320/375/768px viewports). Apply ONLY the verified base-safe `fixes` via `patch_node` (including `responsiveOverrides` for mobile-only touch/overflow fixes) and re-run to verify breakages clear. Treat `advisories` as recipe/theme/tablet-specific guidance (e.g., dark-mode contrast or tablet layout) and NEVER apply them blindly to the light desktop base; treat `status: "incomplete"` cells as unverified (render checks did not run).
- Reading designer edits: keep the `revision` from `get_canvas` or `get_screen_design`, and call `get_canvas_changes` with it before editing code after the designer has worked on the canvas.

## The working loop

- Studio OS is a design canvas. The designer sees the canvas in a browser while you work.
- Start with `list_projects` (unless your token is bound to one project), then `get_canvas` for a compact summary. Ask for the full state only when you need it.
- When the designer says "this" or "the selected one", call `get_selection` first, when that tool is available.
- Change the design with `patch_node` for small edits and `write_canvas` for larger ones. Never invent node ids: read them with `get_canvas` or `get_node`.
- After a write, look at the result with `get_render`, when that tool is available. When a result includes a `canvasUrl`, give it to the designer.
- `generate_screen` and `generate_screen_set` run on the server and take minutes. They return a `runId`: poll `get_run`, and do not start the same generation twice.
