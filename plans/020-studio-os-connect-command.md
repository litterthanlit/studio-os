# Plan 020 (M2A task A.6, part 2): One command connects Claude Code, Codex and Cursor to Studio OS, checks the connection, and removes it cleanly

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Safety rule for this plan.** The command you are building writes into
> files in a user's home directory. While building and testing it, never run
> it against your real home directory. Every test uses a temporary directory
> passed in as `home`. Do not run `npm publish`.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- lib/agent/mcp-config-snippets.ts lib/agent/mcp-http-server.ts mcp-server/index.ts tsconfig.json eslint.config.mjs extensions/cursor/skills/studio-canvas/SKILL.md app/api/agent/projects/route.ts package.json`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. On a mismatch in an excerpt quoted below,
> treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (writes to configuration files owned by other tools)
- **Depends on**: plans/019-agent-tokens-expire.md is recommended first, so the tokens this command writes expire. No code dependency.
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

Connecting a coding agent to Studio OS today takes a different set of manual
steps for each tool. For Cursor, the designer symlinks a plugin folder and
sets an environment variable. For Claude Code and Codex, they copy a snippet
from the Settings page into the right configuration file by hand. Nothing
tells them afterwards whether it worked, and nothing removes it.

After this plan there is one command. `studio-os connect` takes a token,
checks it against the server, and writes the right configuration for every
agent tool it finds on the machine. `studio-os doctor` says what is
connected and what is wrong. `studio-os uninstall` removes exactly what
`connect` added. The MCP server also starts telling every client how to
work with Studio OS, so the agent knows the loop without a tool-specific
plugin.

This is task A.6 of milestone M2A in the master plan and section 7 of the
design-files spec. The spec describes a browser sign-in in place of a pasted
token. That needs a consent page and new server endpoints and is left as
the follow-up described under Maintenance notes.

## Current state

Line numbers are for commit `25127c3`.

- **The configuration each client needs** is already written down in
  `lib/agent/mcp-config-snippets.ts`:

  ```ts
  // :3
  export const STUDIO_OS_API_TOKEN_ENV = "STUDIO_OS_API_TOKEN";
  ```

  ```ts
  // :43-75
  export function buildCursorMcpConfig(mcpUrl: string, token: string) {
    return {
      mcpServers: {
        "studio-os": {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    };
  }

  export function buildClaudeCodeMcpConfig(mcpUrl: string, token: string) {
    return {
      mcpServers: {
        "studio-os": {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    };
  }

  export function buildCodexMcpConfig(mcpUrl: string) {
    return `[mcp_servers.studio-os]
  url = "${mcpUrl}"
  bearer_token_env_var = "${STUDIO_OS_API_TOKEN_ENV}"
  `;
  }
  ```

  The Settings page shows these as snippets to copy
  (`app/(dashboard)/settings/AgentConnectionsSection.tsx:101-103`). The MCP
  URL is the site origin plus `/api/mcp`.

- **The spec** (`docs/superpowers/specs/2026-11-07-design-files-in-repo.md`,
  section 7) says connect "writes the MCP configuration for every tool it
  finds on the machine (Claude Code `~/.claude`, Codex `~/.codex`, Cursor
  `~/.cursor`, plus the repo's `.mcp.json` when asked). It records the tool
  versions it configured. `studio-os doctor` says what is connected ... and
  what is not reachable. `studio-os uninstall` removes only what connect
  added."

- **Tokens.** A token looks like `sos_live_` followed by 48 hex characters
  (`lib/agent/agent-token.ts:5-9`). The app shows a token's first 16
  characters as its public prefix (`agentTokenDisplayPrefix`, line 17).

- **A route that validates a token.** `POST /api/agent/projects` with an
  empty JSON body and `Authorization: Bearer <token>`
  (`app/api/agent/projects/route.ts:14-56`) returns 200 with
  `{ projects: [{ id, name, slug, brief, updatedAt }] }`, or 401 with
  `{ error }`. After plan 019 an expired token gets 401 with an error that
  starts "Token expired".

- **The MCP endpoint** answers JSON-RPC over HTTP POST at `/api/mcp`.
  `scripts/agent-platform-proof.ts` lines 365-403 show the call sequence: an
  `initialize` request, a `notifications/initialized` notification, then
  `tools/list`, whose result has `tools: [{ name }]`.

- **The MCP server is built in two places**, both without instructions:

  ```ts
  // lib/agent/mcp-http-server.ts:20-24
  export function createStudioOsMcpServer(req: Request): McpServer {
    const server = new McpServer({
      name: "studio-os",
      version: "0.3.0",
    });
  ```

  ```ts
  // mcp-server/index.ts:18-21
  const mcpServer = new McpServer({
    name: "studio-os",
    version: "0.3.0",
  });
  ```

- **Repository layout rules.** The root `package.json` is named `studio-os`,
  is private, and has no `bin`. There is no `packages/` folder. The master
  plan (section 0, rule 6) says: "New top-level folders (`packages/`,
  `examples/`) get their own `package.json` and `tsconfig.json`. Add them to
  the root `tsconfig.json` `exclude` and to the `eslint.config.mjs` ignores
  so the app's `npm run verify` stays scoped".

  ```json
  // tsconfig.json:41-43
  "exclude": [
    "node_modules"
  ]
  ```

  ```js
  // eslint.config.mjs:9-17
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-app/**",
    ".next-build-verify/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  ```

- **The plugin skill** `extensions/cursor/skills/studio-canvas/SKILL.md`
  lists rules and tool names for Cursor. Claude Code and Codex users do not
  get it.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered in `package.json` as `proof:<name>` with
  `npx tsx scripts/<name>-proof.ts`.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck (app) | `npm run typecheck` | exit 0 |
| Typecheck (CLI) | `npm run typecheck:connect` | exit 0 |
| Build (CLI) | `npm run build:connect` | exit 0, `packages/connect/dist/cli.js` exists |
| Lint | `npm run lint` | exit 0 |
| New proof | `npm run proof:connect` | exit 0 |
| Agent proofs | `npm run proof:agent-platform`, `npm run proof:session-continuity` | both pass |
| All proofs | `npm run proof:all` | `N/N passed` |

## Scope

**In scope** (the only files you should modify):
- `packages/connect/package.json`, `packages/connect/tsconfig.json`, `packages/connect/README.md` (create)
- `packages/connect/src/cli.ts`, `args.ts`, `clients.ts`, `files.ts`, `api.ts`, `state.ts`, `commands.ts` (create)
- `tsconfig.json` (one entry in `exclude`)
- `eslint.config.mjs` (one ignore entry)
- `.gitignore` (one line: `packages/connect/dist/`)
- `lib/agent/mcp-instructions.ts` (create)
- `lib/agent/mcp-http-server.ts`, `mcp-server/index.ts` (pass the instructions)
- `extensions/cursor/skills/studio-canvas/SKILL.md` (the working loop)
- `scripts/connect-proof.ts` (create)
- `package.json` (three script lines)

**Out of scope** (do NOT touch, even though they look related):
- Publishing the package to npm. The owner does that.
- `app/canvas-v1/components/AgentConnectPanel.tsx` and the Settings page.
  They should show the command only after the package is published.
- A browser sign-in or device grant. See Maintenance notes.
- `extensions/cursor/mcp.json` and the Cursor plugin install flow. They stay
  as the manual fallback.
- Shell profile files (`.zshrc`, `.bashrc`). The command never edits them.
- `lib/agent/mcp-tool-registry.ts`.

## Git workflow

- Branch: `advisor/020-studio-os-connect-command`, from `main`.
- Commits: `feat(connect): studio-os connect, doctor and uninstall`,
  `feat(mcp): the server tells every client how to work with Studio OS`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: The package skeleton

Create `packages/connect/package.json`:

```json
{
  "name": "studio-os",
  "version": "0.1.0",
  "description": "Connect Claude Code, Codex and Cursor to Studio OS.",
  "license": "UNLICENSED",
  "bin": { "studio-os": "dist/cli.js" },
  "files": ["dist", "README.md"],
  "engines": { "node": ">=18.17" },
  "scripts": { "build": "tsc -p tsconfig.json" }
}
```

It has no `dependencies`. The command uses only Node built-ins.

Create `packages/connect/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "moduleResolution": "Node",
    "lib": ["ES2022", "DOM"],
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src/**/*.ts"]
}
```

In the root `tsconfig.json`, add `"packages"` to `exclude`. In
`eslint.config.mjs`, add `"packages/**",` to `globalIgnores`. Add
`packages/connect/dist/` to `.gitignore`.

In the root `package.json` scripts, add:

```
"typecheck:connect": "tsc -p packages/connect/tsconfig.json --noEmit",
"build:connect": "tsc -p packages/connect/tsconfig.json",
"proof:connect": "npx tsx scripts/connect-proof.ts",
```

**Verify**: `npm run typecheck` and `npm run lint` exit 0 (the folder has no
source yet).

### Step 2: The environment the command runs in

Every function takes an explicit environment, so tests can point it at a
temporary directory and a fake server. Create `packages/connect/src/files.ts`
with the type and the file helpers:

```ts
import { promises as fs } from "node:fs";
import path from "node:path";

export type ConnectEnv = {
  /** The user's home directory. Tests pass a temporary directory. */
  home: string;
  /** The directory the command was run in. */
  cwd: string;
  fetch: typeof fetch;
  /** Run a program and capture its output. Used only to read a tool's version. */
  run: (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  now: () => number;
  log: (line: string) => void;
  platform: NodeJS.Platform;
};

export type WriteOutcome = "created" | "updated" | "unchanged";
```

Helpers, all exported:

- `readTextIfExists(file): Promise<string | null>`.
- `writeFileAtomic(file, contents, options: { privateIfNew: boolean }): Promise<WriteOutcome>`
  - Returns `"unchanged"` without writing when the file already has exactly
    `contents`.
  - Creates the parent directory if needed.
  - When the file exists and no backup exists yet, copies it to
    `<file>.studio-os-backup` first.
  - Writes to `<file>.tmp-<process.pid>` and renames it over `<file>`.
  - A new file is created with mode `0o600` when `privateIfNew` is true. An
    existing file keeps its mode.
- `mergeJsonServer(file, serverName, server, options): Promise<WriteOutcome | "invalid-json">`
  - Reads the file. A missing file is treated as `{}`.
  - If the file exists and is not a JSON object, returns `"invalid-json"`
    and writes nothing.
  - Sets `root.mcpServers[serverName] = server`, keeping every other key at
    every level, and writes with two-space indentation and a trailing
    newline.
- `removeJsonServer(file, serverName, matches: (server: unknown) => boolean): Promise<"removed" | "absent" | "kept" | "invalid-json">`
  - Removes `root.mcpServers[serverName]` only when `matches` returns true
    for it. Returns `"kept"` when the entry exists and does not match.
  - Leaves an empty `mcpServers` object in place.
- `isInside(parent, child): boolean`, using `path.resolve` and
  `path.relative`.

Create `packages/connect/src/state.ts`:

```ts
export type ConnectState = {
  version: 1;
  apiUrl: string;
  mcpUrl: string;
  /** The token's first 16 characters. Never the whole token. */
  tokenPrefix: string;
  connectedAt: number;
  clients: Array<{ id: ClientId; path: string; outcome: WriteOutcome; clientVersion: string | null }>;
  /** Set when `--repo` wrote a project file. */
  repoFile: string | null;
};
```

with `statePath(env)` returning `<home>/.studio-os/connect.json`,
`readState(env)` and `writeState(env, state)` (written with
`privateIfNew: true`), and `deleteState(env)`.

**Verify**: `npm run typecheck:connect` exits 0.

### Step 3: The clients

Create `packages/connect/src/clients.ts`:

```ts
export type ClientId = "claude" | "codex" | "cursor";
export const SERVER_NAME = "studio-os";
export const TOKEN_ENV = "STUDIO_OS_API_TOKEN";

export const CODEX_BLOCK_START = "# >>> studio-os connect (managed: change it with `studio-os connect` or `studio-os uninstall`)";
export const CODEX_BLOCK_END = "# <<< studio-os connect";
```

- `clientPaths(env)` returns:
  - `claude`: `<home>/.claude.json`
  - `codex`: `<home>/.codex/config.toml`
  - `cursor`: `<home>/.cursor/mcp.json`
- `detectClients(env): Promise<ClientId[]>`:
  - `claude` when `<home>/.claude` or `<home>/.claude.json` exists
  - `codex` when `<home>/.codex` exists
  - `cursor` when `<home>/.cursor` exists
- `clientVersion(env, id): Promise<string | null>`: runs `claude --version`,
  `codex --version` or `cursor --version` through `env.run`. Returns the
  first line of the output when the exit code is 0, trimmed and cut to 60
  characters. Returns `null` on any failure. It must never throw.
- `serverEntry(id, mcpUrl, token)`:
  - `cursor`: `{ url: mcpUrl, headers: { Authorization: \`Bearer ${token}\` } }`
  - `claude`: `{ type: "http", url: mcpUrl, headers: { Authorization: \`Bearer ${token}\` } }`
  These match `buildCursorMcpConfig` and `buildClaudeCodeMcpConfig` in
  `lib/agent/mcp-config-snippets.ts`.
- `codexBlock(mcpUrl)` returns

  ```
  # >>> studio-os connect (managed: ...)
  [mcp_servers.studio-os]
  url = "<mcpUrl>"
  bearer_token_env_var = "STUDIO_OS_API_TOKEN"
  # <<< studio-os connect
  ```

- `writeCodexBlock(file, mcpUrl): Promise<WriteOutcome | "hand-written">`:
  - If the file has a line matching `/^\[mcp_servers\.studio-os\]\s*$/m`
    outside the managed block, return `"hand-written"` and write nothing. A
    duplicate table would break the file.
  - If the managed block exists, replace it. Otherwise append it, with one
    blank line before it when the file is not empty.
- `removeCodexBlock(file): Promise<"removed" | "absent">` removes the block
  and the blank line before it.
- `repoEntry(mcpUrl)` for `--repo`:
  `{ type: "http", url: mcpUrl, headers: { Authorization: "Bearer ${STUDIO_OS_API_TOKEN}" } }`.
  The text `${STUDIO_OS_API_TOKEN}` is written literally. The project file
  never holds a token.

**Verify**: `npm run typecheck:connect` exits 0.

### Step 4: Talking to the server

Create `packages/connect/src/api.ts`:

- `normalizeApiUrl(value: string | undefined): string`: default
  `https://studio-os.io`. Removes a trailing slash. Requires `https:`,
  except that `http:` is allowed for `localhost` and `127.0.0.1`. Throws
  `new Error("The Studio OS address must be https")` otherwise.
- `mcpUrlFor(apiUrl)`: `${apiUrl}/api/mcp`.
- `looksLikeToken(value)`: starts with `sos_live_` and is at least 25
  characters long.
- `checkToken(env, apiUrl, token): Promise<{ ok: true; projects: Array<{ name: string; slug: string }> } | { ok: false; reason: "rejected" | "expired" | "unreachable"; detail: string }>`
  - `POST ${apiUrl}/api/agent/projects` with body `{}`,
    `Content-Type: application/json` and the bearer token.
  - 200: `ok: true` with the projects.
  - 401: `reason: "expired"` when the response's `error` starts with
    "Token expired", otherwise `"rejected"`.
  - Any other status, or a thrown fetch: `"unreachable"`, with the status or
    the error message as `detail`.
- `listTools(env, mcpUrl, token): Promise<string[] | null>`: sends
  `initialize`, then `notifications/initialized`, then `tools/list`, as
  `scripts/agent-platform-proof.ts` lines 365-403 do, with the headers
  `Content-Type: application/json`,
  `Accept: application/json, text/event-stream` and the bearer token. Passes
  on an `mcp-session-id` response header when there is one. Returns the tool
  names, or `null` on any failure. It must never throw.

No function in this file logs the token or includes it in an error message.

**Verify**: `npm run typecheck:connect` exits 0.

### Step 5: The three commands

Create `packages/connect/src/commands.ts` exporting `connect`, `doctor` and
`uninstall`. Each returns a result object and reports progress through
`env.log`. None calls `process.exit`.

`connect(env, options: { apiUrl?: string; token: string; clients?: ClientId[]; repo?: boolean })`
returns
`{ ok: boolean; written: ConnectState["clients"]; failed: Array<{ id: ClientId | "repo"; reason: string }>; projects: number }`:

1. Normalize the address. Reject a token that fails `looksLikeToken`.
2. `checkToken`. When it is not ok, write nothing and return `ok: false`
   with a reason the designer can act on:
   - rejected: "Studio OS did not accept this token."
   - expired: "This token has expired. Create a new one in Studio OS, Settings, Agent connections."
   - unreachable: "Could not reach Studio OS at <address>."
3. Choose the clients: `options.clients` when given, otherwise
   `detectClients(env)`. With none, return `ok: false` with
   "No supported agent tool was found. Looked for Claude Code, Codex and Cursor."
4. For each client, in the order `claude`, `codex`, `cursor`:
   - **Refuse to put a token inside the current project.** If the client's
     path is inside `env.cwd` (`isInside`), record a failure
     "Refusing to write a token inside the current folder" and continue.
   - `claude` and `cursor`: `mergeJsonServer(path, SERVER_NAME, serverEntry(...), { privateIfNew: true })`.
     On `"invalid-json"`, record a failure
     "<path> is not valid JSON. Left untouched." and continue.
   - `codex`: `writeCodexBlock`. On `"hand-written"`, record a failure
     "<path> already has a studio-os server written by hand. Left untouched."
     and continue.
   - On success, record `{ id, path, outcome, clientVersion }`.
5. With `options.repo`: `mergeJsonServer(<cwd>/.mcp.json, SERVER_NAME, repoEntry(mcpUrl), { privateIfNew: false })`.
6. Write the state file when at least one client was written. Store
   `tokenPrefix: token.slice(0, 16)`.
7. Log one line per client, then:
   - when Codex was configured: "Codex reads the token from the environment
     variable STUDIO_OS_API_TOKEN. Set it in the shell you start Codex from."
   - when `--repo` was used: "The project file refers to the environment
     variable STUDIO_OS_API_TOKEN and holds no token."
   - "Restart the tools you connected. Then run `studio-os doctor`."
8. `ok` is true when there were no failures.

`doctor(env)` returns `{ ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }`:

1. No state file: one failed check, "Not connected. Run `studio-os connect`."
2. For each client in the state:
   - `claude` and `cursor`: the file parses, has
     `mcpServers["studio-os"]`, and its `url` equals the state's `mcpUrl`.
   - `codex`: the managed block is present with the same URL.
3. Find a token to test with: the `Authorization` header of the Claude Code
   or Cursor entry (strip `Bearer `), else `process.env.STUDIO_OS_API_TOKEN`.
   With none, add a failed check "No token available to test".
4. `checkToken`: one check named "Token", with the detail from Step 5 item 2
   of `connect` on failure and "<n> project(s) reachable" on success.
5. `listTools`: one check named "Tools". Passes when the list is non-empty,
   with the detail "<n> tools". Fails with "The MCP endpoint did not answer"
   on `null`.
6. For Codex, one check named "Codex token": passes when
   `process.env.STUDIO_OS_API_TOKEN` is set in the current shell.
7. Log each check as `ok    <name>: <detail>` or `FAIL  <name>: <detail>`.

`uninstall(env)` returns `{ ok: boolean; removed: string[]; kept: string[] }`:

1. No state file: log "Nothing to remove." and return `ok: true`.
2. `claude` and `cursor`: `removeJsonServer` with a `matches` function that
   is true only when the entry's `url` equals the state's `mcpUrl`. An entry
   that points somewhere else is kept and listed in `kept`.
3. `codex`: `removeCodexBlock`.
4. When the state has a `repoFile`: remove its `studio-os` entry with the
   same URL test.
5. Delete the state file. Leave the `.studio-os-backup` files.
6. Log: "Removed. The token itself is still valid: revoke it in Studio OS,
   Settings, Agent connections."

**Verify**: `npm run typecheck:connect` exits 0.

### Step 6: The entry point

Create `packages/connect/src/args.ts` with
`parseArgs(argv: string[]): { command: "connect" | "doctor" | "uninstall" | "help"; apiUrl?: string; token?: string; clients?: ClientId[]; repo: boolean }`:

- The first non-flag word is the command. No command, `--help` or `-h`
  gives `"help"`.
- `--url <address>`, `--token <token>`, `--client <comma list>`, `--repo`.
- An unknown client name or an unknown flag throws an error naming it.

Create `packages/connect/src/cli.ts`, starting with `#!/usr/bin/env node`:

- Build the real environment: `os.homedir()`, `process.cwd()`,
  `globalThis.fetch`, a `run` built on `child_process.execFile` with a 3
  second timeout, `Date.now`, `console.log`, `process.platform`.
- `connect`: take the token from `--token`, else the environment variable
  `STUDIO_OS_API_TOKEN`, else ask for it. Ask with `node:readline` on
  standard input, with the typed characters hidden, and the prompt
  "Paste your Studio OS token (create one in Studio OS, Settings, Agent connections): ".
  When standard input is not a terminal and no token was given, print how to
  pass one and exit with code 2.
- Exit code 0 when the command's result is `ok`, otherwise 1. Code 2 for a
  usage error.
- `help` prints the three commands and the flags.

Create `packages/connect/README.md` with: what it does in two sentences; the
three commands; which file each client's configuration is written to; that a
token is never written inside the current project; how to remove it.

**Verify**: `npm run typecheck:connect` and `npm run build:connect` exit 0,
and `node packages/connect/dist/cli.js --help` prints the help and exits 0.

### Step 7: The server explains the loop to every client

Create `lib/agent/mcp-instructions.ts`:

```ts
/** Sent to every MCP client when it connects. Names only tools every version of the server has, or says "when available". */
export const STUDIO_OS_MCP_INSTRUCTIONS = [
  "Studio OS is a design canvas. The designer sees the canvas in a browser while you work.",
  "Start with list_projects (unless your token is bound to one project), then get_canvas for a compact summary. Ask for the full state only when you need it.",
  "When the designer says \\"this\\" or \\"the selected one\\", call get_selection first, when that tool is available.",
  "Change the design with patch_node for small edits and write_canvas for larger ones. Never invent node ids: read them with get_canvas or get_node.",
  "After a write, look at the result with get_render, when that tool is available, and give the designer the canvasUrl.",
  "generate_screen and generate_screen_set run on the server and take minutes. They return a runId: poll get_run, and do not start the same generation twice.",
].join("\n");
```

Pass it as the second constructor argument in both places:

```ts
const server = new McpServer(
  { name: "studio-os", version: "0.3.0" },
  { instructions: STUDIO_OS_MCP_INSTRUCTIONS },
);
```

in `lib/agent/mcp-http-server.ts` (import from `@/lib/agent/mcp-instructions`)
and in `mcp-server/index.ts` (import from `../lib/agent/mcp-instructions`).

In `extensions/cursor/skills/studio-canvas/SKILL.md`, add a short section
titled "The working loop" with the same six points as a list.

**Verify**: `npm run typecheck` exits 0. `npm run proof:agent-platform` and
`npm run proof:session-continuity` exit 0.

### Step 8: Prove it

Create `scripts/connect-proof.ts`. Import the command functions from
`../packages/connect/src/commands` and the helpers they need.

Set-up used by every case:

- A fresh temporary directory per case from `fs.mkdtemp`, with a `home`
  subfolder and a `work` subfolder used as `cwd`.
- A local HTTP server on `127.0.0.1` (`node:http`) that answers:
  - `POST /api/agent/projects`: 200 with two projects when the bearer token
    equals the good test token; 401 `{ error: "Token expired. ..." }` for a
    second token; 401 `{ error: "Invalid auth token" }` otherwise.
  - `POST /api/mcp`: for `initialize` a JSON-RPC result with
    `serverInfo.name: "studio-os"`; for `tools/list` a result with three
    tools; 202 with an empty body for the notification.
- `apiUrl` is `http://127.0.0.1:<port>`.
- The good token is `"sos_live_" + "a".repeat(48)`.
- `env.run` is a fake that returns `{ code: 0, stdout: "1.2.3\n" }`.
- `env.log` collects lines into an array.

Cases:

1. **Writes all three.** With `home/.claude`, `home/.codex` and
   `home/.cursor` created empty, `connect` returns `ok: true`.
   `home/.claude.json` and `home/.cursor/mcp.json` each have
   `mcpServers["studio-os"]` with the right URL and the token in the
   `Authorization` header. `home/.codex/config.toml` has the managed block
   and does not contain the token.
2. **State holds a prefix, not the token.** `home/.studio-os/connect.json`
   has `tokenPrefix` of 16 characters, three clients with
   `clientVersion: "1.2.3"`, and the file's text does not contain the full
   token.
3. **Other content is kept.** Before connecting, write
   `home/.claude.json` with `{ "theme": "dark", "mcpServers": { "other": { "url": "https://x.test" } } }`,
   `home/.cursor/mcp.json` with another server, and
   `home/.codex/config.toml` with `model = "x"` and another
   `[mcp_servers.other]` table. After connecting, all of that is still
   there.
4. **Running twice changes nothing.** A second `connect` leaves the three
   files byte-for-byte identical, reports `"unchanged"` for each, and the
   TOML has exactly one managed block.
5. **Backups.** For a file that existed before, `<file>.studio-os-backup`
   exists and holds the original content. A second `connect` does not
   overwrite the backup.
6. **Invalid JSON is left alone.** With `home/.cursor/mcp.json` containing
   `{ not json`, `connect` returns `ok: false`, lists Cursor under `failed`,
   leaves that file's content unchanged, and still writes Claude Code and
   Codex.
7. **A rejected token writes nothing.** With a wrong token, `ok` is false
   and none of the three files or the state file exists.
8. **An expired token is named as expired.** With the second token, the
   failure reason contains "expired".
9. **A token never lands in the project.** With `cwd` set to `home` itself,
   every client is refused and no file holds the token.
10. **`--repo` holds no token.** `work/.mcp.json` has the `studio-os` entry,
    contains the literal text `${STUDIO_OS_API_TOKEN}`, and does not contain
    the token.
11. **New files are private.** On a platform other than `win32`, a newly
    created `home/.cursor/mcp.json` has mode `0o600`
    (`(await fs.stat(file)).mode & 0o777`). A file that existed with mode
    `0o644` keeps `0o644`.
12. **A hand-written Codex server is left alone.** With
    `[mcp_servers.studio-os]` already in the TOML outside a managed block,
    Codex is listed under `failed` and the file is unchanged.
13. **Detection.** With only `home/.cursor` present, only Cursor is written.
    With `clients: ["codex"]` given and no `home/.codex`, Codex is written
    anyway (the folder is created).
14. **`doctor` passes after `connect`.** Set
    `process.env.STUDIO_OS_API_TOKEN` to the good token for this case and
    restore it afterwards. Every check is ok, and the "Tools" detail says
    "3 tools".
15. **`doctor` names what is wrong.** After deleting
    `mcpServers["studio-os"]` from `home/.cursor/mcp.json` by hand, the
    Cursor check fails and `ok` is false. With no state file, the single
    check says "Not connected".
16. **`uninstall` removes only its own entries.** After `connect`,
    `uninstall` removes the three entries and the state file, and the other
    content from case 3 is still there. If, before uninstalling, the Cursor
    entry's `url` is changed by hand to another address, that entry is kept
    and listed under `kept`.
17. **Arguments.** `parseArgs(["connect", "--client", "cursor,codex", "--repo"])`
    gives `command: "connect"`, `clients: ["cursor", "codex"]`,
    `repo: true`. `parseArgs([])` gives `"help"`.
    `parseArgs(["connect", "--client", "vim"])` throws.
18. **Addresses.** `normalizeApiUrl(undefined)` is `https://studio-os.io`.
    `http://example.test` throws. `http://localhost:3000/` gives
    `http://localhost:3000`.
19. **No output line contains the token.** Across all cases, no collected
    log line includes the good token.
20. **Server instructions.** `lib/agent/mcp-http-server.ts` and
    `mcp-server/index.ts`, read as text, each contain
    `instructions: STUDIO_OS_MCP_INSTRUCTIONS`, and the constant mentions
    `get_canvas`.
21. **The package has no dependencies.** `packages/connect/package.json` has
    a `bin` entry `studio-os` and no `dependencies` key.

Close the HTTP server and remove the temporary directories at the end. End
with `console.log("[proof:connect] ok");`.

**Verify**: `npm run proof:connect` exits 0.

### Step 9: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run typecheck:connect`,
`npm run build:connect` and `npm run proof:all` exit 0.
`git status --short` shows no `packages/connect/dist` files.

## Test plan

- New `scripts/connect-proof.ts`, twenty-one cases, all against temporary
  directories and a local fake server.
- Regression: `proof:agent-platform`, `proof:session-continuity`.
- Not testable here: the real tools reading what was written. Give the
  operator this check, marked as not run. On a machine with the tools
  installed, after `npm run build:connect`:
  1. `node packages/connect/dist/cli.js connect` and paste a project token.
  2. Restart Claude Code, Codex and Cursor. In each, confirm the `studio-os`
     server is listed and `get_canvas` works. For Claude Code, run
     `claude mcp list` and confirm `studio-os` appears.
  3. `node packages/connect/dist/cli.js doctor`. Every line starts with `ok`.
  4. `node packages/connect/dist/cli.js uninstall`, restart the tools, and
     confirm the server is gone and other servers are intact.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run typecheck:connect`, `npm run build:connect`, `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:connect`
- [ ] `node packages/connect/dist/cli.js --help` exits 0
- [ ] `grep -c '"dependencies"' packages/connect/package.json` prints `0`
- [ ] `grep -rn "process.exit" packages/connect/src/commands.ts` returns no matches
- [ ] `git status --short` lists only the in-scope files, and nothing under `packages/connect/dist`
- [ ] The report includes the live check, marked as not run
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- An excerpt under "Current state" does not match the file.
- The installed MCP SDK's `McpServer` constructor does not accept
  `{ instructions }` as its second argument at typecheck. Report the type.
- Excluding `packages` in the root `tsconfig.json` makes an existing file
  fail to typecheck.
- You find yourself about to run the command against your real home
  directory, or to edit a shell profile.
- A test needs a real `claude`, `codex` or `cursor` binary.

## Maintenance notes

- **Where Claude Code keeps user-level servers is taken on trust.** This
  plan writes `mcpServers` at the top level of `~/.claude.json`, the same
  shape the Settings page already tells designers to paste. The operator's
  live check (`claude mcp list`) is what confirms it. If a Claude Code
  version moves that setting, change `clientPaths` and `serverEntry` in
  `packages/connect/src/clients.ts`; nothing else needs to change.
- **Codex needs an environment variable.** Its configuration names the
  variable and does not hold the token. `doctor` says when it is not set.
  The command never edits a shell profile.
- **Publishing.** `npx studio-os connect` works only after the owner
  publishes `packages/connect` to npm under a name they control. The name
  `studio-os` in `packages/connect/package.json` is a placeholder until
  then. After publishing, add the command to the Agent tab and the Settings
  page (`app/canvas-v1/components/AgentConnectPanel.tsx`,
  `app/(dashboard)/settings/AgentConnectionsSection.tsx`).
- **Follow-up: sign in from the browser in place of pasting a token.** The
  spec asks for it. A design that keeps the token off the server: the
  command creates the token itself and sends only its SHA-256 hash; a
  signed-in consent page approves the request and stores that hash as a
  normal `agentTokens` row; the command polls until approved, then writes
  the files. That needs a new table for pending requests, two routes and a
  consent page, which is a new surface that needs the owner's approval.
- **Renewal.** When a token expires (plan 019), `doctor` says so. The
  designer mints a new one and runs `connect` again, which replaces the
  entries.
- Reviewer: check that no code path writes the token to a file inside
  `cwd`, to the state file, or to a log line, and that `uninstall` cannot
  remove an entry it did not write.
