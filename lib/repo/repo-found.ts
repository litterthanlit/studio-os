// lib/repo/repo-found.ts
// What the repo itself sets. `designTokens` is always complete so Studio can draw with it, which means
// some of its values are neutral fillers. Only what is recorded here may be said about the repo.

import type { DesignSystemTokens } from "../canvas/generate-system";
import type { TasteProfile } from "../../types/taste-profile";
import { composite, parseColor, toHex } from "../verify/color";

export type RepoColorRole = keyof DesignSystemTokens["colors"];

/** `from` reads "--primary in app/globals.css", or just "--primary" when only the variable is known. */
export type RepoFoundValue = { value: string; from?: string };

export type RepoFound = {
  colors: Partial<Record<RepoColorRole, RepoFoundValue>>;
  fonts: string[];
  /** Null when the repo sets none. Absent when the sync did not record it. */
  radius?: RepoFoundValue | null;
  /** Colors whose names do not say what they are for. Listed when the roles above are not all known. */
  named?: Array<RepoFoundValue & { name: string }>;
};

/** The working step of a color scale, such as `primary: { 500: … }` in a Tailwind config. */
const BRAND_SCALE = ["primary", "brand", "accent"].flatMap((name) => [`--color-${name}-500`, `--color-${name}-600`, `--${name}-500`, `--${name}-600`]);

/** Variables that can fill each role, best first. The accent is picked by color as well as by name. */
export const COLOR_ROLE_VARS: Record<RepoColorRole, string[]> = {
  background: ["--color-background", "--background", "--bg", "--color-bg", "--canvas", "--flat-canvas", "--well"],
  surface: [
    "--color-surface",
    "--surface",
    "--surface-1",
    "--flat-paper",
    "--flat-surface-1",
    "--paper",
    "--surface-2",
    "--color-card",
    "--card",
    "--popover",
    "--color-muted",
  ],
  text: ["--color-foreground", "--foreground", "--fg", "--flat-fg", "--color-text", "--text"],
  textMuted: [
    "--color-muted-foreground",
    "--muted-foreground",
    "--fg-muted",
    "--fg-subtle",
    "--flat-fg-muted",
    "--color-text-muted",
    "--text-muted",
  ],
  accent: ["--color-accent", "--accent", "--accent-text", "--color-brand", "--brand", "--color-primary", "--primary", ...BRAND_SCALE],
  primary: ["--color-primary", "--primary", "--color-brand", "--brand", ...BRAND_SCALE, "--fg", "--flat-fg"],
  secondary: ["--color-secondary", "--secondary", "--color-muted", "--muted", "--surface-2", "--surface-3", "--well"],
  border: ["--color-border", "--border", "--line", "--line-strong", "--flat-line", "--color-input", "--input"],
};

/** Focus and selection colors stand in for an accent only when nothing better exists. */
export const HIGHLIGHT_VARS = ["--color-ring", "--ring", "--select", "--focus"];

export const COLOR_ROLES = Object.keys(COLOR_ROLE_VARS) as RepoColorRole[];
const roleLabel = (role: RepoColorRole) => (role === "textMuted" ? "muted text" : role);

export function isNothingFound(found: RepoFound): boolean {
  return Object.keys(found.colors).length === 0 && !found.named?.length && found.fonts.length === 0 && !found.radius;
}

const MAX_NAMED = 8;

/** The repo's colors that fill no role, as they look over `background`. */
export function namedColors(
  vars: Record<string, string>,
  colors: RepoFound["colors"],
  background: string,
  sources: Record<string, string> = {},
): NonNullable<RepoFound["named"]> {
  const seen = new Set(Object.values(colors).map(({ value }) => value));
  const named: NonNullable<RepoFound["named"]> = [];
  for (const [name, raw] of Object.entries(vars)) {
    const value = opaqueHex(raw, background);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    named.push({ name, value, ...(sources[name] ? { from: sources[name] } : {}) });
    if (named.length === MAX_NAMED) break;
  }
  return named;
}

const namedList = (named: NonNullable<RepoFound["named"]>) => named.map(({ name, value }) => `${name} ${value}`).join(", ");

/** Enough colors to design with, so the rest need not be chosen. */
export function hasWholePalette({ colors }: RepoFound): boolean {
  return Boolean(colors.background && colors.surface && colors.text && colors.accent);
}

/** Light or dark, or null for a repo that sets neither a background nor a dark theme. */
export function knownColorMode(taste: Pick<TasteProfile, "origin" | "repoFound" | "colorBehavior">): TasteProfile["colorBehavior"]["mode"] | null {
  const mode = taste.colorBehavior?.mode ?? null;
  const isGuess = taste.origin === "repo-seed" && taste.repoFound && !taste.repoFound.colors.background;
  return isGuess && mode !== "mixed" ? null : mode;
}

/** What to do about colors when the repo sets only some of them. */
export function repoPaletteText({ colors, radius, named = [] }: RepoFound): string {
  const isKnown = (role: RepoColorRole) => Boolean(colors[role]);
  if (!COLOR_ROLES.some(isKnown)) {
    return named.length > 0
      ? `Build the palette from the colors this repo names: ${namedList(named)}. Studio could not tell what each is for. The color token values are placeholders.`
      : "No color variables found in the files Studio read. Match the colors in the app's own styles if you can see them, or choose a palette that fits. The color token values are placeholders.";
  }
  const kept = COLOR_ROLES.filter(isKnown).map((role) => `${roleLabel(role)} ${colors[role]!.value}`).join(", ");
  // An older sync cannot say which other colors the repo sets.
  if (radius === undefined) return `Keep the colors found in this repo: ${kept}. Choose the other colors to fit.`;
  const missing = COLOR_ROLES.filter((role) => !isKnown(role)).map(roleLabel).join(", ");
  const choose = named.length > 0 ? `Choose those from the other colors it names where they fit: ${namedList(named)}` : "Choose those to fit";
  return `Keep the colors found in this repo: ${kept}. Not found: ${missing}. ${choose}. Their token values are placeholders.`;
}

/** What the repo sets, as one sentence each. */
export function repoFoundText(found: RepoFound): string {
  const source = ({ from }: RepoFoundValue) => (from ? ` (${from})` : "");
  const colors = COLOR_ROLES.flatMap((role) => {
    const color = found.colors[role];
    return color ? [`${roleLabel(role)} ${color.value}${source(color)}`] : [];
  });
  const named = (found.named ?? []).map((color) => (color.from ? `${color.value} (${color.from})` : `${color.name} ${color.value}`));
  return [
    ...(colors.length > 0 ? [`Colors found in this repo: ${colors.join(", ")}.`] : []),
    ...(named.length > 0 ? [`${colors.length > 0 ? "Other colors" : "Colors"} it names without saying what they are for: ${named.join(", ")}.`] : []),
    ...(colors.length + named.length === 0 ? ["No color variables found in the files Studio read."] : []),
    found.fonts.length > 0 ? `Fonts found: ${found.fonts.slice(0, 4).join(", ")}.` : "No fonts found.",
    ...(found.radius ? [`Corner radius found: ${found.radius.value}${source(found.radius)}.`] : []),
    ...(found.radius === null ? ["No corner radius variable found."] : []),
  ].join(" ");
}

/** A color as it looks over `background`, or "" when the value shows none. */
export function opaqueHex(value: string | null | undefined, background: string): string {
  const color = parseColor(value);
  if (!color || color.a === 0) return "";
  return toHex(composite(color, parseColor(background)!)).toUpperCase();
}

/** For a person: what Studio looked for and did not find, or null when nothing is missing or it is not known. */
export function missingFromRepo({ colors, fonts, radius, named }: RepoFound): string | null {
  // An older sync did not record what it found.
  if (radius === undefined) return null;
  const missing = [
    ...(Object.keys(colors).length === 0 && !named?.length ? ["color variables"] : []),
    ...(fonts.length === 0 ? ["fonts"] : []),
  ];
  return missing.length > 0 ? `No ${missing.join(" or ")} found in the files Studio read.` : null;
}

type SnapshotFindings = {
  extractedCssVars?: unknown;
  fonts?: Array<{ family: string }> | null;
  summary?: Record<string, unknown> | null;
};

/**
 * What a repo snapshot recorded. A snapshot from before `summary.found` recorded nothing, so there
 * a role counts as found only when one of the repo's CSS variables sets it.
 */
export function repoFoundFromSnapshot(
  snapshot: SnapshotFindings,
  tokens: DesignSystemTokens,
): { found: RepoFound; recorded: boolean } {
  const recorded = snapshot.summary?.found as RepoFound | undefined;
  if (recorded?.colors && Array.isArray(recorded.fonts)) return { found: recorded, recorded: true };

  const light = (snapshot.extractedCssVars as { light?: Record<string, string> } | null | undefined)?.light ?? {};
  const over = COLOR_ROLE_VARS.background.map((name) => opaqueHex(light[name], "#FFFFFF")).find(Boolean) ?? "#FFFFFF";
  const colors: RepoFound["colors"] = {};
  for (const role of COLOR_ROLES) {
    const names = [...COLOR_ROLE_VARS[role], ...(role === "accent" ? HIGHLIGHT_VARS : [])]
      .filter((name) => opaqueHex(light[name], over));
    const name = names.find((candidate) => opaqueHex(light[candidate], over) === tokens.colors[role].toUpperCase()) ?? names[0];
    if (name) colors[role] = { value: opaqueHex(light[name], over), from: name };
  }
  const found: RepoFound = { colors, fonts: (snapshot.fonts ?? []).map(({ family }) => family) };
  if (!hasWholePalette(found)) found.named = namedColors(light, colors, over);
  return { found, recorded: false };
}

type SeedProfile = Pick<TasteProfile, "colorBehavior" | "typographyTraits" | "adjectives" | "archetypeMatch" | "archetypeConfidence" | "repoFound">;

/** A repo seed whose suggested colors are only the ones in `found`. */
export function withRepoFound<T extends Pick<TasteProfile, "colorBehavior">>(seed: T, found: RepoFound): T & { repoFound: RepoFound } {
  const suggestedColors: TasteProfile["colorBehavior"]["suggestedColors"] = {};
  for (const role of ["background", "surface", "text", "accent", "secondary"] as const) {
    const color = found.colors[role];
    if (color) suggestedColors[role] = color.value;
  }
  return { ...seed, repoFound: found, colorBehavior: { ...seed.colorBehavior, suggestedColors } };
}

/** Fonts to set text in. A monospaced font is one only when the repo has no other. */
export function textFonts(families: string[]): string[] {
  const proportional = families.filter((family) => !/mono/i.test(family));
  return proportional.length > 0 ? proportional : families;
}

/** What the first analyzer stored for a color it did not find. */
const OLD_FILLERS: Partial<Record<RepoColorRole, string[]>> = {
  background: ["#FAFAF8"],
  text: ["#111111", "#F4F4F6"],
  surface: ["#FFFFFF"],
  accent: ["#4B57DB"],
  secondary: ["#2A2A2A"],
};
/** Fillers that are also what many apps use. They count as found when another color was. */
const COMMON_FILLERS = new Set(["#FFFFFF", "#111111"]);

/**
 * A seed stored before `repoFound` mixes the repo's values with Studio's fillers. Keep what can only
 * have come from the repo, and drop the traits that never did.
 */
export function readRepoSeed<T extends SeedProfile>(seed: T): T & { repoFound: RepoFound } {
  if (seed.repoFound) return seed as T & { repoFound: RepoFound };
  const suggested = Object.entries(seed.colorBehavior?.suggestedColors ?? {}) as Array<[RepoColorRole, string]>;
  const isFiller = ([role, value]: [RepoColorRole, string]) => OLD_FILLERS[role]?.includes(value.toUpperCase()) ?? false;
  const real = suggested.filter((entry) => !isFiller(entry));
  const kept = real.length > 0 ? suggested.filter((entry) => !isFiller(entry) || COMMON_FILLERS.has(entry[1].toUpperCase())) : [];
  const fonts = seed.typographyTraits?.recommendedPairings ?? [];
  return withRepoFound(
    {
      ...seed,
      adjectives: [],
      archetypeMatch: "",
      archetypeConfidence: 0,
      typographyTraits: { ...seed.typographyTraits, recommendedPairings: textFonts(fonts) },
    },
    { colors: Object.fromEntries(kept.map(([role, value]) => [role, { value }])), fonts },
  );
}
