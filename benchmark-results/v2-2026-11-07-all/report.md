# Benchmark v2

Raw frontier model (no harness, one HTML page) vs Studio OS (engine pipeline), judged pairwise by an independent model family in both image orders. Ties count half.

**Harnessed win rate: 43%** (95% bootstrap CI 18%–68%), n = 14: 5 harnessed, 7 raw, 2 ties. Swap-consistent: 86%.

| Category | n | Harnessed | Raw | Ties | Win rate | 95% CI |
|---|---|---|---|---|---|---|
| editorial | 2 | 1 | 0 | 1 | 75% | 50%–100% |
| saas-marketing | 2 | 0 | 2 | 0 | 0% | 0%–0% |
| dense-dashboard | 2 | 1 | 1 | 0 | 50% | 0%–100% |
| crud-forms | 2 | 2 | 0 | 0 | 100% | 100%–100% |
| commerce-checkout | 2 | 1 | 1 | 0 | 50% | 0%–100% |
| mobile-app | 2 | 0 | 1 | 1 | 25% | 0%–50% |
| conflicting-references | 1 | 0 | 1 | 0 | 0% | 0%–0% |
| adverse-state | 1 | 0 | 1 | 0 | 0% | 0%–0% |

| Case | Outcome | Confidence | Note |
|---|---|---|---|
| ED-1 | harnessed | 0.67 | Design 1 cleanly delivers a typography‑forward, photography-led magazine feel with generous whitespace and strong CTAs, executed with high polish. Design 2 has  |
| ED-2 | tie | 0.25 | Both entries meet the brief with a strong opener, pull quotes, and a byline. Design 2 feels more editorial and refined, with a cohesive grid motif, clear metada |
| SM-1 | raw | 0.61 | Both have clear value props and solid craft. Design 2 better showcases the product with a strong, realistic UI screenshot and sharper hierarchy, though it lacks |
| SM-2 | raw | 0.72 | Design 2 fully meets the brief with three clear plans, a thorough comparison table, and an FAQ, executed with strong craft and a distinctive visual language. De |
| DD-1 | harnessed | 0.61 | Both designs present KPIs and a shipments table, but Design 1 uniquely fulfills the brief with a clear alerts sidebar. Design 2 is highly polished and distincti |
| DD-2 | raw | 0.93 | Design 2 fulfills the brief comprehensively with a real MRR chart, invoices table, failed-payments list, and a clear plan breakdown, all executed with strong po |
| CF-1 | harnessed | 0.67 | Design 1 cleanly organizes the workspace profile with clear navigation to Members & Roles, Notifications, and Danger Zone, closely matching the brief. Design 2  |
| CF-2 | harnessed | 0.69 | Design 1 cleanly covers the brief with visible fields for name, client, budget, dates, team assignment and inline errors, and it presents a clear primary action |
| CC-1 | raw | 1 | Design 2 delivers a complete, polished checkout with shipping address, delivery options, payment, and an order summary in a clear two‑column layout. Design 1 is |
| CC-2 | harnessed | 0.72 | Design 1 fulfills the brief completely with a real photo gallery, clear variants, price, delivery estimate and an in-depth story, all executed with strong craft |
| MA-1 | raw | 0.71 | Design 2 fulfills the brief completely, including a clear tab bar, and maintains solid hierarchy and polish despite a vivid promo banner. Design 1 is elegant an |
| MA-2 | tie | 0.25 | Both hit the brief, but Design 2 makes check-off actions obvious, provides clear progress and a robust weekly summary with stronger hierarchy and polish. Design |
| CR-1 | raw | 0.82 | Design 2 delivers the playful, colorful energy expected for a children’s science museum while maintaining strong structure and clear CTAs. Design 1 is polished  |
| AS-1 | raw | 0.72 | Both meet the brief with an error banner, an empty state, and create/ retry actions. Design 2 is more polished and provides clearer hierarchy while adding thoug |

## Harness vs raw DesignNode

> **Status: VOID / INCONCLUSIVE** — 10 of 14 raw DesignNode runs failed JSON parsing (`response_format: { type: "json_object" }` was dropped by `lib/ai/anthropic-chat.ts`) and were counted as automatic harness wins. Do **not** cite the 75% headline as visual-quality evidence.
> - **Raw DesignNode parse success:** `4/14` (`29%`) — `ED-2, MA-1, MA-2, AS-1`
> - **Pairwise visual preference on mutually rendered pairs (`n = 4`):** `0` harnessed, `3` raw DesignNode, `1` tie (`12.5%` harnessed win rate)

The same model writing DesignNode from the same schema prompt, with no brief, taste compile, knobs, grammar or verify step. This pairing prices the harness; the gap between it and the headline prices the format.

**Raw combined score (includes 10 parse-failure defaults — void): 75%** (95% CI 50%–93%), n = 14: 10 harnessed (all 10 from raw parse failures), 3 raw DesignNode, 1 tie. Swap-consistent: 93%.

Raw DesignNode produced no valid tree (counted as harness wins): ED-1, SM-1, SM-2, DD-1, DD-2, CF-1, CF-2, CC-1, CC-2, CR-1.

| Case | vs raw HTML | vs raw DesignNode | Note |
|---|---|---|---|
| ED-1 | harnessed | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| ED-2 | tie | tie | Both entries meet the brief with strong openers, pull quotes, and bylines. Design 1 reads cleaner and more cohesive, with excellent rhythm a |
| SM-1 | raw | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| SM-2 | raw | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| DD-1 | harnessed | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| DD-2 | raw | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| CF-1 | harnessed | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| CF-2 | harnessed | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| CC-1 | raw | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| CC-2 | harnessed | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| MA-1 | raw | raw | Design 2 fulfills the brief completely with a clear balance card, consistent quick actions, a readable transaction list, and a visible tab b |
| MA-2 | tie | raw | Both meet the brief, but Design 2 more comprehensively surfaces streaks, today’s progress, a clear habit list, and a rich weekly summary wit |
| CR-1 | raw | harnessed (raw failed) | 200 The model returned no DesignNode JSON (JSON parse failed) |
| AS-1 | raw | raw | Both designs satisfy the brief with a clear error banner, retry option, and an empty-state create action. Design 2 is more polished and cohe |

Judge–human agreement is not yet established (docs/VERIFY.md); read these numbers next to the agreement report once pairs are labelled.
