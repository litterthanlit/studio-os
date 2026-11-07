# Harness fix 4: looser directives when there are no references

Benchmark v2 (2026-11-06): raw Sonnet scored higher on originality in almost every case, and the judge kept calling harnessed output "clean but generic" or "template-like". Most cases have no references.

## What a prompt-only run was told

With no references and no taste, the compiler emits no directives, but the prompt still carried:

- the archetype grammar with a **complete example page** and "Adapt this composition to match the brief". The archetype itself is only a guess from the prompt, defaulting to `premium-saas`;
- for `premium-saas`, the **Studio OS primitive recipes**: buttons, cards and badges "so output matches the Studio OS primitive library (same hex and radii)", plus a fixed section order;
- `BANNED STRUCTURAL PATTERNS` as hard bans;
- the editor's own default tokens (accent `#4B57DB` on `#FAFAF8`, Geist) presented as the design's tokens.

So every prompt-only design inherited the editor's chrome and a template.

## What changed

A run is **prompt-only** when it has no taste profile, no measured or learned directives and no composition blueprint. For those (`lib/canvas/design-tree-prompt.ts`):

- The archetype grammar becomes a **starting point** ("a guess from the brief, not a template"). Example trees and "adapt" instructions are removed for every archetype; composition rules (rhythm, height and width variation, copy tone) stay. The product grammar is replaced by a short list of patterns to draw on.
- Bans become "patterns to avoid unless the brief asks for them".
- When the tokens are the editor defaults (`isDefaultDesignTokens`), the Design Tokens section is replaced by **Palette and Type (your choice)**. The model chooses an original palette and type pairing for the brief, with body text at 4.5:1. Tokens a designer set are kept.
- Knobs are "a starting guess from the brief alone", and an **Originality With Craft** section asks for one brief-specific decision. Alignment, spacing rhythm, hierarchy, contrast and real copy stay non-negotiable.

Runs with references, taste, learned preferences or a blueprint are unchanged. HARD rules there still come only from measured values (≥ 0.7 confidence) and explicit overrides, per the layered compile.

## Proof

`npm run proof:prompt-only-directives` covers three cases:
- **Prompt-only runs:** all 9 archetype grammars lose their example page and keep their rules. Prompt-only suffixes carry no example, recipes, bans, HARD rules or editor tokens.
- **Designer tokens:** designer-set tokens survive.
- **Runs with taste:** these keep the example, HARD rules, tokens and recipes.

`proof:model-routes` now accepts either token section at the end of the per-request suffix.
