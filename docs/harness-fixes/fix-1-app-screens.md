# Harness fix 1: app screens are reliable

Benchmark v2 (2026-11-06) lost most app cases to raw Sonnet for reasons that had nothing to do with taste: DD-1 and DD-2 produced no screens on the first pass, most app prompts ended `partial` at the 300 s cap, and CC-1 shipped a header over an empty body.

## What changed

- **One screen per serverless invocation.** An engine run that generates a screen set now plans, generates one screen, saves its progress on the `generate` step (`ScreenSetProgress`: plan, screens, attempts, failure reasons) and hands the rest to a fresh invocation: `POST /api/engine/runs/:id { action: "continue", token }`. The request carries the caller's own `Authorization` and cookies (plus the Vercel protection bypass when present), so the next invocation acts as the same user. The token is one-time: a duplicate hand-off gets 409. No Convex schema change: the run row already stores a checkpoint on a running step.
- **When the self-hand-off is refused.** Vercel refuses a function calling its own deployment more than about 5 hops deep (`508 INFINITE_LOOP_DETECTED`; the first benchmark run lost DD-1 and DD-2 to it). The run then keeps its token and waits (`continuation-waiting`), and the editor following it posts the continuation itself after 20 s without progress, so the chain starts again from the browser. A run nobody continues for 15 minutes is marked failed on its next read and can be resumed from its saved progress.
- **Retries with a reason.** A screen gets two attempts. Invalid trees, empty bodies and model errors are retried once with the rejection reason in the prompt; a screen that fails twice is listed in `missingScreenIds` and its reason is kept on the checkpoint (and logged in production as a warning: reason only).
- **Output budget.** Live QA showed a members-table screen cut off at the 16k output-token cap on both attempts. Every screen prompt now caps tables and lists at 5–8 representative rows, and a truncated screen is retried with a compact-tree note (≤ 5 rows, ~120 nodes, short ids, no default styles).
- **Single pages retry a malformed answer.** The single-page generator failed the run on one unparseable model answer (the first fix-1 benchmark rerun lost ED-1 to "JSON parse failed"). An empty, malformed, truncated-beyond-repair or invalid base answer is now retried once when at least 120 s of the run remain.
- **Single pages retry an empty body too.** The fix-1 benchmark rerun reproduced CC-1's shape on the single-page path: both variants were a header over an empty body. The verify step caught it, so it was recorded as a harness failure instead of shipping a blank page. The likely cause: the checkout page runs past the 16k output cap, and truncation recovery keeps only the sections that completed, which is the header. A base answer with an empty body is now retried once and told why. When the answer was cut off, the retry is also told to be compact.
- **Empty bodies fail.** `lib/verify/empty-body.ts`: a screen with no content at all, or a shell (nodes named header, nav, tab bar, sidebar, footer…, depth 1–3) framing fewer than 3 content nodes (text with words, images, buttons), has an empty body. A page with no shell is never flagged: sparse is a design choice. The generator rejects such screens, the engine's verify step fails a run with no usable tree, and the scan has an `empty-body` check (error) for the verification strip.
- **Proof fixtures.** The agent-runs and model-telemetry proofs used stub screens that were exactly this shape (a sidebar over an empty or one-title body); they now have real bodies. agent-runs expects 4 `screen-failed` rows for 2 failed screens (two attempts each).
- **Waits follow the row, not the clock.** The editor (`waitForEngineRun`) and QA/benchmark polling (`scripts/qa/editor.ts`) give up only when the run row stops changing for longer than one invocation (320 s / 330 s). QA polling also stops on `partial` (it used to wait out the full 330 s).
- **Agents unchanged in shape.** MCP runs execute the pipeline in-process with no continuation, so they still generate until the deadline and report the rest missing (now with retries). Moving them onto continuations is a follow-up.

## Proof

`npm run proof:screen-set-continuation` runs the real generator and pipeline against a stubbed Anthropic endpoint: four invocations for three screens plus one retry (at most one screen each), the empty screen retried with its reason, duplicate token refused, a twice-failed screen reported missing with why, agents finishing in one call, verify failing an empty-body page.

## Reproduction note

The CC-1 tree from the original run was never saved. The rerun on 2026-11-06 did **not** reproduce the empty body: it produced a full Cart screen and still lost (intent 3.5 vs 9.5), because the brief "a checkout page" was routed to a multi-screen set and the benchmark judges only the first screen. That routing question is recorded for a later fix; this fix guards the empty-body shape with the synthetic tree in the proof.

## Benchmark rerun (2026-11-07, main + #35 + #36 + this fix at 512a770)

Results are in `benchmark-results/v2-2026-11-07-fix1/`: 13 judged cases. DD-2 is missing because its judge call returned no JSON.

| | Baseline (2026-11-06) | With fix 1 |
|---|---|---|
| Harnessed / raw / ties | 2 / 10 / 2 (n = 14) | 2 / 10 / 1 (n = 13) |
| Harnessed win rate | 21% (CI 4–43%) | 19% (CI 0–42%) |
| Swap-consistent | 86% | 92% |
| Cases where the harness produced nothing usable | DD-1, DD-2 (no screens) | CC-1 (header over empty body, caught by verify) |

What changed and what didn't:
- **Reliability improved.** DD-1 and DD-2 now produce full screen sets that are judged on their merits instead of producing nothing. DD-1 still lost, at confidence 0.75. The cost is time: DD-1 took 27 minutes, because table screens truncate on the first attempt and each truncation costs a retry.
- **Quality didn't move.** Raw still wins on originality in every case (harnessed 4.5–7.5, raw 7–9). Fixes 3 and 4 target that.
- **CC-1** reproduced the empty body on the single-page path. The verify check stopped it from shipping. The single-page retry above is the follow-up, and it isn't in this run.
- **The win-rate difference is noise.** With n = 13–14, the confidence intervals overlap almost completely.
