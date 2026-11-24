---
name: studio-canvas
description: >-
  Co-design on a live Studio OS canvas from Antigravity. Use when reading a
  design brief or taste rules, inspecting the current selection, authoring or
  patching screens, checking taste, or pulling canvas edits into code.
---

# Studio canvas

Use the Studio OS MCP server (`studio-os_canvas` when installed via plugin, or `studio-os` when added directly in `mcp_config.json`). Do not invent projects, canvas trees, or node ids. Do not reimplement the server.

Coding the Studio OS repository itself? Read `SESSION.md` at the repo root first. This skill is for live canvas work only.

## Not connected?

Open **Customizations → Installed** in the Antigravity App (or run `/mcp` in Antigravity CLI), click **Authenticate** next to Studio OS (`studio-os_canvas` or `studio-os`), choose **Allow** in your browser, and paste the authorization code back into Antigravity (**Submit**). Do not ask the user to paste an API token.

## Data shape

Organize every call around returned records. Treat extra fields as opaque; do not fabricate them.

- **Project** `{ id, name, ... }` — `list_projects`
- **Design Brief** — `get_design_brief` (taste targets, tokens, constraints)
- **Canvas** `{ projectId, revision?, summary | canvasState }` — `get_canvas`
- **Selection** — `get_selection` (current artboard and node focus)
- **DesignNode** `{ id, style?, content?, name? }` — `get_node` / `patch_node`

`get_canvas` is compact by default (`summary`, no full tree). Pass `includeState: true` only when you need `canvasState`. Prefer `get_node` over loading the whole tree.

## Steps

1. **Resolve the project.** If the connection is bound to a project, omit `projectId` on every tool call. Otherwise call `list_projects` and pass `Project.id`.
2. **Read context before editing.**
   - Call `get_design_brief` to read taste rules and design tokens, and call `get_references` when the project has references so you see the actual reference images, roles, and annotations.
   - Call `get_canvas` for a compact summary and keep `revision` for later writes or change checks.
   - When the user says "this" or "the selected one", call `get_selection` first.
3. **Author or patch on the canvas.**
   - To create an IR v7 screen directly, use `submit_design`.
   - For small edits, read the target with `get_node` and update only returned fields with `patch_node`.
   - For batched canvas mutations (`move_item`, `set_selection`, `delete_item`, `patch_node`), use `write_canvas`.
   - For server-side generation (`generate_screen`, `generate_screen_set`), poll `get_run` with the returned `runId` until `status` is `complete`, `partial`, or `failed`. Never re-issue a running job.
4. **Verify visually and against taste.**
   - Call `critique_design` for deterministic layout, accessibility, and taste checks. Pass the design author's actual model or provider in `authorModel` (for example, `"google"` for a Gemini-authored design) to request visual critique from a different model family.
   - Call `get_render` after writes to inspect the rendered artboard.
   - Call `check_taste` (use `targetsOnly: true` before designing if helpful, then check the artboard and re-check with `previousIssueIds` until `verdict` is `on-taste`; stop after two rounds and report what is left).
5. **Pull designer edits into code.**
   - Before modifying code after the designer edited the canvas, call `get_canvas_changes` with your saved `revision`.
   - Call `get_screen_design` to fetch structured screen specs or React + Tailwind TSX (`format: "tsx"`, `nodeIds: true`).

## Constraints

- Never invent project ids, artboard ids, or node ids.
- Default to compact `get_canvas`; full `canvasState` is opt-in.
- Always share `canvasUrl` with the designer when returned by a tool.
- Never treat a queued generation run as finished; always poll `get_run`.
