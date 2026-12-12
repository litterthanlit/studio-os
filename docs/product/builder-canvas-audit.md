# The Builder Canvas · Founder and product architecture audit

**Build software visually — with the coding agent you already love.**

Filed 12 December 2026. This review preserves the findings at [PR #155, `dafb073`](https://github.com/litterthanlit/studio-os/commit/dafb073) and explains the product decisions through [PR #161, `e61f1bd`](https://github.com/litterthanlit/studio-os/commit/e61f1bd). [AGENTS.md](../../AGENTS.md) is the sole engineering handoff.

## Who the builder is

Our first customer already has a working web app, a repo and a coding agent. They use Claude Code, Codex or Cursor. They can ask for changes faster than they can decide which changes deserve to ship. They may have no designer on the team.

Consider a founder improving a signed-in billing dashboard. Customers miss overdue invoices. The founder wants to see whether to emphasize a table, a summary or a split view. They need all three to use the same data and keep the existing permissions and filters. Reviewing each version separately means losing sight of the previous one.

**The visual decision is the fundamental unit of Studio OS.** The builder decides what should ship. Their coding agent changes the source. Four layers should work from the same decision.

| Layer | What it should do for the billing dashboard |
| --- | --- |
| Builder Canvas | Show the current screen beside alternatives. Let the builder combine B’s summary with A’s filter and approve the result. |
| AI Design Director | Explain why putting overdue invoices first helps collections staff and how much space that costs the cash forecast. |
| Design Memory | Retain the approved version and the builder’s reasons under their control. A future agent should know why the table stayed dense. |
| Verification | Compare the running implementation with that exact approval using the same account state, data and viewport. Flag any behavior that still needs testing. |

A builder can inspect one change inside a compatible agent or open the full canvas to combine options across screens. Both surfaces should preserve the same decision and show whether the agent acknowledged it.

## 1. What the builder loop actually did at PR #155

### Connect the repo and bring in screens

The read-only GitHub connection, public import and folder upload gave agents useful context. Static analysis found routes, components, fonts and tokens. Agents could inspect files at the synced GitHub revision. That revision could differ from both the deployed site and the builder’s uncommitted work.

Hosted capture ran Chromium against public HTTPS pages, selected up to six static paths and attempted a desktop screenshot plus an editable DesignNode reconstruction. Re-sync used a tree hash to protect manual edits. The onboarding proof exercised real browser rendering and extraction.

The hardest screens were the least accessible. Login walls produced no screenshot. Hosted capture could not reach a builder’s localhost. Dynamic routes, populated dialogs and error states needed someone to reproduce the state. A screenshot could survive a failed editable import. An editable reconstruction still lacked the running app’s providers, behavior and live data.

[Repo analysis](../../lib/repo/analyze-github.ts) · [Path selection](../../lib/repo/capture-paths.ts) · [Browser capture](../../lib/repo/capture-pages.ts) · [Re-sync](../../lib/repo/resync-project.ts)

### Supply taste and references

The engine could measure palette, grid and type, interpret regions, assign roles, surface conflicts and combine explicit preferences with learned rules. A builder could ask for the density of one reference and the typography of another while retaining their product colors.

The first-run problem was more fundamental. The same collection held examples of the existing product and examples of where the builder wanted to take it. In a controlled fixture at PR #155, six imported pages followed by three default-weight inspiration images produced these results.

| Observation | Result at PR #155 |
| --- | --- |
| References listed in the brief | 9 |
| Default MCP image selection | 4 imported pages, zero inspirations |
| Engine perception | 6 imported pages, zero inspirations |
| Fresh extraction calls in a separate repo-seeded compile check | 0 |

Static analysis assigned a starter profile with assumptions such as balanced density and a confidence of 0.85. It could suppress extraction. Lightweight tagging in the editor and reading a stored MCP brief were separate from analyzing fresh images. A builder could supply the right references and still have the wrong images steer the work.

**Follow-up through PR #160.** [PR #158](https://github.com/litterthanlit/studio-os/pull/158) prioritized inspiration over untouched captures. All three inspiration images now reach MCP selection, perception and the single-screen prompt in that regression case. [PR #160](https://github.com/litterthanlit/studio-os/pull/160) made the repo seed a fallback. Generation can extract fresh taste, and the MCP brief reports analysis status and coverage. Reading the brief alone still makes no model call. Five targeted offline suites passed. Visual preference remains unproven.

[Selection](../../lib/canvas/reference-selection.ts) · [Intent](../../lib/intent/brief.ts) · [Taste compilation](../../lib/engine/steps/compileTaste.ts) · [Coverage](../../lib/engine/reference-taste.ts)

### Compare options and make a decision

Brainstorm was the strongest part of the product. An agent could place up to four alternatives together. The builder could sketch, comment, pick an option in a particular round and keep refining it. “B’s summary with A’s filter, keep our navigation” is a precise instruction when everyone can see A and B.

The handoff still depended on the host. A connection could mean a valid grant. A direction could sit in a queue. Compatible embedded hosts could relay a pick, while a terminal agent might need to call `get_directions`. A builder needs to know whether the agent actually received and understood the decision.

There was also a mismatch between what the human and the agent saw. Sandboxed snippets could run React and browser-compatible dependencies. They stripped stylesheet side-effect imports and lacked a general resolver for repo-local modules. A live URL could show localhost when the browser permitted embedding. The agent’s spatial snapshot represented a CodeItem with escaped source text. It could miss the actual pixels the builder marked up.

[Brainstorm panel](../../app/canvas-v1/components/BrainstormPanel.tsx) · [MCP tools](../../lib/agent/mcp-tool-registry.ts) · [Preview imports](../../lib/canvas/code-preview-doc.ts) · [Spatial snapshots](../../lib/render/canvas-snapshot.ts)

### Implement and verify

Exported TSX, node IDs, selection and revision diffs helped an agent follow a design. The agent still had to map a generated node onto the right existing component and preserve application behavior. A pick recorded intent. It did not apply a patch.

Implementation review was worth bringing forward. In the proof, a missing button was caught even though only 0.5% of the screen differed. Review required a supplied screenshot and a DesignNode artboard. A selected live preview had no equivalent baseline. Visual similarity alone cannot prove that a filter works, permissions survived or conversion improved.

[Screen export](../../app/api/agent/screen-design/route.ts) · [Implementation review](../../lib/verify/impl-review.ts) · [Missing-control proof](../../scripts/impl-review-proof.ts)

### What remained open at PR #161

[PR #161](https://github.com/litterthanlit/studio-os/pull/161) improved canvas layout performance, save reliability and reference batching. A saved pick can still point to editable content. Review still reads the [current artboard](../../app/api/agent/review-implementation/route.ts). If the builder edits it tomorrow, the team needs a way to recover exactly what they approved today.

## 2. Why open Studio instead of pasting three screenshots?

For a one-off styling change, pasting them into the coding agent may be faster. Studio has to earn the extra step on decisions where comparison matters.

**The first promise is to help a builder choose and ship one better screen in their real product.** The difference becomes clear when the builder says “B, but with A’s filter.” The proposed handoff is **Selected → Approved → Implemented → Verified**. Selecting B invites refinement. Approval freezes the visible combination, annotations and a description of the screen state. The agent links its code revision to that approval. A fresh capture shows whether the running result matches. A stale baseline or incomplete coverage of the approved area leaves verification open.

The [November 7 benchmark](../../benchmark-results/v2-2026-11-07-all/report.md) reported five Studio wins, seven raw HTML wins and two ties across 14 briefs. Its 43% score counted ties as half. Ten raw JSON failures distorted the separate DesignNode comparison. This small, historical, model-judged study did not test a builder using their usual agent on their own app.

## 3. What could last 12–24 months

Models will improve at generating layouts and interpreting screenshots. The durable opportunity is a visual history of real application states, the tradeoffs the builder accepted and the revisions that implemented them. A new agent should be able to recover why the billing table stayed dense, which mobile behavior was approved and which screens a shared component change affected.

The Director should ask before generalizing from a choice. The builder might have selected B because it was cheaper to implement. A letter alone tells us nothing about their taste in typography.

Studio already has a [visual repair loop](../../lib/canvas/visual-loop-v3.ts) for generated screens. An external agent can [present options](../../app/api/agent/canvas/route.ts) without going through it. Test whether critique improves a real decision across those paths before investing in another generation system. An embedded comparison may be enough for some decisions. Time spent on an infinite canvas is a poor success measure.

## 4. What to stop expanding

The review recommended pausing motion authoring (#108), vector construction (#109), advanced gradients (#110), shader tooling (#118), layout precision features (#137) and successive toolbar redesigns. Preserve existing functionality. Put selection, references, sketching, discussion, comparison and review within easy reach. Reveal detailed typography, layers, variables and export controls when the task needs them.

Keep investing in reliability, responsive fidelity, capture and agent interoperability. A lost edit or an agent reviewing the wrong screen undermines the whole decision.

## 5. How to test the bet

Recruit ten builders now. After the trust and capture fixes land, watch them work on real localhost and signed-in screens. Keep credentials local and let builders review each capture before sharing. Compare Studio with their usual workflow, including browser-capable agents. Record the first point each builder needs help. Count embedded and full-canvas sessions equally.

- **Explore → choose → implement → verify.** Start with a real screen and at least two alternatives. Follow the choice through approval, code change and confirming capture. The provisional threshold is four of ten builders returning voluntarily for a second distinct, completed decision within 14 days of their first session.
- **Implement → inspect → verify.** Start with a change the agent already made. Inspect one result against an existing approval, or capture the builder’s first review as a new baseline. A new baseline alone cannot prove a match. Track completed reviews and voluntary repeats separately from the exploration threshold.

The original review combined source inspection, 15 targeted proof suites and controlled fixtures. It did not include a live authenticated production session with a coding agent, a new paid-model benchmark or evidence of customer retention.
