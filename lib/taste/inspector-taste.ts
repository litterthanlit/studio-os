/**
 * The taste layer of the inspector (inspector rebuild, step 4): which fields show a taste mark or
 * a token, which values drift from the profile with a one-click fix, and the spacing scale picks.
 *
 * Pure: `(style, nodeType, profile, context) → { marks, tokens, hints, spacingScale }`. The React
 * side only draws what this returns.
 *
 * Every rule reuses a definition the generator or its taste gate already applies. Palette and
 * radius hints appear only where the taste gate would flag the element too (the proof checks
 * both against the gate); section padding follows the generator's spacing directive, which no
 * gate checks.
 * - Palette: with a non-empty `userOverrides.palette` (parsed with the gate's extractHexList) that
 *   palette is the whole palette (strict), as in resolveEffectivePalette and the compiler's
 *   explicit palette directive; otherwise `colorBehavior.suggestedColors` by role. Tokens name
 *   opaque colours only. An off-palette hint needs a supported opaque palette entry, a plain hex
 *   paint, no gate exception (isAllowedPaletteException with the slot's gate role from
 *   styleColorRole) and a node outside status UI (collectStatusNodeIds). The gate fails a page
 *   only above its off-palette threshold; the inspector hints each off-palette colour on the
 *   element itself, even a single minor one.
 * - Corner radius: the gate's range, tasteTargets(profile).targets.radius (deriveDesignKnobs →
 *   targetRadiusForKnob: `ctaTone.shape` plus any learned `userOverrides.knobs` correction). The
 *   gate applies it to shaped elements (an opaque background colour, a drawn border or an image)
 *   that are not sections, are at least SHAPE_MIN_SIDE_PX on each side and narrower than 90% of
 *   the page, and measures percentages and pills against the shorter side. The inspector
 *   estimates that from the stored style: a fill counts only without a gradient (which clears the
 *   background colour), a border only with a numeric width above 0, `width: "fill"` is treated as
 *   page-wide, and hug sizes pass. `imageTreatment.cornerRadius` is not used.
 * - Type scale: `typeScale` with `typeScaleSource: "measured"`; fallback and legacy show nothing.
 * - Spacing: `spacingSystem` ("8px base") through spacingBaseFromSystem: the generator must use
 *   multiples of the base for section padding. No base, no scale.
 * - Fonts: only the designer's own `userOverrides.headingFont` / `bodyFont`.
 *
 * The profile records no reference per value, so sources are generic ("from your taste profile")
 * and never name a reference. Hints inform and never block: they only offer a patch.
 */
import { parseGap } from "@/lib/canvas/alignment-grid";
import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import { spacingBaseFromSystem } from "@/lib/canvas/directive-compiler";
import { extractHexList, isAllowedPaletteException, styleColorRole } from "@/lib/canvas/design-node-taste-validator";
import { SHAPE_MIN_SIDE_PX } from "@/lib/taste-check/rules";
import { tasteTargets } from "@/lib/taste-check/targets";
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

/** A value that equals a taste value: an accent dot whose description names what it matches. */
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
  /** The profile has a measured type scale, so the font size field keeps a token slot. */
  typeScale: boolean;
};

export type InspectorTasteContext = {
  /** A top-level section of a real artboard page (a direct child of its root). */
  isSection?: boolean;
  /** The page width, for the gate's "narrower than 90% of the page" radius scope. */
  pageWidth?: number;
  /** Inside status UI ("Status: error" and its descendants): the gate skips its colours. */
  isStatus?: boolean;
};

export const NO_TASTE: InspectorTaste = Object.freeze({
  marks: [],
  tokens: [],
  hints: [],
  spacingScale: null,
  typeScale: false,
}) as InspectorTaste;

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
/** Quick picks: the base times these factors (8 → 8, 16, 24, 32, 48, 64). */
const SCALE_FACTORS = [1, 2, 3, 4, 6, 8];
/** What the gate reads as a colour in the palette check (collectStyleColors). */
const GATE_HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
/** The gate measures elements narrower than this share of the page. */
const GATE_MAX_WIDTH_SHARE = 0.9;

type PaletteEntry = { hex: string; name: string; source: string };

function hexOf(value: string | undefined): { hex: string; rgba: RGBA } | null {
  const rgba = parseColor(value);
  if (!rgba || rgba.a === 0) return null;
  return { hex: toHex(rgba), rgba };
}

/** A non-empty explicit palette is the whole palette (strict); else the suggested colours by role. */
function paletteOf(profile: TasteProfile): { entries: PaletteEntry[]; strict: boolean } {
  const seen = new Set<string>();
  const explicit: PaletteEntry[] = [];
  const explicitHexes = extractHexList(profile.userOverrides?.palette);
  for (const raw of explicitHexes) {
    if (!GATE_HEX.test(raw)) continue;
    const parsed = parseColor(raw);
    const hex = parsed ? toHex(parsed) : null;
    if (!hex || seen.has(hex)) continue;
    seen.add(hex);
    explicit.push({ hex, name: "Palette", source: "palette you confirmed in your taste profile" });
  }
  // Strict exactly when the gate's resolveEffectivePalette takes the explicit palette.
  if (explicitHexes.length > 0) return { entries: explicit, strict: true };
  const entries: PaletteEntry[] = [];
  const suggested = profile.colorBehavior?.suggestedColors;
  for (const [role, name] of PALETTE_ROLES) {
    const parsed = hexOf(suggested?.[role]);
    if (!parsed || seen.has(parsed.hex)) continue;
    seen.add(parsed.hex);
    entries.push({ hex: parsed.hex, name, source: `${role} colour from your taste profile` });
  }
  return { entries, strict: false };
}

/** The gate's radius range for a profile (cached: it derives the knob vector). */
const radiusRanges = new WeakMap<TasteProfile, { min: number; max: number }>();
function gateRadiusRange(profile: TasteProfile): { min: number; max: number } {
  let range = radiusRanges.get(profile);
  if (!range) {
    range = tasteTargets(profile).targets.radius;
    radiusRanges.set(profile, range);
  }
  return range;
}

/** A single radius in px, including equal percentage corners when the shorter side is known. */
function uniformRadius(value: DesignNodeStyle["borderRadius"], shorter: number | null): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 1 && parts.length !== 4) return null;
  const parseCorner = (part: string) => part.match(/^(\d+(?:\.\d+)?)(px|%)?$/i);
  const first = parseCorner(parts[0]!);
  if (!first) return null;
  const amount = Number(first[1]);
  const unit = first[2]?.toLowerCase() ?? "px";
  if (!Number.isFinite(amount) || !parts.every((part) => {
    const corner = parseCorner(part);
    return corner && Number(corner[1]) === amount && (corner[2]?.toLowerCase() ?? "px") === unit;
  })) return null;
  if (unit === "%") return shorter === null ? null : amount / 100 * shorter;
  return amount;
}

/** Match the rendered taste gate's pill tolerance and rounding. */
function measuredRadius(px: number, pillThreshold: number): number {
  return px >= pillThreshold ? 999 : Math.round(px * 100) / 100;
}

/**
 * Whether the gate would measure this node's corners: a shaped element (a fill, a border or an
 * image), not a section, at least SHAPE_MIN_SIDE_PX on each side and narrower than 90% of the
 * page. Hug and fill sizes are unknown here and are let through.
 */
function gateMeasuresRadius(style: DesignNodeStyle, nodeType: DesignNode["type"], context: InspectorTasteContext): boolean {
  if (context.isSection || nodeType === "divider") return false;
  // A gradient clears the background colour; a cover image is a child <img>, not this element's fill.
  const hasFill = !style.gradient && Boolean(hexOf(style.background));
  // design-style-to-css draws a border only with a width.
  const hasBorder = Boolean(hexOf(style.borderColor)) && typeof style.borderWidth === "number" && style.borderWidth > 0;
  if (!(nodeType === "image" || hasFill || hasBorder)) return false;
  // A fill-width element spans its parent: the gate's page-wide (≥ 90%) exclusion.
  if (style.width === "fill") return false;
  if (typeof style.width === "number" && style.width < SHAPE_MIN_SIDE_PX) return false;
  if (typeof style.height === "number" && style.height < SHAPE_MIN_SIDE_PX) return false;
  if (typeof style.width === "number" && context.pageWidth && style.width >= context.pageWidth * GATE_MAX_WIDTH_SHARE) return false;
  return true;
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

  // ── Colours: tokens on palette matches; a hint only where the gate flags the colour ──
  const palette = paletteOf(profile);
  for (const field of PAINT_FIELDS) {
    const raw = style[field];
    const paint = hexOf(raw);
    if (!paint) continue;
    const match = palette.entries.find((e) => e.hex === paint.hex);
    if (match) {
      // A token names the colour itself: a translucent paint is not that colour.
      if (paint.rgba.a >= 1) tokens.push({ field, name: match.name, source: match.source });
      continue;
    }
    if (context.isStatus || !palette.strict || typeof raw !== "string" || !GATE_HEX.test(raw)) continue;
    if (isAllowedPaletteException({ color: paint.hex.toLowerCase(), ...styleColorRole(nodeType, field) })) continue;
    const nearest = palette.entries
      .map((e) => ({ e, d: colorDistance(paint.rgba, parseColor(e.hex)!) }))
      .sort((a, b) => a.d - b.d)[0]?.e;
    if (!nearest) continue;
    hints.push({
      field,
      message: `${paint.hex} is not in your palette.`,
      fixLabel: `Use ${nearest.hex}`,
      fixAccessibleLabel: `Use ${nearest.hex}, the nearest colour in your taste profile's palette`,
      patch: { [field]: nearest.hex },
    });
  }

  // ── Type scale: measured only ──
  const typeScale = profile.typeScaleSource === "measured" && Boolean(profile.typeScale);
  if (typeScale && typeof style.fontSize === "number") {
    for (const [step, name] of TYPE_STEPS) {
      if (profile.typeScale![step] === style.fontSize) {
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

  // ── Corner radius vs the gate's range, on the elements the gate measures ──
  const shorterSide = typeof style.width === "number" && typeof style.height === "number" ? Math.min(style.width, style.height) : 0;
  const shorter = Number.isFinite(shorterSide) && shorterSide > 0 ? shorterSide : null;
  const pillThreshold = shorter === null ? Infinity : shorter / 2 - 0.01;
  const stored = uniformRadius(style.borderRadius, shorter);
  const knowsCorners = profile.origin !== "repo-seed" || Boolean(profile.repoFound?.radius);
  if (knowsCorners && stored !== null && gateMeasuresRadius(style, nodeType, context)) {
    const radius = measuredRadius(stored, pillThreshold);
    const range = gateRadiusRange(profile);
    const rangeText = range.max >= 999 ? `${range.min}px or more` : range.min === range.max ? `${range.min}px` : `${range.min}–${range.max}px`;
    if (radius >= range.min && radius <= range.max) {
      marks.push({ field: "borderRadius", source: `corner radius within your taste profile's range (${rangeText})` });
    } else {
      const bound = radius < range.min ? range.min : range.max;
      const fix = range.max < 999 ? Math.min(bound, Math.ceil(pillThreshold) - 1) : bound;
      const fixedRadius = measuredRadius(fix, pillThreshold);
      if (fix >= 0 && fix < 999 && fixedRadius >= range.min && fixedRadius <= range.max) {
        hints.push({
          field: "borderRadius",
          message: `Profile corners are ${rangeText}.`,
          fixLabel: `Use ${fix}`,
          fixAccessibleLabel: `Use ${fix}px, from your taste profile`,
          patch: { borderRadius: fix },
        });
      }
    }
  }

  // ── Spacing scale: marks on multiples of the base, a hint on a section's vertical padding ──
  const base = spacingBaseFromSystem(profile.spacingSystem);
  let spacingScale: SpacingScale | null = null;
  if (base) {
    spacingScale = { base, steps: SCALE_FACTORS.map((f) => f * base), label: `multiples of ${base}px` };
    const onScale = (v: number | undefined) => typeof v === "number" && v > 0 && v % base === 0;
    const scaleSource = `on your ${base}px spacing scale`;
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
    if (style.gap != null) {
      const gap = parseGap(style.gap);
      if (onScale(gap.column)) marks.push({ field: "gapColumn", source: scaleSource });
      if (onScale(gap.row)) marks.push({ field: "gapRow", source: scaleSource });
    }

    if (context.isSection && pad) {
      const off = (["top", "bottom"] as const).filter((s) => typeof pad[s] === "number" && pad[s]! > 0 && pad[s]! % base !== 0);
      if (off.length > 0) {
        const fixed = Object.fromEntries(off.map((s) => [s, nearestMultiple(pad[s]!, base)]));
        const shown = [...new Set(Object.values(fixed))].join(" / ");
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

  return { marks, tokens, hints, spacingScale, typeScale };
}

/** What a field shows: its token, else its mark (the text for the dot or token). */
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
