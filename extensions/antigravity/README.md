# Studio OS

Connect **Google Antigravity** (App, IDE, and CLI `agy`) to your live [Studio OS](https://studio-os.io) design canvas with zero tokens to copy.

## Prerequisites

- A [Studio OS](https://studio-os.io) account with at least one synced project.
- No API keys or manual OAuth credentials are required. Studio OS supports Antigravity's OAuth Client ID Metadata Document (CIMD) and Dynamic Client Registration (DCR), so access tokens refresh automatically.

## Sign in

1. After installing, open **Customizations → Installed** in Antigravity App (or run `/mcp` in Antigravity CLI).
2. Click **Authenticate** next to **Studio OS** (`studio-os_canvas`).
3. Your browser opens Studio OS — choose a single project (or **All my projects**) and click **Allow**.
4. Copy the authorization code shown in your browser, paste it into the **Enter authorization code** field in Antigravity, and click **Submit**.

Revoke access at any time in Studio OS → **Settings → Agent connections**.

## Included MCP tools (`studio-os_canvas`)

- **Context & discovery:** `list_projects`, `get_workspace_context`, `open_canvas`, `get_design_brief`, `get_repo_index`, `get_repo_file`, `get_references`, `get_canvas`, `get_selection`, `get_node`, `get_directions`
- **Authoring & surgical editing:** `submit_design`, `present_visual_options`, `patch_node` (desktop & mobile overrides, `null` style clears, `hidden`), `insert_node`, `delete_node`, `move_node`, `write_canvas`, `move_item`, `delete_item`, `select_on_canvas`, `add_code_item`, `patch_code`, `get_code`, `generate_screen`, `generate_screen_set`, `get_run`, `update_direction`
- **Verification & code sync:** `critique_design`, `get_render`, `check_taste`, `review_implementation`, `get_canvas_changes`, `get_screen_design`, `get_design_contract`, `import_html`
- **Legacy compatibility:** `request_design`, `submit_screenshot_for_review`
- **MCP Apps (`ui://studio-os/canvas`):** `open_canvas`, `present_visual_options`, `submit_design`, `generate_screen`, `generate_screen_set`, and `get_render` attach the interactive Studio OS Canvas MCP App resource for inline canvas viewing, option picking, and redline annotations in compatible hosts.

## Included skills

- `/studio-canvas` — full canvas co-design loop (brief, selection, authoring, visual checks, code handoff).
- `/pull-canvas-changes` — apply the designer's latest Studio OS canvas edits to matching components in your codebase.
- `/check-taste` — audit a page, component, or artboard against your project's taste profile and fix drift.

## Local install & validation

From a local checkout of `studio-os`:

```bash
agy plugin validate --strict ./extensions/antigravity
agy plugin install "$(pwd)/extensions/antigravity"
```

Uninstall:

```bash
agy plugin uninstall studio-os
```

### Without the plugin (MCP server only)

Add `studio-os` to `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "studio-os": {
      "serverUrl": "https://studio-os.io/api/mcp"
    }
  }
}
```

---

*Contributing to the Studio OS repository itself? Do not start here — read `AGENTS.md` at the repository root.*
