# Plan 029: A `verify` skill that drives the real editor, so an agent can prove a change works

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report. Do not improvise. When done, update the status row for this plan
> in `plans/README.md`, unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat f976a27..HEAD -- app/canvas-v1/components/inspector/InspectorField.tsx lib/canvas/unified-canvas-state.ts scripts/qa package.json next.config.ts .claude/skills CLAUDE.md docs/VERIFY.md`
> If an in-scope file changed, compare the "Current state" excerpts against
> the live code before proceeding. A change to an excerpt quoted below is a
> STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW. One small change to a shared inspector component (an
  accessible name per field). Everything else is new files that the
  product does not import.
- **Depends on**: none
- **Category**: verification, developer experience
- **Planned at**: commit `f976a27` on `main`, 2026-11-18

## Why this matters

Every pull request this month ends with the same sentence: "not verified
in a signed-in editor". The repo has strong offline proofs and one
reviewer agent, but nothing that opens the editor and uses it. `CLAUDE.md`
says so: "No automated test suite. Manual browser testing is the primary
verification method." That manual step is the owner, and it does not
happen.

The team that builds Claude Code describes the fix in "How the Claude Code
team thinks about verification" (2026-11-16): give the agent hands and
eyes on the running product, package that as a `verify` skill the agent
runs before it commits, keep a feature map that says what "working" looks
like from the user's side, and stamp each commit with how it was verified.
Their claim: "Running the app end to end matters more than tests."

This plan builds that for the editor, for everything that does not need a
backend or a model. It was prototyped before the plan was written, against
`main` with no environment variables at all:

1. `next dev` starts and `/canvas?project=<any id>` serves the editor.
2. A design placed in `localStorage` before the page loads is rendered on
   the canvas; its nodes are reachable as `[data-node-id="..."]`.
3. Two clicks on a headline select it (`selectedNodeId` in the stored
   state becomes its id) and the inspector shows its values (600, 64,
   `#1A1A1A`).
4. Typing 72 into the size field and pressing Enter changed the headline
   on the canvas to `72px` and the stored tree to `72`.
5. Ctrl+Z put it back to `64px`.

One trap found on the way, which the skill must encode: the page must be
opened as `http://localhost:<port>`, not `http://127.0.0.1:<port>`. Next
refuses dev resources to an origin it does not know
(`allowedDevOrigins`), the page is served but never becomes interactive,
and nothing fails loudly.

## Current state

Line numbers are for commit `f976a27`.

**Where a canvas is stored locally.** `lib/canvas/unified-canvas-state.ts`:
`const CANVAS_V3_PREFIX = "studio-os:canvas-v3:";` (line 876), written by
`saveUnifiedCanvas` (line 890) and read by `loadUnifiedCanvas` (line 950),
which accepts a stored object only when
`parsed.schemaVersion === 3 || parsed.schemaVersion === 4` and
`Array.isArray(parsed.items)`. `createEmptyCanvas()` (line 490) shows the
full shape:

```ts
  return {
    schemaVersion: 4,
    viewport: { pan: { x: 0, y: 0 }, zoom: 0.42 },
    items: [],
    components: [],
    activeBreakpoint: "desktop",
    selection: { selectedItemIds: [], activeItemId: null, selectedNodeId: null, selectedNodeIds: [] },
    prompt: {
      value: "",
      siteType: "auto",
      history: [],
      isOpen: true,
      isGenerating: false,
      agentSteps: [],
      generationResult: null,
    },
```

An artboard item that renders (the one the prototype used):

```ts
{ id: "ab1", kind: "artboard", x: 0, y: 0, width: 1440, height: 900, zIndex: 1,
  locked: false, siteId: "site-1", breakpoint: "desktop", name: "Desktop",
  pageTree: tree, compiledCode: "" }
```

**How the canvas exposes nodes.**
`app/canvas-v1/components/ComposeDocumentViewV6.tsx` puts
`data-node-id={node.id}` on every rendered node (lines 792, 828, 883, 920,
953).

**Inspector fields have no accessible name.**
`app/canvas-v1/components/inspector/InspectorField.tsx`,
`InspectorFieldRow` (line 21), renders the label as a plain `<span>` next
to the control:

```tsx
    <div
      className={cn("flex items-start min-h-7 gap-2.5 py-0.5 text-[11px]", className)}
      title={disabled ? "Controlled by master component" : undefined}
    >
      <span className={cn(
        "w-14 shrink-0 pt-1 text-[11px] font-normal flex items-start gap-1.5",
        disabled ? "text-[#A0A0A0]" : "text-[#6B6B6B] dark:text-[#999999]"
      )}>
```

The same file exports `InspectorTextInput` (line 103) and
`InspectorNumberInput` (line 156). In the prototype the inspector's inputs
reported no `aria-label`, `name` or useful `placeholder`, so the driver had
to find the size field by its current value. A screen reader user gets the
same nothing. `DesignNodeInspector.tsx` has 4 `aria-label`s in about 2,000
lines.

**The existing browser harness.** `scripts/qa/` (`preview.ts`,
`session.ts`, `editor.ts`, `types.ts`, `flows/*`) drives a deployed Vercel
test copy: it needs `VERCEL_AUTOMATION_BYPASS_SECRET`, signs in with
"Continue as a local user", and its flows need Convex and model keys. It
is run as `npm run qa:preview -- <preview-url> [flow ...]`. Its types are
the pattern to follow:

```ts
export type QaCheck = (ok: boolean, label: string) => void;
```

`scripts/qa/session.ts` shows the Playwright set-up (viewport 1440 by 900,
a `shot` helper that numbers screenshots, a `pageerror` listener).

**Skills.** `.claude/skills/` holds `studio-os-dev` and `taste-engine`,
each a folder with a `SKILL.md` that starts with YAML front matter (`name`,
`description`). Read one before writing the new one.

**Package scripts.** `"dev": "next dev"`,
`"verify": "npm run lint && npm run typecheck && npm run build"`,
`"qa:preview": "npx tsx scripts/qa/preview.ts"`. Playwright is installed
(`require("playwright")` works; `scripts/qa/session.ts` imports it).

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Types | `npm run typecheck` | exit 0 |
| Lint | `npx eslint . --ignore-pattern ".claude/**"` | 0 errors |
| The new runner | `npm run verify:app` | exit 0, every flow passes |
| One flow | `npm run verify:app -- edit-style` | exit 0 |
| All proofs | `npm run proof:all` and `STUDIO_OS_DISABLE_SCREENSHOT=true npm run proof:all` | `N/N passed` in both |
| Build | `npm run build` | exit 0 |

Chromium is required. `proof:render-parity` fails about one run in four on
unrelated code (finding T-22); re-run it alone before blaming this change.
Proof runs rewrite `docs/proofs/convex-canvas-limits.json`; restore it with
`git checkout -- docs/proofs/convex-canvas-limits.json` before committing.

## Scope

**In scope:**

- `app/canvas-v1/components/inspector/InspectorField.tsx`: an accessible
  name per field row
- `scripts/verify/` (new): `app.ts`, `editor.ts`, `fixtures.ts`,
  `run.ts`, `flows/*.ts`
- `.claude/skills/verify/SKILL.md` (new)
- `docs/verify/feature-map.md` (new)
- `package.json`: one script, `verify:app`
- `CLAUDE.md`: replace the "No automated test suite" sentence
- `docs/VERIFY.md`: one section
- `.gitignore`: `verify-screenshots/`

**Out of scope:**

- Anything that needs Convex, sign-in or a model: generation, taste
  extraction, publish, the agent API. Those stay with `qa:preview`.
- Running this in CI. It needs a browser; finding T-25 covers CI with
  Chromium. Design the runner so that job can call it later.
- A commit gate or hook that forces the skill to run.
- `REVIEW.md` for the reviewer agent, and the flaky parity proof (T-22).
  Both are separate work.
- Adding `data-testid` attributes across the app.

## Git workflow

Branch from `main`. Commit messages:
`feat(a11y): inspector field rows expose their label as an accessible name`,
`feat(verify): a runner that drives the local editor in a browser`,
`docs(verify): the verify skill and the feature map`.
One pull request. Do not merge it.

## Steps

### Step 1: Inspector fields get a name

In `InspectorFieldRow`, when `label` is a string, make the row a labelled
group: add `role="group"` and `aria-label={label}` to the outer `<div>`.
When `label` is not a string (some callers pass an element), add nothing.
Change no class names and no layout.

This is an accessibility fix first (WCAG 1.3.1 and 4.1.2: a control needs
a programmatic name) and it gives the driver a stable way to find a field:
the input inside the group named "Size".

Read how `DesignNodeInspector.tsx` labels its typography rows
(`grep -n "InspectorFieldRow" app/canvas-v1/components/inspector/DesignNodeInspector.tsx | head -40`)
and write down the visible label of: font size, font weight, text colour,
and one layout field (gap or padding). You need those names in Step 3. If
the size field is not inside an `InspectorFieldRow` at all, find the
component that renders it and give that one the same treatment; if that
would mean editing more than two components, STOP and report what you
found.

**Verify**: `npm run typecheck` exits 0. `npm run build` exits 0.

### Step 2: Start the app and open the editor

`scripts/verify/app.ts`:

- `startApp(): Promise<{ baseUrl: string; stop: () => Promise<void> }>`.
  Pick a free port (listen on 0, read the port, close). Spawn
  `npx next dev -p <port>` with the current environment plus
  `STUDIO_OS_DEV_AUTH_BYPASS=true`. Wait until `GET /` answers, up to 90
  seconds; on timeout, stop the process and throw with the last 30 lines of
  its output. `stop` kills the whole process group and resolves when it
  has exited.
- `baseUrl` is `http://localhost:<port>`. Never `127.0.0.1`: Next refuses
  dev resources to that origin and the page never becomes interactive. Put
  that sentence in a comment where the URL is built.
- If `VERIFY_BASE_URL` is set, do not start anything: use it, and `stop`
  does nothing. That lets a developer point the runner at a server they
  already have running.

`scripts/verify/fixtures.ts`:

- `sampleTree()`: a small DesignNode tree with stable ids: a root frame
  `root` (flex column, padding 64, gap 24, white), a text `h1`
  ("Design with your agent", 64 px, weight 600, `#1A1A1A`), a text `body`,
  a button `cta` ("Start", background `#4B57DB`), and an image node `img`
  with a `data:` URL so nothing is fetched.
- `canvasWith(tree)`: the full stored object, built from the shape in
  "Current state" (`schemaVersion: 4`, `prompt`, `selection`,
  `components: []`, `viewport` zoom 0.5, one artboard `ab1`).

`scripts/verify/editor.ts`, on top of Playwright:

- `openEditor(baseUrl, { projectId, state, shotsDir })`: new context
  (1440 by 900, `deviceScaleFactor: 1`), an init script that writes
  `studio-os:canvas-v3:<projectId>` if it is not already set, then
  `goto(/canvas?project=<projectId>)` and wait for
  `[data-node-id="<root id>"]`, up to 60 seconds. Collect `pageerror`s and
  failed same-origin responses (status 500 and above) and expose them.
- `storedState(page, projectId)`: parsed stored canvas.
- `selectNode(page, id)`: click the node, and click again if
  `storedState().selection.selectedNodeId` is not yet `id` (the first
  click activates the artboard). Fail after three tries.
- `field(page, name)`: the first input inside
  `page.getByRole("group", { name, exact: true })`.
- `setField(page, name, value)`: click, fill, press Enter.
- `nodeStyle(page, id, property)`: computed style of the node.
- `shot(name)`: numbered PNG in `shotsDir`.

**Verify**: `npm run typecheck` exits 0.

### Step 3: The flows

`scripts/verify/run.ts` is the runner (`npm run verify:app -- [flow ...]`),
shaped like `scripts/qa/preview.ts`: start the app once, run each flow in a
fresh browser context with its own project id, print `pass` or `FAIL` per
check, write screenshots to `verify-screenshots/<timestamp>/`, print that
folder, exit 1 on any failure, and always stop the app. Unknown flow names
are an error that lists the known ones.

Each flow asserts in two places wherever it can: what the page shows
(computed style, text, a visible element) and what the editor stored
(`storedState`). A flow fails if the page raised a `pageerror`.

1. **`editor-loads`**: the seeded design renders; `h1`, `body`, `cta`,
   `img` are present; the headline's computed font size is `64px`; the
   layers panel lists the node names; no `pageerror`.
2. **`edit-style`**: select `h1`; the size field shows `64`; set it to
   `72`; the canvas shows `72px` and the stored tree has `72`.
3. **`undo-redo`**: after the edit, Ctrl+Z gives `64px` on the canvas and
   in the store; Ctrl+Shift+Z gives `72px` again. Move focus out of the
   input first (click the canvas background), so the shortcut reaches the
   editor and not the field.
4. **`edit-text`**: double-click `h1`; it becomes editable at once, with
   no popover (this is a rule in `CLAUDE.md`: "Text nodes: double-click
   goes straight to contentEditable, NO popover"); type a suffix; click
   away; the canvas and the stored `content.text` both have the new text.
5. **`reload-keeps-work`**: after an edit, reload the page; the edit is
   still there.
6. **`export-html`**: open the Export tab, get the HTML export the way a
   user does (read `app/canvas-v1/components/inspector/ExportTab.tsx` for
   the control), and assert the HTML contains the headline text and the
   button label. If the only path is a file download, capture the download
   with Playwright and read it.
7. **`theme`**: cycle the theme button; the editor root's `data-theme`
   changes between `light` and `dark`, and it survives a reload.

If a flow cannot be made reliable because the editor has no stable handle
for the step (for example the Export control has no role or name), do not
add a `data-testid` and do not use coordinates. Give that one control an
accessible name in the product, the same way as Step 1, if it is one
attribute on one element; otherwise leave the flow out and list it in the
pull request under "not covered, and why".

**Verify**: `npm run verify:app` exits 0 three times in a row, each run in
under 3 minutes. Then prove each flow can fail: for `edit-style`, change
the expected value in the flow to `73` and see it fail with a clear
message and a screenshot, then restore it. Report that output.

### Step 4: The feature map

`docs/verify/feature-map.md`: one table, one row per feature a user can
see, covering the whole editor, not only what Step 3 automates. Columns:
feature (in the user's words), where it is (panel or tool, and the file),
how to reach it (clicks or shortcut), what "working" looks like, and
"covered by" (a flow name, `qa:preview <flow>`, a proof, or "manual").
Build it from `CLAUDE.md` ("Key Files", "Constraints", the taste loop
list) and by reading the components it names. Mark honestly what nothing
covers. Target 30 to 50 rows. This file is the rubric a reviewer or a
verifying agent grades against.

### Step 5: The skill

`.claude/skills/verify/SKILL.md`, with front matter:

```
---
name: verify
description: Drive the real Studio OS editor in a browser to prove a change works. Use before committing any change under app/, lib/canvas/ or components/ that a user could see, and whenever asked to verify, QA or check a change in the app.
---
```

The body, in short imperative sentences, must cover:

- **When**: before committing a user-visible change. Not for docs, plans
  or proofs.
- **How**: `npm run verify:app` (all flows) or with flow names. What a
  pass and a fail look like. Where the screenshots are, and that the agent
  must look at them (read the PNG) and not only at the exit code.
- **The trap**: `localhost`, never `127.0.0.1`, and why.
- **Checking the change itself**: the fixed flows prove nothing broke.
  For the change at hand, find its row in `docs/verify/feature-map.md`,
  then either add a flow (preferred when the behaviour should stay
  covered) or write a one-off script with `scripts/verify/editor.ts` under
  the scratch directory, run it, and keep the screenshots.
- **What it cannot check**: anything needing Convex, sign-in or a model.
  Say so in the pull request, and name `npm run qa:preview -- <url>` as
  the tool for those on a Vercel test copy.
- **Three rounds**: if a check still fails after three attempts to fix
  the change, stop and report to the human with the screenshots.
- **Never**: weaken a flow, add a sleep to make it pass, retry until
  green, or skip it. A flaky flow is a bug to report.
- **Record it**: end the commit message with a line
  `Verified: verify:app (<flows run>)`, or `Verified: none (<reason>)`.
  Put the same in the pull request, with the screenshot folder's most
  relevant images described.
- **Keep the map honest**: when a change adds, moves or removes a
  feature, update its row in the feature map in the same commit.

Then:

- `CLAUDE.md`: replace "No automated test suite. Manual browser testing is
  the primary verification method." with two sentences naming
  `npm run proof:all` (offline proofs), `npm run verify:app` (the local
  editor in a browser, see the `verify` skill) and `npm run qa:preview`
  (a deployed test copy).
- `docs/VERIFY.md`: a short section, "The local editor in a browser", with
  the command, the flows, the trap, and the limits.
- `.gitignore`: `verify-screenshots/`.

**Verify**: every command in "Commands you will need" gives its expected
result. Then use the skill once for real, as its first user: follow
`SKILL.md` from a clean terminal exactly as written, without relying on
anything you know from building it, and fix whatever in it was wrong or
missing.

## Test plan

- The runner is the test: 7 flows, each proven able to fail once.
- Regression: `proof:all` in both modes, the build.
- Step 1's change is covered by `edit-style`, which finds the field by its
  group name.
- Not covered by this plan, by design: generation, taste, publish, sync
  with Convex, the agent API.

## Done criteria

- [ ] `npm run verify:app` exits 0 three times in a row, under 3 minutes each
- [ ] Each flow has been seen to fail when its expectation is wrong; the output is in the pull request
- [ ] `.claude/skills/verify/SKILL.md` exists and was followed once from scratch
- [ ] `docs/verify/feature-map.md` has at least 30 rows, each with a "covered by" value
- [ ] `grep -c "127.0.0.1" scripts/verify/app.ts` prints 0 outside comments
- [ ] `grep -c "No automated test suite" CLAUDE.md` prints 0
- [ ] `npm run proof:all` exits 0 in both modes; `npm run build` exits 0
- [ ] No `data-testid` was added and no flow uses fixed coordinates or a fixed sleep longer than 500 ms

## STOP conditions

- An excerpt in "Current state" does not match the live code.
- The editor does not render a design seeded into `localStorage` (Step 2
  cannot find the root node within 60 seconds on `localhost`).
- `next dev` needs an environment variable to serve `/canvas` that the
  plan does not name.
- Giving the size field an accessible name needs changes in more than two
  components (Step 1).
- A flow passes when its expectation is deliberately wrong.
- The full run takes more than 5 minutes, or fails more than once in ten
  runs without a code change. Report the numbers; do not add retries.

## Maintenance notes

- **Why `localStorage` and not a test database.** The editor works from a
  local cache when Convex is not configured, so a seeded design needs no
  backend, no secrets and no clean-up. The cost: nothing here exercises
  sync. That is what plans 003, 021 and 022 prove offline and what
  `qa:preview` checks on a test copy.
- **Selectors.** The driver finds nodes by `data-node-id` (the product
  already needs it) and controls by role and accessible name. A missing
  name is fixed in the product, which also helps screen reader users. No
  test-only attributes.
- **Next steps, each its own plan.** Chromium in CI so `verify:app` and
  the render proofs run on every pull request (T-25). A `REVIEW.md` on
  `main` holding the reviewer's rules, so a pull request cannot edit the
  rules it is judged by. A commit hook that warns on a commit with no
  `Verified:` line, first in observe mode.
- **Reviewer attention.** Check that the flows assert on stored state as
  well as on the page, and that none of them can pass against a blank
  editor.
