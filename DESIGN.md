# Studio OS design standard

## How it should feel

The person's app is the main surface. Let someone try a change before they have the words for it. The canvas gives them room to spread out versions and compare. Bring the tools to the work and leave the work visible.

| Moment | Design for |
| --- | --- |
| Opening | Show the project and app the person chose. While waiting, say what will appear. Preserve the last useful view during a retry. Show an empty state only after saved work has loaded. |
| First action | Offer one useful next step. For a playable drawing, lead with **Play**. Suggest a source file when the match is clear. Show the scope before consent. Keep a way to correct a bad suggestion. |
| Playing | Name controls for visible effects. Prefer “Trail length” and “Particle size” over “Value 1” and “Value 2”. Put the most useful few within reach. Give each gesture one meaning and show which mode is active. Moving the view must leave edits alone. |
| Waiting for an agent | Keep the current version usable. Distinguish a saved request from an agent actually working. Bring new ideas into view without switching away from a hand edit. |
| Choosing | Make it easy to compare with the original, undo and return to a saved version. Say exactly what will be saved, shared or written and where. Ask before running code or widening access. |
| Recovering | Say what happened, whether the work is safe and the next action. Offer a specific recovery such as **Reconnect GitHub** only when the cause is known. Put diagnostics behind details. |

**Review by doing.** Hand the screen to someone with no instructions. Can they make a visible change, get back to the original and tell what will happen if they leave? Check the first useful action on a narrow phone and with a keyboard. For motion, check reduced motion. For a drag, measure input to visible change on the target device and check that no request, write or reload occurs during tuning.

## Visual foundations

Use quiet surfaces, legible type and a single accent. Let the app supply the visual character.

Values live in `lib/design/tokens.ts`. `app/globals.css` carries the same values as CSS variables and Tailwind utilities. `npm run proof:repo-invariants` checks that they agree. ESLint (`scripts/eslint-plugin-studio-os.mjs`) points class names back at these tokens.

## Text

| Token (TS) | CSS var | Utility | Value | Use |
| --- | --- | --- | --- | --- |
| `text.primary` | `--text-primary` | `text-text-primary` | `#111111` | Headings and body copy. |
| `text.secondary` | `--text-secondary` | `text-text-secondary` | `#4A4A4A` | Supporting copy and descriptions. |
| `text.muted` | `--text-muted` | `text-text-muted` | `#6B6B6B` (dark `#9A9A9A`) | Labels, metadata, captions, icons. |
| `text.placeholder` | `--text-placeholder` | `text-text-placeholder` | `#A0A0A0` | Input placeholders and text 24px or larger only. |

All text must reach 4.5:1 contrast against its background, in light and dark themes. `npm run proof:repo-invariants` checks the dark text tokens against every dark background. `#A0A0A0` reaches 2.6:1 on white, so it never carries small text.

## Corners

| Token (TS) | CSS var | Utility | Value | Use |
| --- | --- | --- | --- | --- |
| `radius.xs` | `--radius-sm` | `rounded-sm` | 2px | Tags, small indicators. |
| `radius.sm` | `--radius-md` | `rounded-md` | 4px | Buttons, inputs, chips. |
| `radius.md` | `--radius-lg` | `rounded-[6px]` | 6px | Larger controls and inputs. |
| `radius.panel` | `--radius-panel` | `rounded-panel` | 10px | Panels and toolbars. |
| `radius.dialog` | `--radius-dialog` | `rounded-dialog` | 12px | Dialogs and large cards. |
| `radius.card` | `--radius-card` | `rounded-card` | 16px | Shell cards. |
| `radius.sheet` | `--radius-sheet` | `rounded-sheet` | 20px | Shell panels and the New Project card. Shell inputs and buttons use `rounded-panel` (10px). |

The Tailwind names `rounded-sm`, `rounded-md` and `rounded-lg` keep their older values, so their names do not match the token keys. Editor, dashboard and navigation code does not use `rounded-lg` or `rounded-xl`.

## Shell vs Editor

Two looks, chosen by surface and not by page.

- **Editor** (canvas, panels, dock) keeps the gray dotted workspace and has its own token set. See "Editor (split)" below. The shell tokens do not apply to it.
- **Shell** (dashboard routes such as `/home` and `/settings`, plus the New Project dialog and its import view) is the Airy look: a calm off-white page with no dot grid, white cards, hairline borders and one soft shadow.

Mark a shell surface with `data-surface="shell"`. The dashboard layout does it on `.app-shell`, and the dialog does it on its own root, because it renders in a portal. Inside that scope the legacy utilities (`text-text-primary`, `bg-surface`, `border-border`) resolve to the shell tokens, so older dashboard pages follow without edits. New shell code uses the shell utilities directly.

| Token (TS) | CSS var | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- | --- |
| `shell.page` | `--shell-page` | `bg-shell-page` | `#F7F7F5` | `#111113` | Page background, no dot grid. |
| `shell.surface` | `--shell-surface` | `bg-shell-surface` | `#FFFFFF` | `#1A1A1D` | Cards, panels and the dialog. |
| `shell.input` | `--shell-input` | `bg-shell-input` | `#F4F4F5` | `#232327` | Filled fields and chips. |
| `shell.hover` | `--shell-hover` | `bg-shell-hover` | `#F4F4F5` | `#232327` | Hover and selected rows. |
| `shell.text` | `--shell-text` | `text-shell-text` | `#18181B` | `#F4F4F5` | Titles and body. The primary button fills with it. |
| `shell.textSecondary` | `--shell-text-secondary` | `text-shell-secondary` | `#6B6B75` | `#A1A1AA` | Secondary copy, meta, placeholders. |
| `shell.textDisabled` | `--shell-text-disabled` | `text-shell-disabled` | `#A1A1AA` | `#71717A` | Inactive items only, such as a step not reached yet. Below 4.5:1, so never body copy. |
| `shell.hairline` | `--shell-hairline` | `border-shell-hairline` | `#F0F0EE` | `#2A2A2E` | Dividers and borders. |
| `shell.shadow` | `--shell-shadow-panel` | `shadow-shell-panel` | soft two-layer | deeper | Cards and panels. |

Shell type is Geist only. Titles are 20 to 24px at weight 500, body is 14px and secondary copy is 13px. Use sentence case, and no uppercase IBM Plex Mono labels in shell chrome (mono stays for code). The primary action is a black button (`shell-button-primary`), fields are filled (`shell-field`), and focus is a soft accent ring (`shell-focus`). Touch targets are 44px on mobile. `npm run proof:repo-invariants` checks `text`, `textSecondary` and the accent text at 4.5:1 on every shell surface in both themes.

## Editor (split)

This section is the canvas. The editor on a real component has its own look, built from Matter UI’s Matte parts. See [Editor look for UI work](docs/editor-look.md).

The editor look is soft white floating containers with crisp 4px controls. Tokens live in `designTokens.editor` and the `--ed-*` CSS variables. They are declared on `:root`, `[data-theme="dark"]` and both `.editor-shell` themes, because the editor follows its own theme preference. Inside `.editor-shell`, the older variables (`--topbar-bg`, `--inspector-*`, `--surface-float-*`, `--text-*`) point at them, so panels that have no per-file edit still follow. Components use tokens, never per-component hex values. Shell pages never read them.

| Token (TS) | CSS var | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `editor.canvas` | `--ed-canvas` | `#F2F2F0` | `#111113` | Canvas, with a dot every 24px (`--ed-canvas-dot`). |
| `editor.panel` | `--ed-panel` | `#FFFFFF` | `#1A1A1D` | Floating panels, menus, the dock. No border. |
| `editor.group` | `--ed-group` | `#F5F5F4` | `#232327` | Gray groups inside panels. Groups separate sections, so no hairline dividers. |
| `editor.field` | `--ed-field` | `#FFFFFF` | `#2A2A2F` | Fields and the selected row inside a group. The selected row adds `--ed-shadow-row`. |
| `editor.chipBorder` | `--ed-chip-border` | `#ECECEA` | `#303036` | The 1px border on a status chip. |
| `editor.text` | `--ed-text` | `#18181B` | `#F4F4F5` | Titles and values. |
| `editor.textSecondary` | `--ed-text-secondary` | `#3F3F46` | `#D4D4D8` | Group headers and row labels. |
| `editor.textMuted` | `--ed-text-muted` | `#6C6C76` | `#A1A1AA` | Meta and field letters. `#71717A` is 4.4:1 on a gray group, so the text token is slightly darker. Panel icons use `#71717A` (`--ed-icon`). |
| `editor.textDisabled` | `--ed-text-disabled` | `#A1A1AA` | `#71717A` | Disabled or decorative only. Below 4.5:1. |
| `editor.ink` | `--ed-ink` | `#18181B` | `#F4F4F5` | Export button and the active tool. Text on it is `--ed-ink-text`. |
| `editor.accentPressed`, `editor.accentTint`, `editor.focusRing` | `--ed-accent-pressed`, `--ed-accent-tint`, `--ed-focus-ring` | `#3F4AC4`, 10% accent, 55% accent | `#5B67EB`, 22% accent, `#ACB5FF` at 65% | Pressed shade, selection tint and the 2px focus ring. |
| `editor.shadowPanel` | `--ed-shadow-panel` | `0 1px 2px 4%, 0 8px 32px 6%` | deeper | The one panel shadow. |

Radius by role, in `editor.radius` and mirrored in `TOKEN_RADII_PX`:

| Role | Value | Use |
| --- | --- | --- |
| `control` | 4px | Fields, rows, selected rows, the inner bits of a chip. |
| `tool` | 6px | Dock tool buttons and icon buttons. |
| `button` | 8px | Buttons and the back button. |
| `group` | 10px | Gray groups, the dock, menus. |
| `panel` | 16px | Floating panels. |
| `dialog` | 20px | Dialog-sized editor modals and popovers. |
| `pill` | 999px | Status chips. |

Artboards use 2 to 4px. Inner radius is outer radius minus inset, so a 16px panel with a 6px inset holds a 10px group.

Type is Geist. Group headers are 13px `--ed-text-secondary`, rows 13px, values 12.5 to 13px and meta 12px, in sentence case. Mono stays for code and values that are code, never for labels. Panel icons use `--ed-icon` at rest, typically at 16px. Dock tools use 18px icons and `--ed-text-secondary` for contrast. Accent marks selection, focus and progress only. The active tool is black (`--ed-ink`). Every interactive control shows a 2px focus ring. Desktop hit areas are at least 24px. `prefers-reduced-motion` removes transitions.

Utilities: `editor-panel`, `editor-group`, `editor-field`, `editor-chip` and `editor-ink-button`. `npm run proof:repo-invariants` checks that `--ed-*` values match `tokens.ts` in both themes, and that text, secondary text, muted text and accent text reach 4.5:1 on panel, group and field (muted also on the canvas).

## Status

| Token (TS) | CSS var | Utility | Value | Use |
| --- | --- | --- | --- | --- |
| `status.brand` | `--accent` | `text-accent`, `bg-accent` | `#4B57DB` | Actions and selection. |
| `status.success` | `--success` | `text-success` | `#1F7A4D` | Completed, saved, passing. |
| `status.warning` | `--warning` | `text-warning` | `#9A5B00` (dark `#E9B84F`) | Needs attention, not broken. |
| `status.error` | `--error` | `text-error` | `#B3261E` (dark `#F4A7A2`) | Failed, invalid or destructive. `--destructive` aliases it, so there is one red. |

Always pair a status color with an icon or a word. Color alone does not carry meaning.

## Surfaces

| Material | Tokens | Utility | Use |
| --- | --- | --- | --- |
| Flat | `--surface` (`#FFFFFF`), `--border` (`#E5E5E0`) | `bg-surface border border-border` | Pages and cards. Hairline border, no shadow. |
| Float | `--surface-float-bg`, `-backdrop`, `-border`, `-shadow` | `surface-float` | Toolbars and panels. White at 72%, `blur(16px) saturate(1.4)`, 1px `rgba(0,0,0,.07)` border, soft two-layer shadow, panel radius. Dark: `rgba(28,28,32,.72)`, 1px `rgba(255,255,255,.08)` border, shadow `0 1px 2px rgba(0,0,0,.3), 0 8px 24px rgba(0,0,0,.4)`. |
| Overlay | `--surface-overlay-bg`, `-border`, `-shadow` | `surface-overlay` | Dialogs and menus. Solid white, same border, deeper shadow, dialog radius. Dark: solid `#1C1C1F`, same border as dark float, deeper shadow. |

Blur belongs to the float material only.

## Type

| Token (TS) | Family | Size | Use |
| --- | --- | --- | --- |
| `type.display` | Studio Serif | 40px, 56px line height | Marketing and empty-state headlines. Use `font-serif`. |
| `type.title` | Geist 600 | 20px | Page and panel titles. |
| `type.body` | Geist 400 | 14px, 1.5 line height | Body copy and controls. |
| `type.label` | IBM Plex Mono | 11px | Uppercase kickers and section labels (`.mono-kicker`). |

IBM Plex Mono is the only monospace family.

Studio Serif is our own typeface, drawn for the wordmark and headlines and inspired by Noto Serif. It is one variable file with weights 400 to 700. It covers Western and Central European Latin. Cyrillic and Greek fall back to a system serif. Keep it at 13px or larger and use Geist for controls and long copy. The [drawings and build script](fonts/studio-serif/README.md) explain how to change a letter.

## Space

Use the steps 4, 8, 12, 16, 24, 32 and 48px. The `space` keys in `tokens.ts` are Tailwind steps, so 12px is `p-3` and 24px is `gap-6`.

## Motion

| Token (TS) | CSS var | Value | Use |
| --- | --- | --- | --- |
| `motion.fast` | `--duration-fast` | 120ms | Hover and press. |
| `motion.base` | `--duration-base` | 200ms, ease-out | Panels and menus opening. |

Both durations become 0ms under `prefers-reduced-motion`.

## Still banned

- Ad-hoc radii. Use the scale above. Lint rejects `rounded-[Npx]` off the scale in editor, dashboard and navigation code.
- Blur outside `surface-float`. Lint rejects raw `backdrop-blur*` in `app/canvas-v1`.
- A second brand color. `#4B57DB` is the only accent. Exception: official third-party agent marks saved under `public/agents/` (`AgentClientLogos.tsx`) render in `var(--text-muted)` while disconnected and transition to their official brand colors when connected (150ms, off under `prefers-reduced-motion`).
- Orange.
- Text under 4.5:1 contrast. Lint rejects `text-[#A0A0A0]` in `app/` and `components/`.

## Changing a token

Edit `lib/design/tokens.ts` and `app/globals.css` in the same change. Radii also live in `TOKEN_RADII_PX` in the ESLint plugin. Run `npm run proof:repo-invariants` to confirm they agree.
