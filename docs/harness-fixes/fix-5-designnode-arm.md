# Harness fix 5: a third benchmark arm (raw DesignNode)

Benchmark v2 compares the harness (engine pipeline → DesignNode) with raw Sonnet writing one HTML page. When the harness loses, that mixes two costs: what the harness does (brief, taste compile, knobs, grammar, verify) and what the DesignNode format costs (a constrained node model instead of free HTML/CSS).

## The arm

`POST /api/benchmark/raw { mode: "designnode" }` has the same model write a DesignNode tree:
- **prompt:** the same schema prefix the harness uses (`buildDesignTreePromptParts(...).prefix`, cacheable), plus a suffix with only the brief and the viewport (`lib/benchmark/raw-designnode.ts`);
- **no harness:** no intent brief, taste compile, directives, knobs, archetype grammar, tokens, or verify step;
- **only what rendering needs:** the tree is validated (the format's own normalization) and its `photo:` intents are resolved, so it renders like a harnessed tree.

`/api/benchmark/judge` takes `rawTree` with `pairing: "raw-designnode"`. It renders the tree, judges it pairwise and files it for labeling as `<set>:<case>:<runId>.<nonce>:designnode`, with `bSource: "raw-designnode"`.

Both routes sit behind main's benchmark gate (`STUDIO_OS_BENCHMARK_ROUTES=true` and an admin; `lib/benchmark/route-gate.ts`). The raw route takes `mode` `"html"` (default) or `"designnode"` and answers anything else with 400; both modes get the same prompt and reference caps. The judge route checks the raw arm in `parseJudgeInput` (`lib/benchmark/judge-input.ts`): `pairing` is `"raw-html"` (default) or `"raw-designnode"`, with exactly its own field (`rawHtml` or `rawTree`); `rawTree` must be a plain JSON object of at most 512 KB, and it is rendered and stored only after `validateAndNormalizeDesignTree` and `sanitizeTreeStyles` (`prepareCallerTree`). `harnessedTree` takes the same plain-object check, 512 KB cap and preparation (the largest committed benchmark tree is about 28 KB).

## The runner

`npm run benchmark:v2 -- <url>` now judges two pairings per case (`--arms html` skips the new one):
1. harnessed vs raw HTML (the headline, unchanged);
2. harnessed vs raw DesignNode. A raw arm that returns no valid tree counts as a harness win.

The report has a second section, "Harness vs raw DesignNode", with its own win rate, CI, swap consistency and a per-case table showing both pairings. Raw-DesignNode trees and renders are saved next to the others (`*-raw-designnode.json`, `*-raw-designnode.jpg`).

How to read the two pairings together:
- **Harness vs raw DesignNode** measures what the harness adds within the format.
- **The gap between the two pairings** is the format's cost.

## Proof

`proof:benchmark-v2` checks:
- the raw-DesignNode prompt shares the harness's schema prefix and contains none of the harness-only sections (directives, knobs, grammar, intent profile, tokens, bans, examples);
- the raw route calls no brief, taste or verify code;
- a cut-off raw answer keeps its complete sections, as the harness does;
- the raw route's `mode` and the judge's raw arm (pairing, `rawHtml` or `rawTree`, size cap) are checked, and a hostile `rawTree` (a `script` node, a `javascript:` href, a `url(http://127.0.0.1/x)` style) comes out harmless. `security:regression` asserts the same on the route sources.

The `--dry-run` report path renders both pairings.

## Results: all five fixes together (2026-11-07)

Run on the integration test copy (main + #35 + #36 + fixes 1–5, commit cc4fe66). Results: `benchmark-results/v2-2026-11-07-all/`.

### Harness vs raw HTML (headline)

| Run | Harnessed win rate | 95% CI | Wins / losses / ties | Swap-consistent |
|---|---|---|---|---|
| Baseline (M2d) | 21% | 4–43% | — | — |
| Fix 1 only | 19% | 0–42% | 2 / 10 / 1 (1 judge error) | 92% |
| **Fixes 1–5** | **43%** | **18–68%** | **5 / 7 / 2** | 86% |

Cases that moved compared with the fix-1 run: DD-1, CF-1 and CF-2 went from raw to harnessed, ED-2 went from raw to a tie, and DD-2 went from judge error to raw. The other cases kept their outcome. With n = 14 the CIs overlap, so treat this as direction, not proof.

Two losses are harness bugs, fixed after this run:
- **CC-1 (raw, confidence 1.0):** a header over a checkout progress bar and nothing else. The answer was cut off at the token cap, and recovery shipped the two sections the model had finished. Fixed in fix 1 (8e79d13): cut-off answers are now retried compact, and the JSON repair works.
- **CR-1 (raw):** "playful, colorful" came out as a neutral page with the editor's blue accent. Fixed in fix 3 (d15e715): the tone now applies after the reference colors, and the palette gets a second saturated hue.

### Harness vs raw DesignNode: void, rerun pending

The first pass reported 75%, but 10 of 14 raw-DesignNode answers produced no tree and were counted as harness wins. That number is not a measurement. The causes:
1. The route dropped `finish_reason`, so cut-off answers skipped truncation recovery (670657c).
2. The generic JSON repair cannot recover cut-off pretty-printed JSON. The harness avoids it by streaming through the section parser, so the raw arm now uses that parser too (a6f3b6f).

A probe of six raw answers on the fixed route (no judging) produced valid trees for five, up from zero. The one failure (CC-2) was malformed JSON before the cut (`"gap": 4"`), which the harness would also reject. `npm run benchmark:v2 -- <url> --redo-designnode` reruns only these arms against the journaled harnessed trees.

**The rerun is blocked.** The judge's OpenAI account returned `429 You have no credits remaining` partway through the redo.
