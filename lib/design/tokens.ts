/**
 * Studio OS design tokens: the single source for the values in DESIGN.md.
 *
 * A token with `cssVar` is mirrored in app/globals.css (`:root`, `html[data-theme="light"]`
 * and `@theme inline`); `npm run proof:repo-invariants` fails when the two disagree.
 * A `dark` value is mirrored in the `[data-theme="dark"]` block and checked the same way.
 * Tokens without `cssVar` have no CSS variable yet and are applied through `utility`.
 */

export const designTokens = {
  text: {
    primary: { value: "#111111", cssVar: "--text-primary", utility: "text-text-primary" },
    secondary: { value: "#4A4A4A", cssVar: "--text-secondary", utility: "text-text-secondary" },
    muted: { value: "#6B6B6B", dark: "#9A9A9A", cssVar: "--text-muted", utility: "text-text-muted" },
    // Placeholders and text 24px or larger only: 2.6:1 on white fails 4.5:1 for body text.
    placeholder: { value: "#A0A0A0", cssVar: "--text-placeholder", utility: "text-text-placeholder" },
  },
  // Keys follow the approved token sheet. The Tailwind names predate it and keep their values,
  // so `xs` is `rounded-sm` and `sm` is `rounded-md`.
  radius: {
    xs: { value: "2px", cssVar: "--radius-sm", utility: "rounded-sm" },
    sm: { value: "4px", cssVar: "--radius-md", utility: "rounded-md" },
    md: { value: "6px", cssVar: "--radius-lg", utility: "rounded-[6px]" },
    panel: { value: "10px", cssVar: "--radius-panel", utility: "rounded-panel" },
    dialog: { value: "12px", cssVar: "--radius-dialog", utility: "rounded-dialog" },
    // Shell surfaces (dashboard pages and the New Project dialog). Shell inputs reuse `panel` (10px).
    card: { value: "16px", cssVar: "--radius-card", utility: "rounded-card" },
    sheet: { value: "20px", cssVar: "--radius-sheet", utility: "rounded-sheet" },
  },
  // The shell look: dashboard pages and the New Project dialog. The editor keeps the gray dotted
  // workspace. Declared on `:root` and `[data-theme="dark"]`, so portaled dialogs read them too.
  shell: {
    page: { value: "#F7F7F5", dark: "#111113", cssVar: "--shell-page", utility: "bg-shell-page" },
    surface: { value: "#FFFFFF", dark: "#1A1A1D", cssVar: "--shell-surface", utility: "bg-shell-surface" },
    input: { value: "#F4F4F5", dark: "#232327", cssVar: "--shell-input", utility: "bg-shell-input" },
    hover: { value: "#F4F4F5", dark: "#232327", cssVar: "--shell-hover", utility: "bg-shell-hover" },
    text: { value: "#18181B", dark: "#F4F4F5", cssVar: "--shell-text", utility: "text-shell-text" },
    // 4.8:1 on the filled input. Meets 4.5:1 on every shell surface in both themes.
    textSecondary: { value: "#6B6B75", dark: "#A1A1AA", cssVar: "--shell-text-secondary", utility: "text-shell-secondary" },
    // Inactive items only (a step not reached yet). Below 4.5:1, so never body copy.
    textDisabled: { value: "#A1A1AA", dark: "#71717A", cssVar: "--shell-text-disabled", utility: "text-shell-disabled" },
    hairline: { value: "#F0F0EE", dark: "#2A2A2E", cssVar: "--shell-hairline", utility: "border-shell-hairline" },
    shadow: {
      value: "0 1px 2px rgba(0, 0, 0, 0.03), 0 12px 40px rgba(0, 0, 0, 0.05)",
      dark: "0 1px 2px rgba(0, 0, 0, 0.3), 0 12px 40px rgba(0, 0, 0, 0.4)",
      cssVar: "--shell-shadow-panel",
      utility: "shadow-shell-panel",
    },
  },
  // The editor look ("split"): soft white floating panels, gray groups, white fields with crisp
  // 4px corners. Declared on `:root`, `[data-theme="dark"]` and both `.editor-shell` themes, so the
  // editor follows its own theme preference. Shell pages never read these.
  editor: {
    canvas: { value: "#F2F2F0", dark: "#111113", cssVar: "--ed-canvas", utility: "bg-[var(--ed-canvas)]" },
    canvasDot: { value: "rgba(0, 0, 0, 0.045)", dark: "rgba(255, 255, 255, 0.05)", cssVar: "--ed-canvas-dot" },
    panel: { value: "#FFFFFF", dark: "#1A1A1D", cssVar: "--ed-panel", utility: "editor-panel" },
    group: { value: "#F5F5F4", dark: "#232327", cssVar: "--ed-group", utility: "editor-group" },
    field: { value: "#FFFFFF", dark: "#2A2A2F", cssVar: "--ed-field", utility: "editor-field" },
    chipBorder: { value: "#ECECEA", dark: "#303036", cssVar: "--ed-chip-border", utility: "editor-chip" },
    text: { value: "#18181B", dark: "#F4F4F5", cssVar: "--ed-text" },
    textSecondary: { value: "#3F3F46", dark: "#D4D4D8", cssVar: "--ed-text-secondary" },
    // The rule sheet names #71717A (4.4:1 on a gray group). This is the nearest value that reaches 4.5:1 on panel, group, field and canvas.
    textMuted: { value: "#6C6C76", dark: "#A1A1AA", cssVar: "--ed-text-muted" },
    // Disabled or decorative only. Below 4.5:1.
    textDisabled: { value: "#A1A1AA", dark: "#71717A", cssVar: "--ed-text-disabled" },
    // Icons at rest. Non-text, so 3:1 is enough.
    icon: { value: "#71717A", dark: "#A1A1AA", cssVar: "--ed-icon" },
    ink: { value: "#18181B", dark: "#F4F4F5", cssVar: "--ed-ink" },
    inkText: { value: "#FFFFFF", dark: "#18181B", cssVar: "--ed-ink-text" },
    accentPressed: { value: "#3F4AC4", dark: "#5B67EB", cssVar: "--ed-accent-pressed" },
    accentTint: { value: "rgba(75, 87, 219, 0.10)", dark: "rgba(75, 87, 219, 0.22)", cssVar: "--ed-accent-tint" },
    focusRing: { value: "rgba(75, 87, 219, 0.55)", dark: "rgba(172, 181, 255, 0.65)", cssVar: "--ed-focus-ring" },
    shadowPanel: {
      value: "0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 32px rgba(0, 0, 0, 0.06)",
      dark: "0 1px 2px rgba(0, 0, 0, 0.3), 0 8px 32px rgba(0, 0, 0, 0.4)",
      cssVar: "--ed-shadow-panel",
    },
    shadowRow: {
      value: "0 1px 2px rgba(0, 0, 0, 0.05)",
      dark: "0 1px 2px rgba(0, 0, 0, 0.35)",
      cssVar: "--ed-shadow-row",
    },
    shadowArtboard: {
      value: "0 1px 2px rgba(0, 0, 0, 0.05), 0 12px 40px rgba(0, 0, 0, 0.08)",
      dark: "0 0 0 1px rgba(255, 255, 255, 0.07), 0 12px 40px rgba(0, 0, 0, 0.5)",
      cssVar: "--ed-shadow-artboard",
    },
    // Radius by role. `control` is a field or a row, `tool` a dock or icon button, `button` a text
    // button, `group` a gray group or the dock, `panel` a floating panel, `dialog` an editor dialog.
    // Inner radius = outer radius - inset (a 16px panel with a 6px inset holds a 10px group).
    // `pill` is a status chip. Artboards use 2 to 4px, so they need no token.
    radius: {
      control: { value: "4px", cssVar: "--ed-radius-control", utility: "rounded-md" },
      tool: { value: "6px", cssVar: "--ed-radius-tool", utility: "rounded-[6px]" },
      button: { value: "8px", cssVar: "--ed-radius-button", utility: "rounded-[8px]" },
      group: { value: "10px", cssVar: "--ed-radius-group", utility: "rounded-panel" },
      panel: { value: "16px", cssVar: "--ed-radius-panel", utility: "rounded-card" },
      dialog: { value: "20px", cssVar: "--ed-radius-dialog", utility: "rounded-sheet" },
      pill: { value: "999px", cssVar: "--ed-radius-pill", utility: "rounded-full" },
    },
  },
  status: {
    brand: { value: "#4B57DB", cssVar: "--accent", utility: "text-accent" },
    success: { value: "#1F7A4D", cssVar: "--success", utility: "text-success" },
    warning: { value: "#9A5B00", dark: "#E9B84F", cssVar: "--warning", utility: "text-warning" },
    // One red: `--destructive` aliases `--error`. `dark` is the value in `[data-theme="dark"]`.
    error: { value: "#B3261E", dark: "#F4A7A2", cssVar: "--error", utility: "text-error" },
  },
  surface: {
    flat: {
      background: { value: "#FFFFFF", cssVar: "--surface" },
      border: { value: "#E5E5E0", cssVar: "--border" },
    },
    float: {
      background: { value: "rgba(255, 255, 255, 0.72)", dark: "rgba(28, 28, 32, 0.72)", cssVar: "--surface-float-bg" },
      backdrop: { value: "blur(16px) saturate(1.4)", dark: "blur(16px) saturate(1.4)", cssVar: "--surface-float-backdrop" },
      border: { value: "1px solid rgba(0, 0, 0, 0.07)", dark: "1px solid rgba(255, 255, 255, 0.08)", cssVar: "--surface-float-border" },
      shadow: {
        value: "0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.08)",
        dark: "0 1px 2px rgba(0, 0, 0, 0.3), 0 8px 24px rgba(0, 0, 0, 0.4)",
        cssVar: "--surface-float-shadow",
      },
      utility: "surface-float",
    },
    overlay: {
      background: { value: "#FFFFFF", dark: "#1C1C1F", cssVar: "--surface-overlay-bg" },
      border: { value: "1px solid rgba(0, 0, 0, 0.07)", dark: "1px solid rgba(255, 255, 255, 0.08)", cssVar: "--surface-overlay-border" },
      shadow: {
        value: "0 2px 4px rgba(0, 0, 0, 0.04), 0 16px 40px rgba(0, 0, 0, 0.12)",
        dark: "0 2px 4px rgba(0, 0, 0, 0.4), 0 16px 40px rgba(0, 0, 0, 0.6)",
        cssVar: "--surface-overlay-shadow",
      },
      utility: "surface-overlay",
    },
  },
  type: {
    display: { family: "Bespoke Serif", size: "40px", lineHeight: "56px" },
    title: { family: "Geist", size: "20px", weight: 600 },
    body: { family: "Geist", size: "14px", lineHeight: "1.5", weight: 400 },
    label: { family: "IBM Plex Mono", size: "11px", utility: "mono-kicker" },
  },
  // Keys are Tailwind spacing steps: `space[3]` is `p-3` / `gap-3`.
  space: {
    1: { value: "4px" },
    2: { value: "8px" },
    3: { value: "12px" },
    4: { value: "16px" },
    6: { value: "24px" },
    8: { value: "32px" },
    12: { value: "48px" },
  },
  // Both durations drop to 0ms under prefers-reduced-motion (see app/globals.css).
  motion: {
    fast: { value: "120ms", cssVar: "--duration-fast" },
    base: { value: "200ms", cssVar: "--duration-base" },
    easing: { value: "ease-out" },
  },
} as const;

