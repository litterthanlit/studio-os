---
name: check-taste
description: >-
  Check a page, component, or Studio OS artboard against the project's taste
  profile and list concrete fixes. Use when the user asks to check taste or
  audit visual consistency against Studio OS.
---

# Check taste

Check the target page, component, or artboard against this project's Studio OS taste profile.

1. If no target was named, ask which page, component, or artboard to check.
2. For a page or component in this repo, send its static HTML with inline CSS to `check_taste` as `html`. For a canvas design, send `artboardId` (use `get_canvas` to find it; do not invent ids).
3. Report the `verdict` and each issue found, with a concrete fix.
4. Offer to apply the fixes. After applying them, call `check_taste` again with `previousIssueIds` until the verdict is `on-taste`. Stop after two rounds and report what is left.
