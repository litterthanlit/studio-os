// lib/canvas/design-tokens-export.ts
// DesignSystemTokens + taste palette → CSS custom properties + Tailwind theme fragment.

import type { DesignSystemTokens } from "./generate-system";
import type { TasteProfile } from "@/types/taste-profile";
import { defaultDesignTokens } from "@/lib/agent/default-design-tokens";
import { buildVariableCssBlocks, type DesignVariableStore } from "./design-variables";

export type DesignTokensExportInput = {
  tokens?: DesignSystemTokens | null;
  tasteProfile?: TasteProfile | null;
  variableStore?: DesignVariableStore | null;
};

function resolvePalette(input: DesignTokensExportInput) {
  const tokens = input.tokens ?? defaultDesignTokens();
  const suggested = input.tasteProfile?.colorBehavior.suggestedColors;

  return {
    background: suggested?.background ?? tokens.colors.background,
    surface: suggested?.surface ?? tokens.colors.surface,
    text: suggested?.text ?? tokens.colors.text,
    textMuted: tokens.colors.textMuted,
    accent: suggested?.accent ?? tokens.colors.accent,
    primary: tokens.colors.primary,
    secondary: suggested?.secondary ?? tokens.colors.secondary,
    border: tokens.colors.border,
  };
}

export function buildTokensCss(input: DesignTokensExportInput = {}): string {
  const tokens = input.tokens ?? defaultDesignTokens();

  if (input.variableStore) {
    const varBlocks = buildVariableCssBlocks(input.variableStore);
    const existingCssVars = new Set(input.variableStore.variables.map((v) => v.cssVar));
    const extraRootLines: string[] = [
      `  --font-family: ${tokens.typography.fontFamily};`,
      `  --spacing-unit: ${tokens.spacing.unit}px;`,
    ];
    if (!existingCssVars.has("--radius-sm")) extraRootLines.push(`  --radius-sm: ${tokens.radii.sm};`);
    if (!existingCssVars.has("--radius-md")) extraRootLines.push(`  --radius-md: ${tokens.radii.md};`);
    if (!existingCssVars.has("--radius-lg")) extraRootLines.push(`  --radius-lg: ${tokens.radii.lg};`);
    extraRootLines.push(`  --shadow-md: ${tokens.shadows.md};`);

    if (varBlocks.startsWith(":root {\n")) {
      const closingIdx = varBlocks.indexOf("\n}");
      if (closingIdx !== -1) {
        return `${varBlocks.slice(0, closingIdx)}\n${extraRootLines.join("\n")}${varBlocks.slice(closingIdx)}`;
      }
    }
    return [":root {", ...extraRootLines, "}", "", varBlocks].filter(Boolean).join("\n");
  }

  const palette = resolvePalette(input);

  const lines = [
    ":root {",
    `  --color-background: ${palette.background};`,
    `  --color-surface: ${palette.surface};`,
    `  --color-text: ${palette.text};`,
    `  --color-text-muted: ${palette.textMuted};`,
    `  --color-accent: ${palette.accent};`,
    `  --color-primary: ${palette.primary};`,
    `  --color-secondary: ${palette.secondary};`,
    `  --color-border: ${palette.border};`,
    `  --font-family: ${tokens.typography.fontFamily};`,
    `  --spacing-unit: ${tokens.spacing.unit}px;`,
    `  --radius-sm: ${tokens.radii.sm};`,
    `  --radius-md: ${tokens.radii.md};`,
    `  --radius-lg: ${tokens.radii.lg};`,
    `  --shadow-md: ${tokens.shadows.md};`,
    "}",
    "",
  ];

  return lines.join("\n");
}

function tailwindKeyForVariable(id: string, prefix: string): string {
  const stripped = id.startsWith(`${prefix}-`) ? id.slice(prefix.length + 1) : id;
  return stripped || id;
}

export function buildTailwindTokensJs(input: DesignTokensExportInput = {}): string {
  const tokens = input.tokens ?? defaultDesignTokens();
  const palette = resolvePalette(input);

  if (input.variableStore) {
    const colors: Record<string, string> = {
      background: palette.background,
      surface: palette.surface,
      foreground: palette.text,
      muted: palette.textMuted,
      accent: palette.accent,
      primary: palette.primary,
      secondary: palette.secondary,
      border: palette.border,
    };
    const borderRadius: Record<string, string> = {
      sm: tokens.radii.sm,
      md: tokens.radii.md,
      lg: tokens.radii.lg,
    };
    const spacing: Record<string, string> = { ...tokens.spacing.scale };

    for (const variable of input.variableStore.variables) {
      const ref = `var(${variable.cssVar})`;
      if (variable.scope === "color") {
        if (variable.id === "color-text") {
          colors.foreground = ref;
          colors.text = ref;
        } else if (variable.id === "color-text-muted") {
          colors.muted = ref;
          colors["text-muted"] = ref;
        } else {
          colors[tailwindKeyForVariable(variable.id, "color")] = ref;
        }
      } else if (variable.scope === "radius") {
        borderRadius[tailwindKeyForVariable(variable.id, "radius")] = ref;
      } else if (variable.scope === "spacing") {
        const key = variable.id.startsWith("space-")
          ? variable.id.slice("space-".length)
          : tailwindKeyForVariable(variable.id, "spacing");
        spacing[key || variable.id] = ref;
      }
    }

    const themeExtend = {
      colors,
      fontFamily: {
        sans: [tokens.typography.fontFamily],
      },
      borderRadius,
      spacing,
    };

    return `/** Generated by Studio OS — merge into tailwind.config theme.extend */
module.exports = ${JSON.stringify({ theme: { extend: themeExtend } }, null, 2)};
`;
  }

  const themeExtend = {
    colors: {
      background: palette.background,
      surface: palette.surface,
      foreground: palette.text,
      muted: palette.textMuted,
      accent: palette.accent,
      primary: palette.primary,
      secondary: palette.secondary,
      border: palette.border,
    },
    fontFamily: {
      sans: [tokens.typography.fontFamily],
    },
    borderRadius: {
      sm: tokens.radii.sm,
      md: tokens.radii.md,
      lg: tokens.radii.lg,
    },
    spacing: tokens.spacing.scale,
  };

  return `/** Generated by Studio OS — merge into tailwind.config theme.extend */
module.exports = ${JSON.stringify({ theme: { extend: themeExtend } }, null, 2)};
`;
}
