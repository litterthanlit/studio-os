# studio-os

Connect Claude Code, Codex and Cursor to Studio OS in one command. It checks your token against Studio OS, writes the MCP configuration for each tool it finds, and verifies or removes the setup cleanly.

## Commands

- `studio-os connect` — validate your token and write the Studio OS MCP server configuration for detected tools (`--url`, `--token`, `--client`, `--repo`, `--token-in-env`).
- `studio-os doctor` — verify each tool's configuration file, check token validity, and confirm the MCP endpoint returns tools.
- `studio-os uninstall` — remove only the Studio OS entries written by `connect`.

## Configuration files

- **Claude Code**: `~/.claude.json` (`mcpServers["studio-os"]`)
- **Codex**: `~/.codex/config.toml` (managed `# >>> studio-os connect` block)
- **Cursor**: `~/.cursor/mcp.json` (`mcpServers["studio-os"]`)
- **Project file (`--repo`)**: `.mcp.json` in the current working directory (always references `STUDIO_OS_API_TOKEN`, never writes the token)
- **Connection state**: `~/.studio-os/connect.json` (records paths, addresses, and a 16-character token prefix — never the full token)

## Token storage modes

- **File mode (default)**: writes the token into each detected tool's configuration file in your home directory (newly created files get mode `0600`). Restart your tools and everything works with no extra environment setup.
- **Environment mode (`--token-in-env`)**: writes a reference to `STUDIO_OS_API_TOKEN` instead of the token itself (`${STUDIO_OS_API_TOKEN}` for Claude Code, `${env:STUDIO_OS_API_TOKEN}` for Cursor, `bearer_token_env_var = "STUDIO_OS_API_TOKEN"` for Codex). Use this if you keep your dotfiles in a git repository or prefer managing secrets in your shell environment.

## Git safety

In file mode, `studio-os connect` refuses to write a token into any file that sits inside a git repository (any ancestor directory containing a `.git` entry) and prompts you to use `--token-in-env` instead. Note that a home directory tracked by a bare git repository kept elsewhere (with no `.git` entry in the directory tree) is not detected automatically; use `--token-in-env` in that setup.

## What `uninstall` leaves behind

`studio-os uninstall` removes only the matching `studio-os` entries it added and deletes `~/.studio-os/connect.json` once all tracked clients are cleaned up. It intentionally leaves:

- any `.studio-os-backup` files created before the first edit,
- any configuration file that becomes empty after removing `studio-os` (for example `{ "mcpServers": {} }`),
- any directory that `connect` created, and
- the API token itself, which stays active until you revoke it in Studio OS → Settings → Agent connections.
