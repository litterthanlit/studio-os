# Studio OS plugin for Google Antigravity

Connects **Antigravity App**, **Antigravity IDE**, and **Antigravity CLI (`agy`)** to your live Studio OS canvas with zero tokens to copy. Includes the remote MCP server plus `/studio-canvas`, `/pull-canvas-changes`, and `/check-taste` skills.

**Coding this repository?** Do not start here. Read [`SESSION.md`](../../SESSION.md) at the repo root.

## Install

From a local checkout of `studio-os`:

```bash
agy plugin install "$(pwd)/extensions/antigravity"
```

Or validate first:

```bash
agy plugin validate --strict ./extensions/antigravity
```

### Without the plugin (MCP server only)

Add `studio-os` to `~/.gemini/config/mcp_config.json` (no token required):

```json
{
  "mcpServers": {
    "studio-os": {
      "serverUrl": "https://studio-os.io/api/mcp"
    }
  }
}
```

## Sign in

1. Open **Customizations → Installed** in Antigravity App (or run `/mcp` in Antigravity CLI).
2. Click **Authenticate** next to `studio-os`.
3. Your browser opens Studio OS — pick a project (or **All my projects**) and click **Allow**.

Studio OS supports Antigravity's OAuth Client ID Metadata Document (CIMD) and Dynamic Client Registration (DCR), so tokens refresh automatically without copying a key. Revoke access anytime in Studio OS → **Settings → Agent connections**.

## Included skills

- `/studio-canvas` — full canvas co-design workflow (brief, selection, authoring, visual checks, code handoff).
- `/pull-canvas-changes` — apply the designer's latest canvas edits to your repo code.
- `/check-taste` — audit a page, component, or artboard against your project's taste profile.

## Uninstall

```bash
agy plugin uninstall studio-os
```
