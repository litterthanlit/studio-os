// lib/taste/compile.ts
// Layered taste compile (master plan 1.5). Merges the taste layers —
//   derived (extracted from references) ← explicit (designer overrides) ← learned
//   (accepted preferences in scope) — plus the brief's measured directives into
// the legacy TasteProfile, the DesignKnobVector options and the tokens.
//
// Rules:
// - Every directive carries provenance.
// - HARD numeric directives come only from measured values above
//   HARD_CONFIDENCE (or the designer's explicit overrides). Perceived numeric
//   directives (px sizes, spacing, radii, padding) are SOFT.
// - The archetype is a hint weighted by its confidence, not the ontology.
// - With no measured directives and no learned rules the result is the legacy
//   compile, byte-for-byte (legacy profiles produce unchanged prompt text).
// - Precedence on the same dimension: explicit > learned > measured > perceived.

import {
  compileTasteToDirectives,
  type CompileDirectivesOptions,
  type CompiledDirectives,
  type Directive,
  type FidelityMode,
} from "@/lib/canvas/directive-compiler";
import type { DeepPartial, DesignKnobVector } from "@/lib/canvas/design-knobs";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { Preference, Provenance } from "@/lib/design-memory/types";
import type { BriefDirective } from "@/lib/intent/brief";
import { isNothingFound } from "@/lib/repo/repo-found";
import type { TasteProfile } from "@/types/taste-profile";
import { hexToRgb, oklabToRgb, rgbToHex, rgbToOklab } from "@/lib/intent/measure/color";

/** Measured values at or above this confidence may be HARD. */
export const HARD_CONFIDENCE = 0.7;

export type LearnedRule = Pick<Preference, "id" | "dimension" | "rule" | "value" | "scope" | "confidence">;

export type TasteScope = { projectId?: string; screenId?: string };

export type LayeredTaste = {
  /** derived + explicit merged (explicit as userOverrides), measured type scale applied. */
  tasteProfile: TasteProfile | null;
  /** The brief's directives (measured + perceived), each with provenance. */
  measured: BriefDirective[];
  /** Accepted preferences in scope. */
  learned: LearnedRule[];
};

type UserOverrides = NonNullable<TasteProfile["userOverrides"]>;

/** Dimensions whose values are numbers (px, ratios): HARD only when measured or explicit. */
const NUMERIC_DIMENSIONS = new Set(["typeScale", "spacingSystem", "cornerRadius", "density", "grid"]);

/** Learned-rule dimensions that map onto an explicit override field (explicit wins). */
const OVERRIDE_FIELDS: Record<string, keyof UserOverrides> = {
  headingFont: "headingFont",
  bodyFont: "bodyFont",
  palette: "palette",
  density: "density",
};

export function inScope(rule: Pick<LearnedRule, "scope">, scope: TasteScope): boolean {
  switch (rule.scope.level) {
    case "user":
      return true;
    case "project":
      return !rule.scope.targetId || rule.scope.targetId === scope.projectId;
    case "screen":
      return Boolean(scope.screenId) && rule.scope.targetId === scope.screenId;
    default:
      // Node-scoped preferences apply to edits of that node, never to generation.
      return false;
  }
}

/** body / heading / display from ascending CSS font sizes anchored to a 16px body. */
export function typeScaleFromCssSizes(sorted: number[]): { body: number; heading: number; display: number } {
  const body = 16;
  const display = Math.min(Math.max(...sorted, body + 8), 160);
  const between = sorted.filter((s) => s > body && s < display);
  const heading = between.length > 0 ? between[Math.floor((between.length - 1) / 2)]! : Math.round(Math.sqrt(body * display));
  return { body, heading, display };
}

function toLayoutDensity(value: unknown): TasteProfile["layoutBias"]["density"] | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "spacious") return "spacious";
  if (normalized === "balanced" || normalized === "comfortable") return "balanced";
  if (normalized === "compact" || normalized === "dense") return "dense";
  return null;
}

/** Build the layered input. `explicit` (when given) wins over the derived profile's own overrides. */
export function compileLayeredTaste(args: {
  derived: TasteProfile | null;
  explicit?: UserOverrides | null;
  learned?: LearnedRule[];
  briefDirectives?: BriefDirective[];
  scope?: TasteScope;
}): LayeredTaste {
  const scope = args.scope ?? {};
  const learned = (args.learned ?? []).filter((rule) => inScope(rule, scope));
  const measured = args.briefDirectives ?? [];
  let tasteProfile = args.derived;
  // A repo that sets no design values has no taste to follow, unless the designer added some.
  const hasOverrides = Object.keys({ ...tasteProfile?.userOverrides, ...args.explicit }).length > 0;
  if (tasteProfile?.origin === "repo-seed" && tasteProfile.repoFound && isNothingFound(tasteProfile.repoFound) && !hasOverrides) {
    tasteProfile = null;
  }
  if (tasteProfile && args.explicit) {
    tasteProfile = { ...tasteProfile, userOverrides: { ...tasteProfile.userOverrides, ...args.explicit } };
  }

  // A measured, accepted type scale replaces an approximate one. `cssSizes` are
  // font sizes anchored to a 16px body; briefs stored before they existed carry
  // only raw `sizes`, which are used as before.
  const type = measured.find((d) => d.dimension === "typography" && d.provenance.source === "measured" && d.ownership !== "fallback");
  const typeValue = type?.value as { sizes?: number[]; cssSizes?: number[] } | undefined;
  const css = typeValue?.cssSizes && typeValue.cssSizes.length >= 3 ? [...typeValue.cssSizes].sort((a, b) => a - b) : null;
  const raw = typeValue?.sizes && typeValue.sizes.length >= 3 ? [...typeValue.sizes].sort((a, b) => a - b) : null;
  if (tasteProfile && type && (css || raw)) {
    const typeScale = css
      ? typeScaleFromCssSizes(css)
      : { body: Math.round(raw![0]!), heading: Math.round(raw![Math.floor(raw!.length / 2)]!), display: Math.round(raw![raw!.length - 1]!) };
    tasteProfile = {
      ...tasteProfile,
      typeScale,
      typeScaleSource: type.provenance.confidence >= HARD_CONFIDENCE ? "measured" : "fallback",
    };
  }
  // When an explicit brief resolution or accepted learned preference sets `density`
  // (and no designer `userOverrides.density` overrides it), reflect it onto `layoutBias.density`
  // so `deriveDesignKnobs` and `tasteTargets` compute matching `sectionPadding`.
  if (tasteProfile && !tasteProfile.userOverrides?.density) {
    const explicitBriefDensity = toLayoutDensity(
      measured.find((d) => d.dimension === "density" && d.provenance.source === "explicit")?.value,
    );
    const learnedDensityRules = learned.filter((rule) => rule.dimension === "density");
    const learnedDensity =
      learnedDensityRules.length > 0
        ? toLayoutDensity(learnedDensityRules[learnedDensityRules.length - 1]!.value)
        : null;
    const resolvedDensity = explicitBriefDensity ?? learnedDensity;
    if (resolvedDensity && tasteProfile.layoutBias?.density !== resolvedDensity) {
      tasteProfile = {
        ...tasteProfile,
        layoutBias: { ...tasteProfile.layoutBias, density: resolvedDensity },
      };
    }
  }
  // The brief wins on tone (harness fix 3): references keep form, the prompt sets the mood.
  const tone = measured.find((d) => d.dimension === "tone" && d.provenance.source === "explicit");
  if (tasteProfile && tone) tasteProfile = applyBriefTone(tasteProfile, tone.value as BriefTone);
  return { tasteProfile, measured, learned };
}

type BriefTone = { energy?: string; saturation?: string; mode?: "light" | "dark"; words: string[] };

const COLORFUL_WORDS = /\b(colou?rful|vibrant|vivid|saturated|bright|bold colou?r|neon|playful)/i;
const MUTED_WORDS = /\b(muted|monochrome|desaturated|greyscale|grayscale|black[- ]and[- ]white|restrained)/i;

/** Tone fields of a reference-derived profile replaced by the brief's tone; form fields untouched. */
export function applyBriefTone(profile: TasteProfile, tone: BriefTone): TasteProfile {
  const next: TasteProfile = { ...profile, colorBehavior: { ...profile.colorBehavior }, imageTreatment: { ...profile.imageTreatment } };
  // Any tone conflict means the references' mood words are not the brief's: use the prompt's.
  if (tone.words.length > 0) {
    next.adjectives = [...new Set(tone.words)];
  }
  if (tone.saturation === "colorful") {
    next.colorBehavior.saturation = "vivid";
    if (next.colorBehavior.accentStrategy === "no-accent") next.colorBehavior.accentStrategy = "multi-accent";
    if (next.colorBehavior.palette === "monochromatic" || next.colorBehavior.palette === "restrained") next.colorBehavior.palette = "complementary";
    if (next.imageTreatment.treatment === "desaturated" || next.imageTreatment.treatment === "duotone") next.imageTreatment.treatment = "raw";
    next.avoid = (next.avoid ?? []).filter((rule) => !COLORFUL_WORDS.test(rule));
  } else if (tone.saturation === "muted") {
    next.colorBehavior.saturation = "muted";
    next.avoid = (next.avoid ?? []).filter((rule) => !MUTED_WORDS.test(rule));
  }
  if (tone.energy === "playful") {
    next.avoid = (next.avoid ?? []).filter((rule) => !/\b(playful|whimsical|fun|bright)/i.test(rule));
    if (next.imageTreatment.treatment === "high-contrast") next.imageTreatment.treatment = "raw";
  }
  if (tone.mode) next.colorBehavior.mode = tone.mode;
  return next;
}

function isLayered(layered: LayeredTaste): boolean {
  return layered.measured.length > 0 || layered.learned.length > 0;
}

function explicitDimensions(taste: TasteProfile | null): Set<string> {
  const ov = taste?.userOverrides;
  const dims = new Set<string>();
  if (!ov) return dims;
  if (ov.headingFont) dims.add("headingFont");
  if (ov.bodyFont) dims.add("bodyFont");
  if (ov.palette?.length) dims.add("palette");
  if (ov.density) dims.add("density");
  return dims;
}

function measuredToDirective(d: BriefDirective): { directive: Directive; dimension: string; hard: boolean } {
  const dimension =
    d.dimension === "layout" ? "grid"
      : d.dimension === "typography" ? "typeScale"
        : d.dimension === "color" ? "palette"
          : d.dimension === "mode" ? "colorMode"
            : d.dimension === "tone" ? "mood"
              : d.dimension;
  const hardEligible = d.provenance.source === "explicit" || (d.provenance.source === "measured" && d.provenance.confidence >= HARD_CONFIDENCE);
  const value = Array.isArray(d.value)
    ? (d.value as unknown[]).map((v) => (typeof v === "string" ? v : typeof v === "object" && v && "hex" in v ? String((v as { hex: string }).hex) : JSON.stringify(v)))
    : typeof d.value === "string" || typeof d.value === "number"
      ? d.value
      : JSON.stringify(d.value);
  return {
    dimension,
    hard: d.hardness === "hard" && hardEligible,
    directive: { dimension, rule: d.rule, value, source: "extracted", provenance: d.provenance },
  };
}

/**
 * Directives for generation. Legacy input (no measured, no learned) → exactly
 * compileTasteToDirectives. Otherwise measured and learned directives replace
 * the perceived ones on their dimension, perceived numeric directives are
 * SOFT, and archetype-derived bans become a SOFT hint.
 */
export function compileLayeredDirectives(
  layered: LayeredTaste,
  fidelityMode: FidelityMode = "balanced",
  options: CompileDirectivesOptions = {},
): CompiledDirectives {
  const base = compileTasteToDirectives(layered.tasteProfile, fidelityMode, options);
  if (!isLayered(layered)) return base;

  const explicit = explicitDimensions(layered.tasteProfile);
  const isExplicit = (d: Directive) => d.provenance?.source === "explicit";
  let hard = [...base.hard];
  let soft = [...base.soft];
  const avoid = [...base.avoid];
  const replace = (dimension: string) => {
    hard = hard.filter((d) => d.dimension !== dimension || isExplicit(d));
    soft = soft.filter((d) => d.dimension !== dimension || isExplicit(d));
  };

  // 1. Perceived numeric directives are never HARD.
  const demoted = hard.filter((d) => NUMERIC_DIMENSIONS.has(d.dimension) && d.provenance?.source !== "measured" && !isExplicit(d));
  hard = hard.filter((d) => !demoted.includes(d));
  soft.push(...demoted);

  // 2. The archetype is a hint.
  const confidence = layered.tasteProfile?.archetypeConfidence ?? 0.5;
  hard = hard.filter((d) => {
    if (d.dimension !== "bannedNodeTypes") return true;
    soft.push({
      ...d,
      rule: `Archetype hint (${layered.tasteProfile?.archetypeMatch ?? "unknown"}, confidence ${confidence.toFixed(2)}): avoid these node types unless the brief needs them: ${(d.value as string[]).join(", ")}`,
      provenance: { source: "perceived", confidence },
    });
    return false;
  });

  // 3. Measured (and brief-perceived) directives replace perceived ones on their dimension.
  for (const d of layered.measured) {
    const { directive, dimension, hard: isHard } = measuredToDirective(d);
    if (explicit.has(dimension)) continue;
    if ((d.provenance.source === "measured" || d.provenance.source === "explicit") && d.ownership !== "fallback") replace(dimension);
    (isHard ? hard : soft).push(directive);
  }

  // 4. Learned preferences in scope (explicit wins on the same dimension).
  for (const rule of layered.learned) {
    const provenance: Provenance = { source: "learned", preferenceId: rule.id, confidence: rule.confidence };
    const value = typeof rule.value === "string" || typeof rule.value === "number" ? rule.value : JSON.stringify(rule.value);
    if (rule.dimension === "avoid") {
      avoid.push({ dimension: "avoid", rule: `Do NOT ${String(rule.value)}`, value, source: "feedback", provenance });
      continue;
    }
    if (rule.dimension === "knobs") continue; // → knob patch
    const field = OVERRIDE_FIELDS[rule.dimension];
    if (field && explicit.has(rule.dimension)) continue;
    replace(rule.dimension);
    const hardLearned = Boolean(field) && !NUMERIC_DIMENSIONS.has(rule.dimension);
    (hardLearned ? hard : soft).push({ dimension: rule.dimension, rule: rule.rule, value, source: "feedback", provenance });
  }

  return { hard, soft, avoid, fidelityMode };
}

/** deriveDesignKnobs options for a layered taste (legacy → {}; the preset applies fully). */
export function layeredKnobOptions(layered: LayeredTaste | null | undefined): { archetypeWeight?: number; patch?: DeepPartial<DesignKnobVector> } {
  if (!layered || !isLayered(layered)) return {};
  const patch = layered.learned
    .filter((rule) => rule.dimension === "knobs" && rule.value && typeof rule.value === "object")
    .reduce<Record<string, Record<string, unknown>>>((acc, rule) => {
      for (const [section, values] of Object.entries(rule.value as Record<string, Record<string, unknown>>)) {
        acc[section] = { ...acc[section], ...values };
      }
      return acc;
    }, {});
  return {
    archetypeWeight: layered.tasteProfile?.archetypeConfidence ?? 0.5,
    ...(Object.keys(patch).length > 0 ? { patch: patch as DeepPartial<DesignKnobVector> } : {}),
  };
}

/** A muted accent brought up to the chroma a "colorful" brief asks for, keeping its hue. */
const COLORFUL_ACCENT_CHROMA = 0.16;
/** The editor's own accent: a colorful brief never ships Studio OS's chrome color. */
const EDITOR_ACCENT = "#4B57DB";
const WARM_HUE = (35 * Math.PI) / 180;

function vividAt(lightness: number, hue: number): string {
  const L = Math.min(0.72, Math.max(0.55, lightness));
  return rgbToHex(oklabToRgb([L, COLORFUL_ACCENT_CHROMA * Math.cos(hue), COLORFUL_ACCENT_CHROMA * Math.sin(hue)]).map((v) => Math.max(0, Math.min(255, v))) as [number, number, number]);
}

function vividAccent(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  if (hex.toUpperCase() === EDITOR_ACCENT) return vividAt(0.66, WARM_HUE);
  const [L, a, b] = rgbToOklab(...hexToRgb(hex));
  const c = Math.hypot(a, b);
  if (c >= 0.08) return hex;
  // A neutral accent has no hue to keep: use a warm orange-red, readable on light and dark.
  return vividAt(L, c < 0.01 ? WARM_HUE : Math.atan2(b, a));
}

/** A second saturated hue a third of the way round the wheel, so a colorful page is not one accent on grey. */
function vividCompanion(accent: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(accent)) return accent;
  const [L, a, b] = rgbToOklab(...hexToRgb(accent));
  return vividAt(L, Math.atan2(b, a) + (2 * Math.PI) / 3);
}

/** Tokens with HARD measured colors applied by role (explicit palette overrides stay in directives). */
export function layeredTokens(tokens: DesignSystemTokens, layered: LayeredTaste): DesignSystemTokens {
  if (explicitDimensions(layered.tasteProfile).has("palette")) return tokens;
  const measured = measuredColorTokens(tokens, layered);
  // The brief's tone is applied last, so a muted reference accent cannot undo it.
  const tone = layered.measured.find((d) => d.dimension === "tone" && d.provenance.source === "explicit")?.value as BriefTone | undefined;
  if (tone?.saturation !== "colorful") return measured;
  const accent = vividAccent(measured.colors.accent);
  return { ...measured, colors: { ...measured.colors, accent, secondary: vividCompanion(accent) } };
}

function measuredColorTokens(tokens: DesignSystemTokens, layered: LayeredTaste): DesignSystemTokens {
  const color = layered.measured.find((d) => d.dimension === "color" && d.provenance.source === "measured");
  if (!color || color.hardness !== "hard" || color.provenance.confidence < HARD_CONFIDENCE) return tokens;
  const swatches = (color.value as Array<{ hex: string; role: string }>) ?? [];
  const byRole = (role: string) => swatches.find((s) => s.role === role)?.hex;
  return {
    ...tokens,
    colors: {
      ...tokens.colors,
      ...(byRole("background") ? { background: byRole("background")! } : {}),
      ...(byRole("surface") ? { surface: byRole("surface")! } : {}),
      ...(byRole("text") ? { text: byRole("text")! } : {}),
      ...(byRole("accent") ? { accent: byRole("accent")! } : {}),
    },
  };
}
