---
name: studio-canvas
description: Edit and co-design on a live Studio OS canvas from Gemini CLI or Antigravity via the remote MCP. Read taste briefs, author IR v7 screens, inspect renders, check taste, patch DesignNodes, and pull canvas changes into code.
---

# Studio canvas

Wrap the live Studio OS MCP at `https://studio-os.io/api/mcp`. Do not invent projects, canvas trees, or node ids. Do not reimplement the server.

Coding this repository? Read `SESSION.md` at the repo root first. This skill is for live canvas MCP work only.

## Data shape

Organize every call around returned records. Treat extra fields as opaque; do not fabricate them.

- **Project** `{ id, name, … }` — `list_projects`
- **Design Brief** — `get_design_brief` (taste targets, tokens, constraints)
- **Canvas** `{ projectId, revision?, summary | canvasState }` — `get_canvas`
- **Selection** — `get_selection` (current artboard and node focus)
- **DesignNode** `{ id, style?, content?, name? }` — `get_node` / `patch_node`

`get_canvas` is compact by default (`summary`, no full tree). Pass `includeState: true` only when you need `canvasState`. Prefer `get_node` over loading the whole tree.

## When to use

- Connecting Gemini CLI or Antigravity to a Studio OS project.
- Reading a project's taste brief and authoring IR v7 screens (`submit_design`).
- Inspecting selection (`get_selection`), patching nodes (`patch_node`), or applying batched canvas updates (`write_canvas`).
- Verifying visual output (`get_render`) and taste alignment (`check_taste`).
- Pulling designer canvas edits into application code (`get_canvas_changes`, `get_screen_design`).

## Steps

1. **Ensure the token is configured.** Mint a **project-bound** `sos_live_…` token from canvas **Agent → Connect Agent** (or **Settings → Agent connections**). Export `STUDIO_OS_API_TOKEN` or run `npx tsx packages/connect/src/cli.ts connect --token <token> --client gemini` (or `--client antigravity`). Never invent or commit a token.
2. **Resolve the project.** If the token is bound, omit `projectId` on every tool call. If unbound, call `list_projects` and pass `Project.id`.
3. **Read context before editing.**
   - Call `get_design_brief` (when available) to read taste rules and design tokens, and call `get_references` when the project has references so you see the actual reference images, roles, and annotations.
   - Call `get_canvas` for a compact summary and keep `revision` for later writes or change checks.
   - When the user says "this" or "the selected one", call `get_selection` first.
4. **Author or patch on the canvas.**
   - To create an IR v7 screen directly, use `submit_design` (when available).
   - For small edits, read the target with `get_node` and update only returned fields with `patch_node`.
   - For batched canvas mutations (`move_item`, `set_selection`, `delete_item`, `patch_node`), use `write_canvas`.
   - For server-side generation (`generate_screen`, `generate_screen_set`), poll `get_run` with the returned `runId` until `status` is `complete`, `partial`, or `failed`. Never re-issue a running job.
5. **Verify visually and against taste.**
   - Call `critique_design` for deterministic layout, accessibility, and taste checks. Pass the design author's actual model or provider in `authorModel` (for example, `"google"` for a Gemini-authored design) to request visual critique from a different model family.
   - Call `get_render` after writes to inspect the rendered artboard.
   - Call `check_taste` (use `targetsOnly: true` before designing if helpful, then check the artboard and re-check with `previousIssueIds` until `verdict` is `on-taste`).
6. **Pull designer edits into code.**
   - Before modifying code after the designer edited the canvas, call `get_canvas_changes` with your saved `revision`.
   - Call `get_screen_design` to fetch structured screen specs or React + Tailwind TSX.

## Constraints

- Never invent project ids, artboard ids, or node ids.
- Bound tokens omit `projectId`; unbound tokens require it.
- Default to compact `get_canvas`; full `canvasState` is opt-in.
- Always share `canvasUrl` with the designer when returned by a tool.
- Never treat a queued generation run as finished; always poll `get_run`.
