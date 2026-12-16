# SESSION.md — coding-agent continuity

Read this file first. Do not start from `extensions/cursor/`. That folder is the live MCP plugin for editing user canvases, not the architecture guide and not session memory.

This repo has no external project-memory service. Continuity for the next coding agent is **this file**, committed with the work.

## Last updated

2026-12-16 — Canvas persistence, editing, export, accessibility and generation fixes on the local work branch.

## Resume point

The editor now protects mobile screen sets and local drafts, queues edits made during saves, limits retries and skips document hashing on pan and selection. Nested layer edits, inline text, code inspection, responsive exports and waitlist focus have regression checks, and generation requests only the variants each caller uses. See [VERIFY.md](docs/VERIFY.md) for the new checks and the remaining live verification of signed-in Convex sync, model calls and email delivery. The [master plan](docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md) still resumes at M0 in the lane order of §3, with one commit and proof gate per task. Check existing branches and PRs for tasks already assigned on 2026-09-23, and get Nick's sign-off before later milestones.

## Product

Studio OS is a **design harness**: references → taste extraction → HARD/SOFT/AVOID directives → V6 DesignNode JSON → infinite canvas. Benchmark: raw 5/10, harnessed 9/10, delta +4. Treat that as historical: it comes from a text-summary scorer graded against the same taste profile, one editorial set. Benchmark v2 in the master plan (task 2.5) replaces it. Debut is already shipped.

## Invariants

- Debut is shipped — do not reopen or rebuild it
- Do not rebuild PageNode / V5
- Do not invent canvas / digest / attn surfaces
- Do not skip proof gates that already exist
- Convex is truth; localStorage is cache only

## Where to read (in order)

1. `SESSION.md` (this file) — resume, invariants, canonical paths
2. `CLAUDE.md` — commands, DesignNode, file map, design system
3. `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md` — current program: milestones, tasks, proof gates
4. `AGENTS.md` — roles (CEO / COO / Creative Director / QA) after the resume is clear
5. `extensions/cursor/` — only when installing or debugging the live MCP plugin

## Architecture

Do not re-learn this from the plugin folder.

The live editor uses `UnifiedCanvasPage` → `UnifiedCanvasView`. Code items live in `UnifiedCanvasState.items` with `kind: "code"` and have no DesignNode tree. The agent operations are `add_code_item`, `patch_code` and `get_code`. Signed-in agents and the editor share one `canvasDocuments` row and revision counter. The editor resets undo history on remote load and waits eight seconds after the last content change to save. See [VERIFY.md](docs/VERIFY.md) for snapshot policy, agent presence and conflict handling.

- **V6 DesignNode** (`frame | text | image | button | divider`): `lib/canvas/design-node.ts`
- **Canvas state + reducer:** `lib/canvas/unified-canvas-state.ts`, `lib/canvas/canvas-reducer.ts`
- **Renderer:** `app/canvas-v1/components/ComposeDocumentViewV6.tsx`
- **Convex canvas:** `convex/schema.ts` (`canvasDocuments`), `convex/projects.ts` (`persistCanvasState` via `loadCanvas` / `saveCanvas` / agent saves), dirty-only writes in `lib/canvas/canvas-save-policy.ts`, shared write helpers in `lib/canvas/canvas-document.ts`, signed-in reconcile in `lib/canvas/canvas-convex-sync.ts`, agent presence in `lib/canvas/agent-presence.ts`
- **Taste → gen:** `app/api/taste/extract/route.ts` → `lib/canvas/directive-compiler.ts` → `lib/canvas/design-tree-prompt.ts` → `lib/canvas/generate-design-core.ts`
- **Plugin (product MCP, not coding-agent memory):** `extensions/cursor/README.md`

## Canonical paths

Paths the next agent should open instead of rediscovering the tree from `extensions/cursor/`:

- `SESSION.md`
- `CLAUDE.md`
- `docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`
- `docs/superpowers/plans/2026-09-22-architecture-review-design-brain.md`
- `AGENTS.md`
- `README.md`
- `package.json`
- `convex/schema.ts`
- `convex/projects.ts`
- `lib/canvas/design-node.ts`
- `lib/canvas/unified-canvas-state.ts`
- `lib/canvas/canvas-reducer.ts`
- `lib/canvas/canvas-context.tsx`
- `lib/canvas/canvas-convex-sync.ts`
- `lib/canvas/canvas-document.ts`
- `lib/canvas/canvas-save-policy.ts`
- `lib/canvas/canvas-content-hash.ts`
- `lib/canvas/agent-presence.ts`
- `app/canvas-v1/components/AgentCanvasPresence.tsx`
- `app/canvas-v1/components/CanvasCode.tsx`
- `lib/agent/canvas-agent-ops.ts`
- `app/api/agent/canvas/route.ts`
- `docs/VERIFY.md`
- `lib/canvas/directive-compiler.ts`
- `lib/canvas/design-tree-prompt.ts`
- `lib/canvas/generate-design-core.ts`
- `lib/project-store.ts`
- `app/canvas-v1/components/ComposeDocumentViewV6.tsx`
- `extensions/cursor/README.md`

## Plugin vs coding agents

`extensions/cursor/` is a thin Agent/Cursor plugin: remote MCP URL + `STUDIO_OS_API_TOKEN`. Use it to list projects, read compact canvas state, and patch DesignNodes on a live Studio OS project.

Do **not** use it as:

- the codebase map
- session memory
- a substitute for `CLAUDE.md` / this file

## Proof

```bash
npm run proof:session-continuity
```

That gate fails if this file drifts (missing sections, dead canonical paths, or entry docs that no longer point here). When you touch canvas sync, agent MCP, taste, export, code items, or agent presence, also run the matching `proof:*` script in `package.json` (`proof:convex-canvas-sync`, `proof:canvas-save-throttle`, `proof:code-on-canvas`, `proof:agent-presence`).

## How to update this file

End of any session that lands work or changes the resume:

1. Set **Last updated**
2. Rewrite **Resume point** in 2–5 sentences (what landed, what is next, what is blocked)
3. Keep **Invariants** unless Nick changes them
4. Add or remove **Canonical paths** when those files move
5. Run `npm run proof:session-continuity`
6. Commit `SESSION.md` with the work
