import type { ReferenceTasteStatus } from "@/lib/engine/reference-taste";
// lib/agent/agent-design-brief.ts
// Pure, offline-testable builder for the agent-authored design brief returned by
// POST /api/agent/design-brief and MCP tool `get_design_brief`.

import {
  compileTasteToDirectives,
  type CompiledDirectives,
  type FidelityMode,
} from "@/lib/canvas/directive-compiler";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import {
  defaultDesignTokens,
  isDefaultDesignTokens,
  isPlaceholderColor,
  STUDIO_DEFAULT_COLORS,
} from "@/lib/agent/default-design-tokens";
import {
  buildRepoUnindexedWarning,
  classifyRepoComponentGroup,
  describeComponentSources,
  summarizeComponentGroups,
} from "@/lib/agent/agent-repo-context";
import { listIconNames } from "@/lib/canvas/icon-registry";
import {
  compileLayeredDirectives,
  layeredTokens,
  type LayeredTaste,
} from "@/lib/taste/compile";
import { hasWholePalette, knownColorMode, repoFoundFromSnapshot, repoFoundText, withRepoFound, type RepoColorRole } from "@/lib/repo/repo-found";
import type { RepoComponentSummary } from "@/lib/repo/repo-types";
import { tasteTargets } from "@/lib/taste-check/targets";
import type { TasteTargets } from "@/lib/taste-check/types";
import type { PastChoices } from "@/lib/verify/choice";
import type { TasteProfile } from "@/types/taste-profile";

export type AgentDesignBriefReference = {
  id: string;
  title?: string | null;
  weight?: string;
  referenceKind?: "inspiration" | "current-screen";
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
  pickedOptionMessageId?: string | null;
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

export type AgentRepoSnapshotInput = {
  fullName?: string | null;
  linkedRepo?: {
    source?: string | null;
    fullName?: string | null;
    defaultBranch?: string | null;
    rootPath?: string | null;
    repoKey?: string | null;
    lastSyncedRef?: string | null;
  } | null;
  snapshot?: {
    ref?: string | null;
    framework?: string | null;
    tailwindVersion?: string | null;
    fonts?: Array<{ family: string; source?: string; weights?: string[] }> | null;
    routes?: Array<{ path: string; filePath?: string; kind?: string }> | null;
    components?: Array<{
      name: string;
      importPath: string;
      filePath?: string;
      props?: string[];
      source?: RepoComponentSummary["source"];
    }> | null;
    summary?: Record<string, unknown> | null;
    extractedCssVars?: unknown;
  } | null;
  ref?: string | null;
  framework?: string | null;
  tailwindVersion?: string | null;
  fonts?: Array<{ family: string; source?: string; weights?: string[] }> | null;
  routes?: Array<{ path: string; filePath?: string; kind?: string }> | null;
  components?: Array<{
    name: string;
    importPath: string;
    filePath?: string;
    props?: string[];
    source?: RepoComponentSummary["source"];
  }> | null;
  summary?: Record<string, unknown> | null;
  extractedCssVars?: unknown;
};

export type AgentDesignBriefRepoContext = {
  fullName: string | null;
  rootPath?: string | null;
  ref?: string | null;
  lastSyncedRef?: string | null;
  framework: string;
  tailwindVersion: string;
  routeCount: number;
  componentCount: number;
  groups?: Array<{ group: string; world?: string; count: number }>;
  warning?: string;
  /** Which colors, fonts and corner radius the repo sets, and which token values are placeholders. */
  designNote?: string;
  componentNote?: string;
  fonts: Array<{ family: string; source?: string; weights?: string[] }>;
  routes: Array<{ path: string; filePath?: string; kind?: string }>;
  components: Array<{
    name: string;
    importPath: string;
    filePath?: string;
    group?: string;
    world?: string;
    props?: string[];
    source?: RepoComponentSummary["source"];
  }>;
};

export type AgentDesignBrief = {
  referenceAnalysis?: ReferenceTasteStatus;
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
  /** Absent when nothing was approved yet, or this connection may not read approvals. */
  pastChoices?: PastChoices;
  repoContext?: AgentDesignBriefRepoContext;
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
  referenceAnalysis?: ReferenceTasteStatus;
  tasteProfile?: TasteProfile | null;
  designTokens: DesignSystemTokens;
  /** True when `designTokens` already came from `loadEffectiveAgentDesignState` (`effectiveTokens`). */
  tokensAlreadyLayered?: boolean;
  layeredTaste?: LayeredTaste | null;
  references?: AgentDesignBriefReference[];
  existingScreens?: AgentDesignBriefScreen[];
  sketches?: AgentDesignBriefSketch[];
  pendingDirections?: AgentDesignBriefDirection[];
  pastChoices?: PastChoices;
  repoSnapshot?: AgentRepoSnapshotInput | null;
  linkedRepoFallback?: {
    fullName?: string | null;
    rootPath?: string | null;
    lastSyncedRef?: string | null;
  } | null;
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

/** What the repo sets, or null before its first sync. */
function repoFindings(raw: AgentRepoSnapshotInput | null | undefined, tokens: DesignSystemTokens) {
  const snap = raw?.snapshot ?? raw;
  return snap && (snap.summary?.found || snap.extractedCssVars) ? repoFoundFromSnapshot(snap, tokens) : null;
}

type RepoFindings = NonNullable<ReturnType<typeof repoFindings>>;

/** An older sync stored Studio's own color for a role it could not fill. Use the repo's, or a neutral. */
function withoutStudioColors(tokens: DesignSystemTokens, { found, recorded }: RepoFindings): DesignSystemTokens {
  if (recorded) return tokens;
  const colors = { ...tokens.colors };
  for (const [role, filler] of Object.entries(STUDIO_DEFAULT_COLORS) as Array<[RepoColorRole, string]>) {
    if (colors[role].toUpperCase() === filler) colors[role] = found.colors[role]?.value ?? defaultDesignTokens().colors[role];
  }
  return { ...tokens, colors };
}

function describeRepoDesign({ found, recorded }: RepoFindings, tokens: DesignSystemTokens): string {
  const fill = defaultDesignTokens();
  const placeholders = [
    ...(Object.keys(fill.colors) as RepoColorRole[]).filter((role) => !found.colors[role] && isPlaceholderColor(role, tokens.colors[role])),
    ...(found.fonts.length === 0 && tokens.typography.fontFamily === fill.typography.fontFamily ? ["fontFamily"] : []),
    ...(found.radius === null && tokens.radii.md === fill.radii.md ? ["radii"] : []),
  ];
  // With a whole palette the brief allows those colors only, so the rest must come from them.
  const choose = hasWholePalette(found) ? "build what you need from the values found above" : "choose your own";
  return [
    repoFoundText(found),
    ...(placeholders.length > 0 ? [`These token values are neutral placeholders, so ${choose}: ${placeholders.join(", ")}.`] : []),
    "Studio did not read type scale, spacing, shadows or motion from the repo, so those token values are not the repo's.",
    ...(recorded ? [] : ["This sync is from before Studio recorded where each value came from. Re-sync the project to be sure."]),
  ].join(" ");
}

function fallbackTargetsFromTokens(tokens: DesignSystemTokens): TasteTargets {
  const isPlaceholder = isDefaultDesignTokens(tokens);
  const palette = isPlaceholder ? [] : Array.from(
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
    headingFont: isPlaceholder ? null : tokens.typography.fontFamily || null,
    bodyFont: isPlaceholder ? null : tokens.typography.fontFamily || null,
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

function buildCompactRepoContext(
  raw: AgentRepoSnapshotInput | null | undefined,
  linkedRepoFallback?: {
    fullName?: string | null;
    rootPath?: string | null;
    lastSyncedRef?: string | null;
  } | null,
): AgentDesignBriefRepoContext | undefined {
  if ((!raw || typeof raw !== "object") && !linkedRepoFallback?.fullName) return undefined;
  const snap = raw && typeof raw === "object" ? (raw.snapshot ?? raw) : null;

  const framework =
    snap && typeof snap.framework === "string" && snap.framework.trim()
      ? snap.framework.trim()
      : null;
  const tailwindVersion =
    snap && typeof snap.tailwindVersion === "string" && snap.tailwindVersion.trim()
      ? snap.tailwindVersion.trim()
      : null;

  const summaryObj =
    snap && snap.summary && typeof snap.summary === "object" ? snap.summary : null;
  const summaryFullName =
    summaryObj && typeof summaryObj.fullName === "string" ? summaryObj.fullName.trim() : null;

  const fullName =
    (raw && typeof raw.fullName === "string" && raw.fullName.trim()) ||
    (raw && typeof raw.linkedRepo?.fullName === "string" && raw.linkedRepo.fullName.trim()) ||
    (typeof linkedRepoFallback?.fullName === "string" && linkedRepoFallback.fullName.trim()) ||
    summaryFullName ||
    null;

  const rootPath =
    raw && typeof raw.linkedRepo?.rootPath === "string"
      ? raw.linkedRepo.rootPath.trim()
      : typeof linkedRepoFallback?.rootPath === "string"
        ? linkedRepoFallback.rootPath.trim()
        : null;

  const lastSyncedRef =
    (raw && typeof raw.linkedRepo?.lastSyncedRef === "string" && raw.linkedRepo.lastSyncedRef.trim()) ||
    (typeof linkedRepoFallback?.lastSyncedRef === "string" && linkedRepoFallback.lastSyncedRef.trim()) ||
    (snap && typeof snap.ref === "string" && snap.ref.trim()) ||
    null;

  const fonts = snap && Array.isArray(snap.fonts)
    ? snap.fonts
        .filter((f): f is { family: string; source?: string; weights?: string[] } =>
          Boolean(f && typeof f.family === "string" && f.family.trim()),
        )
        .slice(0, 8)
        .map((f) => ({
          family: f.family.trim(),
          ...(typeof f.source === "string" && f.source.trim() ? { source: f.source.trim() } : {}),
          ...(Array.isArray(f.weights) && f.weights.length > 0
            ? { weights: f.weights.filter((w): w is string => typeof w === "string") }
            : {}),
        }))
    : [];

  const allRoutes = snap && Array.isArray(snap.routes)
    ? snap.routes.filter((r): r is { path: string; filePath?: string; kind?: string } =>
        Boolean(r && typeof r.path === "string" && r.path.trim()),
      )
    : [];
  const routes = allRoutes.slice(0, 16).map((r) => ({
    path: r.path.trim(),
    ...(typeof r.filePath === "string" && r.filePath.trim() ? { filePath: r.filePath.trim() } : {}),
    ...(typeof r.kind === "string" && r.kind.trim() ? { kind: r.kind.trim() } : {}),
  }));

  const allComponents = snap && Array.isArray(snap.components)
    ? snap.components
        .filter(
          (c): c is NonNullable<typeof snap.components>[number] =>
            Boolean(
              c &&
                typeof c.name === "string" &&
                c.name.trim() &&
                typeof c.importPath === "string" &&
                c.importPath.trim(),
            ),
        )
        .map((c) => {
          const filePath = typeof c.filePath === "string" && c.filePath.trim() ? c.filePath.trim() : undefined;
          const classified = filePath ? classifyRepoComponentGroup(filePath, rootPath) : null;
          return {
            name: c.name.trim(),
            importPath: c.importPath.trim(),
            ...(filePath ? { filePath } : {}),
            ...(classified ? { group: classified.group } : {}),
            ...(classified?.world ? { world: classified.world } : {}),
            ...(Array.isArray(c.props) && c.props.length > 0
              ? { props: c.props.filter((p): p is string => typeof p === "string").slice(0, 8) }
              : {}),
            ...(c.source ? { source: c.source } : {}),
          };
        })
    : [];
  const components = allComponents.slice(0, 24);
  const groups = summarizeComponentGroups(
    allComponents
      .filter((c): c is typeof c & { filePath: string; group: string } => Boolean(c.filePath && c.group)),
  ).slice(0, 12);

  const warning = buildRepoUnindexedWarning(
    fullName ? { fullName, ...(rootPath !== null ? { rootPath } : {}) } : null,
    allRoutes.length,
    allComponents.length,
  );

  const componentNote = describeComponentSources(allComponents, summaryObj);

  if (
    !fullName &&
    !framework &&
    !tailwindVersion &&
    fonts.length === 0 &&
    routes.length === 0 &&
    components.length === 0
  ) {
    return undefined;
  }

  return {
    fullName,
    ...(rootPath ? { rootPath } : {}),
    ...(snap && typeof snap.ref === "string" && snap.ref.trim() ? { ref: snap.ref.trim() } : {}),
    ...(lastSyncedRef ? { lastSyncedRef } : {}),
    framework: framework ?? "unknown",
    tailwindVersion: tailwindVersion ?? "none",
    routeCount: allRoutes.length,
    componentCount: allComponents.length,
    ...(groups.length > 0 ? { groups } : {}),
    ...(warning ? { warning } : {}),
    ...(componentNote ? { componentNote } : {}),
    fonts,
    routes,
    components,
  };
}

export function buildAgentDesignBrief(input: BuildAgentDesignBriefInput): AgentDesignBrief {
  const fidelityMode: FidelityMode = input.fidelityMode ?? "balanced";
  const repo = repoFindings(input.repoSnapshot, input.designTokens);
  // The snapshot can prove a color that an older seed could not tell from a filler.
  const withFindings = (taste: TasteProfile | null) =>
    taste?.origin === "repo-seed" && repo ? withRepoFound(taste, repo.found) : taste;
  const layeredTaste = input.layeredTaste
    ? { ...input.layeredTaste, tasteProfile: withFindings(input.layeredTaste.tasteProfile) }
    : null;
  const effectiveTaste = layeredTaste ? layeredTaste.tasteProfile : withFindings(input.tasteProfile ?? null);

  const compiled = layeredTaste
    ? compileLayeredDirectives(layeredTaste, fidelityMode, { appScreen: input.appScreen })
    : compileTasteToDirectives(effectiveTaste, fidelityMode, { appScreen: input.appScreen });

  const baseTokens = repo ? withoutStudioColors(input.designTokens, repo) : input.designTokens;
  const resolvedTokens =
    layeredTaste && !input.tokensAlreadyLayered ? layeredTokens(baseTokens, layeredTaste) : baseTokens;

  const targets = effectiveTaste
    ? tasteTargets(effectiveTaste, { layered: layeredTaste, fidelityMode }).targets
    : fallbackTargetsFromTokens(resolvedTokens);

  const tasteSummary: AgentDesignBrief["tasteSummary"] = effectiveTaste
    ? {
        hasTasteProfile: true,
        summary: effectiveTaste.summary,
        adjectives: effectiveTaste.adjectives,
        archetype: effectiveTaste.archetypeMatch || null,
        colorMode: knownColorMode(effectiveTaste),
        density:
          (effectiveTaste.origin === "repo-seed"
            ? effectiveTaste.userOverrides?.density
            : effectiveTaste.layoutBias?.density) ?? null,
      }
    : {
        hasTasteProfile: false,
        summary: isDefaultDesignTokens(resolvedTokens)
          ? `No taste profile yet. ${repo ? `${repoFoundText(repo.found)} ` : ""}The token values are neutral placeholders, so choose colors and type that fit the brief.`
          : "No taste profile extracted yet; follow the provided designTokens and a crisp, restrained hierarchy.",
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
  const repoContext = buildCompactRepoContext(input.repoSnapshot, input.linkedRepoFallback);

  return {
    tasteSummary,
    ...(input.referenceAnalysis ? { referenceAnalysis: input.referenceAnalysis } : {}),
    directives: compactDirectives(compiled),
    targets,
    tokens: resolvedTokens,
    references,
    existingScreens,
    sketches,
    sketchCount: sketches.length,
    pendingDirections,
    pendingDirectionCount: pendingDirections.length,
    ...(input.pastChoices ? { pastChoices: input.pastChoices } : {}),
    ...(repoContext
      ? { repoContext: { ...repoContext, ...(repo ? { designNote: describeRepoDesign(repo, resolvedTokens) } : {}) } }
      : {}),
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
