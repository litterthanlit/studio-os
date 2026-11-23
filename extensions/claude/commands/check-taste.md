---
description: Check a page or component against your Studio OS taste profile and list the fixes
argument-hint: "<page, component or artboard>"
---

Check `$ARGUMENTS` against this project's taste profile.

1. If no target was given, ask which page, component or artboard to check.
2. For a page or component in this repo, send its static HTML with the CSS inline to `check_taste` as `html`. For a canvas design, send `artboardId` (use `get_canvas` to find it; do not invent ids).
3. Report the `verdict` and the problems it found, each with a concrete fix.
4. Offer to apply the fixes. After applying them, call `check_taste` again with `previousIssueIds` until the verdict is `on-taste`. Stop after two rounds and report what is left.
