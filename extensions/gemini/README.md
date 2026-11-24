# Studio OS Gemini CLI & Antigravity Extension

Thin native extension connecting **Gemini CLI** and **Antigravity** to the live Studio OS MCP. It does not host local tools, mint tokens, or run a local stdio server.

**Coding this repository?** Start at [`SESSION.md`](../../SESSION.md) (repo root). This folder is for connecting an agent to a live Studio OS design canvas, not the repository architecture guide.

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

## Canvas-as-Truth loop

1. `get_design_brief` / `get_canvas` — read taste targets, tokens, and compact canvas summary.
2. `get_selection` — inspect what the designer currently has selected.
3. `submit_design` / `patch_node` / `write_canvas` — author IR v7 screens or edit nodes directly.
4. `get_render` & `check_taste` — visually inspect the canvas output and check taste compliance.
5. `get_canvas_changes` & `get_screen_design` — pull designer edits back into application code.

Skill file: [`skills/studio-canvas/SKILL.md`](./skills/studio-canvas/SKILL.md).
