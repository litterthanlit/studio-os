# Studio OS Gemini CLI & Antigravity Extension

Thin native extension connecting **Gemini CLI** and **Antigravity** to the live Studio OS MCP. It does not host local tools, mint tokens, or run a local stdio server.

**Coding this repository?** Start at [`AGENTS.md`](../../AGENTS.md) (repo root). This folder is for connecting an agent to a live Studio OS design canvas, not the repository architecture guide.

- **MCP endpoint**: `https://studio-os.io/api/mcp`
- **Auth header**: `Authorization: Bearer ${STUDIO_OS_API_TOKEN}`
- **Token env var**: `STUDIO_OS_API_TOKEN` (`sos_live_…` from canvas **Agent → Connect Agent**, or **Settings → Agent connections**)

## Install for Gemini CLI (recommended)

From the `studio-os` repository root:

```bash
export STUDIO_OS_API_TOKEN='<your sos_live_ token>'
gemini extensions link "$(pwd)/extensions/gemini"
```

Restart Gemini CLI so it loads `gemini-extension.json` and `GEMINI.md`.

### Or configure `~/.gemini/settings.json` directly

```json
{
  "mcpServers": {
    "studio-os": {
      "httpUrl": "https://studio-os.io/api/mcp",
      "headers": {
        "Authorization": "Bearer ${STUDIO_OS_API_TOKEN}"
      }
    }
  }
}
```

## Install for Antigravity

Use the native Antigravity plugin in [`extensions/antigravity`](../antigravity/README.md) (browser sign-in, no token to copy), or add `studio-os` to `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "studio-os": {
      "serverUrl": "https://studio-os.io/api/mcp"
    }
  }
}
```

Then open **Customizations → Installed** in Antigravity App (or `/mcp` in CLI), click **Authenticate**, choose **Allow** in your browser, and paste the authorization code back into Antigravity (**Submit**).

## Universal one-command installer

You can also configure Gemini CLI, Antigravity, Cursor, Claude Code, and Codex in one step using the repo CLI:

```bash
npx tsx packages/connect/src/cli.ts connect --client antigravity --oauth
npx tsx packages/connect/src/cli.ts connect --token '<your sos_live_ token>' --client gemini,antigravity
npx tsx packages/connect/src/cli.ts doctor
```

## Opening projects

To create or switch projects, choose **All my projects** during OAuth sign-in. Ask the agent to show the project gallery (`open_canvas` with `mode: "gallery"`) or create a named project (`create_project`). If the host cannot display Studio OS inline, open the returned browser link.

## Canvas-as-Truth loop

1. `open_canvas`, `create_project`, `get_workspace_context`, `get_references`, & `get_canvas` — open the interactive `ui://studio-os/canvas` MCP App (in MCP Apps hosts), read taste targets, tokens, reference images/roles, and compact canvas summary.
2. `get_selection` & `select_on_canvas` — inspect or highlight live selection on the canvas.
3. `present_visual_options`, `submit_design`, `import_html`, `patch_node` (desktop & mobile), `insert_node`, `delete_node`, `move_node`, & `write_canvas` — brainstorm visual options side-by-side, author IR v7 screens, or edit nodes surgically.
4. `critique_design`, `get_render`, & `check_taste` — run deterministic + cross-family visual critique, inspect renders, and check taste compliance.
5. `get_canvas_changes` & `get_screen_design` — pull designer edits back into application code.

Skill file: [`skills/studio-canvas/SKILL.md`](./skills/studio-canvas/SKILL.md).
