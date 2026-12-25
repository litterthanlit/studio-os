import { designTokens } from "../../../../lib/design/tokens";

const { shell, status, editor, radius, motion } = designTokens;
type Theme = "light" | "dark";

const pick = (token: { value: string; dark?: string }, theme: Theme) => (theme === "dark" && token.dark) || token.value;

export function colors(theme: Theme) {
  return {
    page: pick(shell.page, theme),
    surface: pick(shell.surface, theme),
    field: pick(shell.input, theme),
    hover: pick(shell.hover, theme),
    ink: pick(shell.text, theme),
    second: pick(shell.textSecondary, theme),
    line: pick(shell.hairline, theme),
    edge: pick(editor.chipBorder, theme),
    grip: pick(shell.textDisabled, theme),
    /** The selected half of a switch, lighter than its track in both themes. */
    raised: pick(editor.field, theme),
    // The brand blue is under 3:1 on the dark surfaces, so dots and rings use the editor's lighter ring there.
    accent: theme === "dark" ? editor.focusRing.dark : status.brand.value,
    tint: pick(editor.accentTint, theme),
    success: pick(status.success, theme),
    warning: pick(status.warning, theme),
    error: pick(status.error, theme),
  };
}

export function tokensCss() {
  const block = (theme: Theme) => [
    ...Object.entries(colors(theme)).map(([name, value]) => `--${name}:${value};`),
    `--shadow:${pick(editor.shadowRow, theme)};`,
  ].join("");
  return `:root{color-scheme:light;${block("light")}--corner-small:${radius.md.value};--corner:${radius.panel.value};--fast:${motion.fast.value};--base:${motion.base.value};}
@media (prefers-color-scheme: dark){:root{color-scheme:dark;${block("dark")}}}`;
}

/** The terminal's 16 colors. The tokens have no magenta or cyan, and their green is too dim on dark. */
export function terminalTheme(theme: Theme) {
  const c = colors(theme);
  const dark = theme === "dark";
  const blue = dark ? "#ACB5FF" : status.brand.value;
  const green = dark ? "#7FD0A6" : c.success;
  const magenta = dark ? "#D9A6E8" : "#8E3AA8";
  const cyan = dark ? "#7FCFD8" : "#0E6F78";
  const black = dark ? c.second : c.ink;
  const white = dark ? c.ink : c.second;
  return {
    background: c.surface, foreground: c.ink, cursor: c.ink, cursorAccent: c.surface,
    selectionBackground: dark ? "#3A3F6B" : "#DADEFB",
    scrollbarSliderBackground: `${c.grip}33`, scrollbarSliderHoverBackground: `${c.grip}66`, scrollbarSliderActiveBackground: `${c.grip}99`,
    black, red: c.error, green, yellow: c.warning, blue, magenta, cyan, white,
    brightBlack: c.second, brightRed: c.error, brightGreen: green, brightYellow: c.warning,
    brightBlue: blue, brightMagenta: magenta, brightCyan: cyan, brightWhite: c.ink,
  };
}
