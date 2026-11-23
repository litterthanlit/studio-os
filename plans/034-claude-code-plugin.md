# Plan 034 (M2A A.6, part 4): Studio OS installs as a Claude Code plugin, with sign-in and the canvas skill in one step

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 66b0713..HEAD -- extensions/ lib/agent/mcp-config-snippets.ts app/canvas-v1/components/AgentConnectPanel.tsx lib/agent/mcp-tool-registry.ts scripts/session-continuity-proof.ts`
> If a file in scope changed, read the change before you start.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW (new files; one UI row)
- **Depends on**: 033 (the plugin holds no token, so it is only useful once
  sign-in through the browser works). It can be built and installed locally
  before 033 merges.
- **Category**: agent fluency
- **Planned at**: commit `66b0713` on `claude/clever-albattani-d8j2v1`, 2026-11-23
- **Model split**: a Sonnet implementer (contained: new files under
  `extensions/claude/`, one proof, one panel row). An Opus reviewer.

## Why this matters

After plan 033, `claude mcp add --transport http studio-os <url>` connects
Claude Code. It gives Claude the tools and the server's instructions
(`STUDIO_OS_MCP_INSTRUCTIONS`), but not the canvas skill that the Gemini and
Cursor extensions ship (`extensions/*/skills/studio-canvas/SKILL.md`). That
skill says when to read the brief, when to patch rather than rewrite, and how
to pull canvas edits back into code. A plugin bundles the server and the skill,
so one install gives both, and updates reach everyone through the marketplace.

A plugin's config is shared by every user, so it cannot hold a personal token.
With 033 it doesn't need one: the server entry is just the URL, and Claude Code
asks the designer to sign in the first time.

## Current state

- `extensions/cursor/` (Cursor plugin: `plugin.json`, `mcp.json`,
  `skills/studio-canvas/SKILL.md`, 49 lines) and `extensions/gemini/`
  (`gemini-extension.json`, `GEMINI.md`, `skills/studio-canvas/SKILL.md`, 58
  lines) are the two existing packages. Both put a bearer token from
  `STUDIO_OS_API_TOKEN` in their server config.
- `scripts/session-continuity-proof.ts` checks that the entry docs tell agents
  not to start from `extensions/cursor/`. A new `extensions/claude/` must not
  change that rule. Its README says the same thing.
- `scripts/agent-runs-proof.ts:304` asserts that the Cursor skill mentions
  `get_run`. Copy that check for the Claude skill.
- No `.claude-plugin/` directory exists in the repo.

## The design

```
.claude-plugin/marketplace.json          marketplace "studio-os", one plugin, source ./extensions/claude
extensions/claude/
  .claude-plugin/plugin.json             name "studio-os", version, description, author, homepage, repository, license
  .mcp.json                              { "mcpServers": { "studio-os": { "type": "http", "url": "https://studio-os.io/api/mcp" } } }
  skills/studio-canvas/SKILL.md          adapted from the Gemini skill; Claude Code tool names (mcp__studio-os__*)
  commands/                              (optional, Step 3) two slash commands
  README.md                              install, sign in, uninstall; "do not start here when coding this repo"
```

Install, as the designer types it:

```
/plugin marketplace add litterthanlit/studio-os
/plugin install studio-os@studio-os
```

Then `/mcp` → studio-os → Authenticate. This is the 033 sign-in flow.

There is no `headers` key and no token. The repository is private today, so
`/plugin marketplace add litterthanlit/studio-os` only works for people with
access to it. See STOP conditions and Maintenance notes.

## Steps

### Step 1: the plugin and the marketplace

Create the files above. Check the exact manifest fields against the current
Claude Code plugin docs (code.claude.com/docs, "Plugins" and "Plugin
marketplaces") before you write them. Do not copy Cursor's `$schema` URL. If
the docs and this plan disagree, follow the docs and note the difference.

**Verify** with the real CLI in a throwaway home folder, never the real one:

```bash
H=$(mktemp -d) && HOME=$H claude plugin validate ./extensions/claude
HOME=$H claude plugin marketplace add "$(pwd)"
HOME=$H claude plugin install studio-os@studio-os
HOME=$H claude mcp list
```

`validate` passes, and the install succeeds. If the CLI version has no
`validate` subcommand, say so and rely on the install. `mcp list` shows
`studio-os` pointing at `https://studio-os.io/api/mcp`. Against production
before 033 merges it may show "Needs authentication" or a 401; that is
expected. Record the CLI version.

### Step 2: the skill

Adapt `extensions/gemini/skills/studio-canvas/SKILL.md`:

- Keep the data shapes and the call order, and the rules: do not invent ids;
  prefer `get_node` over full trees; `get_run` for async generation.
- Remove anything Gemini- or Antigravity-specific.
- Add one short section, "Not connected?": run `/mcp`, choose studio-os,
  Authenticate. Do not tell the user to paste a token.
- Frontmatter: `name` and a `description` that says when to use it, for
  example a Studio OS canvas, a design brief, taste, or pulling canvas
  changes into code.

**Verify**: add to `scripts/agent-runs-proof.ts` (next to line 304) that the
Claude skill mentions `get_run`. Add a small new proof,
`scripts/claude-plugin-proof.ts`, and register it as `proof:claude-plugin` in
`package.json` and `docs/VERIFY.md`. It checks that:

- `marketplace.json` and `plugin.json` parse, and the marketplace's plugin
  source directory exists.
- `.mcp.json` has exactly one server, of `type: "http"`, whose URL ends in
  `/api/mcp` and which has **no** `headers` key.
- No file under `extensions/claude/` contains `sos_live_`, `sos_oat_`,
  `Bearer ` or `STUDIO_OS_API_TOKEN`.
- `SKILL.md` has frontmatter with `name` and `description`.

Break each check once by hand to confirm the proof fails, then restore.

### Step 3 (optional; do only if Step 2 passed cleanly): two slash commands

- `commands/pull-canvas-changes.md`: calls `get_canvas_changes` for the
  current project and applies the CSS-level changes to the code in this repo.
- `commands/check-taste.md`: runs `check_taste` on the page or component the
  user names, and lists the fixes.

Each is a short prompt file. Check the frontmatter fields (`description`,
`argument-hint`) against the docs. These commands use tools; they invent
nothing.

### Step 4: Connect Agent shows the plugin

`AgentConnectPanel.tsx`, Claude tab, below the `claude mcp add` block: a row
labelled "Or install the plugin (adds the canvas skill)" with the two
`/plugin` lines in one copy box. Put the string in
`lib/agent/mcp-config-snippets.ts` as `CLAUDE_CODE_PLUGIN_INSTALL`, and add an
exact-string check to `scripts/agent-platform-proof.ts`. Keep the panel's
existing styles. No new colors.

**Verify**: `npm run typecheck`, `npm run lint`, `proof:agent-platform`,
`proof:convex-auth-path`, `proof:session-continuity`, `proof:claude-plugin`,
`proof:agent-runs`.

## Done criteria

- A fresh Claude Code installs the plugin from a local checkout, and the
  `studio-os` server and the `studio-canvas` skill both appear.
- After 033 is deployed: install, `/mcp` → Authenticate → Allow, then
  "read my Studio OS selection" works with no other setup. This is checked
  in 033's Step 7 session.
- `proof:claude-plugin` is in `proof:all`, and `npm run verify` passes.

## STOP conditions

- The Claude Code plugin format needs something this plan does not describe:
  a different manifest location, or MCP servers that cannot be declared in a
  plugin. Report what the docs say.
- Installing needs a token or a header in the plugin's server config.
- `proof:session-continuity` fails because of the new directory and cannot be
  fixed without changing the "do not start from `extensions/cursor/`" rule.

## Maintenance notes

- **Private repo.** `/plugin marketplace add litterthanlit/studio-os` needs read access to the repository. For designers outside the team there are two options, and the owner should choose:
  - Publish the marketplace from a small public repository that holds only `extensions/claude` and `.claude-plugin/marketplace.json`.
  - Serve `marketplace.json` from `studio-os.io`, if the CLI accepts a URL source.
- **Versioning.** Bump `version` in `plugin.json` whenever the skill or commands change, so installed copies update.
- **Shared skill.** The Gemini, Cursor and Claude skills now repeat the same guidance. Merging them into one source is a later cleanup; it is not part of this plan.
