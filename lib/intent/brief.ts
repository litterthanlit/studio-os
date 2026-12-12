// lib/intent/brief.ts
// The design brief (master plan 1.4): goal and output type (0.2 classifier),
// per-reference roles (explicit > annotation > inferred from perception),
// region roles, constraints, conflicts and at most 3 questions — plus the
// directives the brief implies, each with provenance, and the cache key that
// invalidates derived taste when the brief changes.

import { createHash } from "node:crypto";
import type {
  BriefOutputType,
  BriefReference,
  DesignBrief,
  Provenance,
  ReferenceRole,
} from "@/lib/design-memory/types";
import { inferReferenceRole, type IntentProfile, type IntentReferenceRole } from "@/types/intent-profile";
import { detectConflicts } from "./conflicts";
import { detectToneConflicts, readPromptTone, readReferenceTone, toneOverrides, type ToneConflict } from "./tone";
import { typeSizesInCssPx } from "./measure";
import { measuredRegionFor, overlapsRegion } from "./regions";
import type { ReferencePerception } from "./perceive";

export type BriefReferenceInput = {
  id: string;
  weight: "primary" | "default" | "muted";
  annotation?: string;
  /** Roles the designer assigned (role chips). */
  roles?: ReferenceRole[];
  regions?: BriefReference["regions"];
};

export type BriefDraft = Omit<DesignBrief, "id" | "projectId" | "version" | "createdAt">;

export type BriefDirective = {
  dimension: "layout" | "typography" | "color" | "mode" | "imagery" | "components" | "mood" | "density" | "tone";
  rule: string;
  value: unknown;
  hardness: "hard" | "soft";
  /** "fallback": no reference owns this role; the measurement is a hint from the best available reference. */
  ownership?: "fallback";
  provenance: Provenance;
};

const INTENT_TO_BRIEF_ROLE: Record<IntentReferenceRole, ReferenceRole> = {
  layout: "layout",
  palette: "color",
  typography: "typography",
  mood: "mood",
  imagery: "imagery",
  component: "components",
  interaction: "components",
};

/** Roles inferred from what was perceived and measured. */
export function inferRolesFromPerception(perception?: ReferencePerception): ReferenceRole[] {
  if (!perception) return ["mood"];
  const roles: ReferenceRole[] = [];
  const type = perception.composition?.referenceType;
  if (perception.measured.grid && perception.measured.grid.confidence >= 0.6 && perception.measured.grid.columns >= 2) roles.push("layout");
  if (perception.measured.type?.accepted && perception.measured.type.confidence >= 0.5) roles.push("typography");
  if (type === "photograph") roles.push("imagery");
  if (perception.appUi || type === "screenshot") roles.push("components");
  const accent = perception.measured.palette?.swatches.find((s) => s.role === "accent");
  if (accent && accent.area >= 0.08) roles.push("color");
  return roles.length > 0 ? [...new Set(roles)].slice(0, 2) : ["mood"];
}

export function assignRoles(
  ref: BriefReferenceInput,
  perception?: ReferencePerception,
): { roles: ReferenceRole[]; roleSource: NonNullable<BriefReference["roleSource"]> } {
  if (ref.weight === "muted") return { roles: ["ignore"], roleSource: "explicit" };
  if (ref.roles?.includes("ignore")) return { roles: ["ignore"], roleSource: "explicit" };
  const base: { roles: ReferenceRole[]; roleSource: NonNullable<BriefReference["roleSource"]> } =
    ref.roles && ref.roles.length > 0
      ? { roles: ref.roles, roleSource: "explicit" }
      : ref.annotation?.trim()
        ? { roles: [INTENT_TO_BRIEF_ROLE[inferReferenceRole(ref.annotation)]], roleSource: "annotation" }
        : { roles: inferRolesFromPerception(perception), roleSource: "inferred" };
  // A lasso region is an explicit statement about its role.
  const regionRoles = (ref.regions ?? []).map((region) => region.role).filter((role) => role !== "ignore");
  if (regionRoles.length === 0) return base;
  return { roles: [...new Set([...regionRoles, ...base.roles])], roleSource: "explicit" };
}

function toBriefOutputType(outputType: string): BriefOutputType {
  if (outputType === "component-gallery") return "component";
  return (["marketing-site", "web-app-ui", "mobile-app-ui", "component", "multi-page-site"].includes(outputType)
    ? outputType
    : "marketing-site") as BriefOutputType;
}

export function buildDesignBrief(args: {
  prompt: string;
  intentProfile: IntentProfile;
  references: BriefReferenceInput[];
  perceptions: Record<string, ReferencePerception | undefined>;
  /** Answers to earlier questions (question id → option). */
  answers?: Record<string, string>;
}): BriefDraft {
  const references: BriefReference[] = args.references.map((ref) => {
    const { roles, roleSource } = assignRoles(ref, args.perceptions[ref.id]);
    return {
      assetId: ref.id,
      weight: ref.weight,
      roles,
      roleSource,
      ...(ref.regions && ref.regions.length > 0 ? { regions: ref.regions } : {}),
    };
  });
  const { conflicts, questions } = detectConflicts(
    references.map((ref) => ({ assetId: ref.assetId, weight: ref.weight, roles: ref.roles, perception: args.perceptions[ref.assetId] })),
    args.answers,
  );
  // The brief wins on tone; references keep form (layout, type, grid, palette structure).
  for (const tone of briefToneConflicts(args.prompt, references, args.perceptions)) {
    conflicts.push({ dimension: `tone-${tone.axis}`, options: [tone.brief, tone.references], resolution: tone.brief, source: "brief" });
  }
  return {
    goal: args.prompt,
    outputType: toBriefOutputType(args.intentProfile.outputType),
    outputTypeConfidence: args.intentProfile.confidence,
    references,
    constraints: [
      ...args.intentProfile.mustInclude.map((item) => `include: ${item}`),
      ...args.intentProfile.mustAvoid.map((item) => `avoid: ${item}`),
    ],
    conflicts,
    questions: questions.map((q) => (args.answers?.[q.id] ? { ...q, answer: args.answers[q.id] } : q)),
  };
}

/** What each brief tone asks of the page, so the model is told what to do and not only what to avoid. */
const TONE_MEANS: Record<string, string> = {
  colorful: " Colorful: the accent and secondary are both saturated; use them as large color fields (section and card backgrounds, shapes, buttons) so the page shows at least three bold hues, not a neutral page with one accent.",
  muted: " Muted: low-saturation color throughout; one restrained accent at most.",
  playful: " Playful: friendly rounded shapes, big energetic display type, lively short copy and bright, joyful photography.",
  serious: " Serious: restrained composition, quiet type and photography, measured copy.",
  light: " Light: light backgrounds with dark text.",
  dark: " Dark: dark backgrounds with light text.",
};

/** Tone axes where the prompt contradicts the non-muted references. */
export function briefToneConflicts(
  prompt: string,
  references: Array<Pick<BriefReference, "assetId" | "weight">>,
  perceptions: Record<string, ReferencePerception | undefined>,
): ToneConflict[] {
  const shown = references
    .filter((ref) => ref.weight !== "muted")
    .flatMap((ref) => (perceptions[ref.assetId] ? [perceptions[ref.assetId]!] : []));
  if (shown.length === 0) return [];
  return detectToneConflicts(readPromptTone(prompt), readReferenceTone(shown));
}

/** The tone conflicts recorded on a brief (brief side first). */
export function toneConflictsOf(brief: Pick<BriefDraft, "conflicts">): ToneConflict[] {
  return brief.conflicts
    .filter((c) => c.source === "brief" && c.dimension.startsWith("tone-"))
    .map((c) => ({ axis: c.dimension.slice(5) as ToneConflict["axis"], brief: c.options[0]!, references: c.options[1]! }));
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

function asResolvedConflict(
  conflict: BriefDraft["conflicts"][number],
): import("./conflicts").ResolvedBriefConflict {
  return conflict as import("./conflicts").ResolvedBriefConflict;
}

/**
 * Cache key for taste derived from this brief: everything that changes which
 * references say what. A role, weight, region or answer edit changes the key.
 */
export function briefCacheKey(brief: Pick<BriefDraft, "outputType" | "references" | "conflicts">): string {
  return createHash("sha256")
    .update(
      stableStringify({
        outputType: brief.outputType,
        references: brief.references.map((ref) => ({ id: ref.assetId, weight: ref.weight, roles: ref.roles, regions: ref.regions ?? null })),
        resolutions: brief.conflicts.map((c) => {
          const rc = asResolvedConflict(c);
          return rc.explicitResolution !== undefined
            ? [c.dimension, c.resolution ?? null, rc.explicitResolution]
            : [c.dimension, c.resolution ?? null];
        }),
      }),
    )
    .digest("hex")
    .slice(0, 32);
}

/** The reference that speaks for a role: role owners first (primary before default), never muted. */
function ownerFor(brief: BriefDraft, role: ReferenceRole): BriefReference | undefined {
  const owners = brief.references.filter((ref) => ref.weight !== "muted" && ref.roles.includes(role));
  return owners.find((ref) => ref.weight === "primary") ?? owners[0];
}

/**
 * When no reference owns a role, the reference whose measurement can still
 * inform it: not muted, not ignored, primary before default, in brief order.
 * Photographs are skipped: their pixels are a scene, not a page.
 */
function fallbackSourceFor<T>(
  brief: BriefDraft,
  perceptions: Record<string, ReferencePerception | undefined>,
  pick: (perception: ReferencePerception) => T | null | undefined,
): { ref: BriefReference; value: T } | undefined {
  const candidates = brief.references.filter((ref) => ref.weight !== "muted" && !ref.roles.includes("ignore"));
  const ordered = [...candidates.filter((ref) => ref.weight === "primary"), ...candidates.filter((ref) => ref.weight !== "primary")];
  for (const ref of ordered) {
    const perception = perceptions[ref.assetId];
    if (!perception || perception.composition?.referenceType === "photograph") continue;
    const value = pick(perception);
    if (value) return { ref, value };
  }
  return undefined;
}

/**
 * Directives implied by the brief. Numeric facts come only from measurements
 * of the owning reference; HARD only above a confidence threshold. Muted
 * references never contribute.
 */
export function briefToDirectives(
  brief: BriefDraft,
  perceptions: Record<string, ReferencePerception | undefined>,
  options: { targetWidth?: number } = {},
): BriefDirective[] {
  const directives: BriefDirective[] = [];
  const conflicts = toneConflictsOf(brief);
  const stated = readPromptTone(brief.goal);
  const shown = brief.references.filter((ref) => ref.weight !== "muted").flatMap((ref) => (perceptions[ref.assetId] ? [perceptions[ref.assetId]!] : []));
  const shownTone = shown.length > 0 ? readReferenceTone(shown) : {};
  // The brief wins on every tone it states, not only where the references' labels happen to
  // contradict it (vision labels vary run to run). An axis the references agree with keeps their mood.
  const unopposed: ToneConflict[] = shown.length === 0
    ? []
    : (["energy", "saturation", "mode"] as const)
        .filter((axis) => stated[axis] && shownTone[axis] !== stated[axis] && !conflicts.some((c) => c.axis === axis))
        .map((axis) => ({ axis, brief: stated[axis]!, references: shownTone[axis] ?? "unstated" }));
  const tone = [...conflicts, ...unopposed];
  const toneAxis = (axis: ToneConflict["axis"]) => tone.find((c) => c.axis === axis);
  if (tone.length > 0) {
    const words = stated.words;
    directives.push({
      dimension: "tone",
      rule: `The brief sets the tone: ${tone.map((c) => (conflicts.includes(c) ? `${c.brief} (references look ${c.references})` : c.brief)).join(", ")}. References set layout, type scale and grid only; do not take their mood, imagery mood or copy.${tone.map((c) => TONE_MEANS[c.brief] ?? "").join("")}`,
      value: toneOverrides(tone, words),
      hardness: "hard",
      provenance: { source: "explicit", confidence: 1 },
    });
  }
  const layoutRef = ownerFor(brief, "layout");
  const typeRef = ownerFor(brief, "typography");
  const colorRef = ownerFor(brief, "color");

  const targetWidth = options.targetWidth ?? 1440;
  const layoutRegion = layoutRef ? measuredRegionFor(perceptions[layoutRef.assetId]?.measured.regions, "layout") : undefined;
  const grid = layoutRef ? perceptions[layoutRef.assetId]?.measured.grid : null;
  if (layoutRef && layoutRegion?.grid) {
    const g = layoutRegion.grid;
    const scale = layoutRegion.imageWidth > 0 ? targetWidth / layoutRegion.imageWidth : 1;
    const comparable = scale >= 0.4 && scale <= 2.5;
    const gutter = Math.round(g.gutter * scale);
    directives.push({
      dimension: "layout",
      rule: comparable
        ? `Use a ${g.columns}-column grid with ${gutter}px gutters at ${targetWidth}px, from the marked region of ${layoutRef.assetId} (measured at ${layoutRegion.imageWidth}px)`
        : `Use a ${g.columns}-column grid, from the marked region of ${layoutRef.assetId} (measured at ${layoutRegion.imageWidth}px)`,
      value: comparable
        ? { columns: g.columns, gutter, width: targetWidth, measuredWidth: layoutRegion.imageWidth, region: layoutRegion.bbox }
        : { columns: g.columns, measuredWidth: layoutRegion.imageWidth, region: layoutRegion.bbox },
      hardness: g.confidence >= 0.7 && comparable ? "hard" : "soft",
      provenance: { source: "measured", refIds: [layoutRef.assetId], confidence: g.confidence },
    });
  } else if (layoutRef && grid) {
    const scale = grid.width > 0 ? targetWidth / grid.width : 1;
    // Gutters and margins only carry over between layouts of a similar kind:
    // a phone screenshot says nothing about desktop gutters, and the reverse.
    const comparable = scale >= 0.4 && scale <= 2.5;
    const gutter = Math.round(grid.gutter * scale);
    const margin = Math.round(grid.marginLeft * scale);
    directives.push({
      dimension: "layout",
      rule: comparable
        ? `Use a ${grid.columns}-column grid with ${gutter}px gutters and ${margin}px outer margins at ${targetWidth}px (measured at ${grid.width}px)`
        : `Use a ${grid.columns}-column grid (measured at ${grid.width}px)`,
      value: comparable
        ? { columns: grid.columns, gutter, margin, width: targetWidth, measuredWidth: grid.width }
        : { columns: grid.columns, measuredWidth: grid.width },
      hardness: grid.confidence >= 0.7 && comparable ? "hard" : "soft",
      provenance: { source: "measured", refIds: [layoutRef.assetId], confidence: grid.confidence },
    });
  }
  if (!layoutRef) {
    const found = fallbackSourceFor(brief, perceptions, (p) => (p.measured.grid && p.measured.grid.confidence >= 0.6 && p.measured.grid.columns >= 2 ? p.measured.grid : null));
    if (found) {
      directives.push({
        dimension: "layout",
        rule: `No reference was given the layout role; ${found.ref.assetId} measures as a ${found.value.columns}-column grid (measured at ${found.value.width}px)`,
        value: { columns: found.value.columns, measuredWidth: found.value.width },
        hardness: "soft",
        ownership: "fallback",
        provenance: { source: "measured", refIds: [found.ref.assetId], confidence: found.value.confidence },
      });
    }
  }
  const type = typeRef ? perceptions[typeRef.assetId]?.measured.type : null;
  if (typeRef && type?.accepted) {
    directives.push({
      dimension: "typography",
      rule: `Type scale ratio ${type.ratio} (${type.named}); sizes step by ×${type.ratio}`,
      value: { ratio: type.ratio, sizes: type.sizes, cssSizes: typeSizesInCssPx(type) },
      hardness: type.confidence >= 0.6 ? "hard" : "soft",
      provenance: { source: "measured", refIds: [typeRef.assetId], confidence: type.confidence },
    });
  }
  if (!typeRef) {
    const found = fallbackSourceFor(brief, perceptions, (p) => (p.measured.type?.accepted && p.measured.type.confidence >= 0.5 ? p.measured.type : null));
    if (found) {
      directives.push({
        dimension: "typography",
        rule: `No reference was given the typography role; ${found.ref.assetId} measures a type scale ratio of ${found.value.ratio} (${found.value.named})`,
        value: { ratio: found.value.ratio },
        hardness: "soft",
        ownership: "fallback",
        provenance: { source: "measured", refIds: [found.ref.assetId], confidence: found.value.confidence },
      });
    }
  }
  const colorRegion = colorRef ? measuredRegionFor(perceptions[colorRef.assetId]?.measured.regions, "color") : undefined;
  const palette = colorRegion?.palette ?? (colorRef ? perceptions[colorRef.assetId]?.measured.palette : null);
  const paletteFrom = colorRef ? (colorRegion ? `the marked region of ${colorRef.assetId}` : colorRef.assetId) : "";
  if (colorRef && palette && palette.swatches.length > 0) {
    const byRole = (role: string) => palette.swatches.find((s) => s.role === role);
    const parts = (["background", "surface", "text", "accent"] as const)
      .map((role) => (byRole(role) ? `${role} ${byRole(role)!.hex} (${Math.round(byRole(role)!.area * 100)}%)` : null))
      .filter(Boolean);
    const saturation = toneAxis("saturation");
    directives.push({
      dimension: "color",
      rule: saturation
        ? `Palette structure from ${paletteFrom} (${parts.join(", ")}); the brief asks for a ${saturation.brief} palette, so recolor accents to match`
        : `Palette measured from ${paletteFrom}: ${parts.join(", ")}`,
      value: palette.swatches.map((s) => ({ hex: s.hex, role: s.role, area: s.area })),
      // A palette the brief contradicts is a structure hint, never a HARD color rule.
      hardness: palette.confidence >= 0.7 && !saturation ? "hard" : "soft",
      provenance: { source: "measured", refIds: [colorRef.assetId], confidence: palette.confidence },
    });
  }
  if (!colorRef) {
    const found = fallbackSourceFor(brief, perceptions, (p) => (p.measured.palette && p.measured.palette.swatches.length > 0 ? p.measured.palette : null));
    if (found && !toneAxis("saturation")) {
      const byRole = (role: string) => found.value.swatches.find((s) => s.role === role);
      const parts = (["background", "surface", "text", "accent"] as const)
        .map((role) => (byRole(role) ? `${role} ${byRole(role)!.hex} (${Math.round(byRole(role)!.area * 100)}%)` : null))
        .filter(Boolean);
      directives.push({
        dimension: "color",
        rule: `No reference was given the color role; ${found.ref.assetId} measures as: ${parts.join(", ")}`,
        value: found.value.swatches.map((s) => ({ hex: s.hex, role: s.role, area: s.area })),
        hardness: "soft",
        ownership: "fallback",
        provenance: { source: "measured", refIds: [found.ref.assetId], confidence: found.value.confidence },
      });
    }
  }

  const findConflict = (dimension: string) => {
    const found = brief.conflicts.find((c) => c.dimension === dimension);
    return found ? asResolvedConflict(found) : undefined;
  };

  const densityConflict = findConflict("density");
  if (densityConflict?.resolution) {
    const isExplicit = densityConflict.explicitResolution !== false;
    directives.push({
      dimension: "density",
      rule: `Layout density: ${densityConflict.resolution}`,
      value: densityConflict.resolution,
      hardness: isExplicit ? "hard" : "soft",
      provenance: isExplicit
        ? { source: "explicit", confidence: 1 }
        : { source: "perceived", ...(layoutRef ? { refIds: [layoutRef.assetId] } : {}), confidence: 0.75 },
    });
  }

  const typeScaleConflict = findConflict("typeScale");
  if (typeScaleConflict?.resolution && typeScaleConflict.explicitResolution === true) {
    const scaleRatio =
      typeScaleConflict.resolution === "dramatic"
        ? 1.5
        : typeScaleConflict.resolution === "moderate"
          ? 1.25
          : 1.15;
    directives.push({
      dimension: "typography",
      rule: `Type scale direction: ${typeScaleConflict.resolution} (step ratio ~×${scaleRatio})`,
      value: { ratio: scaleRatio, scale: typeScaleConflict.resolution },
      hardness: "hard",
      provenance: { source: "explicit", confidence: 1 },
    });
  }

  const gridConflict = findConflict("grid");
  if (gridConflict?.resolution && gridConflict.explicitResolution === true) {
    const columns = gridConflict.resolution === "dense grid" ? 12 : 4;
    directives.push({
      dimension: "layout",
      rule: `Grid layout: ${gridConflict.resolution} (${columns}-column structure)`,
      value: { columns, gridStyle: gridConflict.resolution },
      hardness: "hard",
      provenance: { source: "explicit", confidence: 1 },
    });
  }

  const modeConflict = findConflict("mode") ?? findConflict("tone-mode");
  const modeSource = colorRef ?? ownerFor(brief, "mood") ?? brief.references.find((r) => r.weight === "primary");
  const toneMode = toneAxis("mode")?.brief;
  const statedMode = modeConflict?.resolution ?? toneMode;
  const mode = statedMode ?? (modeSource ? perceptions[modeSource.assetId]?.mode : undefined);
  if (mode && mode !== "unknown") {
    const inferredOwnerMode =
      Boolean(modeConflict?.resolution) &&
      modeConflict?.source !== "brief" &&
      modeConflict?.explicitResolution === false &&
      !toneMode;
    const explicitMode = Boolean(statedMode) && !inferredOwnerMode;
    directives.push({
      dimension: "mode",
      rule: `Color mode: ${mode}`,
      value: mode,
      hardness: explicitMode ? "hard" : "soft",
      provenance: explicitMode
        ? { source: "explicit", confidence: 1 }
        : inferredOwnerMode
          ? { source: "perceived", ...(modeSource ? { refIds: [modeSource.assetId] } : {}), confidence: 0.75 }
          : { source: "measured", refIds: modeSource ? [modeSource.assetId] : [], confidence: 0.8 },
    });
  }

  for (const role of ["imagery", "components", "mood"] as const) {
    // Mood and imagery mood are tone: a brief that contradicts the references keeps them.
    if (tone.length > 0 && (role === "mood" || role === "imagery")) continue;
    const ref = ownerFor(brief, role);
    const perception = ref ? perceptions[ref.assetId] : undefined;
    if (!ref || !perception) continue;
    const dimensionFor: Record<string, string[]> = { imagery: ["imagery"], components: ["components", "controls", "navigation", "data-display", "iconography"], mood: ["mood", "density"] };
    const roleRegions = (ref.regions ?? []).filter((region) => region.role === role).map((region) => region.bbox);
    const eligible = perception.qualities.filter((q) => dimensionFor[role]!.includes(q.dimension) && q.confidence >= 0.5);
    const inside = roleRegions.length > 0
      ? eligible.filter((q) => q.evidence.some((e) => roleRegions.some((bbox) => overlapsRegion(e.bbox, bbox))))
      : eligible;
    const located = roleRegions.length > 0 && inside.length > 0;
    const labels = (located ? inside : eligible).map((q) => q.label).slice(0, 4);
    if (labels.length === 0) continue;
    directives.push({
      dimension: role,
      rule: `${role} from ${located ? `the marked region of ${ref.assetId}` : ref.assetId}: ${labels.join("; ")}`,
      value: labels,
      hardness: "soft",
      provenance: { source: "perceived", refIds: [ref.assetId], confidence: 0.6 },
    });
  }
  return directives;
}
