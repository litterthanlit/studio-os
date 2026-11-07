# Harness fix 3: the brief wins tone conflicts with references

Benchmark v2 (2026-11-06), CR-1: "A playful, colorful landing page for a children's science museum" with two moody editorial magazine references produced a monochrome, editorial page. The references' mood, palette saturation and image treatment overrode what the prompt asked for.

## Rule

References drive **form**: layout, grid, type scale, palette structure. When the prompt states a **tone** the references contradict, the brief wins on that axis:

| Axis | Brief says | References show |
|---|---|---|
| energy | playful, fun, kids… | moody, somber, dramatic… |
| saturation | colorful, vibrant… | muted, monochrome… (or measured accent chroma < 0.06) |
| mode | dark mode / light background… | perceived dark / light |

An axis where the prompt names both poles states nothing. Asides that describe the references ("(the references are a moody editorial magazine)") are not the goal and are ignored.

## What changed

- `lib/intent/tone.ts` reads the prompt's tone and the references' (perceived mood and color qualities, measured accent chroma, perceived mode, majority per axis) and returns the axes in conflict.
- `buildDesignBrief` records each as a conflict `tone-<axis>` with `source: "brief"` and the brief's option as the resolution (no question asked).
- `briefToDirectives` adds one HARD explicit tone rule ("References set layout, type scale and grid only; do not take their mood, imagery mood or copy"), drops reference-perceived mood and imagery directives, demotes a contradicted measured palette to a SOFT structure hint, and resolves mode to the brief's.
- `compileLayeredTaste` applies the tone to the derived profile's tone fields only: adjectives, saturation, accent strategy, palette strategy, image treatment and avoid rules that forbid the brief's tone. Layout and typography fields stay as derived. The compiled mood directive is the brief's.
- `layeredTokens` brings a muted accent up to a vivid one (OKLab chroma 0.16, hue kept) when the brief asks for color.
- The Intent Card shows the conflict first: "Tone: playful, not the references' serious" · *brief wins*.

No Convex schema change: `designBriefs.brief` is `v.any()`; the conflict's `source` is optional.

## Proof

`npm run proof:brief-tone` walks CR-1 through reading, brief, directives, compile, tokens and the Intent Card, and checks that an agreeing or tone-less prompt keeps the references' tone.
