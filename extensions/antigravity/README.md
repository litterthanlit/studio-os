# Studio OS

Connect **Google Antigravity** (App, IDE, and CLI `agy`) to your live [Studio OS](https://studio-os.io) design canvas with zero tokens to copy.

## Prerequisites

- A [Studio OS](https://studio-os.io) account with at least one synced project.
- No API keys or manual OAuth credentials are required. Studio OS supports Antigravity's OAuth Client ID Metadata Document (CIMD) and Dynamic Client Registration (DCR), so access tokens refresh automatically.

## Sign in

1. After installing, open **Customizations → Installed** in Antigravity App (or run `/mcp` in Antigravity CLI).
2. Click **Authenticate** next to **Studio OS** (`studio-os_canvas`).
3. Your browser opens Studio OS — choose a single project (or **All my projects**) and click **Allow**.
4. If prompted for a code, paste the browser authorization code into **Enter authorization code** in Antigravity and click **Submit**. Keep the code out of chat.

Revoke access at any time in Studio OS → **Settings → Agent connections**.

## Try a real component

Run `/studio-canvas` with the plugin, or ask the connected agent directly.

> Find Button in my linked repo. Show the matching exports, then open my choice and let me adjust the press feel. Show the browser link if the controls are unavailable here.

After saving, start a new conversation and ask to resume that experiment. The agent can find it by project and component without a local checkout. A saved experiment leaves source files unchanged.

## Included MCP tools (`studio-os_canvas`)

To create or switch projects, choose **All my projects** during OAuth sign-in. Ask the agent to show the project gallery (`open_canvas` with `mode: "gallery"`) or create a named project (`create_project`). If the host cannot display Studio OS inline, open the returned browser link.

The default `/api/mcp` connection includes component tools. You can append `?tools=full` or send `X-Studio-OS-Tools: full` for additional canvas tools.

- **Real components (default)** — `get_repo_index`, `list_component_decisions`, `open_component`, `save_experiment`

- **Context & discovery (default):** `list_projects`, `get_workspace_context`, `open_canvas`, `get_repo_index`, `get_repo_file`, `get_references`, `get_canvas`, `get_selection`, `select_on_canvas`, `get_node`, `get_code`, `get_directions`
- **Authoring & editing (default):** `create_project`, `submit_design`, `import_html`, `present_visual_options`, `patch_node` (desktop & mobile overrides, `null` style clears, `hidden`), `write_canvas` (batched & atomic ops), `generate_screen`, `get_run`, `update_direction`
- **Verification & code sync (default):** `get_render`, `check_taste`, `review_implementation`, `get_canvas_changes`, `get_screen_design`
- **Full / compatibility mode (`/api/mcp?tools=full`):** `get_design_brief`, `get_design_contract`, `critique_design`, `generate_screen_set`, `insert_node`, `delete_node`, `move_node`, `move_item`, `delete_item`, `add_code_item`, `patch_code`, `request_design`, `submit_screenshot_for_review`
- **MCP Apps (`ui://studio-os/canvas`):** `open_canvas`, `create_project`, `present_visual_options`, `submit_design`, `generate_screen`, `generate_screen_set`, and `get_render` attach the interactive Studio OS Canvas MCP App resource for inline canvas viewing, option picking, and redline annotations in compatible hosts.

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
