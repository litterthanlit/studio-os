# Design files in the repository: the agent-and-human loop

**Date:** 2026-11-07
**Status:** Proposal for Nick. Decide before M4 (Atlas) and M5 (Verified Ship); both are shaped by it. Nothing here is built.
**Inputs:** the master plan §1.2 and §9 (M5 `DesignChange`, 5b ship/guard), the MCP registry in `lib/agent/mcp-tool-registry.ts`, the Cursor plugin in `extensions/cursor/`, the engine pipeline in `lib/engine/`, and Hypher's one-command connect (`litterthanlit/hypher`, M0a, `hypher-cli`).
**Companion plan:** `docs/superpowers/plans/2026-11-07-harness-beats-raw.md`.

## 1. The vision, in one paragraph

A designer or a coding agent, in Claude Code, Codex, Cursor or anything that speaks MCP, says "open the checkout screen in Studio OS". The canvas opens on exactly that screen. Either of them edits it, on the canvas or in code, and the other sees the change. The design lives next to the code, travels in the same pull request, and every PR gets checked against it. Design made simple, efficient, and agent-human oriented: the design is a file the agent can read and write, and a canvas the human can see and touch, and they are the same thing.

## 2. The decision

**For a repository-linked project, the repository is the source of truth for designs. Convex is the index, the cache and the home of everything that is not a design (runs, taste, library, labels, presence).** Cloud-only projects keep Convex as truth, unchanged.

What that buys:

- Agents edit designs the way they edit code: read a file, write a file, commit. No new protocol to learn. MCP tools become conveniences, not the only door.
- A design change is a diff in a PR. Review, blame, revert and branches come free from git. M5's `DesignChange → agent PR → per-state verification` becomes "the PR already contains the design; verify the implementation against it".
- The canvas can open from a path and a ref, which is what a deep link from an agent needs.
- Nothing about the DesignNode model changes. The file holds the same JSON the canvas already serializes.

What it costs:

- Two truths to keep honest. Rules below say who wins and when.
- A sync path in both directions (repo to canvas, canvas to repo) with conflicts.
- A local bridge for the live loop while the agent and the human work on an uncommitted tree.

## 3. The files

```
.studio/
  project.json                  # link: projectId, schema version, default breakpoint, token file
  tokens.json                   # DesignSystemTokens (DTCG export later, plan 4.2)
  screens/
    checkout.design.json        # one screen: DesignNode tree + metadata
    checkout.mobile.design.json # optional: mobile override tree, else responsiveOverrides inside
  components/
    button.component.json       # ComponentMaster (plan 4.5), later
  revisions/
    checkout@12.json            # approved revisions (plan 3.6), immutable, optional
```

`*.design.json`:

```json
{
  "schema": "studio-os/design-node@6",
  "screenId": "checkout",
  "name": "Checkout",
  "breakpoint": "desktop",
  "siteId": "store",
  "tokens": "./tokens.json",
  "approvedRevision": 12,
  "tree": { "id": "page", "type": "frame", "...": "DesignNode" }
}
```

Rules:

- One screen per file. Files are the unit agents read, diff and review. A screen set is a folder, not one file.
- The tree is the exact `DesignNode` the validator accepts (`validateAndNormalizeDesignTree`). The file is rejected, with the reason, when it is not.
- `schema` is versioned. A migration script runs on open; the canvas never writes an older schema back.
- Stable node ids. Generation already makes `type-xxxx` ids; the canvas keeps them on edit so diffs stay small. A regenerated section gets new ids, which is a real change.
- Deterministic serialization: keys in a fixed order, 2-space indent, trailing newline. Two writers producing the same tree produce the same bytes.
- Size: a screen file over 2 MB fails validation. Images are URLs (file storage or CDN), never data URLs, which the engine already enforces for references.
- Never a secret. `.studio/` holds no tokens, keys or user data. `project.json` holds a project id only.

## 4. Who wins, and when

| Situation | Truth | Action |
|---|---|---|
| Repo-linked project, file changed on the linked branch (push) | repo | Convex mirror updates: tree, content hash, commit sha. Open canvases get `APPLY_REMOTE_STATE`. |
| Canvas edit on a repo-linked project | canvas draft | Saved to Convex as a draft keyed by file path and base commit sha. Shown as "unsaved to repo" in the editor. |
| Designer or agent clicks "Commit" (or `commit_design` MCP) | repo | A commit on the working branch through the local bridge, else a commit on a `studio/<screen>` branch through the GitHub App with a PR. The draft clears when the push lands. |
| File and draft both changed since the base sha | conflict | Three-way merge on the node map (plan 3.1 ops, when it lands; until then, per top-level section: a section changed on one side only merges, both sides is a conflict). Conflicts are shown as two versions of the section on the canvas; the designer picks. Never last-writer-wins. |
| Cloud-only project | Convex | Unchanged. "Link a repository" exports the current screens into `.studio/` as the first commit. |
| Repo unreachable (no app installed, no bridge) | Convex mirror | Editing continues as drafts; the editor says the repo is not connected and why. |

The revision counter on `canvasDocuments` keeps protecting concurrent canvas writers exactly as `docs/VERIFY.md` describes. The repo adds a second axis, the commit sha, not a replacement.

## 5. The two sync paths

**Durable path: the GitHub App.** The installed app receives pushes on the linked branch, reads `.studio/**` and updates the mirror. Commits from the canvas go through the app on a branch and open a PR. Works with cloud agents and with nobody's laptop on. This is the path M5 already needs for PR checks, so it is not new cost.

**Live path: the local bridge.** `studio-os connect` (section 7) installs a small local process beside the agent. It watches `.studio/**` in the working tree and pushes changes to the mirror as drafts tagged "working tree, uncommitted", and it writes canvas edits back to disk on request. Agents in the same working tree see the file change at once; the human sees it on the canvas at once; nothing is committed until someone says so. The bridge is the same shape as Hypher's hooks plus outbox: durable local queue, idempotent uploads, "Studio OS unavailable" when the network is blocked, never a silent drop.

## 6. Deep links and tools

A canvas URL that names a file:

```
https://studio-os.io/canvas/<projectId>?file=.studio/screens/checkout.design.json&ref=feat/checkout&node=frame-a1b2
```

`ref` is a branch or sha; `node` selects. Opening a file that is only in the working tree needs the bridge; the page says so when it is not connected.

MCP tools added to `lib/agent/mcp-tool-registry.ts` (the existing ten stay):

| Tool | Does |
|---|---|
| `open_canvas({ file, ref?, node? })` | Returns the deep link; the agent prints it, the IDE opens it. |
| `read_design({ file, ref? })` | The file's parsed tree and metadata from the mirror or the bridge. |
| `write_design({ file, ops | tree, baseSha })` | Writes a draft; `ops` preferred once plan 3.1 lands. Returns the new content hash and a conflict list. |
| `commit_design({ files, message, branch? })` | Commits through the bridge or the app. Returns the sha or the PR URL. |
| `generate_screen({ ..., writeTo: file })` | Existing tool, one new field: the result lands in the file as a draft. |
| `review_implementation({ file, screenshot })` | Existing tool, now addressed by file. |

Agents that only have a shell get the same through the CLI: `studio-os open .studio/screens/checkout.design.json`, `studio-os commit`.

## 7. One-command connect

Copy Hypher's M0a, which already works for Claude Code and Codex: `npx studio-os connect` opens the browser sign-in, receives a device grant, and writes the MCP configuration for every tool it finds on the machine (Claude Code `~/.claude`, Codex `~/.codex`, Cursor `~/.cursor`, plus the repo's `.mcp.json` when asked). It records the tool versions it configured. `studio-os doctor` says what is connected, what the bridge sees, and what is not reachable. `studio-os uninstall` removes only what connect added. The existing `extensions/cursor/mcp.json` with a static bearer token stays as the manual fallback and is what connect writes for Cursor.

## 8. What this changes in the master plan

- **3.6 Approved revisions:** an approval writes `.studio/revisions/<screen>@<n>.json` and `approvedRevision` in the screen file, as well as the Convex row. The repo copy is what the PR check reads.
- **5a Atlas capture:** captured route × state × viewport screens are written as files under `.studio/screens/atlas/` on a branch, so the first Atlas is itself a PR the team can review.
- **5b DesignChange:** becomes "a PR that touches `.studio/**`". The Guard check verifies the implementation against the files on the PR's head sha. No separate change object.
- **3.2 Normalized storage:** still needed for the canvas's own concurrency; the file format stays a tree, and the node map is derived on load.
- **M3 App Model (4.7):** `.studio/app-model.json`, same rules.

## 9. What stays out

- No design-to-code generator in this spec. Export (`design-node-to-html`, ZIP, publish) stays as it is; component-true TSX export is plan 4.11.
- No Figma import here. A Figma file is a reference source (companion plan, "analyze anything"), not a design file.
- No multi-repo projects. One project, one repository, one linked branch at a time.
- No offline-first canvas. The canvas needs the mirror or the bridge.

## 10. Risks and the honest answers

- **Two truths drift.** Mitigation: the content hash on every write, the base sha on every draft, a `studio-os doctor` line that compares the mirror to the branch head, and a proof that round-trips a tree through file → mirror → canvas → file to byte equality.
- **Agents write invalid JSON.** The validator rejects with a reason; `write_design` returns it; nothing lands. Same rule as the engine's own output.
- **Merge conflicts in JSON are ugly in git.** The deterministic serializer and stable ids keep diffs section-sized. Real conflicts resolve on the canvas, not in a text editor, through `studio-os resolve <file>` which opens the deep link.
- **A big repo and a big `.studio/`.** Files are bounded; images are never inlined; Atlas captures go on a branch.
- **Security.** The GitHub App needs contents read and write on the linked repository only. The bridge binds to localhost. Drafts carry the user's auth as every canvas write does today. Nothing in `.studio/` is secret, and the preflight that already refuses secrets in exports runs on commit.

## 11. Proof gates when it is built

- `proof:design-file-roundtrip`: tree → file → parse → canvas state → file equals the input byte for byte; an older schema migrates and is written back at the current schema; an invalid tree is refused with the reason.
- `proof:design-file-merge`: a section edited on one side merges; the same section edited on both sides yields a conflict with both versions; nothing is lost.
- `proof:bridge`: a file change in a temp working tree appears as a draft within 2 s; a canvas write lands on disk; with the network blocked the queue holds and `doctor` says "unavailable".
- Recorded, not simulated: Claude Code opens the checkout screen by deep link, edits the JSON, the canvas shows it; the designer moves a section on the canvas, commits, and the agent's next `git status` shows the file. Both directions, named versions, like Hypher's Mac recordings.

## 12. Questions for Nick

1. Repo wins for linked projects, Convex for cloud-only: agreed, or should linking be a per-project toggle the designer can flip?
2. Commit from the canvas: direct to the working branch through the bridge by default, or always a `studio/` branch plus PR?
3. Should the first implementation ship the GitHub App path, the local bridge, or both? My recommendation: bridge first (it is what "design in Claude Code" feels like), app second (it is what M5 needs).
4. Name of the folder: `.studio/` or `design/`? Hidden keeps it out of the way; visible makes designers find it.
