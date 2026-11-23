---
description: Apply the designer's latest Studio OS canvas edits to the code in this repo
argument-hint: "[revision]"
---

Pull the designer's canvas edits into this codebase.

1. Find the revision to compare from. Use `$ARGUMENTS` if it is a number. Otherwise use the last `revision` returned by `get_canvas`, `get_screen_design` or `get_canvas_changes` earlier in this conversation. If there is none, call `get_canvas` to show the current revision, say there is nothing earlier to compare, and ask which revision to start from. Do not guess a revision.
2. Call `get_canvas_changes` with that `sinceRevision`.
3. For each change, find the matching element in this repo. Match by the node id in square brackets (`data-node-id`) when the code was exported with `get_screen_design` and `nodeIds: true`; otherwise match by the item name and node name path.
4. Make the same CSS-level change in the code. If you cannot find the element, list it and do not edit anything for it.
5. Keep the new `revision` from the result and report what you changed and what you skipped.
