# Benchmark v2

Raw frontier model (no harness, one HTML page) vs Studio OS (engine pipeline), judged pairwise by an independent model family in both image orders. Ties count half.

**Harnessed win rate: 21%** (95% bootstrap CI 4%–43%), n = 14: 2 harnessed, 10 raw, 2 ties. Swap-consistent: 86%.

| Category | n | Harnessed | Raw | Ties | Win rate | 95% CI |
|---|---|---|---|---|---|---|
| editorial | 2 | 1 | 1 | 0 | 50% | 0%–100% |
| saas-marketing | 2 | 0 | 2 | 0 | 0% | 0%–0% |
| dense-dashboard | 2 | 0 | 2 | 0 | 0% | 0%–0% |
| crud-forms | 2 | 1 | 1 | 0 | 50% | 0%–100% |
| commerce-checkout | 2 | 0 | 1 | 1 | 25% | 0%–50% |
| mobile-app | 2 | 0 | 1 | 1 | 25% | 0%–50% |
| conflicting-references | 1 | 0 | 1 | 0 | 0% | 0%–0% |
| adverse-state | 1 | 0 | 1 | 0 | 0% | 0%–0% |

| Case | Outcome | Confidence | Note |
|---|---|---|---|
| ED-1 | harnessed | 0.8 | Design 1 delivers the brief with typography-forward hero, large photography, and generous whitespace, all executed with clean craft and a clear primary action.  |
| ED-2 | raw | 0.7 | Both meet the brief with strong openers, bylines, and pull quotes, but Design 2 feels more considered and distinctive, with a cohesive visual concept and excell |
| SM-1 | raw | 0.8 | Design 2 delivers a clearer, more persuasive hero with a real product screenshot, strong pricing section, and polished visual system. Design 1 is clean and read |
| SM-2 | raw | 0.81 | Design 2 fulfills the brief completely with three plans, a thorough comparison table, and a clear FAQ, all with strong visual polish and a focused Pro plan CTA. |
| DD-1 | raw | 1 | (verdict recovered from the run log after a container restart; rationale not kept) |
| DD-2 | raw | 0.99 | (verdict recovered from the run log after a container restart; rationale not kept) |
| CF-1 | raw | 0.89 | (verdict recovered from the run log after a container restart; rationale not kept) |
| CF-2 | harnessed | 0.67 | (verdict recovered from the run log after a container restart; rationale not kept) |
| CC-1 | raw | 1 | Design 2 delivers a complete, polished checkout with shipping address, delivery options, payment, and an order summary styled to a coffee brand. Design 1 is ess |
| CC-2 | tie | 0.25 | (verdict recovered from the run log after a container restart; rationale not kept) |
| MA-1 | raw | 0.7 | (verdict recovered from the run log after a container restart; rationale not kept) |
| MA-2 | tie | 0.25 | Both meet the brief with progress, habits to check off, and a weekly summary. Design 2 is richer and more distinctive with a clear streaks module and polished v |
| CR-1 | raw | 1 | Design 2 delivers a playful, colorful experience with clear CTAs and lively typography that fits a children’s science museum, while still feeling editorially co |
| AS-1 | raw | 0.72 | Both meet the brief with a clear error banner, empty state, and create/ retry actions. Design 2 is more polished and informative while still keeping a clear foc |

Judge–human agreement is not yet established (docs/VERIFY.md); read these numbers next to the agreement report once pairs are labelled.
