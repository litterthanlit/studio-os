---
description: Find a real component in Studio OS or resume a saved experiment from another app
argument-hint: "<component name or resume [decisionId]>"
---

Use the Studio OS `studio-canvas` skill and its real component workflow for `$ARGUMENTS`.

- For `resume` or no argument, use `list_component_decisions` in the selected project. Show matching exports, paths and contexts if the choice is unclear. Resume a supplied decision ID directly with `open_component`.
- For a component name, use `get_repo_index` and pass the chosen file path and export to `open_component`. Report pending preparation honestly.
- Show the saved values, editable controls and `resumeUrl`. Use `save_experiment` only for an explicitly requested change. Leave source files, approvals and implementation jobs unchanged.
