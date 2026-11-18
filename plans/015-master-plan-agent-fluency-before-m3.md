# Plan 015: The master plan has an agent-fluency milestone (M2A) ahead of M3

> **Executor instructions**: Follow this plan step by step. This is a
> documentation change. It records a decision the owner made on 2026-11-14:
> agent fluency moves ahead of M3. Insert the text exactly as given. Run
> every verification command and confirm the expected result before moving
> to the next step. If anything in the "STOP conditions" section occurs,
> stop and report. Do not improvise, and do not start building any task the
> new milestone describes. When done, update the status row for this plan in
> `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat 25127c3..HEAD -- docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md SESSION.md`
> If the master plan changed since this plan was written, compare the
> "Current state" excerpts against the live file before proceeding. On a
> mismatch in an anchor line, treat it as a STOP condition. `SESSION.md` is
> expected to have changed if plan 014 ran first.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: plans/014-entry-docs-match-the-code.md (both edit the "Next" line of `SESSION.md`; run 014 first)
- **Category**: direction
- **Planned at**: commit `25127c3` on `main`, 2026-11-14

## Why this matters

The owner's goal is that designing in Studio OS feels fluent and intuitive
while working with a coding agent, and that Studio OS is the best design
harness for agents. The master plan delivers the agent experience late:
presence is in Phase 3, the brief and render tools for agents are in
milestone M5, and importing HTML is in M4. Milestone M3 (Stress Test and the
App Model) comes first.

On 2026-11-14 the owner decided to move agent fluency ahead of M3. The
master plan is the program every agent follows, and `SESSION.md` tells
agents to "finish M2 through M6 in plan order". Until both say otherwise,
the next agent will start M3. This plan writes the decision into both, as a
new milestone called M2A that reuses tasks the plan already has.

## Current state

Line numbers are for commit `25127c3`. The master plan file is
`docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`.

- The 2026-11-07 amendment ends with:

  ```
  24	Everything else, including the M3 to M6 order and the signature moments, is unchanged.
  25
  26	---
  ```

- The milestone table (section 2):

  ```
  156	| **M2** | It checks itself honestly | Renderer parity, deterministic checks, calibrated pairwise judge; benchmark v2 across ≥ 6 categories against today's raw frontier baseline | 2 |
  157	| **M3** | Every state | Stress Test + App Model + icons/tokens/roles/components + semantic export; screen sets either complete or report what's missing | 3, 4 |
  ```

- The end of the dependency graph (section 3):

  ```
  171	Quick wins that may start right after Phase 0: 4.1 icons, 4.4 layout additions, 1.7 intent sliders.
  172	If 0.6 confirms the Convex limits are hit in practice, Phase 3 moves to the front.
  173	```
  ```

- The end of Phase 2 and the start of Phase 3:

  ```
  581	**M2 exit:** publish the benchmark v2 report, and show the verification strip live on a generated screen.
  582
  583	---
  584
  585	## 7. Phase 3 — Storage and sync (enables M3–M5)
  ```

- The proof gate table (section 11):

  ```
  725	| 2 | `render-parity`, `verify-checks`, `judge-contract`, `visual-loop-v3`, `impl-review`, `benchmark:v2` |
  726	| 3 | `ops-merge`, `deep-tree-persist`, `migration-v2`, `undo-own-ops`, `presence`, `revisions` |
  ```

- Tasks the new milestone draws on, as the master plan defines them:
  - **3.1** flat node maps and rebase-safe operations (line 587).
  - **3.3** client sync engine: optimistic operations, rebase, undo of the
    user's own operations (line 610).
  - **3.4** presence: a `presence` table with heartbeats; `select_on_canvas`
    writes presence and the editor shows agent selections (line 620).
  - **3.5** agent writes as operations (line 626).
  - **5.5** DOM to DesignNode importer (line 673).
  - **5.9** MCP v2: `get_brief`, `get_taste`, `get_tokens`,
    `get_state_render`, typed results with image content, scoped expiring
    tokens (line 677).
  - The design-files spec
    (`docs/superpowers/specs/2026-11-07-design-files-in-repo.md`) proposes
    `open_canvas` and `npx studio-os connect`.

- The harness plan on `main` says a failed benchmark gate "blocks public
  claims and the AGENTS.md benchmark lesson, not the roadmap"
  (`docs/superpowers/plans/2026-11-07-harness-beats-raw.md:30`). So M2A does
  not wait for the gate.

- `SESSION.md` line 35 begins:
  `- **Nick's go-ahead (2026-11-06):** finish M2 through M6 in plan order,`

- The master plan's own rules that apply to the new milestone: each phase
  gets a short spec in `docs/superpowers/specs/` before it starts (section
  0, rule 9); new UI surfaces need the owner's approval (section 1.6);
  hotspot files are edited one change at a time (section 0, rule 3).

- An independent audit on 2026-11-13 wrote executor plans in `plans/`. Some
  are prerequisites for M2A. Their numbers are used below.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Continuity proof | `npm run proof:session-continuity` | exit 0 |

## Scope

**In scope** (the only files you should modify):
- `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
- `SESSION.md`

**Out of scope** (do NOT touch):
- The task definitions for 3.1 to 3.6, 5.5 and 5.9 in their own sections.
  M2A takes slices of them; what remains is described in the new text, and
  the originals stay as written.
- `CLAUDE.md`, `AGENTS.md`, the harness plan, the design-files spec.
- Any source file. Do not create specs, tools, tables or routes.

## Git workflow

- Branch: `advisor/015-master-plan-agent-fluency-before-m3`, from `main`
  after plan 014 has merged.
- One commit: `docs(plan): M2A, agent fluency, ahead of M3 (decided 2026-11-14)`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Add the amendment

In the master plan, insert the following block after line 24 (the line
"Everything else, including the M3 to M6 order...") and before the `---` on
line 26. Keep one blank line before and after it.

```markdown
## Amendment, 2026-11-14: agent fluency before M3

Nick's decision, 2026-11-14: designing with a coding agent has to feel fluent before the product grows more states. A new milestone, **M2A "With the agent"**, sits between M2 and M3. It is defined in section 6A. It adds no new idea to this plan; it pulls forward slices of tasks 3.1, 3.3, 3.4, 3.5, 5.5 and 5.9 and two items from the design-files spec, so that an agent can know what the designer selected, see what it made, write in a format it is good at, edit the same artboard as the designer, and receive the brief and the check results.

What this changes:

1. **Order.** M2A starts when the open M2 pull requests have landed. It does not wait for the benchmark gate, which blocks public claims only (`2026-11-07-harness-beats-raw.md`). M3 follows M2A.
2. **Phase 3** keeps 3.2 (normalized storage) and 3.6 (approved revisions), and whatever M2A leaves of 3.1, 3.3 and 3.5.
3. **Task 5.9** keeps OAuth 2.1, the Tasks extension, the MCP App review panel, and the state and `DesignChange` tools. Its `get_brief`, render and typed-result parts move to M2A.
4. **Task 5.5** keeps importing a captured app's DOM. Importing HTML that an agent wrote moves to M2A.
5. **Section 1.5.** The row "Agents read/write design" targets M2A for the basics and M5 for the rest.

The M3 to M6 order after M2A is unchanged.
```

**Verify**: `grep -c "^## Amendment, 2026-11-14: agent fluency before M3" docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
prints `1`.

### Step 2: Add the milestone row

In the milestone table (section 2), insert this row between the `**M2**`
row and the `**M3**` row:

```markdown
| **M2A** | With the agent | In Claude Code, connected to a project open in the editor: the agent reads what the designer selected, changes it, both see the result on the canvas within seconds, the agent receives a screenshot, and a designer edit made at the same moment on the same artboard is kept | 6A |
```

**Verify**: `grep -c "^| \*\*M2A\*\* | With the agent" docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
prints `1`.

### Step 3: Note it under the dependency graph

Directly after the closing code fence of the dependency graph in section 3
(the line after "If 0.6 confirms the Convex limits are hit in practice,
Phase 3 moves to the front."), add:

```markdown

**Amended 2026-11-14.** M2A (section 6A) runs after the open M2 pull requests land and before Phase 4. It takes slices of Phase 3 (3.1, 3.3, 3.4, 3.5) and Phase 5 (5.5, 5.9). The rest of Phase 3 follows M2A.
```

**Verify**: `grep -c "Amended 2026-11-14" docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
prints `1`.

### Step 4: Add section 6A

Insert the following block between the `---` that follows the "**M2 exit:**"
line and the heading `## 7. Phase 3 — Storage and sync (enables M3–M5)`.
The block ends with its own `---`.

```markdown
## 6A. Milestone M2A — With the agent

Added 2026-11-14. Each task gets a short spec in `docs/superpowers/specs/` before it starts (section 0, rule 9). `lib/agent/mcp-tool-registry.ts` and `lib/canvas/canvas-context.tsx` are hotspot files: one change in flight at a time.

**Prerequisites** (executor plans in `plans/`, written 2026-11-13):
- `plans/002` and `plans/003`: no-op agent writes stop creating revisions, and an agent write no longer discards the designer's unsaved edits to other items.
- `plans/005`: agent and MCP rate limits count per user.
- `plans/008`, `plans/009`, `plans/010`: the Ignore chip, failed analyses and learned preferences behave as the designer expects.
- Agent-written trees are sanitised and the server renderer is locked down (finding S-12 in `plans/README.md`). A.2 and A.4 render agent content, so this must land first.

### A.1 Presence and selection, both ways — M (extends 3.4)
- **Files:** `convex/schema.ts` (`presence`, as sketched in Appendix B), new `convex/presence.ts`, `lib/canvas/agent-presence.ts`, `app/canvas-v1/components/AgentCanvasPresence.tsx`, `lib/agent/mcp-tool-registry.ts`, a new `app/api/agent/presence/route.ts`.
- **Do:**
  - The editor publishes the designer's selection (active item, node ids) to presence, throttled. It never goes through the canvas document, so it never creates a revision.
  - A new MCP tool `get_selection` returns the designer's current selection with each node's name, type and a compact subtree.
  - `select_on_canvas` writes agent presence, and reports `persisted: true`.
  - The editor shows the agent's selection as an outline with a text label. Presence rows expire by heartbeat.
- **Gate:** `proof:presence`. A designer selection reaches `get_selection` and `canvasDocuments.revision` does not change; an agent selection reaches the editor state; an expired row is ignored. The outline carries a text label, so colour is never the only signal.
- **Surface:** the agent outline on the canvas extends the existing presence chip. It needs Nick's approval under section 1.6.
- **Commit:** `feat(presence): designer and agent selections are visible to each other`

### A.2 The agent sees and opens the canvas — M (slice of 5.9; design-files spec section 6)
- **Files:** `lib/render/*`, a new `app/api/agent/render/route.ts`, `lib/agent/mcp-tool-registry.ts`, the canvas page's query handling.
- **Do:**
  - A new MCP tool `get_render` returns a PNG of an artboard or of one node, as image content.
  - Every agent write result carries `canvasUrl`, a deep link to the project, item and node.
  - Opening the link selects that node and scrolls it into view.
- **Gate:** `proof:agent-render`. A fixture artboard returns an image of the expected size (skips cleanly without Chromium); a deep link round-trips through its builder and parser.
- **Commit:** `feat(agent): agents get a render of what they wrote and a link to it`

### A.3 The brief out, the tree in — M (slice of 5.9; `plans/007`)
- **Do:** run the spike in `plans/007` first, then build what its spec settles:
  - `get_design_brief` returns the compiled directives, the DesignNode schema and labelled references for a prompt.
  - `submit_design` validates, sanitises, resolves media, runs the taste gate and the deterministic checks, saves with rebase, and returns the warnings, any dropped nodes, the check results, `canvasUrl` and a render.
- **Gate:** `proof:agent-brief`. A submitted fixture tree lands on the canvas; a tree with an invalid node reports that node; check results are returned.
- **Commit:** `feat(agent): design brief out, checked design in`

### A.4 HTML in — L (slice of 5.5)
- **Do:** a spike first. Then `submit_design` accepts `html`: static HTML with inline styles or utility classes. The server renders it in the locked-down renderer, reads computed styles and boxes, and converts it to a DesignNode tree (flex and grid, type, colour, borders, radii, images, buttons), flattening wrappers.
- **Gate:** `proof:html-import`. Fixture pages, re-rendered from the imported tree with the 2.1 renderer, match the original within a threshold the spec sets; wrapper depth is bounded.
- **Kill criterion:** if the spike misses the fidelity threshold, keep JSON only, and make validation errors precise enough for an agent to correct its own tree.
- **Commit:** `feat(agent): agents can submit HTML`

### A.5 Editing the same artboard together — L (slices of 3.1, 3.3, 3.5)
- **Files:** `lib/canvas/canvas-merge.ts` (from `plans/003`), new `lib/sync/node-map.ts`, `lib/canvas/canvas-context.tsx`, `lib/agent/canvas-agent-ops.ts`.
- **Do:**
  - Merge inside an artboard by node id. Edits to different nodes both survive. When both sides change the same property, the agent's value stays (rule 4 in `docs/VERIFY.md`) and the designer's value is kept in the local backup.
  - `patch_node` is sent and applied as a node operation, not a whole-document save.
  - An agent write no longer wipes the designer's undo history for their own edits.
- **Gate:** `proof:node-merge` and `proof:undo-own-ops`, plus two-tab manual QA with an agent writing during a designer edit on the same artboard.
- **Not in M2A:** normalized storage (3.2) stays in Phase 3.
- **Commit:** `feat(sync): designer and agent can edit one artboard at the same time`

### A.6 One command to connect — S (design-files spec section 7; part of 5.9)
- **Do:** `npx studio-os connect` writes the MCP configuration for Claude Code, Codex and Cursor with a project-bound token that expires, plus `doctor` and `uninstall`. The plugin skill teaches the loop: `get_selection`, `get_design_brief`, write, `get_render`.
- **Gate:** `proof:connect`, against temporary directories.
- **Commit:** `feat(connect): one command connects an agent to a project`

**Order:** A.1, A.2, A.6, A.3, A.5, A.4. The first three are the basics an agent needs. A.3 is where Studio OS does something a plain canvas does not: it tells the agent what the designer's references mean and checks the result.

**M2A exit:** the demo in the milestone table, recorded on a test copy, with Claude Code or Codex.

**Measures:** time from an agent write to the change showing on the open canvas; share of agent writes during a designer edit that lose nothing; MCP tool acknowledgement under 5 s.

---
```

**Verify**: `grep -c "^## 6A. Milestone M2A" docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
prints `1`. `grep -n "^## 6A\|^## 7. Phase 3" docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
shows section 6A on a lower line number than section 7.
`grep -c "^### A\.[1-6] " docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
prints `6`.

### Step 5: Add the proof names

In the proof gate table in section 11, insert this row between the `| 2 |`
row and the `| 3 |` row:

```markdown
| 2A | `presence`, `agent-render`, `agent-brief`, `html-import`, `node-merge`, `undo-own-ops`, `connect` |
```

and change the `| 3 |` row to remove the two names that moved:

```markdown
| 3 | `ops-merge`, `deep-tree-persist`, `migration-v2`, `revisions` |
```

**Verify**: `grep -c '^| 2A | `presence`' docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
prints `1`.

### Step 6: Record the decision in `SESSION.md`

1. Under `## Last updated`, add a new first paragraph:

   ```
   2026-11-14: Nick moved agent fluency ahead of M3. The master plan has a new milestone, M2A "With the agent" (section 6A): selection and presence both ways, a render and a canvas link for agents, the brief out and a checked design in, HTML in, editing one artboard together, and one command to connect.
   ```

2. On the line that begins `- **Nick's go-ahead (2026-11-06):**`, add this
   sentence at the end of the line:

   ` **Amended 2026-11-14:** after M2 comes M2A (master plan section 6A), then M3 to M6.`

3. On the line that begins `- **Next:**`, add this sentence at the end of
   the line:

   ` After the open M2 pull requests land, the next milestone is M2A, not M3. Its prerequisites are listed at the top of section 6A.`

**Verify**: `npm run proof:session-continuity` exits 0.
`grep -c "M2A" SESSION.md` prints at least `3`.

## Test plan

- No tests. The checks are the greps above and the continuity proof.

## Done criteria

ALL must hold:

- [ ] The master plan has one `## Amendment, 2026-11-14` heading, one `**M2A**` milestone row, one `## 6A.` section with six `### A.` tasks, and one `| 2A |` proof row
- [ ] Section 6A sits between the end of Phase 2 and `## 7. Phase 3`
- [ ] `npm run proof:session-continuity` exits 0
- [ ] `git status --short` lists only the two in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- An anchor line does not match its excerpt.
- The master plan already contains "M2A" or an amendment dated 2026-11-14.
- You are asked, or feel inclined, to edit the task text of 3.1 to 3.6, 5.5
  or 5.9. Their remaining scope is described in the amendment instead.
- `npm run proof:session-continuity` fails.

## Maintenance notes

- **This plan records a decision. It builds nothing.** Each M2A task needs
  its spec and its own executor plan before work starts. None of those are
  written yet, apart from `plans/007` for A.3.
- **Section numbering.** "6A" avoids renumbering sections 7 to 15 and every
  cross-reference to them.
- **The traceability table in section 12** still maps findings to the
  original task numbers. That stays correct, because M2A delivers slices of
  those same tasks.
- **Comparison with other tools.** Section 1.5's table was compiled in
  September 2026 and says to re-verify before any marketing claim. Nothing
  in M2A depends on it.
- Reviewer: confirm that no original task text changed, and that the order
  line reads A.1, A.2, A.6, A.3, A.5, A.4.
