# Harness fix 3: the brief wins tone conflicts with references

Benchmark v2 (2026-11-06), CR-1: "A playful, colorful landing page for a children's science museum" with two moody editorial magazine references produced a monochrome, editorial page. The references' mood, palette saturation and image treatment overrode what the prompt asked for.

## Rule

References drive **form**: layout, grid, type scale, palette structure. When the prompt states a **tone** the references contradict, the brief wins on that axis:

| Axis | Brief says | References show |
|---|---|---|
| energy | playful, fun, cheerful… | moody, somber, dramatic… |
| saturation | colorful, vibrant… | muted, monochrome… (or measured accent chroma < 0.06) |
| mode | dark mode / light background… | perceived dark / light |

A tone word describes the design, never the audience, industry or product: "a children's hospital", "a toy store", "a third-party risk platform" or "a luxury hotel" state no tone, so the references keep mood as well as form. The prompt is read as tokens: a word never matches inside a hyphenated compound ("third-party", "fun-run") or a possessive ("Moody's"), and a capitalised word that reads as a name ("Playful Pets", "Calm Screens:") is not a tone. Words that only ever describe a look (playful, moody, monochrome…) count unless a subject noun follows them ("monochrome laser printer"). Words that also describe subjects (fun, serious, elegant, vibrant, neon, muted…) count only where they describe the design: before a design noun ("a fun, friendly landing page", "a calm, minimal feel"), after a verb whose subject is the design ("make it playful and loud", "it should look calm", "tone: serious"), as a whole sentence ("Minimal and serious.") or after "<design noun>," ("Landing page, very elegant."). A list after a label ("Features: fast, secure, quiet") or about the subject ("rooms are calm, quiet") is not a brief. A missed tone is cheaper than a wrong HARD rule.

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

`npm run proof:brief-tone` walks CR-1 through reading, brief, directives, compile, tokens and the Intent Card, and checks that an agreeing or tone-less prompt keeps the references' tone. A table of 71 prompts (46 with no tone: audience, industry and product nouns, hyphenated compounds, attribute lists, names; 25 genuine tone briefs) pins the reading, and the third-party prompt with a refined reference keeps the reference's adjectives and mood with no tone rule.
