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
agent tool it finds on the machine. All three tools work as soon as they
restart, with no further step. `studio-os doctor` says what is connected and
what is wrong. `studio-os uninstall` removes what `connect` added. The MCP
server also starts telling every client how to work with Studio OS, so the
agent knows the loop without a tool-specific plugin.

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
  URL is the site origin plus `/api/mcp`. A designer who followed the
  Settings page already has an entry named `studio-os` in one of these
  files. The command must cope with that.

- **What the three tools document** (checked against their documentation on
  2026-11-14; see Maintenance notes for the sources):
  - Claude Code keeps personal MCP servers in `~/.claude.json`, and a
    project's servers in `.mcp.json` at the repository root. A remote
    server is `{ "type": "http", "url": "...", "headers": { ... } }`. Values
    in `url` and `headers` may use `${NAME}` to read an environment
    variable. Claude Code rewrites `~/.claude.json` itself while it runs.
  - Codex reads `~/.codex/config.toml`. A remote server is a
    `[mcp_servers.<name>]` table with `url`, and either
    `bearer_token_env_var = "NAME"` or `http_headers`, a table of fixed
    header values.
  - Cursor reads `~/.cursor/mcp.json`, with `mcpServers.<name>` holding
    `url` and `headers`. Its environment variable syntax is `${env:NAME}`.

- **The spec** (`docs/superpowers/specs/2026-11-07-design-files-in-repo.md`,
  section 7) says connect "writes the MCP configuration for every tool it
  finds on the machine (Claude Code `~/.claude`, Codex `~/.codex`, Cursor
  `~/.cursor`, plus the repo's `.mcp.json` when asked). It records the tool
  versions it configured. `studio-os doctor` says what is connected ... and
  what is not reachable. `studio-os uninstall` removes only what connect
  added."

- **Tokens.** A token is `sos_live_` followed by 48 hex characters
  (`convex/agentTokens.ts:30-35`, `generatePlaintextToken`). The app shows a
  token's first 16 characters as its public prefix
  (`lib/agent/agent-token.ts:17`, `agentTokenDisplayPrefix`).

- **A route that validates a token.** `POST /api/agent/projects` with an
  empty JSON body and `Authorization: Bearer <token>`
  (`app/api/agent/projects/route.ts:14-56`) returns 200 with
  `{ projects: [{ id, name, slug, brief, updatedAt }] }`, or 401 with
  `{ error }`. After plan 019 an expired token gets 401 with an error that
  starts "Token expired".

- **The MCP endpoint** answers JSON-RPC over HTTP POST at `/api/mcp`.
  `scripts/agent-platform-proof.ts` shows how to call it:
  - `mcpRpc` (lines 294-315) sends the headers
    `Content-Type: application/json`,
    `Accept: application/json, text/event-stream` and
    `MCP-Protocol-Version: 2024-11-05`.
  - `parseMcpJson` (lines 317-347) reads the answer. The body is either
    plain JSON or event-stream text, in which case the JSON is on the last
    line that starts with `data:`.
  - `testMcpInitializeAndToolsList` (lines 349-407) sends `initialize`, then
    `notifications/initialized`, then `tools/list`, whose result has
    `tools: [{ name }]`.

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

  `mcp-server/` has no `tsconfig.json` of its own and already imports
  `../lib/agent/mcp-tool-registry`.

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
  get it. Existing proofs only check that it contains certain tool names.

- Proof convention: `scripts/<name>-proof.ts`, `node:assert/strict`, offline,
  registered in `package.json` as `proof:<name>` with
  `npx tsx scripts/<name>-proof.ts`. `scripts/run-all-proofs.ts` picks up
  every `proof:*` script on its own.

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
- `packages/connect/src/types.ts`, `files.ts`, `state.ts`, `clients.ts`, `api.ts`, `commands.ts`, `args.ts`, `cli.ts` (create)
- `tsconfig.json` (one entry in `exclude`)
- `eslint.config.mjs` (one ignore entry)
- `.gitignore` (one line: `packages/connect/dist/`)
- `lib/agent/mcp-instructions.ts` (create)
- `lib/agent/mcp-http-server.ts`, `mcp-server/index.ts` (pass the instructions)
- `extensions/cursor/skills/studio-canvas/SKILL.md` (the working loop)
- `scripts/connect-proof.ts` (create)
- `package.json` (three script lines)
- `plans/README.md` (this plan's status row only)

**Out of scope** (do NOT touch, even though they look related):
- Publishing the package to npm. The owner does that.
- `app/canvas-v1/components/AgentConnectPanel.tsx` and the Settings page.
  They should show the command only after the package is published.
- `lib/agent/mcp-config-snippets.ts`. The snippets the Settings page shows
  stay as they are.
- A browser sign-in or device grant. See Maintenance notes.
- `extensions/cursor/mcp.json` and the Cursor plugin install flow. They stay
  as the manual fallback.
- Shell profile files (`.zshrc`, `.bashrc`). The command never edits them.
- Running the `claude`, `codex` or `cursor` programs to register the
  server. The command edits files. It runs those programs only to read
  their version.
- `lib/agent/mcp-tool-registry.ts`.

## Git workflow

- Branch: `advisor/020-studio-os-connect-command`, from `main`.
- Commits: `feat(connect): studio-os connect, doctor and uninstall`,
  `feat(mcp): the server tells every client how to work with Studio OS`.
- Do NOT push or open a pull request unless the operator instructed it.

## The design in one page

Read this before the steps. The steps implement it.

- **Two ways to hold the token.**
  - Default (`file` mode): the token is written into each tool's own
    configuration file in the home directory. Every tool works after a
    restart with nothing else to do.
  - `--token-in-env` (`env` mode): no file holds the token. Each
    configuration refers to the environment variable `STUDIO_OS_API_TOKEN`,
    and the designer sets that variable themselves. This is for people who
    keep their configuration files in a git repository.
- **A token is never written into a git repository.** In `file` mode, a
  target file that sits inside a git repository is refused, with a message
  that points to `--token-in-env`. "Inside a git repository" means a parent
  folder holds a `.git` entry. A setup that tracks the home folder with a
  bare repository kept elsewhere is not detected; the README says so.
- **Nothing is written until the token has been checked against the
  server.**
- **Other content in the files is kept.** JSON files are merged by key. The
  Codex TOML file gets one marked block.
- **A backup is taken once, and only of a file that held no Studio OS entry
  yet.** That way a backup can never hold a token.
- **File modes are kept.** A new file that holds a token is created private
  to the user (`0600`).
- **The command remembers what it wrote** in `~/.studio-os/connect.json`,
  never the token itself, so `doctor` and `uninstall` know where to look.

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

It has no `dependencies` key. The command uses only Node built-ins.

Create `packages/connect/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "Node16",
    "moduleResolution": "Node16",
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

The package has no `"type"` field, so the output is CommonJS and relative
imports are written without a file extension (`from "./files"`).

In the root `tsconfig.json`, add `"packages"` to `exclude`. In
`eslint.config.mjs`, add `"packages/**",` to `globalIgnores`. Add
`packages/connect/dist/` to `.gitignore`.

In the root `package.json` scripts, add:

```
"typecheck:connect": "tsc -p packages/connect/tsconfig.json --noEmit",
"build:connect": "tsc -p packages/connect/tsconfig.json",
"proof:connect": "npx tsx scripts/connect-proof.ts",
```

**Verify**: `npm run typecheck` and `npm run lint` exit 0.

### Step 2: Shared types and file helpers

Create `packages/connect/src/types.ts`:

```ts
export type ClientId = "claude" | "codex" | "cursor";
export const CLIENT_IDS: ClientId[] = ["claude", "codex", "cursor"];

/** "file": the token is written into the tool's configuration. "env": the configuration refers to an environment variable. */
export type TokenMode = "file" | "env";

export type WriteOutcome = "created" | "updated" | "unchanged";

/** Everything the commands touch, passed in so tests can use a temporary folder and a fake server. */
export type ConnectEnv = {
  /** The user's home directory. Tests pass a temporary directory. */
  home: string;
  /** The directory the command was run in. */
  cwd: string;
  fetch: typeof fetch;
  /** Run a program and capture its output. Used only to read a tool's version. */
  run: (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  /** Read an environment variable. */
  getEnv: (name: string) => string | undefined;
  now: () => number;
  log: (line: string) => void;
  platform: NodeJS.Platform;
};
```

Create `packages/connect/src/files.ts`, importing from `node:fs` (`promises
as fs`), `node:path` and `./types`. Export:

- `readTextIfExists(file): Promise<string | null>`.
- `resolveTarget(file): Promise<string>`: the real location of `file`, with
  symbolic links followed.
  - When the file exists, return `fs.realpath(file)`.
  - When it does not, find the nearest parent directory that exists,
    `fs.realpath` that directory, and join the remaining path segments onto
    it. This matters when a whole folder such as `~/.cursor` is a symbolic
    link into another folder.

  Every write goes to the resolved path, so a symbolic link stays a
  symbolic link, and the git check looks at where the file really is.
- `findGitRoot(file): Promise<string | null>`: starting at the directory
  that holds `file`, walk up parent by parent. Return the first directory
  that contains an entry named `.git` (a folder or a file). Return `null`
  at the filesystem root.
- `writeFileAtomic(file, contents, options: { privateIfNew: boolean; backup: boolean }): Promise<WriteOutcome>`
  0. Start with `file = await resolveTarget(file)`. Every caller gets this,
     including `uninstall`, the state file and the project file.
  1. If the file exists and already has exactly `contents`, return
     `"unchanged"` and write nothing.
  2. Create the parent directory if needed (`recursive: true`).
  3. Work out the mode. For an existing file: its current mode
     (`(await fs.stat(file)).mode & 0o777`). For a new file: `0o600` when
     `privateIfNew` is true, otherwise `0o644`.
  4. When the file exists, `options.backup` is true, and
     `<file>.studio-os-backup` does not exist: copy the file there, then
     `fs.chmod` the backup to the mode from item 3.
  5. Write `contents` to `<file>.tmp-<process.pid>` with that mode, call
     `fs.chmod` on the temporary file with the same mode (the process's
     umask can loosen or tighten the mode given to `writeFile`), then
     `fs.rename` it over `file`. If the write, the chmod or the rename
     throws, remove the temporary file (`fs.rm(tmp, { force: true })`) and
     rethrow, so a failed write never leaves a copy of a token behind.
  6. Return `"created"` for a new file, `"updated"` otherwise.
- `mergeJsonServer(file, serverName, server, options: { privateIfNew: boolean; allowBackup: boolean }): Promise<{ outcome: WriteOutcome; replacedExisting: boolean } | "invalid-json">`
  - Read the file. A missing or empty file is treated as `{}`.
  - Return `"invalid-json"` and write nothing when the text does not parse,
    when the parsed value is not a plain object, or when it has an
    `mcpServers` key whose value is not a plain object.
  - `replacedExisting` is true when `mcpServers[serverName]` already existed
    and `JSON.stringify` of it differs from `JSON.stringify(server)`.
  - Set `root.mcpServers[serverName] = server`, keeping every other key at
    every level. Serialise with two-space indentation and a trailing
    newline.
  - Call `writeFileAtomic` with `backup` set to true only when
    `options.allowBackup` is true, the file existed, and it had no
    `mcpServers[serverName]` entry.
- `removeJsonServer(file, serverName, matches: (server: unknown) => boolean): Promise<"removed" | "absent" | "kept" | "invalid-json">`
  - `"absent"` when the file or the entry does not exist.
  - Removes `root.mcpServers[serverName]` only when `matches` returns true
    for it. Returns `"kept"` when the entry exists and does not match.
  - Leaves an empty `mcpServers` object in place. Writes with
    `{ privateIfNew: false, backup: false }`.

The package's sources are also read by the root TypeScript configuration
(through `scripts/connect-proof.ts`), whose target is ES2017. Keep to
syntax both accept: no regular expression flags `s`, `d` or `v`, no named
capture groups, and no array methods newer than ES2019 (`findLast`,
`toSorted`, `at`).

**Verify**: `npm run typecheck:connect` exits 0.

### Step 3: The state file and the clients

Create `packages/connect/src/state.ts` (imports `./types` and `./files`):

```ts
export type ConnectedClient = {
  id: ClientId;
  /** The file that was written, after symbolic links were resolved. */
  path: string;
  mcpUrl: string;
  tokenMode: TokenMode;
  outcome: WriteOutcome;
  /** True when an entry named studio-os was already there and was replaced. */
  replacedExisting: boolean;
  clientVersion: string | null;
  connectedAt: number;
};

export type ConnectState = {
  version: 1;
  /** The address of the most recent connect. */
  apiUrl: string;
  mcpUrl: string;
  /** The token's first 16 characters, or null in env mode. Never the whole token. */
  tokenPrefix: string | null;
  clients: ConnectedClient[];
  /** Project files written with --repo. */
  repoFiles: string[];
};
```

- `statePath(env)`: `<home>/.studio-os/connect.json`.
- `readState(env): Promise<ConnectState | null>`: `null` when the file is
  missing, does not parse, or has a `version` other than 1.
- `writeState(env, state)`: through `writeFileAtomic` with
  `{ privateIfNew: true, backup: false }`.
- `deleteState(env)`: removes the file if it exists.
- `mergeState(previous: ConnectState | null, next: ConnectState): ConnectState`:
  `next`'s top-level fields win. `clients` is the union by `id`, with
  `next`'s record winning for an id present in both, always in the order
  `claude`, `codex`, `cursor`. `repoFiles` is the union without duplicates.

Create `packages/connect/src/clients.ts`:

```ts
export const SERVER_NAME = "studio-os";
export const TOKEN_ENV = "STUDIO_OS_API_TOKEN";

export const CODEX_BLOCK_START = "# >>> studio-os connect (managed: change it with `studio-os connect` or `studio-os uninstall`)";
export const CODEX_BLOCK_END = "# <<< studio-os connect";

export type TokenSource = { mode: "file"; token: string } | { mode: "env" };
```

- `clientPaths(env)` returns:
  - `claude`: `<home>/.claude.json`
  - `codex`: `<home>/.codex/config.toml`
  - `cursor`: `<home>/.cursor/mcp.json`
- `detectClients(env): Promise<ClientId[]>`, in the order `claude`,
  `codex`, `cursor`:
  - `claude` when `<home>/.claude` or `<home>/.claude.json` exists
  - `codex` when `<home>/.codex` exists
  - `cursor` when `<home>/.cursor` exists
- `clientVersion(env, id): Promise<string | null>`: runs `claude --version`,
  `codex --version` or `cursor --version` through `env.run`. Returns the
  first line of the output when the exit code is 0, trimmed and cut to 60
  characters. Returns `null` on any failure. It must never throw.
- `jsonServerEntry(id: "claude" | "cursor", mcpUrl: string, source: TokenSource)`:

  | Client | `file` mode | `env` mode |
  |---|---|---|
  | `claude` | `{ type: "http", url, headers: { Authorization: "Bearer <token>" } }` | `{ type: "http", url, headers: { Authorization: "Bearer ${STUDIO_OS_API_TOKEN}" } }` |
  | `cursor` | `{ url, headers: { Authorization: "Bearer <token>" } }` | `{ url, headers: { Authorization: "Bearer ${env:STUDIO_OS_API_TOKEN}" } }` |

  In `env` mode the `${...}` text is written literally. Note the two
  different spellings: Claude Code uses `${NAME}`, Cursor uses
  `${env:NAME}`.
- `codexBlock(mcpUrl: string, source: TokenSource): string`. In `file` mode:

  ```
  # >>> studio-os connect (managed: ...)
  [mcp_servers.studio-os]
  url = "<mcpUrl>"
  http_headers = { "Authorization" = "Bearer <token>" }
  # <<< studio-os connect
  ```

  In `env` mode the fourth line is
  `bearer_token_env_var = "STUDIO_OS_API_TOKEN"`.
- `writeCodexBlock(file, block, options: { privateIfNew: boolean; allowBackup: boolean }): Promise<WriteOutcome | "hand-written">`
  - Find the managed block: the text from the first line that equals
    `CODEX_BLOCK_START` to the next line that equals `CODEX_BLOCK_END`.
    Compare each line after `trimEnd()`, so a file with Windows line
    endings still matches. A start marker with no end marker after it is
    not a managed block.
  - Export the pattern
    `export const CODEX_TABLE_PATTERN = /^\s*\[\s*mcp_servers\s*\.\s*"?studio-os"?\s*[\].]/m;`.
    It matches a `studio-os` table header however it is spelled, including
    `[mcp_servers."studio-os"]`, a header followed by a comment, and a
    sub-table such as `[mcp_servers.studio-os.env]`.
  - If the file, with the managed block taken out, matches
    `CODEX_TABLE_PATTERN` or still contains a line equal to
    `CODEX_BLOCK_START`, return `"hand-written"` and write nothing. A
    second table with the same name would make the whole file invalid for
    Codex, and this command does not parse TOML well enough to edit a
    table someone wrote.
  - If the managed block exists, replace it. Otherwise append it: when the
    file is not empty, make sure the existing text ends with a newline,
    then add one blank line, then the block.
  - The result always ends with exactly one newline.
  - Call `writeFileAtomic` with `backup` true only when
    `options.allowBackup` is true, the file existed, and it had no managed
    block.
- `readCodexBlock(file): Promise<{ url: string | null; token: string | null } | null>`:
  `null` when there is no managed block. Otherwise the `url` value, and the
  token from the `http_headers` line when there is one (the text after
  `Bearer ` up to the closing quote).
- `removeCodexBlock(file): Promise<"removed" | "absent" | "kept">`: removes
  the managed block and one blank line before it, and returns `"removed"`.
  When there is no managed block: `"kept"` if the file matches
  `CODEX_TABLE_PATTERN` or contains a line equal to `CODEX_BLOCK_START`
  (something is there that this command cannot safely remove), otherwise
  `"absent"`. Writes with `{ privateIfNew: false, backup: false }`.
- `repoEntry(mcpUrl)`, for `--repo`:
  `{ type: "http", url: mcpUrl, headers: { Authorization: "Bearer ${STUDIO_OS_API_TOKEN}" } }`.
  The project file never holds a token.

**Verify**: `npm run typecheck:connect` exits 0.

### Step 4: Talking to the server

Create `packages/connect/src/api.ts`:

- `normalizeApiUrl(value: string | undefined): string`: default
  `https://studio-os.io`. Parse with `new URL` and return its `origin`, so
  any path, query or trailing slash is dropped. Require `https:`, except
  that `http:` is allowed when the host name is `localhost` or `127.0.0.1`.
  Throw `new Error("The Studio OS address must be an https address")` for
  anything else, including text that does not parse.
- `mcpUrlFor(apiUrl)`: `${apiUrl}/api/mcp`.
- `looksLikeToken(value: string): boolean`:
  `/^sos_live_[A-Za-z0-9_-]{16,}$/.test(value)`. The character set also
  guarantees the token can be placed inside a JSON or TOML string without
  escaping.
- `checkToken(env, apiUrl, token): Promise<{ ok: true; projects: number } | { ok: false; reason: "rejected" | "expired" | "unreachable"; detail: string }>`
  - `POST ${apiUrl}/api/agent/projects` with body `{}`,
    `Content-Type: application/json` and the bearer token.
  - 200: `ok: true`, with the length of the `projects` array.
  - 401: `reason: "expired"` when the response's `error` text starts with
    "Token expired", otherwise `"rejected"`.
  - Any other status, or a thrown fetch: `"unreachable"`, with the status
    code or the error's message as `detail`.
- `listTools(env, mcpUrl, token): Promise<string[] | null>`: sends
  `initialize` (protocol version `2024-11-05`, empty capabilities, client
  name `studio-os-connect`), then the notification
  `notifications/initialized`, then `tools/list`. Use the headers that
  `mcpRpc` in `scripts/agent-platform-proof.ts` uses, plus the bearer
  token, and pass on an `mcp-session-id` response header when the server
  sends one. Read each answer the way `parseMcpJson` does: plain JSON, or
  the last `data:` line of event-stream text. Return the tool names, or
  `null` on any failure. It must never throw.

Every `env.fetch` call in this file passes
`signal: AbortSignal.timeout(15000)`, so an address that does not answer
cannot hang the command.

No function in this file logs the token or puts it in an error message or a
`detail`.

**Verify**: `npm run typecheck:connect` exits 0.

### Step 5: The three commands

Create `packages/connect/src/commands.ts` exporting
`connect(env: ConnectEnv, options: ConnectOptions): Promise<ConnectResult>`,
`doctor(env: ConnectEnv): Promise<DoctorResult>` and
`uninstall(env: ConnectEnv): Promise<UninstallResult>`. Each returns a
result object and reports progress through `env.log`. None calls `process.exit`. None throws for bad input: bad input
comes back as `{ ok: false, error }`.

#### `connect`

```ts
export type ConnectOptions = {
  apiUrl?: string;
  token: string;
  clients?: ClientId[];
  repo?: boolean;
  tokenInEnv?: boolean;
};

export type ConnectResult = {
  ok: boolean;
  /** Set when nothing could be attempted: a bad address, a bad token, no tools found. */
  error?: string;
  written: ConnectedClient[];
  failed: Array<{ id: ClientId | "repo"; reason: string }>;
  projects: number;
};
```

1. Normalize the address inside a `try`. On a throw, return
   `{ ok: false, error: <the message>, written: [], failed: [], projects: 0 }`.
2. If `looksLikeToken(options.token)` is false, return the same shape with
   `error: "That does not look like a Studio OS token. It starts with sos_live_."`.
3. `checkToken`. When it is not ok, write nothing and return `error`:
   - rejected: `Studio OS did not accept this token.`
   - expired: `This token has expired. Create a new one in Studio OS, Settings, Agent connections.`
   - unreachable: `Could not reach Studio OS at <address>.`
4. Choose the clients: `options.clients` when given, otherwise
   `detectClients(env)`. With none, return `error`:
   `No supported agent tool was found. Looked for Claude Code, Codex and Cursor.`
5. The token source is `{ mode: "env" }` when `options.tokenInEnv` is true,
   otherwise `{ mode: "file", token }`. For each client, in the order
   `claude`, `codex`, `cursor`:
   - `target = await resolveTarget(clientPaths(env)[id])`.
   - **In `file` mode, never write into a git repository.** If
     `findGitRoot(target)` returns a directory, add to `failed`:
     `<target> is inside a git repository (<root>). A token is never written there. Run again with --token-in-env.`
     and continue with the next client.
   - Wrap the write for each client in `try`/`catch`. If it throws, add to
     `failed`: `<target> could not be written (<code>).`, where `<code>` is
     the error's `code` property (for example `EACCES`) or `error` when it
     has none, and continue. Clients written before it are still recorded
     in item 7.
   - No backup is taken inside a git repository. In the two calls below,
     `allowBackup` is `(await findGitRoot(target)) === null`. (In `file`
     mode this is always true here, because a target inside a repository
     was already refused. It matters in `env` mode.)
   - `claude` and `cursor`: `mergeJsonServer(target, SERVER_NAME, jsonServerEntry(...), { privateIfNew: true, allowBackup })`.
     On `"invalid-json"`, add to `failed`:
     `<target> is not valid JSON. Left untouched.` and continue.
   - `codex`: `writeCodexBlock(target, codexBlock(...), { privateIfNew: true, allowBackup })`.
     On `"hand-written"`, add to `failed`:
     `<target> already has a studio-os server written by hand. Left untouched. Remove that table and run again.`
     and continue. For Codex, `replacedExisting` is always false.
   - On success, add a `ConnectedClient` to `written`, with
     `clientVersion` from `clientVersion(env, id)` and `connectedAt`
     from `env.now()`.
6. With `options.repo`: `mergeJsonServer(path.join(env.cwd, ".mcp.json"), SERVER_NAME, repoEntry(mcpUrl), { privateIfNew: false, allowBackup: false })`.
   On `"invalid-json"` add a `failed` entry with id `"repo"`. No backup is
   taken here, so no backup file lands in the repository.
7. When at least one client or the project file was written, save the
   state: `mergeState(await readState(env), next)`, where `next` holds this
   run's `apiUrl`, `mcpUrl`, `tokenPrefix` (`token.slice(0, 16)` in `file`
   mode, `null` in `env` mode), `written` as `clients`, and the project
   file path in `repoFiles` when it was written.
8. Log, in this order:
   - one line per written client: `<name>: <outcome> <path>`, with the
     names `Claude Code`, `Codex`, `Cursor`;
   - for each client with `replacedExisting`:
     `Replaced an existing studio-os entry in <path>.`;
   - one line per failure;
   - when Claude Code was written:
     `Claude Code rewrites ~/.claude.json while it runs. If it is open, restart it, then run studio-os doctor.`;
   - in `env` mode, or when `--repo` was used:
     `Set the environment variable STUDIO_OS_API_TOKEN to your token in the shell you start your tools from.`;
   - `Restart the tools you connected. Then run studio-os doctor.`
9. `ok` is true when `failed` is empty.

#### `doctor`

`DoctorResult` is
`{ ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }`.

1. No state: one failed check named `Connection` with the detail
   `Not connected. Run studio-os connect.`
2. One check per client in the state, named `Claude Code config`,
   `Codex config` or `Cursor config`:
   - `claude` and `cursor`: the file parses, has `mcpServers["studio-os"]`,
     and its `url` equals that client's `mcpUrl`.
   - `codex`: `readCodexBlock` returns a block whose `url` equals that
     client's `mcpUrl`.
   - Failure details: `Missing from <path>.` (also for a file that does
     not exist or does not parse; never put a parse error's own text in a
     detail) or `Points at a different address.` For Claude Code, a missing
     entry adds
     `Claude Code may have rewritten the file. Close it and run studio-os connect again.`
3. Collect the tokens to test. A client contributes its token when:
   - its check in item 2 passed, and its `mcpUrl` equals the state's
     top-level `mcpUrl`;
   - the value found (the `Authorization` header with `Bearer ` removed,
     or the token from `readCodexBlock`) passes `looksLikeToken`.

   Group the clients by token, keeping the order `claude`, `codex`,
   `cursor`. Clients can hold different tokens when `connect` was run for
   one of them later. If no client contributes a token, use
   `env.getEnv("STUDIO_OS_API_TOKEN")` when it passes `looksLikeToken`, as
   one group with no client names. If there is still none, add a failed
   check named `Token` with the detail `No token available to test.` and
   skip items 4 and 5. A token is only ever sent to the state's `apiUrl`,
   and only when it came from an entry that points at that same address or
   from the environment variable.
4. `checkToken` once per distinct token: one check each, named
   `Token (<client names>)`, for example `Token (Claude Code, Codex)`, or
   `Token (environment variable)` for the environment group. On success the
   detail is `<n> project(s) reachable`. On failure it is the matching
   sentence from `connect` item 3.
5. `listTools` with the first token that passed item 4: one check named
   `Tools`. Passes when the list is not empty, with the detail
   `<n> tools`. Fails with `The MCP endpoint did not answer.` Skip this
   item when no token passed item 4.
6. When any client in the state has `tokenMode: "env"`, or `repoFiles` is
   not empty: one check named `Environment variable`, which passes when
   `env.getEnv("STUDIO_OS_API_TOKEN")` is set, with the detail
   `STUDIO_OS_API_TOKEN is set in this shell.` or
   `STUDIO_OS_API_TOKEN is not set in this shell.`
7. Log each check as `ok    <name>: <detail>` or `FAIL  <name>: <detail>`.
   `ok` is true when every check passed.

#### `uninstall`

`UninstallResult` is `{ ok: boolean; removed: string[]; kept: string[] }`.
Both lists hold file paths.

1. No state: log `Nothing to remove.` and return `ok: true`.
2. `claude` and `cursor`: `removeJsonServer` with a `matches` function that
   is true only when the entry's `url` equals that client's `mcpUrl`.
   - `"removed"`: add the path to `removed`.
   - `"kept"` (someone pointed the entry somewhere else): add the path to
     `kept`. It is no longer this command's entry.
   - `"invalid-json"`: add the path to `kept`, set `ok` to false, and keep
     this client in the state.
3. `codex`: `removeCodexBlock`. `"removed"` adds the path to `removed`.
   `"kept"` adds the path to `kept`, sets `ok` to false, and keeps this
   client in the state: a Studio OS table may still be in that file,
   holding a token, and the designer has to remove it by hand.
4. Each path in `repoFiles`: `removeJsonServer` with the same URL test
   against the state's top-level `mcpUrl`. `"removed"` goes to `removed`;
   `"kept"` and `"invalid-json"` go to `kept`. Project files hold no token,
   so they never keep the state alive.
5. If a client was kept in the state by item 2 or 3, write the state back
   with only those clients and `repoFiles: []`. Otherwise delete the state
   file.
6. Log one line per removed path, one per kept path with the reason, then:
   `The token itself is still valid. Revoke it in Studio OS, Settings, Agent connections.`

`uninstall` leaves the `.studio-os-backup` files, any file it emptied (for
example `{ "mcpServers": {} }`), and any folder `connect` created. Say so in
the README.

**Verify**: `npm run typecheck:connect` exits 0.

### Step 6: The entry point

Create `packages/connect/src/args.ts`:

```ts
export type ParsedArgs = {
  command: "connect" | "doctor" | "uninstall" | "help";
  apiUrl?: string;
  token?: string;
  clients?: ClientId[];
  repo: boolean;
  tokenInEnv: boolean;
};
export function parseArgs(argv: string[]): ParsedArgs
```

- Flags may come before or after the command.
- `--url <address>`, `--token <token>`, `--client <comma list>`, `--repo`,
  `--token-in-env`, `--help`, `-h`.
- The first word that is not a flag or a flag's value is the command. No
  command, `--help` or `-h` gives `"help"`.
- Errors, all thrown as `Error`. **No error message may contain a value the
  user typed**, because a token typed in the wrong place would be printed:
  - a command that is not one of the four: `Unknown command. Run studio-os --help.`
  - a second word that is not a flag: `Unexpected argument. Run studio-os --help.`
  - a flag written as `--flag=value`, which is not supported:
    `Write <flag> <value> with a space.`, where `<flag>` is the text before
    the `=` sign and nothing else
  - an unknown flag: `Unknown option: <flag>`
  - a flag that needs a value and has none: `Missing value for <flag>`
  - a client name that is not `claude`, `codex` or `cursor`:
    `Unknown client. Use claude, codex or cursor.`

Create `packages/connect/src/cli.ts`, starting with `#!/usr/bin/env node`:

- Build the real environment: `os.homedir()`, `process.cwd()`,
  `globalThis.fetch`, a `run` built on `child_process.execFile` with a
  3-second timeout that resolves with `{ code: 1, stdout: "" }` on any
  error, `getEnv: (name) => process.env[name]`, `Date.now`, `console.log`,
  `process.platform`.
- A `parseArgs` error prints the message and the help text, and exits with
  code 2.
- `connect`: take the token from `--token`, else from the environment
  variable `STUDIO_OS_API_TOKEN`, else ask for it with this function, which
  reads the keyboard without showing what is typed or pasted:

  ```ts
  function readHidden(prompt: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const stdin = process.stdin;
      process.stdout.write(prompt);
      stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding("utf8");
      let value = "";
      const finish = () => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", onData);
        process.stdout.write("\n");
      };
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === "\r" || ch === "\n") {
            finish();
            resolve(value.trim());
            return;
          }
          if (ch === "\u0003" || ch === "\u0004") {
            finish();
            reject(new Error("Cancelled"));
            return;
          }
          if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
          else value += ch;
        }
      };
      stdin.on("data", onData);
    });
  }
  ```

  The prompt is
  `Paste your Studio OS token (create one in Studio OS, Settings, Agent connections): `.
  When `process.stdin.isTTY` is not true (write the test as
  `!process.stdin.isTTY`; the value is `undefined` when input is piped) and
  no token was given, print
  `No token given. Pass --token or set STUDIO_OS_API_TOKEN.` and exit with
  code 2. A cancelled prompt exits with code 130.
- When a result has `error`, print it.
- Exit code 0 when the command's result is `ok`, otherwise 1.
- `help` prints the three commands and the flags, one line each.

Create `packages/connect/README.md` with: what it does in two sentences; the
three commands; which file each tool's configuration is written to; the two
ways to hold the token and when to use `--token-in-env`; that a token is
never written into a git repository, and that a home folder tracked by a
bare repository kept elsewhere is not detected; what `uninstall` leaves
behind.

**Verify**: `npm run typecheck:connect` and `npm run build:connect` exit 0,
and `node packages/connect/dist/cli.js --help` prints the help and exits 0.

### Step 7: The server explains the loop to every client

Create `lib/agent/mcp-instructions.ts`:

```ts
/**
 * Sent to every MCP client when it connects. Claude Code cuts this off at 4,096 characters,
 * so keep it short. Tools that not every version of the server has are named with "when available".
 */
export const STUDIO_OS_MCP_INSTRUCTIONS = [
  "Studio OS is a design canvas. The designer sees the canvas in a browser while you work.",
  "Start with list_projects (unless your token is bound to one project), then get_canvas for a compact summary. Ask for the full state only when you need it.",
  'When the designer says "this" or "the selected one", call get_selection first, when that tool is available.',
  "Change the design with patch_node for small edits and write_canvas for larger ones. Never invent node ids: read them with get_canvas or get_node.",
  "After a write, look at the result with get_render, when that tool is available. When a result includes a canvasUrl, give it to the designer.",
  "generate_screen and generate_screen_set run on the server and take minutes. They return a runId: poll get_run, and do not start the same generation twice.",
].join("\n");
```

The third line uses single quotes around the string because it contains
double quotes.

Pass it as the second constructor argument in both places:

```ts
const server = new McpServer(
  { name: "studio-os", version: "0.3.0" },
  { instructions: STUDIO_OS_MCP_INSTRUCTIONS },
);
```

in `lib/agent/mcp-http-server.ts` (import from `@/lib/agent/mcp-instructions`)
and in `mcp-server/index.ts` (import from `../lib/agent/mcp-instructions`,
and keep the variable name `mcpServer` there).

In `extensions/cursor/skills/studio-canvas/SKILL.md`, add a short section
titled "The working loop" with the same six points as a list. Do not remove
anything from the file.

**Verify**: `npm run typecheck` exits 0. `npm run proof:agent-platform` and
`npm run proof:session-continuity` exit 0.

### Step 8: Prove it

Create `scripts/connect-proof.ts`. Import from
`../packages/connect/src/commands`, `../packages/connect/src/args`,
`../packages/connect/src/api` and the helpers the cases need.

Set-up used by every case:

- A fresh temporary directory per case:
  `await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "connect-proof-")))`,
  with a `home` subfolder and a `work` subfolder used as `cwd`. It must be
  under the system's temporary folder, not inside this repository, or the
  repository's own `.git` would make every case refuse. `fs.realpath` makes
  the paths the command records equal the paths the case builds. Neither
  subfolder is a git repository unless the case says so.
- A local HTTP server on `127.0.0.1` (`node:http`) that keeps a list of
  every `Authorization` header it receives, and answers:
  - `POST /api/agent/projects`: 200 with two projects when the bearer token
    is token A or token B; 401 `{ error: "Token expired. Create a new one." }`
    for the expired token; 401 `{ error: "Invalid auth token" }` otherwise.
  - `POST /api/mcp`: for `initialize` a JSON-RPC result with
    `serverInfo.name: "studio-os"`; for `tools/list` a result with three
    tools; status 202 with an empty body for the notification.
- `apiUrl` is `http://127.0.0.1:<port>`.
- Token A is `"sos_live_" + "a".repeat(48)`, token B uses `"b"`, the expired
  token uses `"e"`, and a token the server does not know uses `"f"`.
- `env.run` is a fake that returns `{ code: 0, stdout: "1.2.3\n" }`.
- `env.getEnv` reads from a plain object the case controls. It starts
  empty.
- `env.log` collects lines into one array shared by all cases.

"Unless stated", a case creates empty `home/.claude`, `home/.codex` and
`home/.cursor` folders and connects with token A.

Cases:

1. **Writes all three.** `connect` returns `ok: true`. `home/.claude.json`
   and `home/.cursor/mcp.json` each have `mcpServers["studio-os"]` with the
   right URL and `Bearer <token A>`. The Claude Code entry has
   `type: "http"`. `home/.codex/config.toml` has the managed block with the
   URL and an `http_headers` line holding `Bearer <token A>`.
2. **The state holds a prefix, not the token.**
   `home/.studio-os/connect.json` has `tokenPrefix` of 16 characters and
   three clients with `clientVersion: "1.2.3"`. The file's text does not
   contain token A.
3. **Other content is kept.** Before connecting, write `home/.claude.json`
   with `{ "theme": "dark", "mcpServers": { "other": { "url": "https://x.test" } } }`,
   `home/.cursor/mcp.json` with another server, and
   `home/.codex/config.toml` with `model = "x"` and a
   `[mcp_servers.other]` table. After connecting, all of that is still
   there, and the TOML ends with exactly one newline.
4. **Running twice changes nothing.** A second `connect` leaves the three
   files byte-for-byte identical, reports `"unchanged"` for each, and the
   TOML has exactly one managed block.
5. **A backup never holds a token.** Using the files from case 3: after the
   first `connect`, each `<file>.studio-os-backup` exists and holds the
   original content. Then `connect` with token B. No backup changed, and no
   backup file contains token A or token B. Separately, starting from
   empty folders: after `connect` with token A and then with token B, no
   `.studio-os-backup` file exists anywhere under `home`.
6. **Invalid JSON is left alone.** With `home/.cursor/mcp.json` containing
   `{ not json`, `connect` returns `ok: false`, lists Cursor under `failed`,
   leaves that file unchanged, and still writes Claude Code and Codex. The
   same holds for a file containing `{ "mcpServers": [] }`.
7. **A rejected token writes nothing.** With the unknown token, `ok` is
   false, `error` is set, and none of the three files or the state file
   exists. With the text `not-a-token`, `error` is set and the fake server
   received no request.
8. **An expired token is named as expired.** `error` contains "expired".
9. **A token is never written into a git repository.** With an empty folder
   `home/.git` created first: `connect` returns `ok: false`, all three
   clients are under `failed` with a reason that mentions
   `--token-in-env`, and no file under `home` contains token A. Then
   `connect` with `tokenInEnv: true` in the same folder returns `ok: true`
   and still no file under `home` contains token A.
10. **`--repo` holds no token.** With `repo: true`, `work/.mcp.json` has the
    `studio-os` entry, contains the literal text `${STUDIO_OS_API_TOKEN}`,
    and does not contain token A. `work/.mcp.json.studio-os-backup` does not
    exist, also when `work/.mcp.json` existed before with another server in
    it.
11. **File modes** (skip when `env.platform` is `win32`). A newly created
    `home/.cursor/mcp.json` has mode `0o600`
    (`(await fs.stat(file)).mode & 0o777`). A file that existed and was set
    to `0o644` with `fs.chmod` keeps `0o644`. A file that existed and was
    set to `0o600` with `fs.chmod` keeps `0o600`, and its backup also has
    `0o600`.
12. **A hand-written Codex server is left alone.** With
    `[mcp_servers.studio-os]` already in the TOML outside a managed block,
    Codex is listed under `failed` and the file is unchanged.
13. **Detection.** With only `home/.cursor` present, only Cursor is written.
    With `clients: ["codex"]` given and no `home/.codex`, Codex is written
    anyway.
14. **An entry pasted by hand is replaced, and the command says so.** With
    `home/.cursor/mcp.json` already holding `mcpServers["studio-os"]` with
    the same URL and `Bearer <token B>`: after `connect` with token A the
    entry holds token A, the client's record has `replacedExisting: true`,
    a log line added during this case starts with
    `Replaced an existing studio-os entry` (note the log array's length
    before the case and look only at later lines), and no backup of that
    file exists.
15. **The state remembers earlier runs.** `connect` for all three, then
    `connect` with `clients: ["cursor"]`. The state lists three clients.
    `uninstall` then removes all three entries.
16. **Token in the environment.** With `tokenInEnv: true`: the Claude Code
    header is exactly `Bearer ${STUDIO_OS_API_TOKEN}`, the Cursor header is
    exactly `Bearer ${env:STUDIO_OS_API_TOKEN}`, the Codex block has
    `bearer_token_env_var = "STUDIO_OS_API_TOKEN"` and no `http_headers`
    line, the state has `tokenPrefix: null`, and no file under `home`
    contains token A.
17. **`doctor` passes after `connect`.** With the environment object empty,
    every check is ok, there is one check named
    `Token (Claude Code, Codex, Cursor)`, and the `Tools` detail is
    `3 tools`.
18. **`doctor` names what is wrong.** After deleting
    `mcpServers["studio-os"]` from `home/.cursor/mcp.json` by hand, the
    `Cursor config` check fails and `ok` is false. With no state file, the
    single check's detail starts with `Not connected`.
19. **`doctor` never sends a token to another address.** After `connect`,
    edit the Claude Code and Cursor entries by hand so their `url` is
    `https://elsewhere.test/api/mcp` and their header holds token B, and
    remove the Codex block. Clear the fake server's list of received
    headers. `doctor` reports `No token available to test.`, has no check
    named `Tools`, and the fake server received no request.
20. **`doctor` in environment mode.** After `connect` with
    `tokenInEnv: true`: with the environment object empty, the
    `Environment variable` check fails and the `Token` check says no token
    is available. With `STUDIO_OS_API_TOKEN` set to token A in the
    environment object, every check passes and one is named
    `Token (environment variable)`.
21. **`uninstall` removes only matching entries.** After `connect` on the
    files from case 3, `uninstall` removes the three entries and the state
    file, and the other content is still there. In a second run of the
    case, change the Cursor entry's `url` by hand before uninstalling: that
    file is listed under `kept` and its entry is still there.
22. **A symbolic link stays a link** (skip on `win32`). With
    `home/.cursor/mcp.json` a symbolic link to `home/dotfiles/cursor.json`
    (which holds `{}`): after `connect`, `home/.cursor/mcp.json` is still a
    symbolic link (`fs.lstat`) and `home/dotfiles/cursor.json` holds the
    entry. `uninstall` then removes the entry from
    `home/dotfiles/cursor.json` and the link is still a link. With
    `home/dotfiles/.git` present, Cursor is refused as in case 9. With the
    folder `home/.cursor` itself a symbolic link to `home/dotfiles/cursor`,
    `home/dotfiles/.git` present and no `mcp.json` yet, Cursor is also
    refused.
23. **Arguments.** `parseArgs(["connect", "--client", "cursor,codex", "--repo"])`
    gives `command: "connect"`, `clients: ["cursor", "codex"]`,
    `repo: true`, `tokenInEnv: false`.
    `parseArgs(["--token-in-env", "connect"])` gives `tokenInEnv: true`.
    `parseArgs([])` gives `"help"`.
    `parseArgs(["connect", "--client", "vim"])` throws.
    `parseArgs(["connect", tokenA])` and `parseArgs([tokenA])` throw errors
    whose message does not contain token A.
    `parseArgs(["connect", "--token=" + tokenA])` throws an error whose
    message is `Write --token <value> with a space.`
24. **Addresses.** `normalizeApiUrl(undefined)` is `https://studio-os.io`.
    `http://example.test` throws. `not a url` throws.
    `http://localhost:3000/` gives `http://localhost:3000`.
    `https://studio-os.io/some/path?x=1` gives `https://studio-os.io`.
25. **Nothing printed contains a token.** The shared log array is not
    empty, and no line in it contains token A, token B, the expired token
    or the unknown token.
26. **Server instructions.** `lib/agent/mcp-http-server.ts` and
    `mcp-server/index.ts`, read as text, each contain
    `instructions: STUDIO_OS_MCP_INSTRUCTIONS`. The constant mentions
    `get_canvas` and is shorter than 2,000 characters.
27. **The package has no dependencies.** `packages/connect/package.json` has
    a `bin` entry `studio-os` and no `dependencies` key.
28. **Two tokens.** `connect` for all three with token A, then `connect`
    with `clients: ["cursor"]` and token B. `doctor` has two token checks,
    `Token (Claude Code, Codex)` and `Token (Cursor)`, and both pass.
29. **Windows line endings in the Codex file.** After `connect`, rewrite
    `home/.codex/config.toml` with every `\n` replaced by `\r\n`. A second
    `connect` reports Codex as written (not refused) and the file has one
    managed block. `uninstall` removes the block.
30. **A Codex table this command cannot remove.** After `connect`, delete
    only the end-marker line from `home/.codex/config.toml` by hand.
    `uninstall` returns `ok: false`, lists that file under `kept`, and the
    state file still exists and still lists Codex.
31. **A failed write is reported, and what was written is remembered** (skip
    on `win32`, and skip when the process runs as root, where permissions
    are not enforced: `process.getuid?.() === 0`). Make `home/.cursor` a
    folder with mode `0o500` holding no `mcp.json`. `connect` lists Cursor
    under `failed` with a reason containing `could not be written`, still
    writes Claude Code and Codex, the state lists those two, and no file
    whose name contains `.tmp-` exists under `home`. Restore the folder's
    mode before removing the temporary directory.

Close the HTTP server and remove the temporary directories at the end. End
with `console.log("[proof:connect] ok");`.

**Verify**: `npm run proof:connect` exits 0.

### Step 9: Full gate

**Verify**: `npm run lint`, `npm run typecheck`, `npm run typecheck:connect`,
`npm run build:connect` and `npm run proof:all` exit 0.
`git status --short` shows no `packages/connect/dist` files.

## Test plan

- New `scripts/connect-proof.ts`, thirty-one cases, all against temporary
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
  4. Run `connect` again while a Claude Code session is open. Close the
     session, then run `doctor`. Note whether the Claude Code entry
     survived. This is the one behaviour the plan could not confirm from
     documentation.
  5. `node packages/connect/dist/cli.js connect --token-in-env`, set
     `STUDIO_OS_API_TOKEN` in a shell, start each tool from that shell, and
     confirm the server works in each.
  6. `node packages/connect/dist/cli.js uninstall`, restart the tools, and
     confirm the server is gone and other servers are intact.

## Done criteria

ALL must hold:

- [ ] `npm run typecheck`, `npm run typecheck:connect`, `npm run build:connect`, `npm run lint` exit 0
- [ ] `npm run proof:all` exits 0, including `proof:connect`
- [ ] `node packages/connect/dist/cli.js --help` exits 0
- [ ] `grep -c '"dependencies"' packages/connect/package.json` prints `0` (grep's own exit code is 1 when the count is 0; that is expected)
- [ ] `grep -rn "process.exit" packages/connect/src/commands.ts` prints nothing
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
- `npm run typecheck` fails inside `packages/connect/src` because the root
  configuration reads those files through `scripts/connect-proof.ts`. Report
  the error. Do not loosen either configuration.
- You find yourself about to run the command against your real home
  directory, or to edit a shell profile.
- A test needs a real `claude`, `codex` or `cursor` program.

## Maintenance notes

- **Sources for the file formats**, read on 2026-11-14:
  `code.claude.com/docs/en/mcp` (Claude Code: `~/.claude.json`, `.mcp.json`,
  the `http` shape, `${NAME}` expansion, and that server instructions are
  loaded at session start and cut at 4,096 characters),
  `learn.chatgpt.com/docs/extend/mcp` (Codex: `url`,
  `bearer_token_env_var`, `http_headers`), and
  `cursor.com/docs/context/mcp` (Cursor: `~/.cursor/mcp.json`,
  `${env:NAME}`). If a tool changes its format, the only code to change is
  `clientPaths`, `jsonServerEntry` and `codexBlock` in
  `packages/connect/src/clients.ts`.
- **Two things the documentation did not settle.** The exact key under
  which Claude Code stores personal servers inside `~/.claude.json` (this
  plan uses a top-level `mcpServers`, the shape the Settings page already
  tells designers to paste). And whether a running Claude Code session
  overwrites an entry written while it is open. The operator's live check
  covers both. If either fails, the alternative is Claude Code's own
  command, `claude mcp add-json studio-os '<json>'` with its scope option
  set to the user. That passes the token on a command line, where other
  programs on the machine can read it for a moment, which is why this plan
  does not start there.
- **Codex and a hand-written table.** JSON files are merged, so an existing
  `studio-os` entry is replaced and the command says so. The Codex file is
  TOML and is only edited inside the command's own marked block, so a table
  someone wrote is refused instead. That difference is deliberate.
- **`uninstall` removes by name and address.** It removes an entry named
  `studio-os` whose address is the one `connect` recorded, including an
  entry `connect` replaced. It does not restore what was replaced.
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
- Reviewer: check that no code path writes a token into a git repository,
  the state file, a backup file, a project file or a log line, and that
  `doctor` cannot send a token to an address other than the one it was
  connected to.
