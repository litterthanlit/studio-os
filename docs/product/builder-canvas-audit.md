# The Builder Canvas · Founder and product architecture audit

Filed 12 December 2026. This is an edited record of the review of [PR #155 at `dafb073`](https://github.com/litterthanlit/studio-os/commit/dafb073), with a follow-up through [PR #160 at `14b06780`](https://github.com/litterthanlit/studio-os/commit/14b06780). [AGENTS.md](../../AGENTS.md) owns current priorities and engineering instructions. Use this review to understand the decisions behind them.

## Who the builder is

Our first customer already has a working web app, a repo and a coding agent. They use Claude Code, Codex or Cursor. They can ask for changes faster than they can decide which changes deserve to ship. They may have no designer on the team.

Consider a founder improving a signed-in billing dashboard. Customers miss overdue invoices. The founder wants to see whether to emphasize a table, a summary or a split view. They need all three to use the same data and keep the existing permissions and filters. Reviewing each version separately means losing sight of the previous one.

**Studio earns its place when the builder can see the alternatives together, point to the parts worth keeping and check the result in their own app.** The builder owns the decision. Studio brings visual judgment and a record of what was approved. The coding agent owns the source changes.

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

## 2. Why open Studio instead of pasting three screenshots?

For a one-off styling change, pasting them into the coding agent may be faster. Studio has to earn the extra step on decisions where comparison matters.

**The first promise is to help a builder choose and ship one better screen in their real product.** Show the current state and alternatives at the same viewport with comparable data. Preserve the builder’s annotations and choice. Bring the changed app back beside the approval so the builder can accept it or point out what drifted.

The [November 7 benchmark](../../benchmark-results/v2-2026-11-07-all/report.md) reported five Studio wins, seven raw HTML wins and two ties across 14 briefs. Its 43% score counted ties as half. Ten raw JSON failures distorted the separate DesignNode comparison. This small, historical, model-judged study did not test a builder using their usual agent on their own app.

## 3. What could last 12–24 months

Models will improve at generating layouts and interpreting screenshots. The durable opportunity is a visual history of real application states, the tradeoffs the builder accepted and the revisions that implemented them. A new agent should be able to recover why the billing table stayed dense, which mobile behavior was approved and which screens a shared component change affected.

An AI design director belongs inside that workflow. It should identify a problem on the actual screen, explain the evidence, propose distinct alternatives and recommend one with a tradeoff. For the billing example, it might recommend putting overdue invoices first because collections staff act on them daily, while acknowledging the loss of space for cash forecasts. The builder can challenge that assumption. A rejected option may have been too expensive to implement. Treat the reason as evidence before learning a permanent taste preference.

Studio already has a [visual repair loop](../../lib/canvas/visual-loop-v3.ts) for generated screens. An external agent can [present options](../../app/api/agent/canvas/route.ts) without going through it. Test whether critique improves a real decision across those paths before investing in another generation system. An embedded comparison may be enough for some decisions. Time spent on an infinite canvas is a poor success measure.

## 4. What to stop expanding

The review recommended pausing motion authoring (#108), vector construction (#109), advanced gradients (#110), shader tooling (#118), layout precision features (#137) and successive toolbar redesigns. Preserve existing functionality. Put selection, references, sketching, discussion, comparison and review within easy reach. Reveal detailed typography, layers, variables and export controls when the task needs them.

Keep investing in reliability, responsive fidelity, capture and agent interoperability. A lost edit or an agent reviewing the wrong screen undermines the whole decision.

## 5. How to test the bet

1. **Watch ten builders** improve a screen they already intend to ship. Compare their usual agent workflow with Studio. Record the first point they need help, lose context or go back to the terminal. Include signed-in and local apps.
2. **Make the running state repeatable.** Capture a user-approved screen locally, retain route and viewport context and recapture after the agent changes the code. Keep credentials local. A faithful screenshot is useful even when editable reconstruction fails.
3. **Measure voluntary repeat use.** Count builders who complete two distinct decisions in 14 days. Each requires a real screen, at least two alternatives, a pick, a code change and a confirming screenshot. The second use must be self-initiated. Four of ten was a proposed threshold for another investment cycle. No pilot result was established by this audit.

The original review combined source inspection, 15 targeted proof suites and controlled fixtures. It did not include a live authenticated production session with a coding agent, a new paid-model benchmark or evidence of customer retention.
