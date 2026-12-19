# Studio OS Connect CLI

One command connects **Gemini CLI**, **Antigravity**, **Cursor**, **Claude Code**, and **OpenAI Codex** to the live Studio OS MCP server, verifies the connection, and uninstalls cleanly without touching unrelated servers.

## Commands

```bash
# Connect Antigravity / Claude Code with browser OAuth (no token required)
npx tsx packages/connect/src/cli.ts connect --client antigravity,claude --oauth

# Connect detected tools with a personal access token (or pass --client gemini,antigravity,cursor,claude,codex,all)
npx tsx packages/connect/src/cli.ts connect --token "$STUDIO_OS_API_TOKEN"

# Also write a project-scoped .mcp.json (never writes a plaintext token)
npx tsx packages/connect/src/cli.ts connect --token "$STUDIO_OS_API_TOKEN" --project .

# Check saved configs, OAuth metadata or token access, and available tools for a token
npx tsx packages/connect/src/cli.ts doctor

# Remove only Studio OS entries added by connect
npx tsx packages/connect/src/cli.ts uninstall
```

## Continue a component experiment in another app

Use `--url https://your-studio-host.example` with `connect` for a deployment other than Studio OS. Close Claude Code before changing its configuration. Authenticate each host with the same Studio account and project. The CLI checks OAuth discovery and leaves the sign-in and authenticated tool list to each host.

For ChatGPT or Claude on the web, add the hosted MCP endpoint `https://studio-os.io/api/mcp` as an OAuth app or custom connector where your workspace supports it. Local CLI settings only affect the local tools above.

Ask Studio OS to list your recent component decisions in each host. An empty list is valid for a new project. To open a saved experiment, ask the agent to resume it by path and export. Use the returned `resumeUrl` for browser interaction when the host only shows text. Opening an uncached component can use metered sandbox time. Tool discovery and listing decisions do not start a build.

## Capture a running app

For a localhost or signed-in screen, use Node 20+ and a desktop terminal. The capture command uses optional Playwright and requires its local Chromium browser. From a Studio OS checkout with dependencies installed, run the following.

```bash
npx playwright install chromium
npx tsx packages/connect/src/cli.ts capture --viewport 1440x900
```

1. Navigate in the original browser tab, sign in, and stage your screen. Type `preview` in the terminal.
2. Check the offline preview for private data. Press Enter to discard it or type `export` to save `screen.png` and `screen.json` in a new private folder under `~/.studio-os/captures/`. Keep the terminal open.
3. In Studio, open the intended project. On supported browsers, click **Choose ~/.studio-os/captures**, select that folder and use **Preview latest** for the relevant screen. The latest export can come from any project. Check the image before sharing. You can also select both files from one export manually. Use **Forget folder** to clear the folder selection.
4. After the code changes, type `recapture` at the main prompt. The CLI checks the original tab’s URL locally, restores the viewport and reloads. Restore the same account, data, filters and modal, then type `ready`. The CLI restores the scroll position and opens a new offline preview.
5. Type `same` only if the intended state matches, then `export` to save the new pair. Press Enter at either prompt to discard. In Studio, preview the new export for the implementation and confirm the approval it belongs to.
6. Press Enter at the main prompt to close the temporary browser. Delete local exports when you no longer need them.

To continue later, run `studio-os capture --resume /path/to/screen.json` with the installed CLI. For a rendered design, run `studio-os capture --state-key <UUID> --viewport 1440x900` with the approved key and dimensions. In either case you must manually recreate the original route and confirm the state. The manifest contains no URL or credentials. Visible screen content remains in the PNG. The CLI makes no upload.

Supported viewports are 320–2560 CSS pixels wide and 240–2000 high at DPR 1. PNGs are limited to 8 MiB.

### Working with a coding agent

Open **View approval** to share only the approved target with a selected connection. Use a dedicated token if you want to limit access to one tool. Every tool using that credential can read the image. Revoking access blocks new reads and leaves existing copies with the recipient.

Ask the agent to read the approval via `get_directions`, fetch its exact target with `get_screen_design` and acknowledge it. After you upload the running result, the agent can refresh `get_directions` and link the pending capture to the code revision without asking you to paste an ID. Unlinked uploads expire after 24 hours. Use **Show pixel differences** to inspect the two images locally.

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
