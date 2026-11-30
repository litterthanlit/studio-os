// lib/agent/agent-design-brief.ts
// Pure, offline-testable builder for the agent-authored design brief returned by
// POST /api/agent/design-brief and MCP tool `get_design_brief`.

import {
  compileTasteToDirectives,
  type CompiledDirectives,
  type FidelityMode,
} from "@/lib/canvas/directive-compiler";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import { listIconNames } from "@/lib/canvas/icon-registry";
import {
  compileLayeredDirectives,
  layeredTokens,
  type LayeredTaste,
} from "@/lib/taste/compile";
import { tasteTargets } from "@/lib/taste-check/targets";
import type { TasteTargets } from "@/lib/taste-check/types";
import type { TasteProfile } from "@/types/taste-profile";

export type AgentDesignBriefReference = {
  id: string;
  title?: string | null;
  weight?: string;
  imageUrl?: string;
  annotation?: string | null;
  roles?: string[];
  regionCount?: number;
};

export type AgentDesignBriefScreen = {
  id: string;
  name: string;
  breakpoint: "desktop" | "mobile";
  siteId?: string;
  screenRole?: string | null;
  screenPurpose?: string | null;
  sectionNames: string[];
};

export type AgentDesignBriefDirective = {
  dimension: string;
  rule: string;
  value: string | number | string[];
};

export type AgentDesignBriefDirection = {
  id: string;
  prompt: string;
  status: string;
  createdAt: string;
  kind?: "direction" | "brainstorm";
  targetItemId?: string | null;
  targetNodeId?: string | null;
  targetName?: string | null;
  commentIds?: string[];
  sketchItemIds?: string[];
  referenceItemIds?: string[];
  pickedOptionId?: string | null;
  messageCount?: number;
  latestMessage?: {
    id: string;
    role: string;
    text: string;
    createdAt: string;
  } | null;
  agentNote?: string | null;
};

export type AgentDesignBriefSketch = {
  id: string;
  name: string;
  strokeCount: number;
  targetItemId: string | null;
  label: string | null;
  visible: boolean;
  worldBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
};

export type AgentDesignBrief = {
  tasteSummary: {
    hasTasteProfile: boolean;
    summary: string;
    adjectives: string[];
    archetype: string | null;
    colorMode: string | null;
    density: string | null;
  };
  directives: {
    fidelityMode: FidelityMode;
    hard: AgentDesignBriefDirective[];
    soft: AgentDesignBriefDirective[];
    avoid: AgentDesignBriefDirective[];
  };
  targets: TasteTargets;
  tokens: DesignSystemTokens;
  references: AgentDesignBriefReference[];
  existingScreens: AgentDesignBriefScreen[];
  sketches: AgentDesignBriefSketch[];
  sketchCount: number;
  pendingDirections: AgentDesignBriefDirection[];
  pendingDirectionCount: number;
  schemaGuide: {
    version: "ir-v7";
    rootRule: string;
    nodeTypes: Record<
      "frame" | "text" | "image" | "button" | "divider" | "icon" | "input" | "svg",
      string
    >;
    layoutAndSizing: string[];
    effectsAndVisuals: string[];
    responsiveMobile: string;
    safeStyleRules: string[];
    iconRegistryCount: number;
    sampleIcons: string[];
  };
};

export type BuildAgentDesignBriefInput = {
  tasteProfile?: TasteProfile | null;
  designTokens: DesignSystemTokens;
  /** True when `designTokens` already came from `loadEffectiveAgentDesignState` (`effectiveTokens`). */
  tokensAlreadyLayered?: boolean;
  layeredTaste?: LayeredTaste | null;
  references?: AgentDesignBriefReference[];
  existingScreens?: AgentDesignBriefScreen[];
  sketches?: AgentDesignBriefSketch[];
  pendingDirections?: AgentDesignBriefDirection[];
  fidelityMode?: FidelityMode;
  appScreen?: boolean;
};

const SAMPLE_ICONS = [
  "arrow-right",
  "arrow-up-right",
  "check",
  "chevron-right",
  "search",
  "settings",
  "sparkles",
  "zap",
  "shield",
  "layers",
  "layout-dashboard",
  "sliders-horizontal",
];

function parsePx(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function fallbackTargetsFromTokens(tokens: DesignSystemTokens): TasteTargets {
  const palette = Array.from(
    new Set(
      [
        tokens.colors.background,
        tokens.colors.surface,
        tokens.colors.text,
        tokens.colors.accent,
        tokens.colors.secondary,
        tokens.colors.border,
      ]
        .filter((hex): hex is string => typeof hex === "string" && hex.trim().length > 0)
        .map((hex) => hex.trim().toLowerCase()),
    ),
  );

  const unit = Number.isFinite(tokens.spacing?.unit) && tokens.spacing.unit > 0 ? tokens.spacing.unit : 8;
  const minRadius = parsePx(tokens.radii?.sm, 4);
  const maxRadius = Math.max(minRadius, parsePx(tokens.radii?.lg, 12));

  return {
    palette,
    headingFont: tokens.typography.fontFamily || null,
    bodyFont: tokens.typography.fontFamily || null,
    sectionPadding: { min: unit * 6, max: unit * 12 },
    radius: { min: minRadius, max: maxRadius },
    noShadow: false,
  };
}

function compactDirectives(compiled: CompiledDirectives): AgentDesignBrief["directives"] {
  const mapList = (list: CompiledDirectives["hard"]): AgentDesignBriefDirective[] =>
    list.map((d) => ({
      dimension: d.dimension,
      rule: d.rule,
      value: d.value,
    }));

  return {
    fidelityMode: compiled.fidelityMode,
    hard: mapList(compiled.hard),
    soft: mapList(compiled.soft),
    avoid: mapList(compiled.avoid),
  };
}

export function buildAgentDesignBrief(input: BuildAgentDesignBriefInput): AgentDesignBrief {
  const fidelityMode: FidelityMode = input.fidelityMode ?? "balanced";
  const effectiveTaste = input.layeredTaste?.tasteProfile ?? input.tasteProfile ?? null;

  const compiled = input.layeredTaste
    ? compileLayeredDirectives(input.layeredTaste, fidelityMode, { appScreen: input.appScreen })
    : compileTasteToDirectives(effectiveTaste, fidelityMode, { appScreen: input.appScreen });

  const resolvedTokens =
    input.layeredTaste && !input.tokensAlreadyLayered
      ? layeredTokens(input.designTokens, input.layeredTaste)
      : input.designTokens;

  const targets = effectiveTaste
    ? tasteTargets(effectiveTaste, { layered: input.layeredTaste, fidelityMode }).targets
    : fallbackTargetsFromTokens(resolvedTokens);

  const tasteSummary: AgentDesignBrief["tasteSummary"] = effectiveTaste
    ? {
        hasTasteProfile: true,
        summary: effectiveTaste.summary,
        adjectives: effectiveTaste.adjectives,
        archetype: effectiveTaste.archetypeMatch || null,
        colorMode: effectiveTaste.colorBehavior?.mode ?? null,
        density: effectiveTaste.layoutBias?.density ?? null,
      }
    : {
        hasTasteProfile: false,
        summary:
          "No taste profile extracted yet; follow the provided designTokens and a crisp, restrained hierarchy.",
        adjectives: [],
        archetype: null,
        colorMode: null,
        density: null,
      };

  const references = (input.references ?? []).map((ref) => ({
    id: ref.id,
    title: ref.title ?? null,
    weight: ref.weight ?? "default",
    ...(ref.imageUrl ? { imageUrl: ref.imageUrl } : {}),
    ...(ref.annotation ? { annotation: ref.annotation } : {}),
    ...(ref.roles && ref.roles.length > 0 ? { roles: ref.roles } : {}),
    ...(typeof ref.regionCount === "number" && ref.regionCount > 0 ? { regionCount: ref.regionCount } : {}),
  }));

  const existingScreens = (input.existingScreens ?? []).map((screen) => ({
    id: screen.id,
    name: screen.name,
    breakpoint: screen.breakpoint,
    ...(screen.siteId ? { siteId: screen.siteId } : {}),
    ...(screen.screenRole !== undefined ? { screenRole: screen.screenRole } : {}),
    ...(screen.screenPurpose !== undefined ? { screenPurpose: screen.screenPurpose } : {}),
    sectionNames: screen.sectionNames,
  }));

  const availableIcons = listIconNames();
  const sampleIcons = SAMPLE_ICONS.filter((name) => availableIcons.includes(name));

  const sketches = (input.sketches ?? []).map((sketch) => ({
    id: sketch.id,
    name: sketch.name,
    strokeCount: sketch.strokeCount,
    targetItemId: sketch.targetItemId ?? null,
    label: sketch.label ?? null,
    visible: sketch.visible !== false,
    worldBounds: sketch.worldBounds,
  }));

  const pendingDirections = input.pendingDirections ?? [];

  return {
    tasteSummary,
    directives: compactDirectives(compiled),
    targets,
    tokens: resolvedTokens,
    references,
    existingScreens,
    sketches,
    sketchCount: sketches.length,
    pendingDirections,
    pendingDirectionCount: pendingDirections.length,
    schemaGuide: {
      version: "ir-v7",
      rootRule:
        'Root must be type "frame" with unique non-empty id, name, style, and at least one section-level child frame. Every node in the tree must have a unique id, valid type, string name, and style object.',
      nodeTypes: {
        frame:
          'Container node with children[]. Supports display: "flex" | "grid", flexDirection, gap, padding, gridTemplate, alignItems, justifyContent, background, borderColor/borderWidth/borderRadius, gradient, effects, and optional coverImage ("photo:<query>" or https URL).',
        text: 'Typography node. Set content: { text } and style: { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, foreground, textAlign }.',
        image:
          'Photography/media node. Set content: { src, alt } where src is "photo:<descriptive query>" (resolved automatically) or a public https:// URL; style: { width, height, aspectRatio, objectFit, borderRadius }.',
        button:
          'Interactive CTA. Set content: { label, href? } and style: { background, foreground, padding, borderRadius, borderColor, borderWidth, fontSize, fontWeight }.',
        divider:
          'Hairline separator. Set style: { width: "fill", height: 1, background } (or vertical width: 1, height: "fill").',
        icon: 'Curated Lucide vector icon. Set content: { iconName, strokeWidth? } (kebab-case Lucide name) and style: { width, height, foreground }.',
        input:
          'Form control. Set content: { inputType: "text"|"search"|"email"|"password"|"select"|"toggle", placeholder?, value?, checked?, inputState?: "default"|"focus"|"error"|"disabled" } and style: { width, height, background, foreground, borderColor, borderWidth, borderRadius, padding }.',
        svg: 'Constrained safe vector. Set content: { svgViewBox: "0 0 24 24", svgElements: [{ tag: "path"|"circle"|"rect"|"line"|"polyline"|"polygon"|"ellipse", attrs: { ... } }] }. Empty or invalid SVGs are dropped with a warning.',
      },
      layoutAndSizing: [
        'Use display: "flex" (flexDirection: "row" | "column", gap, flexWrap, alignItems, justifyContent) or display: "grid" (gridTemplate like "repeat(3, 1fr)" or "1fr 2fr", max 12 columns).',
        'Sizing supports number (px), "hug", or "fill" on width and height, plus flexGrow, flexShrink, minWidth, maxWidth, minHeight, and aspectRatio.',
        'Spacing uses padding: { top, right, bottom, left } (numbers in px) and gap: number | "rowGap colGap". Avoid CSS margins.',
      ],
      effectsAndVisuals: [
        'Use style.effects for ordered shadows/blurs: [{ id, type: "dropShadow"|"innerShadow", enabled: true, x, y, blur, spread, color }] or [{ id, type: "layerBlur"|"backgroundBlur", enabled: true, radius }].',
        'Use style.gradient: { type: "linear"|"radial", angle?, stops: [{ color, position }] } for gradients; use style.foreground for text/icon color.',
        'Use style.motion: { preset: "fadeIn"|"fadeUp"|"fadeDown"|"slideLeft"|"slideRight"|"scaleIn"|"blurIn"|"float"|"pulse"|"spin", trigger?: "mount"|"hover"|"loop", durationMs?, delayMs?, easing?: "ease"|"ease-in"|"ease-out"|"ease-in-out"|"linear"|"spring", distancePx?, iterations? } for keyframe animations, and style.transition: { property?: "all"|"transform"|"opacity"|"colors"|"shadow", durationMs?, easing?, hoverScale?, hoverTranslateY?, hoverOpacity? } for hover transitions.',
      ],
      responsiveMobile:
        'Provide mobile breakpoint overrides via node.responsiveOverrides: { mobile: { flexDirection: "column", gridTemplate: "1fr", fontSize: ..., padding: ... } } (responsive.mobile layout overrides) and optional node.hidden: { mobile: true }.',
      safeStyleRules: [
        'Never put url(...), expression(...), or javascript: inside any style property — sanitizeTreeStyles strips them.',
        'For images, use content.src (image node) or style.coverImage (frame node) with "photo:<query>" or public https:// URLs only.',
        'For button links (content.href), use https://, http://, mailto:, tel:, #, or relative paths only.',
      ],
      iconRegistryCount: availableIcons.length,
      sampleIcons,
    },
  };
}
