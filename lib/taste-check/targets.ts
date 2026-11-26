import type { TasteProfile } from "@/types/taste-profile";
import { deriveDesignKnobs, type DesignKnobVector } from "@/lib/canvas/design-knobs";
import {
  compileTasteToDirectives,
  type CompiledDirectives,
  type FidelityMode,
} from "@/lib/canvas/directive-compiler";
import {
  resolveEffectivePalette,
  targetPaddingForDensity,
  targetRadiusForKnob,
} from "@/lib/canvas/design-node-taste-validator";
import {
  compileLayeredDirectives,
  layeredKnobOptions,
  type LayeredTaste,
} from "@/lib/taste/compile";
import { parseColor, toHex } from "@/lib/verify/color";
import type { TasteTargets } from "./types";

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Derive measurable taste targets from a project's stored TasteProfile (and optional
 * LayeredTaste) using the knob, directive, and effective-palette (R-04) pipeline.
 */
export function tasteTargets(
  taste: TasteProfile,
  options?: { layered?: LayeredTaste | null; fidelityMode?: FidelityMode },
): {
  targets: TasteTargets;
  knobs: DesignKnobVector;
  directives: CompiledDirectives;
} {
  const fidelityMode = options?.fidelityMode ?? "balanced";
  const effectiveTaste = options?.layered?.tasteProfile ?? taste;
  const knobs = deriveDesignKnobs({
    tasteProfile: effectiveTaste,
    intentProfile: null,
    fidelityMode,
    ...layeredKnobOptions(options?.layered),
  });
  const directives = options?.layered
    ? compileLayeredDirectives(options.layered, fidelityMode)
    : compileTasteToDirectives(effectiveTaste, fidelityMode);

  const rawPalette = resolveEffectivePalette(directives, knobs, effectiveTaste);
  const palette: string[] = [];
  for (const entry of rawPalette) {
    const parsed = parseColor(entry);
    if (!parsed) continue;
    const hex = toHex(parsed).toLowerCase();
    if (!palette.includes(hex)) palette.push(hex);
  }

  const hardHeadingFont = nonEmptyString(directives.hard.find((d) => d.dimension === "headingFont")?.value);
  const hardBodyFont = nonEmptyString(directives.hard.find((d) => d.dimension === "bodyFont")?.value);
  const softLearnedHeadingFont = nonEmptyString(
    directives.soft.find((d) => d.dimension === "headingFont" && d.provenance?.source === "learned")?.value,
  );
  const softLearnedBodyFont = nonEmptyString(
    directives.soft.find((d) => d.dimension === "bodyFont" && d.provenance?.source === "learned")?.value,
  );

  const headingFont =
    hardHeadingFont ??
    softLearnedHeadingFont ??
    nonEmptyString(effectiveTaste.userOverrides?.headingFont) ??
    nonEmptyString(effectiveTaste.typographyTraits.recommendedPairings[0]);
  const bodyFont =
    hardBodyFont ??
    softLearnedBodyFont ??
    nonEmptyString(effectiveTaste.userOverrides?.bodyFont) ??
    nonEmptyString(effectiveTaste.typographyTraits.recommendedPairings[1]);

  const overrideDensity = effectiveTaste.userOverrides?.knobs?.layout?.density === undefined
    ? effectiveTaste.userOverrides?.density
    : undefined;
  const densityKnob =
    overrideDensity === "spacious"
      ? 0.75
      : overrideDensity === "dense"
        ? 0.2
        : overrideDensity === "balanced"
          ? 0.5
          : knobs.layout.density;
  const sectionPadding = targetPaddingForDensity(densityKnob);
  const radius = targetRadiusForKnob(knobs.components.radius);
  const noShadow = effectiveTaste.imageTreatment.shadow === "none";

  return {
    targets: {
      palette,
      headingFont,
      bodyFont,
      sectionPadding,
      radius,
      noShadow,
    },
    knobs,
    directives,
  };
}
