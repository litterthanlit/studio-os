# Plan 007 (design spike): Specify and prototype "agent-authored designs", where the user's own coding agent writes the design and Studio OS supplies the brief and the checks

> **Executor instructions**: This is a design spike, not a feature build. Its
> output is a written spec, a small offline prototype and measurements. It
> must not change any product behaviour. Follow the steps in order, run every
> verification command, and stop at the STOP conditions. When done, update
> the status row for this plan in `plans/README.md`, unless a reviewer
> dispatched you and told you they maintain the index.
>
> **Drift check (run first)**: `git diff --stat 3ccda8b..HEAD -- lib/canvas/design-tree-prompt.ts lib/canvas/generate-design-core.ts lib/engine/pipeline.ts lib/engine/types.ts lib/agent/mcp-tool-registry.ts lib/agent/canvas-agent-ops.ts lib/canvas/design-tree-validator.ts`
> These files are read, not modified. If they changed, re-read them and use
> the live code in the spec. Several unmerged branches
> (`claude/harness-fix-*`, `claude/m2-verify-harness-fixes-uwgm2v`) change
> `generate-design-core.ts`, `design-tree-prompt.ts` and
> `mcp-tool-registry.ts`. If they have merged, that is expected, not a STOP.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW (no product code changes)
- **Depends on**: none to run the spike. Building the feature afterwards depends on plan 005 and on sanitising agent-written trees (see "Constraints the spec must state").
- **Category**: direction
- **Planned at**: commit `3ccda8b`, 2026-11-13

## Why this matters

The founder's goal is that a designer working in Claude Code or Codex can
design with their own agent, on their own agent subscription, and see the
result on the Studio OS canvas. Today an external agent has two options.
It can call `generate_screen`, which runs Studio OS's own model pipeline on
the operator's API key. Or it can write a DesignNode tree itself with
`write_canvas`, in which case it works blind: it receives the raw taste
profile and tokens, but not the compiled directives, the design brief, the
DesignNode schema or the generation rules, and its tree skips the taste gate
and media resolution.

"Agent-authored" is the missing third option: Studio OS does the reference
understanding and hands the agent a brief; the agent's model writes the tree;
Studio OS validates it, checks it against the taste gate, renders it and
places it on the canvas. The generation tokens are then paid by the user's
agent. This spike answers whether that is workable and what exactly to build,
before any tool is added.

## Current state

All line numbers are for commit `3ccda8b`.

- **The prompt builder is already a pure function** that returns the two
  halves of the generation prompt:

  ```ts
  // lib/canvas/design-tree-prompt.ts:729-745
  export function buildDesignTreePromptParts(
    tokens: DesignSystemTokens,
    prompt: string,
    siteName: string,
    options?: {
      variantMode?: VariantMode;
      tasteProfile?: TasteProfile | null;
      intentProfile?: IntentProfile | null;
      knobVector?: DesignKnobVector;
      fidelityMode?: FidelityMode;
      compositionBlueprint?: string;
      compositionContext?: string;
      breakpoint?: "desktop" | "mobile";
      /** Layered taste (1.5): measured + learned directives with provenance. */
      layeredTaste?: LayeredTaste | null;
    }
  ): DesignTreePromptParts {
  ```

  `prefix` is the stable part (DesignNode schema and generation rules).
  `suffix` is the per-request part (brief, directives, knobs, tokens).

- **How the hosted pipeline assembles its inputs**
  (`lib/canvas/generate-design-core.ts:355-406`):

  ```ts
  const intentProfile = await resolveIntentProfile({ prompt, siteType, classification: intentClassification, references: buildIntentReferences({ ... }) });
  ...
  compositionBlueprint = buildCompositionBlueprint({ compositions: cappedCompositionData, fidelityMode: resolvedFidelityMode });
  ...
  const knobVector = deriveDesignKnobs({ tasteProfile: tasteProfile ?? null, ...layeredKnobOptions(layeredTaste), intentProfile, compositionData: cappedCompositionData, compositionBlueprint, fidelityMode: resolvedFidelityMode });

  const designPromptParts = buildDesignTreePromptParts(tokens, prompt, resolvedSiteName, {
    variantMode: "safe",
    tasteProfile: tasteProfile ?? null,
    layeredTaste,
    intentProfile,
    knobVector,
    fidelityMode: resolvedFidelityMode,
    compositionBlueprint,
    compositionContext: cappedCompositionContext,
  });
  ...
  const referenceImageBlocks = labeledReferenceBlocks(cappedReferenceUrls.slice(0, 4), references);
  ```

  Note the `.slice(0, 4)`: at most four reference images reach the
  generating model.

- **Where those inputs come from.** The engine pipeline runs seven steps in
  order:

  ```ts
  // lib/engine/pipeline.ts:28
  const STEPS = [resolveAssets, analyzeReferences, buildBrief, compileTaste, generate, verify, persist] as EngineStep<EngineStepKey>[];
  ```

  After `compileTaste` it has checkpointed everything the prompt needs
  (`lib/engine/types.ts:92-111`): `BriefCheckpoint` (brief, `directives`,
  `intentProfile`, `intentClassification`, `kind`, `breakpoint`) and
  `TasteCheckpoint` (`tasteProfile`, `designTokens`, `compositionData`,
  `layered`). The first four steps make vision-model calls on the operator's
  key and cache per reference. `executePipeline` (`lib/engine/pipeline.ts:182`)
  has no option to stop after a given step.

- **What happens to a model's tree in the hosted pipeline**, in order:
  `parseDesignNodeResponse` (`lib/canvas/generate-design-core.ts:133`),
  `validateAndNormalizeDesignTree`
  (`lib/canvas/design-tree-validator.ts:322`), `resolveDesignMediaUrls`
  (`lib/canvas/design-media-resolver.ts:73`, needs the stock-photo API key and
  network), `evaluateV6TasteGate` (`lib/canvas/generate-design-core.ts:151`)
  and `repairDesignNodeTaste`
  (`lib/canvas/design-node-taste-validator.ts:287`). Then optional passes: a
  taste retry, a render-and-judge refine loop, and variant derivation.

- **What happens to an agent's tree today**
  (`lib/agent/canvas-agent-ops.ts:248-304`): `add_artboard` and
  `replace_artboard_tree` call only `validateAndNormalizeDesignTree`. No media
  resolution, no taste gate. The validator silently drops any node without a
  string `id`, a string `name` and a valid `type`
  (`lib/canvas/design-tree-validator.ts:58-64`), and the operation is still
  reported as applied. New artboards get a fixed height of 900
  (`canvas-agent-ops.ts:269`).

- **Rendering exists server-side.** `lib/render/render.ts:181` exports
  `renderDesignTree(tree, viewport)` and `:196` `tryRenderDesignTree`. No MCP
  tool exposes a render to agents, and no tool returns a link to the canvas.

- **MCP tools are registered in one file**, `lib/agent/mcp-tool-registry.ts`
  (19 tools). Each tool is a thin proxy that posts to an `/api/agent/*` route.
  It is a hotspot file: this spike must not edit it.

- **The master plan already names related tools.** Task 5.9 ("MCP v2 + auth",
  milestone M5) lists `get_brief`, `get_taste`, `get_tokens` and
  `get_state_render`, with typed results and image content
  (`docs/superpowers/plans/2026-09-23-master-plan-design-brain-atlas.md`,
  section 9 and Appendix A). The spec from this spike should say how its
  tools relate to those names.

- **Benchmark context.** The repository's own benchmark compares the hosted
  pipeline ("harness") with the raw model. On the latest recorded run, on an
  unmerged branch, the harness won 43 percent of comparisons (n = 14), below
  the 60 percent gate the plans set. So it is not yet shown that the brief
  makes a model's output better. Measuring that for an external agent is one
  of this spike's outputs.

- Proof and script convention: scripts live in `scripts/`, run with
  `npx tsx`, use `node:assert/strict`, and work offline by mocking model
  calls. `scripts/engine-pipeline-proof.ts` shows how to run the pipeline with
  fake dependencies (`createEngineDeps`, `createMemoryRunStore`,
  `executePipeline`).

- Spec convention: specs live in `docs/superpowers/specs/` and are named
  `YYYY-MM-DD-<slug>.md`. Read
  `docs/superpowers/specs/2026-11-07-design-files-in-repo.md` for the house
  format (status line, numbered sections, an "open questions" section at the
  end).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `npm ci` | exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Spike script | `npx tsx scripts/spikes/agent-design-brief-spike.ts` | prints the measurements table, exit 0 |
| Docs gate | `npm run proof:session-continuity` | exit 0 |

## Scope

**In scope** (the only files you should create or modify):
- `scripts/spikes/agent-design-brief-spike.ts` (create)
- `docs/superpowers/specs/2026-11-13-agent-authored-designs.md` (create)

**Out of scope** (do NOT touch):
- Everything under `lib/`, `app/`, `convex/` and `extensions/`. No new MCP
  tool, no new route, no change to the pipeline. The spike only imports from
  `lib/`.
- `package.json`. The spike script is run directly with `npx tsx` and is not
  registered as a proof, so `proof:all` does not pick it up.
- Any live model call. The spike runs offline.
- `SESSION.md`, `CLAUDE.md`, `AGENTS.md` and the master plan.

## Git workflow

- Branch: `advisor/007-spike-agent-authored-designs`, from `main`.
- One commit: `docs(spec): agent-authored designs, with an offline prototype and measurements`.
- Do NOT push or open a pull request unless the operator instructed it.

## Steps

### Step 1: Read the code paths

Read, in full, the functions named under "Current state":
`buildDesignTreePromptParts`, lines 278-600 of
`lib/canvas/generate-design-core.ts`, `lib/engine/pipeline.ts`,
`lib/engine/steps/compileTaste.ts`, `lib/engine/steps/buildBrief.ts`,
`lib/agent/canvas-agent-ops.ts` lines 239-304, and
`scripts/engine-pipeline-proof.ts`.

**Verify**: you can state, with `file:line`, the exact arguments
`evaluateV6TasteGate` takes and what `repairDesignNodeTaste` returns.

### Step 2: Prototype the brief builder, offline

Create `scripts/spikes/agent-design-brief-spike.ts`. It contains two functions
and a `main` that runs them on fixtures and prints measurements.

`buildAgentDesignBrief(input)`: given a prompt, a site name, a
`BriefCheckpoint` and a `TasteCheckpoint`, produce

```ts
{
  schemaAndRules: string;   // DesignTreePromptParts.prefix
  brief: string;            // DesignTreePromptParts.suffix
  references: Array<{ label: string; url: string }>;
  sizes: { schemaAndRulesChars: number; briefChars: number };
}
```

by calling the same builders the hosted pipeline calls at
`generate-design-core.ts:355-406` (`deriveDesignKnobs`,
`buildCompositionBlueprint`, `buildDesignTreePromptParts`). Reuse the
`intentProfile` from the `BriefCheckpoint`; do not call a model.

`finalizeAgentDesign(tree, context)`: run an agent-supplied tree through
`validateAndNormalizeDesignTree` and `evaluateV6TasteGate`, and return
`{ ok, tree, tasteGate, nodeCountIn, nodeCountOut }`, where the two counts are
the number of nodes before and after validation. Do not call
`resolveDesignMediaUrls` (it needs the network).

Get the two checkpoints by running the engine with fake dependencies, the way
`scripts/engine-pipeline-proof.ts` does, and reading the `buildBrief` and
`compileTaste` checkpoints from the finished run. Use two fixture cases: one
with three references and one with none.

`main` prints, for each case:

| Measurement | How |
|---|---|
| Characters in `schemaAndRules` and in `brief` | `.length` |
| Estimated tokens | characters divided by 4, labelled as an estimate |
| Number of HARD, SOFT and AVOID directives in the brief | count from the layered taste in the checkpoint |
| Number of reference images listed, and how many the hosted pipeline would send | the second is `min(count, 4)` |
| For a valid hand-written fixture tree: taste gate result | from `finalizeAgentDesign` |
| For a fixture tree with one node missing `name`: nodes in, nodes out | shows the silent drop |

**Verify**: `npx tsx scripts/spikes/agent-design-brief-spike.ts` exits 0 and
prints the table for both cases. `npm run typecheck` and `npm run lint` exit 0.

### Step 3: Write the spec

Create `docs/superpowers/specs/2026-11-13-agent-authored-designs.md`. Start
with a status line: `Status: Proposal for Nick. Nothing here is built.` Use
the measurements from Step 2 as evidence, with the command that produced
them. The spec must contain these sections:

1. **What it is**, in five sentences, and how it differs from
   `generate_screen` and from a bare `write_canvas`.
2. **Tool contracts.** Exact input and output shapes for two tools:
   - a tool that returns the brief (working name `get_design_brief`):
     inputs `projectId`, `prompt`, `breakpoint`; output the object from
     Step 2 plus a `briefId`;
   - a tool that accepts a tree (working name `submit_design`): inputs
     `projectId`, `briefId`, `tree`, optional `artboardId` to replace; output
     `{ applied, artboardId, revision, warnings, droppedNodes, tasteGate, canvasUrl, screenshot? }`.
   State how these relate to `get_brief`, `get_taste` and `get_state_render`
   in master plan task 5.9, and recommend whether to reuse those names.
3. **Where the brief comes from.** Two options for running only the first
   four pipeline steps: (a) a `stopAfter` argument on `executePipeline`,
   (b) calling the four step functions directly. Recommend one, with the
   `file:line` evidence for why.
4. **What the server does with a submitted tree**, as an ordered list, with
   each pass marked as free or as a cost to the operator: parse, validate,
   sanitise styles, resolve media, taste gate and repair, deterministic checks
   in `lib/verify/`, render to a screenshot, persist through
   `writeCanvasWithRebase`.
5. **Cost model.** A table with three rows (hosted generation,
   agent-authored, bare `write_canvas`) and columns: model calls paid by the
   operator on a cold run, on a warm run, and who pays for generation. Use the
   pipeline's own call counts: read `lib/engine/steps/*.ts` and count the
   model calls in the first four steps.
6. **Quality: what the agent loses.** Streaming sections onto the canvas, the
   taste retry, the render-and-judge refine loop, and variants. For each, say
   whether the server could still offer it after a submit.
7. **Result size.** From Step 2: whether `schemaAndRules` plus `brief` fits in
   one tool result. If the total is above about 60,000 characters, propose
   serving `schemaAndRules` as a separate, cacheable call or MCP resource.
8. **How to measure whether the brief helps.** Propose a benchmark arm
   "external agent with the brief" against "the same agent without it", using
   the same cases and judge as the existing benchmark. Name the files that
   would change. Do not implement it.
9. **Constraints.** Copy the list under "Constraints the spec must state"
   below and address each one.
10. **Open questions for Nick.** At minimum the five listed below.

**Verify**: the file exists, has all ten numbered sections
(`grep -c "^## " docs/superpowers/specs/2026-11-13-agent-authored-designs.md`
prints at least `10`), and `npm run proof:session-continuity` exits 0.

### Constraints the spec must state

- **Agent-written trees must be sanitised before they render.** Today
  `patch_node` sanitises styles (`sanitizeUserStyle`,
  `lib/canvas/design-tree-validator.ts:497-506`) and `add_artboard` /
  `replace_artboard_tree` do not. The server-side renderer runs with
  JavaScript enabled. A submit tool must not ship before that gap is closed.
- **Dropped nodes must be reported.** The submit result must list node ids the
  validator removed or renamed.
- **Never last-writer-wins over the designer.** Persist through
  `writeCanvasWithRebase` (`lib/agent/canvas-write-rebase.ts`).
- **Rate limits and daily caps apply.** The brief tool makes vision calls on
  the operator's key when references are new. It must count against the caps
  from plan 005.
- **No new canvas surface.** The repository's rules require the owner's
  approval for any new UI surface.

### Open questions the spec must put to the owner

1. **Exposure of the generation rules.** `schemaAndRules` is Studio OS's
   prompt engineering. Returning it to any token holder reveals it. Options:
   return it in full; return the schema only and keep the rules server-side
   as checks; or return it only on a paid plan.
2. **Pricing.** Is agent-authored design included in every plan, with only
   hosted generation metered?
3. **Order of work.** Master plan task 5.9 is in milestone M5. Does this slice
   move ahead of M3 and M4?
4. **References for the agent.** Send image URLs (the stored files are public
   links) or image content inside the tool result? And should the four-image
   cap apply?
5. **Is the benchmark gate a precondition?** The harness has not yet beaten
   the raw model on the repository's own benchmark.

## Test plan

- The spike script is its own check: it must run offline and print the
  measurements.
- No proof is registered. This is deliberate: spike code is not a product
  gate.

## Done criteria

ALL must hold:

- [ ] `npx tsx scripts/spikes/agent-design-brief-spike.ts` exits 0 and prints measurements for both fixture cases
- [ ] `npm run typecheck` and `npm run lint` exit 0
- [ ] The spec exists with the ten sections, and every number in it cites the spike script or a `file:line`
- [ ] `git status --short` lists exactly the two in-scope files
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The checkpoints cannot be produced offline with fake dependencies. Report
  which dependency needs the network.
- `buildDesignTreePromptParts` no longer returns `{ prefix, suffix }`.
- Producing the brief needs a change to any file under `lib/`. Describe the
  change in the spec; do not make it.
- You are tempted to register a tool or add a route "to try it". That is the
  build, not the spike.

## Maintenance notes

- The spike script will go stale as the pipeline changes. Delete it when the
  feature is built or rejected.
- When the feature is built, `lib/agent/mcp-tool-registry.ts` and
  `lib/canvas/generate-design-core.ts` are hotspot files with several
  unmerged branches touching them. Sequence that work after those branches
  land.
- Reviewer: the value of this spike is the measurements and the open
  questions. Check that the spec does not present guesses as measurements.
