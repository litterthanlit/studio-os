# Studio OS — Canvas-as-Truth MCP Guide

> **Coding this repository (`litterthanlit/studio-os`)?** Start at `SESSION.md` at the repo root first. This extension context is only for collaborating on a live Studio OS design canvas via MCP.

Studio OS is a live design canvas. The designer sees the canvas in a browser while you read taste, author screens, inspect renders, and sync canvas edits into code.

## Token and project scope

- Auth uses `STUDIO_OS_API_TOKEN` (`sos_live_…`). Never invent, log, or commit a token.
- If your token is **project-bound**, omit `projectId` on every tool call — the MCP resolves it automatically.
- If your token is **unbound**, call `list_projects` first and pass the returned `Project.id`.

## Canvas-as-Truth MCP loop

1. **Read the taste & design brief** — Call `get_design_brief` (when available) or `get_canvas` (compact summary by default; pass `includeState: true` only when full state is needed). Never invent project ids, artboard ids, or node ids.
2. **Respect what the designer selected** — When the designer refers to "this", "here", or "the selected one", call `get_selection` first.
3. **Author or edit on the canvas**:
   - New IR v7 screen/artboard: call `submit_design` (when available) following the brief and token set, or `generate_screen` / `generate_screen_set` for server-side generation (async: poll `get_run` until `complete`, `partial`, or `failed`; never re-issue a running job).
   - Surgical edits: inspect with `get_node`, then update with `patch_node` (`style`, `content`, `name`).
   - Multi-step canvas updates: batch operations (`patch_node`, `move_item`, `select_on_canvas`, `delete_item`, …) with `write_canvas`.
4. **Verify visually and against taste**:
   - Call `get_render` after writes to inspect the rendered artboard.
   - Call `check_taste` (first with `targetsOnly: true` if needed, then against the artboard) and apply returned fixes until `verdict` is `on-taste`.
5. **Pull designer edits into code**:
   - Keep the `revision` from `get_canvas` or `get_screen_design`.
   - Before editing app code after the designer worked on the canvas, call `get_canvas_changes` with that `revision`, then read clean design/code specs with `get_screen_design`.
6. **Share canvas links** — Whenever a tool result includes a `canvasUrl`, give it to the designer.
