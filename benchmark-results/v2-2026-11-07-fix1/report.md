# Benchmark v2

Raw frontier model (no harness, one HTML page) vs Studio OS (engine pipeline), judged pairwise by an independent model family in both image orders. Ties count half.

Harness failures (counted as raw wins): CC-1.

**Harnessed win rate: 19%** (95% bootstrap CI 0%–42%), n = 13: 2 harnessed, 10 raw, 1 ties. Swap-consistent: 92%.

| Category | n | Harnessed | Raw | Ties | Win rate | 95% CI |
|---|---|---|---|---|---|---|
| editorial | 2 | 1 | 1 | 0 | 50% | 0%–100% |
| saas-marketing | 2 | 0 | 2 | 0 | 0% | 0%–0% |
| dense-dashboard | 1 | 0 | 1 | 0 | 0% | 0%–0% |
| crud-forms | 2 | 0 | 2 | 0 | 0% | 0%–0% |
| commerce-checkout | 2 | 1 | 1 | 0 | 50% | 0%–100% |
| mobile-app | 2 | 0 | 1 | 1 | 25% | 0%–50% |
| conflicting-references | 1 | 0 | 1 | 0 | 0% | 0%–0% |
| adverse-state | 1 | 0 | 1 | 0 | 0% | 0%–0% |

| Case | Outcome | Confidence | Note |
|---|---|---|---|
| ED-1 | harnessed | 0.75 | Design 1 feels like an independent fashion magazine: big editorial type, strong hero photography, and generous breathing room with a clear primary CTA. Design 2 |
| ED-2 | raw | 0.74 | Design 2 delivers a refined editorial system with a distinctive typographic voice, strong opening spread, clear pull quotes, and a well-presented byline. Design |
| SM-1 | raw | 0.84 | Design 2 nails the brief with a focused value prop, relevant product mock, strong feature grid, social proof, and a clear pricing teaser, all with excellent pol |
| SM-2 | raw | 0.74 | Both meet the brief with three plans, a comparison and an FAQ. Design 2 shows stronger craft and hierarchy with a distinctive visual style and clearer emphasis  |
| DD-1 | raw | 0.75 | Design 2 reads as an operations dashboard with strong KPI cards, clear hierarchy, and polished dark‑mode craft, though it lacks the required shipments table and |
| DD-2 | error | 0 | judge: 200 Judge returned no JSON |
| CF-1 | raw | 0.81 | Design 2 fulfills more of the brief on a single screen with clear sections for profile, members/roles, and notification preferences, and it’s executed with stro |
| CF-2 | raw | 0.97 | Design 2 directly fulfills the brief with a full create‑project form, inline validation, and clear sectioning. Design 1 is a projects listing, not a creation fo |
| CC-1 | raw (harness failed) | 1 | Harness produced no screen: failed: Verification failed: no usable DesignNode tree (Variant A — Faithful: the screen body is empty (0 content nodes outside the  |
| CC-2 | harnessed | 0.65 | Design 1 fully satisfies the brief with a clear gallery, variants, visible delivery estimate, and reviews, all with strong hierarchy and clean craft. Design 2 f |
| MA-1 | raw | 0.79 | Design 2 fully meets the brief with balance, quick actions, recent transactions, and a clear tab bar, and it’s executed with strong polish and hierarchy. Design |
| MA-2 | tie | 0.25 | Design 2 fulfills the brief more completely with streaks, a clear progress module, actionable habit cards, and a full weekly summary, while showing a distinctiv |
| CR-1 | raw | 0.82 | Design 2 delivers the brief’s playful, colorful mood with a distinctive visual language while keeping sections organized. Design 1 is clean and well‑structured  |
| AS-1 | raw | 0.75 | Both meet the brief with an error banner, an empty state, and a create action. Design 2 shows higher craft and a stronger, more considered system with helpful a |

Judge–human agreement is not yet established (docs/VERIFY.md); read these numbers next to the agreement report once pairs are labelled.
