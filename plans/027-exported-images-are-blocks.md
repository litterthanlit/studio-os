# Plan 027: Exported and rendered images are blocks, as on the canvas

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving on. If
> anything in "STOP conditions" occurs, stop and report. Do not edit
> `plans/README.md`; the orchestrator maintains it.
>
> **Drift check (run first)**: `git diff --stat fe89cb4..HEAD -- lib/canvas/design-node-to-html.ts scripts/render-parity-proof.ts app/canvas-v1/components/ComposeDocumentViewV6.tsx`
> If any changed, re-read it and compare with "Current state" below. On a
> mismatch, STOP.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none. Plan 023 (the HTML import spike) waits on this one.
- **Category**: rendering parity
- **Planned at**: commit `fe89cb4`, 2026-11-17
- **Implementer**: Opus (the exporter is shared by ZIP export, publish, the
  server renderer and agent renders). **Reviewer**: Opus.

## Why this matters

The canvas draws an image node as a block. The exporter writes it as a bare
inline `<img>`, and an inline image sits on a text baseline, so the box
around it is a few pixels taller than the image. Every image pushes the
content below it down by about 5 px in exported pages, published pages, ZIP
handoffs and the server renderer's pictures, so they do not match the canvas.

Plan 023 found this: its simplest article fixture fails its 2 px box gate
on these offsets alone. In a scratch experiment, adding `display: block` to
each `<img>` took that fixture from 3.62% differing pixels to 0.00%.
`proof:render-parity` does not catch it because none of its fixtures has an
image.

## Current state (at `fe89cb4`)

- `lib/canvas/design-node-to-html.ts`, `case "image"` (about line 260):
  builds `<img src alt class style />` from the node's style and, when the
  node has a link, wraps it in a plain `<a href>`. Nothing sets `display`.
- The parent's child loop (about lines 220-227) wraps every child in a plain
  `<div>` (or a `position: relative; z-index: 1` div over a cover image).
- `app/canvas-v1/components/ComposeDocumentViewV6.tsx`, `case "image"`
  (about lines 855-880): the node's style goes on a wrapper with
  `display: "block"` forced, and the inner `<img>` is `display: block`,
  `width: 100%`, `height: 100%` when the node has a height and `auto`
  otherwise, `object-fit` from the node (default `cover`).
- `scripts/render-parity-proof.ts` compares the server renderer with the
  canvas renderer, and exported documents with the renderer, on three
  fixtures (editorial hero, app dashboard, mobile form) with no image node.

## Scope

**In scope** (the only files you may modify):
- `lib/canvas/design-node-to-html.ts` (the `image` case only)
- `scripts/render-parity-proof.ts` (add an image fixture and its checks)

**Out of scope**:
- The canvas renderer. It is the reference.
- The child wrapper `<div>` in the parent loop, and `flexGrow` (plan 024).
- Anything in `scripts/spikes/` (plan 023).

## Steps

### Step 1: Make the exported image a block

In the `image` case, the exported image must lay out like the canvas's: a
block box with the node's size. Make the emitted `<img>` `display: block`
(the canvas forces block on the image wrapper regardless of the node's own
`display`, so do the same). When the node has a link, the `<a>` must not
reintroduce an inline box: make it `display: block` too, or move the node's
box onto it. Do it by the style object the case already builds, not with
string concatenation after the fact, so responsive classes and the
`fragment`/`document` output modes are unchanged otherwise.

Check `object-fit` and the height rule against the canvas (`auto` height
when the node has none). If the exporter already differs from the canvas
there in a way that changes pixels, fix only what is needed for the
fixtures in Step 2 to match, and list any other difference in your report
instead of fixing it.

**Verify**: `npm run typecheck` exits 0.

### Step 2: Prove it

Add an "image article" fixture to `scripts/render-parity-proof.ts`: a column
with a heading, an image with a fixed height, a paragraph, a second image
with no height and an explicit width, a linked image, and a paragraph after
each, so a baseline gap below any image moves the text after it. The image
source must load with the render lockdown on and offline: use a `data:`
URI or whatever image source the existing proofs already use. If no image
source loads offline under the lockdown, STOP.

Run it through the same checks as the other fixtures (renderer vs canvas
boxes, exported document vs renderer pixels).

**Verify**:
- `npm run proof:render-parity` exits 0, with no `SKIP` line.
- With your Step 1 change reverted (temporarily), the new fixture fails.
  Restore it after.

## Commands

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npx eslint . --ignore-pattern ".claude/**"` | exit 0 |
| Render proof | `npm run proof:render-parity` | exit 0, no SKIP |
| All proofs | `npm run proof:all` | all passed (`proof:render-parity` has the known flake T-22; rerun once if only that fails on the old "app dashboard" checks) |

## Git workflow

- One commit: `fix(export): images are blocks in exported and rendered pages, as on the canvas`.
- Do not push or open a pull request.

## Done criteria

- [ ] The new fixture passes, and fails without the Step 1 change
- [ ] Typecheck, lint, `proof:all` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` pass
- [ ] `git status --short` lists only the two in-scope files

## STOP conditions

- A drift-check file changed in a way that contradicts "Current state".
- No image source loads offline under the render lockdown.
- Making the image match needs a change outside the two in-scope files.
- An existing render-parity fixture or another proof starts failing
  (other than the known T-22 flake on "app dashboard").

## Maintenance notes

- After this merges, plan 023 resumes from round 2 on a branch rebased onto
  it (its work so far is the local commit `979bee7` on `wt/plan-023`).
