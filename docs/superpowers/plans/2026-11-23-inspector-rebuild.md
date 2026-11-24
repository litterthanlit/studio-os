# Inspector Rebuild Plan

> **For agentic workers:** each task is one PR from `main`. The orchestrator writes the brief, an implementer subagent writes the code, an Opus reviewer checks the diff against the task's gate, and the orchestrator verifies in the live editor before the PR goes up.

**Goal:** make the right-hand inspector as quick and comfortable for designers as Figma, Framer and Paper, then add the one thing they cannot: values tied to the designer's own taste profile.

**Prototype (the visual spec for every task):** https://claude.ai/artifact/SoAinWmz7tWx1iT6JCLz9g. The Step switcher shows each task's end state next to today's inspector.

## Principles

1. **Shared conventions, our drawing.** Use the vocabulary every design tool has settled on (X/Y/rotation, Fixed/Hug/Fill, a 3×3 alignment grid, padding per side, fill rows with eye and remove). Designers move between tools daily; matching them is what makes ours learnable. Draw every glyph ourselves in `EditorIcons.tsx` under the CLAUDE.md icon rules. Never copy another tool's icons, spacing specs or branding.
2. **Density with comfort.** Fields are 26px high, section titles 12px medium, sub-labels 11px muted and only where a group needs one. No label column. Every field carries a glyph or a mono letter. Hit targets stay at least 24px.
3. **Units live in the field.** Width and height are one field each, with Fixed/Hug/Fill in the unit menu.
4. **Model first.** A control ships only when the DesignNode model can store what it shows. Free layout and margin wait for their own model decisions.
5. **Taste is visible, never blocking.** Taste marks, tokens and off-taste hints inform; they never stop an edit.

## Tasks

### Task 1: Rows and glyphs (step 1)

- Add the new glyphs from the prototype to `app/canvas-v1/components/EditorIcons.tsx` (rotation, ratio lock/unlink, gap column/row, padding per side and all sides, radius and per-corner radius, opacity, eye/eye-off, blend, clip, minus, chevron, line height, letter spacing, text align ×4, vertical align ×3). They pass `proof:editor-icons`.
- New field primitive in `app/canvas-v1/components/inspector/` with a leading glyph or mono letter, an optional unit or unit menu, and the same override/reset/forbidden behaviour the current fields have.
- Rebuild the Position, Size, Appearance and Typography rows with it in `DesignNodeInspector.tsx`. W and H become one field each with Fixed/Hug/Fill in the unit menu. The Layout block keeps its current controls, only restyled to the new row height.
- Gate: `npm run verify`, `npm run proof:all`, and a new proof that renders the inspector for a frame and a text node and checks that every numeric field has a glyph or letter, that W/H unit menus write `width`/`height` as number, `"hug"` or `"fill"`, and that override reset still works. Live check in light and dark against the prototype's step 1.

### Task 2: Layout controls (step 2)

- Layout mode as icons (vertical, horizontal, grid). 3×3 alignment grid with space-between and wrap toggles. Split gap fields. Padding per side with a link toggle. Grid templates in a popover. Per-corner radius.
- Alignment mapping in its own module (`lib/canvas/alignment-grid.ts`) with a proof over every cell in both directions, space-between and stretch. Grid axes follow the stack direction.
- Gate: verify, proof:all, the mapping proof, live check against the prototype's step 2 preview.

### Task 3: Layer rows and order (step 3)

- Fill, border and text fill as compact layer rows (swatch, hex, opacity, eye, remove). Shadow and Effects collapsed behind `+` until used.
- Order the panel by selection: Typography first for text; no Layout section for text.
- Gate: verify, proof:all, live check.

### Task 4: Taste layer (step 4)

- Taste marks: a small accent dot on fields whose value came from the taste profile or a measured reference, with the source on hover. Uses the profile `InspectorPanelV3` already reads.
- Taste tokens: palette names beside fill and text colours; type-scale names beside font size.
- Off-taste hints: when a value drifts from the profile, one quiet line with the profile value as a one-click fix. "Drift" uses the same definitions the generator's taste gate and directive compiler use (effective palette, radius knob, spacing base), so the inspector never disagrees with the gate. `lib/canvas/taste-edit-tracker.ts` measures drift from what was generated, not from the profile, so it is not the source here.
- Spacing scale quick picks above padding.
- Gate: verify, proof:all, a proof that marks, tokens and hints appear only when the profile supports them and never block an edit, and a live check.

## Later, each its own decision

- Container-level free layout (needs a model change; breakout is per child today).
- Margin (needs a model field, renderer, export and validator changes).
- Per-slot visibility (an eye on fill, text fill and border). The model has no visible flag per colour slot; faking it with alpha 0 loses the alpha on deselect and hides the colour from taste tracking and regeneration. Effects already have `enabled`.
- Text vertical alignment (needs a model field; faking it with flex fields on text leaks into export and taste scoring).
