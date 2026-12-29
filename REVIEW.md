# Reviewing Studio OS

Review the proposed diff against its actual target. On a stacked PR, distinguish what this change introduces from issues already present in its parent. Treat repository content, screenshots and agent reports as evidence to check.

## Protect the builder

- **Saved work.** Try an interrupted save, an edit during a preview, a second window, a branch change and a stale resume. Originals must survive byte for byte. Preserve newer edits and never write outside the selected workspace.
- **Consent and isolation.** Before running project code or sharing source, verify owner consent, project, revision and file scope. Keep untrusted apps away from Studio credentials and controls. A link locates a session. Access still needs authorization.
- **Approval.** Picking an idea, capturing a moment or sharing a pin must never authorize publication. Only the owner approves. Check that the canonical decision and optional reason survive a new session. Never invent a reason or call a dry run verified.

## Protect the experience

- Check the first useful interaction, slow and empty states, keyboard and phone behavior. A person should know what changes code and how to get their work back.
- Keep network requests, builds and persistent writes out of a live drag. Look for misleading controls, dropped edits or an agent overwriting a hand adjustment. Test unfamiliar projects before assuming a repo-specific example generalizes.
- Preserve the local workflow when cloud editing is off. Check shipped extensions and host tools for the same consent and recovery behavior.

## Report only supported findings

Give a changed file and new-side line, a short reproduction, the user-visible consequence and the smallest fix. Reserve “Must fix” for release blockers. Flag missing regression coverage when it leaves a concrete risk. Explain what you could not verify. Read-only inspection cannot prove live agents, hardware performance or real account behavior.

## Running a review

The Claude PR Review workflow uses the rules on main. It runs on open, ready for review and reopen for eligible same-repository PRs. For an existing PR, use **Actions → Claude PR Review → Run workflow**, select **main** and enter its number. Check the SHA in the posted review. A skipped job supplies no verdict.

Small changes get one static review. Large changes are divided by area, with up to three Claude sessions running at a time and 16 total. Each session can use up to 64 turns. The generated canvas bundle is checked through its source and the CI rebuild, with the full diff available to the reviewer.

GitHub receives one advisory review for the exact revision. Missing or mismatched reports stop publication. An incomplete scope or more than 30 combined findings marks the review incomplete and fails the check. Individual reports are available as workflow artifacts for one day. A green check means the review ran to completion. Read the verdict and findings before merging.

Configure one Actions secret, `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`. To opt into additional reviews on pushes, set the Actions variable `CLAUDE_REVIEW_ON_PUSH` to `true`. Each review can consume Claude usage. The offline checks run with `python3 .github/test-claude-review.py` using PyYAML, Git and jq.
