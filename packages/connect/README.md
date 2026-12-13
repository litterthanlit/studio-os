# Studio OS Connect CLI

One command connects **Gemini CLI**, **Antigravity**, **Cursor**, **Claude Code**, and **OpenAI Codex** to the live Studio OS MCP server, verifies the connection, and uninstalls cleanly without touching unrelated servers.

## Commands

```bash
# Connect Antigravity / Claude Code with browser OAuth (no token required)
npx tsx packages/connect/src/cli.ts connect --client antigravity --oauth

# Connect detected tools with a personal access token (or pass --client gemini,antigravity,cursor,claude,codex,all)
npx tsx packages/connect/src/cli.ts connect --token "$STUDIO_OS_API_TOKEN"

# Also write a project-scoped .mcp.json (never writes a plaintext token)
npx tsx packages/connect/src/cli.ts connect --token "$STUDIO_OS_API_TOKEN" --project .

# Check configured tools, OAuth/token validity, and live MCP tool discovery
npx tsx packages/connect/src/cli.ts doctor

# Remove only Studio OS entries added by connect
npx tsx packages/connect/src/cli.ts uninstall
```

## Capture a running app

For a localhost or signed-in screen, use Node 20+ and a desktop terminal. The capture command uses optional Playwright and requires its local Chromium browser. From a Studio OS checkout with dependencies installed, run the following.

```bash
npx playwright install chromium
npx tsx packages/connect/src/cli.ts capture --viewport 1440x900
```

1. Navigate in the original browser tab, sign in, and stage your screen. Type `preview` in the terminal.
2. Check the offline preview for private data. Press Enter to discard it or type `export` to save `screen.png` and `screen.json` in a new private folder under `~/.studio-os/captures/`. Import the pair into your chosen project when ready.
3. Keep the terminal open. After implementing a change, type `reload`, restore the account, filters, data and modal, then type `preview`. Studio checks the URL locally and restores viewport and scroll. Type `same` only if you recognize the intended state. Confirm each export separately.
4. Press Enter at the main prompt to close the temporary browser. Delete local exports when you no longer need them.

To continue later, run `studio-os capture --resume /path/to/screen.json` with the installed CLI. For a rendered design, run `studio-os capture --state-key <UUID> --viewport 1440x900` with the approved key and dimensions. In either case you must manually recreate the original route and confirm the state. The manifest contains no URL or credentials. Visible screen content remains in the PNG. The CLI makes no upload.

Supported viewports are 320–2560 CSS pixels wide and 240–2000 high at DPR 1. PNGs are limited to 8 MiB.

## Configuration files managed

| Client | File |
| --- | --- |
| Gemini CLI (`gemini`) | `~/.gemini/settings.json` (`mcpServers["studio-os"].httpUrl`) |
| Antigravity (`antigravity`) | `~/.gemini/config/mcp_config.json` (`mcpServers["studio-os"].serverUrl`) |
| Cursor (`cursor`) | `~/.cursor/mcp.json` (`mcpServers["studio-os"].url`) |
| Claude Code (`claude`) | `~/.claude.json` (and `<project>/.mcp.json` with `--project`) |
| OpenAI Codex (`codex`) | `~/.codex/config.toml` (managed `[mcp_servers.studio-os]` block) |

State (never the plaintext token) is tracked in `~/.studio-os/connect-state.json`.

## Token modes and git safety

- **Browser OAuth (`--oauth`):** writes token-free server entries for Antigravity and Claude Code so the client signs in through the browser (CIMD/DCR) with auto-refreshing tokens.
- **Default (`file` mode):** writes the token into each tool's config file (`0600` if newly created) so tools work immediately after restart.
- **`--token-in-env` (`env` mode):** writes an environment variable reference (`${STUDIO_OS_API_TOKEN}`, `${env:STUDIO_OS_API_TOKEN}`, or `bearer_token_env_var = "STUDIO_OS_API_TOKEN"`). Use this when your dotfiles live in a git repository.
- **Git guard:** in `file` mode, `connect` refuses to write a token into any file located inside a directory tree containing `.git`. A home folder tracked by an external bare repository is not detected; pass `--token-in-env` in that setup.

## What `uninstall` leaves behind

`uninstall` removes only matching `studio-os` server entries and deletes `~/.studio-os/connect-state.json` when no managed entries remain. It preserves all unrelated MCP servers, settings, TOML sections, one-time `.studio-os-backup` files, emptied JSON shells (`{ "mcpServers": {} }`), and directories created during install. Revoke the token itself in Studio OS → Settings → Agent connections.
