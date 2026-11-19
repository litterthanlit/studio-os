import type { TasteProfile } from "@/types/taste-profile";
import { deriveDesignKnobs, type DesignKnobVector } from "@/lib/canvas/design-knobs";
import { compileTasteToDirectives, type CompiledDirectives } from "@/lib/canvas/directive-compiler";
import {
  resolveEffectivePalette,
  targetPaddingForDensity,
  targetRadiusForKnob,
} from "@/lib/canvas/design-node-taste-validator";
import { parseColor, toHex } from "@/lib/verify/color";
import type { TasteTargets } from "./types";

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Derive measurable taste targets from a project's stored TasteProfile using the
 * existing knob, directive, and effective-palette (R-04) pipeline.
 */
export function tasteTargets(taste: TasteProfile): {
  targets: TasteTargets;
  knobs: DesignKnobVector;
  directives: CompiledDirectives;
} {
  const knobs = deriveDesignKnobs({ tasteProfile: taste, intentProfile: null, fidelityMode: "balanced" });
  const directives = compileTasteToDirectives(taste, "balanced");

  const rawPalette = resolveEffectivePalette(directives, knobs, taste);
  const palette: string[] = [];
  for (const entry of rawPalette) {
    const parsed = parseColor(entry);
    if (!parsed) continue;
    const hex = toHex(parsed).toLowerCase();
    if (!palette.includes(hex)) palette.push(hex);
  }

  const hardHeadingFont = nonEmptyString(directives.hard.find((d) => d.dimension === "headingFont")?.value);
  const hardBodyFont = nonEmptyString(directives.hard.find((d) => d.dimension === "bodyFont")?.value);

  const headingFont =
    hardHeadingFont ??
    nonEmptyString(taste.userOverrides?.headingFont) ??
    nonEmptyString(taste.typographyTraits.recommendedPairings[0]);
  const bodyFont =
    hardBodyFont ??
    nonEmptyString(taste.userOverrides?.bodyFont) ??
    nonEmptyString(taste.typographyTraits.recommendedPairings[1]);

  const sectionPadding = targetPaddingForDensity(knobs.layout.density);
  const radius = targetRadiusForKnob(knobs.components.radius);
  const noShadow = taste.imageTreatment.shadow === "none";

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
