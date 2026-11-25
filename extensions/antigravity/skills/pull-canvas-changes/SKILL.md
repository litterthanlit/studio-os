---
name: pull-canvas-changes
description: >-
  Apply the designer's latest Studio OS canvas edits to the code in this
  repository. Use when the user asks to pull or sync recent Studio OS canvas
  changes into code.
---

# Pull canvas changes

Pull the designer's Studio OS canvas edits into this codebase.

1. Find the revision to compare from. Use any revision number the user provided. Otherwise use the last `revision` returned by `get_canvas`, `get_node`, `get_render`, `critique_design`, `get_references`, `get_screen_design`, or `get_canvas_changes` earlier in this conversation. If there is none, take a baseline now: find the artboard with `get_canvas`, call `get_screen_design` with `format: "tsx"` and `nodeIds: true`, and keep its `revision`. Tell the designer that this is the baseline, that nothing has changed since it, and to invoke `/pull-canvas-changes` again after the next canvas edit. Stop there.
2. Call `get_canvas_changes` with that `sinceRevision`.
3. For each change, find the matching element in this repo. Match by the node id (`data-node-id`) when the code was exported with `get_screen_design` and `nodeIds: true`; otherwise match by the item name and node name path.
4. Make the same CSS-level change in the code. If you cannot find the element, list it and do not edit anything for it.
5. If the result has `baseRevision` equal to `null`, there is no stored snapshot for that revision; take a new baseline as in step 1. Otherwise, if `exact` is `false`, the comparison started from an older stored snapshot and may list changes you already have; say so and check each against the code.
6. Keep the new `revision` from the result and report what you changed and what you skipped.
