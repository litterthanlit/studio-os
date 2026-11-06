# Harness fix 5: a third benchmark arm (raw DesignNode)

Benchmark v2 compares the harness (engine pipeline → DesignNode) with raw Sonnet writing one HTML page. When the harness loses, that mixes two costs: what the harness does (brief, taste compile, knobs, grammar, verify) and what the DesignNode format costs (a constrained node model instead of free HTML/CSS).

## The arm

`POST /api/benchmark/raw { mode: "designnode" }` has the same model write a DesignNode tree:
- **prompt:** the same schema prefix the harness uses (`buildDesignTreePromptParts(...).prefix`, cacheable), plus a suffix with only the brief and the viewport (`lib/benchmark/raw-designnode.ts`);
- **no harness:** no intent brief, taste compile, directives, knobs, archetype grammar, tokens, or verify step;
- **only what rendering needs:** the tree is validated (the format's own normalization) and its `photo:` intents are resolved, so it renders like a harnessed tree.

`/api/benchmark/judge` takes `rawTree` with `pairing: "raw-designnode"`. It renders the tree, judges it pairwise and files it for labeling as `<set>:<case>:designnode`, with `bSource: "raw-designnode"`.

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
- the raw route calls no brief, taste or verify code.

The `--dry-run` report path renders both pairings.
