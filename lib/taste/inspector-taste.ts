/**
 * The taste layer of the inspector (inspector rebuild, step 4): which fields show a taste mark or
 * a token, which values drift from the profile with a one-click fix, and the spacing scale picks.
 *
 * Pure: `(style, nodeType, profile, context) → { marks, tokens, hints, spacingScale }`. The React
 * side only draws what this returns.
 *
 * What the stored TasteProfile can say, and so what this module claims:
 * - Palette: `colorBehavior.suggestedColors` by role (background, surface, text, accent, secondary)
 *   and the designer's `userOverrides.palette`. The profile does not record which reference a
 *   colour came from, so sources are generic ("from your taste profile"), never a reference name.
 * - Type scale: `typeScale` with `typeScaleSource`. Only "measured" (fitted from reference pixels)
 *   is used; "fallback" (estimated from a qualitative ratio) and absent (legacy, unknown) show
 *   nothing.
 * - Corner radius: `imageTreatment.cornerRadius`, mapped to px by CORNER_RADIUS_MAP, the same
 *   range the generator is told (lib/canvas/directive-compiler.ts).
 * - Spacing: `spacingSystem` ("8px base"), whose base the generator must use for section padding
 *   and vertical rhythm (spacingBaseFromSystem). No base, no scale.
 * - Fonts: only the designer's own `userOverrides.headingFont` / `bodyFont`.
 *
 * Marks and tokens appear only where the node's value equals a taste value. Hints appear only
 * where the profile states a definite rule: radius outside the corner range; a colour outside an
 * explicit palette (`userOverrides.palette`, the effective palette everywhere else, see
 * resolveEffectivePalette); a section's vertical padding off the spacing base. Hints inform and
 * never block: they only offer a patch.
 */
import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import { cornerRadiusRange, spacingBaseFromSystem } from "@/lib/canvas/directive-compiler";
import { colorDistance, parseColor, toHex, type RGBA } from "@/lib/verify/color";
import type { TasteProfile } from "@/types/taste-profile";

export type TasteField =
  | "background"
  | "foreground"
  | "borderColor"
  | "fontSize"
  | "fontFamily"
  | "borderRadius"
  | "paddingTop"
  | "paddingRight"
  | "paddingBottom"
  | "paddingLeft"
  | "gapColumn"
  | "gapRow";

/** A value that equals a taste value: an accent dot whose description names the source. */
export type TasteMark = { field: TasteField; source: string };

/** A palette or type-scale name for a value that equals it ("Background", "Display"); shown instead of a dot. */
export type TasteToken = { field: TasteField; name: string; source: string };

export type TasteHint = {
  field: TasteField;
  /** One quiet line: what the profile says. */
  message: string;
  /** Visible fix text, e.g. "Use 8". */
  fixLabel: string;
  /** The fix button's accessible name, e.g. "Use 8px, from your taste profile". */
  fixAccessibleLabel: string;
  /** The style keys to write; one undo step through the inspector's write path. */
  patch: Partial<DesignNodeStyle>;
};

export type SpacingScale = { base: number; steps: number[]; label: string };

export type InspectorTaste = {
  marks: TasteMark[];
  tokens: TasteToken[];
  hints: TasteHint[];
  spacingScale: SpacingScale | null;
};

export type InspectorTasteContext = {
  /** A top-level section of an artboard page (a direct child of its root). */
  isSection?: boolean;
};

export const NO_TASTE: InspectorTaste = Object.freeze({ marks: [], tokens: [], hints: [], spacingScale: null }) as InspectorTaste;

const PALETTE_ROLES = [
  ["background", "Background"],
  ["surface", "Surface"],
  ["text", "Text"],
  ["accent", "Accent"],
  ["secondary", "Secondary"],
] as const;

const TYPE_STEPS = [
  ["display", "Display"],
  ["heading", "Heading"],
  ["body", "Body"],
] as const;

const PAINT_FIELDS = ["background", "foreground", "borderColor"] as const;
const RADIUS_NODES = new Set<DesignNode["type"]>(["frame", "image", "button"]);
/** Quick picks: the base times these factors (8 → 8, 16, 24, 32, 48, 64). */
const SCALE_FACTORS = [1, 2, 3, 4, 6, 8];
/** Pure white and black sit outside any palette without drifting from it (as the taste validator allows). */
const PALETTE_EXEMPT = new Set(["#FFFFFF", "#000000"]);

type PaletteEntry = { hex: string; name: string; source: string };

function hexOf(value: string | undefined): { hex: string; rgba: RGBA } | null {
  const rgba = parseColor(value);
  if (!rgba || rgba.a === 0) return null;
  return { hex: toHex(rgba), rgba };
}

function formatColor(hex: string, alpha: number): string {
  if (alpha >= 1) return hex;
  const { r, g, b } = parseColor(hex)!;
  return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 100) / 100})`;
}

function paletteOf(profile: TasteProfile): { entries: PaletteEntry[]; strict: boolean } {
  const entries: PaletteEntry[] = [];
  const seen = new Set<string>();
  const explicit = profile.userOverrides?.palette ?? [];
  for (const raw of explicit) {
    const parsed = hexOf(raw);
    if (!parsed || seen.has(parsed.hex)) continue;
    seen.add(parsed.hex);
    entries.push({ hex: parsed.hex, name: "Palette", source: "palette you confirmed in your taste profile" });
  }
  const suggested = profile.colorBehavior?.suggestedColors;
  for (const [role, name] of PALETTE_ROLES) {
    const parsed = hexOf(suggested?.[role]);
    if (!parsed || seen.has(parsed.hex)) continue;
    seen.add(parsed.hex);
    entries.push({ hex: parsed.hex, name, source: `${role} colour from your taste profile` });
  }
  return { entries, strict: entries.some((e) => e.name === "Palette") };
}

/** A single radius in px: a number, or four equal corners. */
function uniformRadius(value: DesignNodeStyle["borderRadius"]): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const parts = value.trim().split(/\s+/).map((p) => parseFloat(p));
  if (parts.length === 0 || parts.some((p) => !Number.isFinite(p))) return null;
  return parts.every((p) => p === parts[0]) ? parts[0]! : null;
}

function gapPair(gap: DesignNodeStyle["gap"]): { row: number; column: number } | null {
  if (gap == null) return null;
  if (typeof gap === "number") return { row: gap, column: gap };
  const parts = gap.trim().split(/\s+/).map((p) => parseFloat(p));
  if (!Number.isFinite(parts[0])) return null;
  return { row: parts[0]!, column: Number.isFinite(parts[1]) ? parts[1]! : parts[0]! };
}

function nearestMultiple(value: number, base: number): number {
  return Math.max(base, Math.round(value / base) * base);
}

export function inspectorTaste(
  style: DesignNodeStyle,
  nodeType: DesignNode["type"],
  profile: TasteProfile | null | undefined,
  context: InspectorTasteContext = {},
): InspectorTaste {
  if (!profile) return NO_TASTE;
  const marks: TasteMark[] = [];
  const tokens: TasteToken[] = [];
  const hints: TasteHint[] = [];

  // ── Colours: tokens on palette matches; a hint only against an explicit palette ──
  const palette = paletteOf(profile);
  for (const field of PAINT_FIELDS) {
    const paint = hexOf(style[field]);
    if (!paint) continue;
    const match = palette.entries.find((e) => e.hex === paint.hex);
    if (match) {
      tokens.push({ field, name: match.name, source: match.source });
      continue;
    }
    if (!palette.strict || PALETTE_EXEMPT.has(paint.hex)) continue;
    const explicit = palette.entries.filter((e) => e.name === "Palette");
    const nearest = explicit
      .map((e) => ({ e, d: colorDistance(paint.rgba, parseColor(e.hex)!) }))
      .sort((a, b) => a.d - b.d)[0]!.e;
    hints.push({
      field,
      message: `${paint.hex} is not in your palette.`,
      fixLabel: `Use ${nearest.hex}`,
      fixAccessibleLabel: `Use ${nearest.hex}, the nearest colour in your taste profile's palette`,
      patch: { [field]: formatColor(nearest.hex, paint.rgba.a) },
    });
  }

  // ── Type scale: measured only ──
  if (profile.typeScaleSource === "measured" && profile.typeScale && typeof style.fontSize === "number") {
    for (const [step, name] of TYPE_STEPS) {
      if (profile.typeScale[step] === style.fontSize) {
        tokens.push({
          field: "fontSize",
          name,
          source: `type scale ${step} (${style.fontSize}px), measured from your references`,
        });
        break;
      }
    }
  }

  // ── Fonts the designer set ──
  if (style.fontFamily) {
    const ov = profile.userOverrides;
    if (ov?.headingFont && ov.headingFont === style.fontFamily) {
      marks.push({ field: "fontFamily", source: "heading font you set in your taste profile" });
    } else if (ov?.bodyFont && ov.bodyFont === style.fontFamily) {
      marks.push({ field: "fontFamily", source: "body font you set in your taste profile" });
    }
  }

  // ── Corner radius vs the profile's corners ──
  const corners = profile.imageTreatment?.cornerRadius;
  const range = cornerRadiusRange(corners);
  const radius = uniformRadius(style.borderRadius);
  if (range && radius !== null && RADIUS_NODES.has(nodeType)) {
    const rangeText = range.min === range.max ? `${range.min}px` : `${range.min}–${range.max}px`;
    if (radius >= range.min && radius <= range.max) {
      marks.push({ field: "borderRadius", source: `corner radius, your profile's ${corners} corners (${rangeText})` });
    } else {
      const fix = radius < range.min ? range.min : range.max;
      hints.push({
        field: "borderRadius",
        message: `Profile corners are ${corners} (${rangeText}).`,
        fixLabel: `Use ${fix}`,
        fixAccessibleLabel: `Use ${fix}px, from your taste profile`,
        patch: { borderRadius: fix },
      });
    }
  }

  // ── Spacing scale: marks on multiples of the base, a hint on a section's vertical padding ──
  const base = spacingBaseFromSystem(profile.spacingSystem);
  let spacingScale: SpacingScale | null = null;
  if (base) {
    spacingScale = { base, steps: SCALE_FACTORS.map((f) => f * base), label: `multiples of ${base}px` };
    const onScale = (v: number | undefined) => typeof v === "number" && v > 0 && v % base === 0;
    const scaleSource = `spacing scale, multiples of ${base}px from your taste profile`;
    const pad = style.padding;
    const sides = [
      ["top", "paddingTop"],
      ["right", "paddingRight"],
      ["bottom", "paddingBottom"],
      ["left", "paddingLeft"],
    ] as const;
    for (const [side, field] of sides) {
      if (onScale(pad?.[side])) marks.push({ field, source: scaleSource });
    }
    const gap = gapPair(style.gap);
    if (gap && onScale(gap.column)) marks.push({ field: "gapColumn", source: scaleSource });
    if (gap && onScale(gap.row)) marks.push({ field: "gapRow", source: scaleSource });

    if (context.isSection && pad) {
      const off = (["top", "bottom"] as const).filter((s) => typeof pad[s] === "number" && pad[s]! > 0 && pad[s]! % base !== 0);
      if (off.length > 0) {
        const fixed = Object.fromEntries(off.map((s) => [s, nearestMultiple(pad[s]!, base)]));
        const values = [...new Set(Object.values(fixed))];
        const shown = values.join(" / ");
        hints.push({
          field: off[0] === "top" ? "paddingTop" : "paddingBottom",
          message: `Section padding is off your ${base}px spacing scale.`,
          fixLabel: `Use ${shown}`,
          fixAccessibleLabel: `Use ${shown}px section padding, from your taste profile`,
          patch: { padding: { ...pad, ...fixed } },
        });
      }
    }
  }

  return { marks, tokens, hints, spacingScale };
}

/** What a field shows: its token, else its mark (source text for the dot or token). */
export type FieldTaste = { source: string; token?: string };

export function fieldTaste(taste: InspectorTaste, field: TasteField): FieldTaste | undefined {
  const token = taste.tokens.find((t) => t.field === field);
  if (token) return { source: token.source, token: token.name };
  const mark = taste.marks.find((m) => m.field === field);
  return mark ? { source: mark.source } : undefined;
}

/** The hint for one field, if any. */
export function tasteHintFor(taste: InspectorTaste, field: TasteField | TasteField[]): TasteHint | undefined {
  const fields = Array.isArray(field) ? field : [field];
  return taste.hints.find((h) => fields.includes(h.field));
}
