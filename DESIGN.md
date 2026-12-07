# Studio OS design standard

This page says what Studio OS UI aims for. The values live in `lib/design/tokens.ts`. That file is the single source. `app/globals.css` carries the same values as CSS variables and Tailwind utilities, and `npm run proof:repo-invariants` fails when the two disagree. ESLint (`scripts/eslint-plugin-studio-os.mjs`) points class names back at these tokens.

Aim for calm, dense, precise tools. Linear, Vercel and Stripe set the tone: quiet surfaces, one accent, sharp type, small radii. Use them as a reference for tone. Do not copy their layouts or components.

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

- **Editor** (canvas, panels, dock) keeps the gray dotted workspace. Nothing below applies to it.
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
| `type.display` | Bespoke Serif | 40px, 56px line height | Marketing and empty-state headlines. |
| `type.title` | Geist 600 | 20px | Page and panel titles. |
| `type.body` | Geist 400 | 14px, 1.5 line height | Body copy and controls. |
| `type.label` | IBM Plex Mono | 11px | Uppercase kickers and section labels (`.mono-kicker`). |

IBM Plex Mono is the only monospace family.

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
