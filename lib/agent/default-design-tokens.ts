import type { DesignSystemTokens } from "@/lib/canvas/generate-system";

const LIGHT_NEUTRALS: DesignSystemTokens["colors"] = {
  primary: "#111111",
  secondary: "#2A2A2A",
  accent: "#111111",
  background: "#FAFAFA",
  surface: "#FFFFFF",
  text: "#111111",
  textMuted: "#6B6B6B",
  border: "#E5E5E5",
};
const DARK_NEUTRALS: DesignSystemTokens["colors"] = {
  primary: "#F5F5F5",
  secondary: "#262626",
  accent: "#F5F5F5",
  background: "#111111",
  surface: "#1C1C1C",
  text: "#F5F5F5",
  textMuted: "#A3A3A3",
  border: "#2E2E2E",
};

/** A complete palette to draw with where nobody has chosen colors. */
export function neutralColors(isDark: boolean): DesignSystemTokens["colors"] {
  return { ...(isDark ? DARK_NEUTRALS : LIGHT_NEUTRALS) };
}

export function isPlaceholderColor(role: keyof DesignSystemTokens["colors"], value: string | undefined): boolean {
  return sameColor(value, LIGHT_NEUTRALS[role]) || sameColor(value, DARK_NEUTRALS[role]);
}

/** Neutral values to draw with when a project has none. They say nothing about the project. */
export function defaultDesignTokens(): DesignSystemTokens {
  return {
    colors: neutralColors(false),
    typography: {
      fontFamily: "system-ui",
      scale: {
        xs: "0.75rem",
        sm: "0.875rem",
        base: "1rem",
        lg: "1.125rem",
        xl: "1.25rem",
        "2xl": "1.5rem",
        "3xl": "1.875rem",
        "4xl": "2.25rem",
      },
      weights: { normal: 400, medium: 500, semibold: 600, bold: 700 },
      lineHeight: { tight: "1.1", normal: "1.45", relaxed: "1.7" },
    },
    spacing: { unit: 8, scale: { "1": "8px", "2": "16px", "4": "32px", "8": "64px" } },
    radii: { sm: "2px", md: "4px", lg: "6px", xl: "8px", full: "9999px" },
    shadows: { sm: "none", md: "0 8px 24px rgba(0,0,0,.08)", lg: "0 16px 48px rgba(0,0,0,.12)" },
    animation: {
      spring: {
        smooth: { stiffness: 180, damping: 24 },
        snappy: { stiffness: 280, damping: 20 },
        gentle: { stiffness: 120, damping: 28 },
        bouncy: { stiffness: 320, damping: 16 },
      },
    },
  };
}

/** Studio's own colors and font, stored as the defaults of projects from before the neutral ones. */
export const STUDIO_DEFAULT_COLORS = { accent: "#4B57DB", background: "#FAFAF8", border: "#E5E5E0" };

function earlierDefaults(): DesignSystemTokens[] {
  const neutral = defaultDesignTokens();
  const studio: DesignSystemTokens = {
    ...neutral,
    colors: { ...neutral.colors, ...STUDIO_DEFAULT_COLORS },
    typography: { ...neutral.typography, fontFamily: "Geist Sans" },
  };
  // What the repo analyzer stored for a repo it found nothing in.
  const emptyRepo: DesignSystemTokens = {
    ...studio,
    spacing: { unit: 8, scale: { "0": "0", "1": "8px", "2": "16px", "3": "24px", "4": "32px", "6": "48px", "8": "64px" } },
    radii: { sm: "4px", md: "6px", lg: "9px", xl: "12px", full: "9999px" },
    shadows: { sm: "0 1px 2px rgba(0,0,0,0.06)", md: "0 4px 6px -1px rgba(0,0,0,0.1)", lg: "0 10px 15px -3px rgba(0,0,0,0.1)" },
    animation: {
      spring: {
        smooth: { stiffness: 220, damping: 26 },
        snappy: { stiffness: 320, damping: 22 },
        gentle: { stiffness: 160, damping: 28 },
        bouncy: { stiffness: 400, damping: 16 },
      },
    },
  };
  return [studio, emptyRepo];
}

function sameColor(actual: string | undefined, expected: string): boolean {
  return typeof actual === "string" && actual.trim().toUpperCase() === expected.toUpperCase();
}

function sameJsonValue(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual === null || expected === null || typeof actual !== typeof expected) return false;
  if (typeof actual === "string" && typeof expected === "string") {
    return actual.trim().toLowerCase() === expected.trim().toLowerCase();
  }
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) {
      return false;
    }
    return actual.every((item, i) => sameJsonValue(item, expected[i]));
  }
  if (typeof actual === "object" && typeof expected === "object") {
    const aRec = actual as Record<string, unknown>;
    const bRec = expected as Record<string, unknown>;
    const aKeys = Object.keys(aRec).filter((k) => aRec[k] !== undefined);
    const bKeys = Object.keys(bRec).filter((k) => bRec[k] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((k) => sameJsonValue(aRec[k], bRec[k]));
  }
  return false;
}

/**
 * True only for unmodified default tokens, today's or an earlier version's.
 * Comparing all colors plus typography/spacing/radii/shadows/animation ensures a designer
 * who keeps #4B57DB/#FAFAF8 while customizing primary, fontFamily, spacing, or radii
 * never has their custom token set discarded.
 */
export function isDefaultDesignTokens(
  tokens: (Pick<DesignSystemTokens, "colors"> & Partial<Omit<DesignSystemTokens, "colors">>) | null | undefined,
): boolean {
  if (!tokens?.colors) return true;
  return [defaultDesignTokens(), ...earlierDefaults()].some((defaults) => matchesDefaults(tokens, defaults));
}

function matchesDefaults(
  tokens: Pick<DesignSystemTokens, "colors"> & Partial<Omit<DesignSystemTokens, "colors">>,
  defaults: DesignSystemTokens,
): boolean {
  const colorKeys = Object.keys(defaults.colors) as Array<keyof DesignSystemTokens["colors"]>;
  for (const key of colorKeys) {
    if (!sameColor(tokens.colors[key], defaults.colors[key])) {
      return false;
    }
  }
  if (tokens.typography !== undefined && !sameJsonValue(tokens.typography, defaults.typography)) {
    return false;
  }
  if (tokens.spacing !== undefined && !sameJsonValue(tokens.spacing, defaults.spacing)) {
    return false;
  }
  if (tokens.radii !== undefined && !sameJsonValue(tokens.radii, defaults.radii)) {
    return false;
  }
  if (tokens.shadows !== undefined && !sameJsonValue(tokens.shadows, defaults.shadows)) {
    return false;
  }
  if (tokens.animation !== undefined && !sameJsonValue(tokens.animation, defaults.animation)) {
    return false;
  }
  return true;
}
