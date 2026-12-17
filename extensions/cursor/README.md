# Studio OS Cursor plugin

Thin Agent / Cursor plugin that wraps the **live** Studio OS MCP. It does not host tools, mint tokens, or talk to a local stdio server.

**Coding this repository?** Start at [`AGENTS.md`](../../AGENTS.md) (repo root). This folder is not the architecture guide and not session memory.

- MCP: `https://studio-os.io/api/mcp`
- Auth: `Authorization: Bearer ${STUDIO_OS_API_TOKEN}`
- Token variable: `STUDIO_OS_API_TOKEN` (`sos_live_…` from canvas **Agent → Connect Cursor**, or Settings → Agent connections)

**Not submitted to the Cursor Marketplace.** Local symlink only.

Connect Cursor UI authors: this folder is the plugin path (`extensions/cursor` in [litterthanlit/studio-os](https://github.com/litterthanlit/studio-os)). Point install copy and “Add to Cursor” docs here — not a marketplace listing.

## Zero-checkout setup (`~/.cursor/mcp.json`, recommended for any repo)

Cursor connects directly to `https://studio-os.io/api/mcp` via `~/.cursor/mcp.json` without cloning `studio-os` (supports browser OAuth via DCR, or a `Bearer` header from **Agent → Connect Cursor**):

```json
{
  "mcpServers": {
    "studio-os": {
      "url": "https://studio-os.io/api/mcp"
    }
  }
}
```

## Plugin install (local contributor checkout)

From a **studio-os repo root**:

```bash
mkdir -p ~/.cursor/plugins/local
ln -sfn "$(pwd)/extensions/cursor" ~/.cursor/plugins/local/studio-os
```

Or from this directory (`extensions/cursor`):

```bash
mkdir -p ~/.cursor/plugins/local
ln -sfn "$PWD" ~/.cursor/plugins/local/studio-os
```

Copy instead of symlink:

```bash
mkdir -p ~/.cursor/plugins/local
rm -rf ~/.cursor/plugins/local/studio-os
cp -R extensions/cursor ~/.cursor/plugins/local/studio-os
```

Reload Cursor (Developer: Reload Window). Confirm **Studio OS** under Customize → Plugins. Set `STUDIO_OS_API_TOKEN` in the environment, or paste it under Plugins → Configure.

Until a marketplace listing exists (none planned), `~/.cursor/mcp.json` (any repo) or this symlink/copy (repo contributors) are the supported paths.

## Token

1. Sign in at [studio-os.io](https://studio-os.io).
2. On the canvas, open the **Agent** inspector tab and click **Cursor** (browser OAuth or **Use a token instead** → **Connect Cursor** to mint a **project-bound** `sos_live_…` token).
3. Or use **Settings → Agent connections** to list/revoke tokens and OAuth grants.
4. Export `STUDIO_OS_API_TOKEN` with the token value, or paste it into `~/.cursor/mcp.json` / Plugins → Configure. The plugin repo never contains a real token.

## Opening projects

To create or switch projects, choose **All my projects** during OAuth sign-in. Ask the agent to show the project gallery (`open_canvas` with `mode: "gallery"`) or create a named project (`create_project`). If the host cannot display Studio OS inline, open the returned browser link.

## Core loop

```
list_projects (unbound) or create_project (explicit new project request)
  → get_workspace_context + get_references   # taste rules, tokens, reference images & roles
  → open_canvas / get_canvas / get_selection # interactive MCP App or compact summary
  → present_visual_options              # brainstorm 2-4 visual options side-by-side + &direction= link
  → submit_design / patch_node / insert_node / delete_node / move_node
  → critique_design / check_taste / get_render
  → get_canvas_changes / get_screen_design
```

Bound token or project-scoped OAuth grant: skip `projectId` on every tool. Unbound: pass `Project.id` from `list_projects`. Never invent canvas data.

Data shape:

| Record | Fields | Tool |
| --- | --- | --- |
| Project | `{ id, name, … }` | `list_projects` |
| Canvas | `{ projectId, revision?, summary \| canvasState }` | `get_canvas` |
| DesignNode | `{ id, style?, content?, name? }` | `get_node`, `patch_node`, `insert_node`, `delete_node`, `move_node` |

`get_canvas` omits `canvasState` unless `includeState: true`. Use `write_canvas` when you need batched ops (`patch_node`, `insert_node`, `delete_node`, `move_node`, `move_item`, `delete_item`, `set_selection`, …).

Skill: `skills/studio-canvas/SKILL.md` (invoke when connecting or editing the canvas).

## Format

Agent Plugins 1.0.0 supports remote `url` + `headers` (`plugin.json` + `mcp.json`) but **does not expand secrets** in those headers and has no `variables` field.

This package therefore also ships a Cursor Plugin manifest at `.cursor-plugin/plugin.json` that declares `STUDIO_OS_API_TOKEN`. Cursor substitutes `${STUDIO_OS_API_TOKEN}` in `mcp.json`. Layout matches Hypher’s `extensions/cursor/` (plugin at this folder, symlink into `~/.cursor/plugins/local`).

## Marketplace

Do **not** submit this plugin at cursor.com/marketplace/publish. Dogfood via the symlink above.

Run `npm run proof:repo-invariants` and `npm run proof:mcp-surgical-connect` from the repo root to verify the Cursor manifests, endpoint URL, and absence of committed secrets (see [`scripts/repo-invariants-proof.ts`](../../scripts/repo-invariants-proof.ts)). This environment may not run the Cursor IDE.
