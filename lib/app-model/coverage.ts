import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import type { ArtboardItem, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import type {
  AppModel,
  AppModelValidationIssue,
  AppModelValidationResult,
  AppPlatform,
  AppState,
  AppSurface,
  CoverageCell,
  CoverageMatrix,
  CoverageStatus,
} from "./types";

const DEFAULT_VIEWPORTS = ["desktop", "mobile"];

/**
 * Validate structural integrity of an AppModel:
 * - unique surface, state, fixture, transition, and acceptance IDs
 * - every state references an existing surface and optional existing fixture
 * - every transition's `from` and `to` reference existing states
 * - every acceptance criterion references an existing state
 */
export function validateAppModel(model: AppModel): AppModelValidationResult {
  const errors: AppModelValidationIssue[] = [];

  const surfaceIds = new Set<string>();
  for (const surface of model.surfaces) {
    if (surfaceIds.has(surface.id)) {
      errors.push({
        code: "duplicate-surface-id",
        entityId: surface.id,
        message: `Duplicate surface id "${surface.id}".`,
      });
    } else {
      surfaceIds.add(surface.id);
    }
  }

  const fixtureIds = new Set<string>();
  for (const fixture of model.fixtures) {
    if (fixtureIds.has(fixture.id)) {
      errors.push({
        code: "duplicate-fixture-id",
        entityId: fixture.id,
        message: `Duplicate fixture id "${fixture.id}".`,
      });
    } else {
      fixtureIds.add(fixture.id);
    }
  }

  const stateIds = new Set<string>();
  for (const state of model.states) {
    if (stateIds.has(state.id)) {
      errors.push({
        code: "duplicate-state-id",
        entityId: state.id,
        message: `Duplicate state id "${state.id}".`,
      });
    } else {
      stateIds.add(state.id);
    }

    if (!surfaceIds.has(state.surfaceId)) {
      errors.push({
        code: "missing-surface",
        entityId: state.id,
        message: `State "${state.id}" references missing surface "${state.surfaceId}".`,
      });
    }

    if (state.fixtureId && !fixtureIds.has(state.fixtureId)) {
      errors.push({
        code: "missing-fixture",
        entityId: state.id,
        message: `State "${state.id}" references missing fixture "${state.fixtureId}".`,
      });
    }
  }

  const transitionIds = new Set<string>();
  for (const transition of model.transitions) {
    if (transitionIds.has(transition.id)) {
      errors.push({
        code: "duplicate-transition-id",
        entityId: transition.id,
        message: `Duplicate transition id "${transition.id}".`,
      });
    } else {
      transitionIds.add(transition.id);
    }

    if (!stateIds.has(transition.from)) {
      errors.push({
        code: "missing-transition-from",
        entityId: transition.id,
        message: `Transition "${transition.id}" references missing source state "${transition.from}".`,
      });
    }
    if (!stateIds.has(transition.to)) {
      errors.push({
        code: "missing-transition-to",
        entityId: transition.id,
        message: `Transition "${transition.id}" references missing target state "${transition.to}".`,
      });
    }
  }

  const acceptanceIds = new Set<string>();
  for (const criterion of model.acceptance) {
    if (acceptanceIds.has(criterion.id)) {
      errors.push({
        code: "duplicate-acceptance-id",
        entityId: criterion.id,
        message: `Duplicate acceptance id "${criterion.id}".`,
      });
    } else {
      acceptanceIds.add(criterion.id);
    }

    if (!stateIds.has(criterion.stateId)) {
      errors.push({
        code: "missing-acceptance-state",
        entityId: criterion.id,
        message: `Acceptance "${criterion.id}" references missing state "${criterion.stateId}".`,
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const trimmed = v.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function resolveViewports(model: AppModel, expectedViewports?: string[]): string[] {
  if (expectedViewports && expectedViewports.length > 0) {
    const clean = dedupeStrings(expectedViewports);
    if (clean.length > 0) return clean;
  }
  if (model.defaultViewports && model.defaultViewports.length > 0) {
    const clean = dedupeStrings(model.defaultViewports);
    if (clean.length > 0) return clean;
  }
  const discovered: string[] = [];
  for (const surface of model.surfaces) {
    if (surface.viewports) discovered.push(...surface.viewports);
  }
  for (const state of model.states) {
    if (state.viewport) discovered.push(state.viewport);
    if (state.artboardsByViewport) discovered.push(...Object.keys(state.artboardsByViewport));
  }
  const clean = dedupeStrings(discovered);
  return clean.length > 0 ? clean : [...DEFAULT_VIEWPORTS];
}

function resolveCellArtboardId(state: AppState, viewport: string): string | undefined {
  if (state.artboardsByViewport && Object.keys(state.artboardsByViewport).length > 0) {
    return Object.prototype.hasOwnProperty.call(state.artboardsByViewport, viewport)
      ? state.artboardsByViewport[viewport]
      : undefined;
  }
  if (state.viewport) {
    return state.viewport === viewport ? state.artboardId : undefined;
  }
  return state.artboardId;
}

function resolveCellStatus(
  state: AppState,
  viewport: string,
  artboardId: string | undefined,
  implementedStateIds?: ReadonlySet<string>,
  verifiedStateIds?: ReadonlySet<string>,
): CoverageStatus {
  const scopedKey = `${state.id}:${viewport}`;
  const hasViewportMap = Boolean(
    state.artboardsByViewport && Object.keys(state.artboardsByViewport).length > 0,
  );
  const appliesToViewport =
    Boolean(artboardId) ||
    (!state.viewport && !hasViewportMap) ||
    (!hasViewportMap && state.viewport === viewport);

  if (verifiedStateIds?.has(scopedKey) || (appliesToViewport && verifiedStateIds?.has(state.id))) {
    return "verified";
  }
  if (implementedStateIds?.has(scopedKey) || (appliesToViewport && implementedStateIds?.has(state.id))) {
    return "implemented";
  }
  if (artboardId) {
    return "designed";
  }
  return "missing";
}

/**
 * Compute per-(surface, state, viewport) coverage matrix and exact summary counts.
 */
export function computeCoverageMatrix(
  model: AppModel,
  opts?: {
    implementedStateIds?: ReadonlySet<string>;
    verifiedStateIds?: ReadonlySet<string>;
    expectedViewports?: string[];
  },
): CoverageMatrix {
  const viewports = resolveViewports(model, opts?.expectedViewports);
  const surfaceById = new Map<string, AppSurface>(model.surfaces.map((s) => [s.id, s]));
  const cells: CoverageCell[] = [];

  for (const state of model.states) {
    const surface = surfaceById.get(state.surfaceId);
    const targetViewports =
      opts?.expectedViewports && opts.expectedViewports.length > 0
        ? viewports
        : surface?.viewports && surface.viewports.length > 0
          ? dedupeStrings(surface.viewports)
          : viewports;

    for (const viewport of targetViewports) {
      const artboardId = resolveCellArtboardId(state, viewport);
      const status = resolveCellStatus(
        state,
        viewport,
        artboardId,
        opts?.implementedStateIds,
        opts?.verifiedStateIds,
      );
      cells.push({
        surfaceId: state.surfaceId,
        stateId: state.id,
        stateName: state.name,
        viewport,
        status,
        ...(artboardId ? { artboardId } : {}),
      });
    }
  }

  let designed = 0;
  let implemented = 0;
  let verified = 0;
  let missing = 0;
  for (const cell of cells) {
    if (cell.status === "designed") designed += 1;
    else if (cell.status === "implemented") implemented += 1;
    else if (cell.status === "verified") verified += 1;
    else missing += 1;
  }

  const total = cells.length;
  const covered = total - missing;
  const coveragePct = total === 0 ? 0 : Math.round((covered / total) * 100);

  return {
    viewports,
    cells,
    summary: {
      total,
      designed,
      implemented,
      verified,
      missing,
      coveragePct,
    },
  };
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "screen";
}

function titleFromSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Migrate existing canvas artboard items (with `screenRole`, `screenPurpose`, `breakpoint`,
 * `name`, `id`) into a typed `AppModel`. Never reads `.pageTree` directly.
 */
export function migrateCanvasToAppModel(
  items: CanvasItem[],
  opts?: {
    id?: string;
    name?: string;
    platform?: AppPlatform;
    defaultViewports?: string[];
  },
): AppModel {
  const artboards = items.filter((item): item is ArtboardItem => item.kind === "artboard");

  const hasDesktop = artboards.some((item) => item.breakpoint === "desktop");
  const hasMobile = artboards.some((item) => item.breakpoint === "mobile");
  const inferredPlatform: AppPlatform =
    opts?.platform ?? (hasDesktop && hasMobile ? "responsive" : hasMobile ? "ios" : "web");

  const defaultViewports =
    opts?.defaultViewports && opts.defaultViewports.length > 0
      ? dedupeStrings(opts.defaultViewports)
      : hasDesktop && hasMobile
        ? ["desktop", "mobile"]
        : hasMobile
          ? ["mobile"]
          : ["desktop"];

  const surfaces: AppSurface[] = [];
  const surfaceBySlug = new Map<string, AppSurface>();
  const states: AppState[] = [];
  const primaryStateBySurface = new Map<string, AppState>();

  for (const artboard of artboards) {
    // Use getNodeTree rather than reading .pageTree directly to verify the artboard holds a DesignNode tree.
    const hasDesignTree = Boolean(getNodeTree(artboard));
    const roleRaw = artboard.screenRole?.trim() || "";
    const slug = roleRaw ? slugify(roleRaw) : slugify(artboard.name || artboard.id);

    let surface = surfaceBySlug.get(slug);
    if (!surface) {
      surface = {
        id: `surface-${slug}`,
        name: roleRaw ? titleFromSlug(slug) : artboard.name?.trim() || titleFromSlug(slug),
        route: `/${slug}`,
        ...(artboard.screenPurpose?.trim() ? { purpose: artboard.screenPurpose.trim() } : {}),
        platform: inferredPlatform,
      };
      surfaceBySlug.set(slug, surface);
      surfaces.push(surface);
    } else if (!surface.purpose && artboard.screenPurpose?.trim()) {
      surface.purpose = artboard.screenPurpose.trim();
    }

    const breakpoint = artboard.breakpoint || "desktop";
    const existingPrimary = primaryStateBySurface.get(surface.id);

    // If another artboard for the same surface covers a different viewport, merge into the same logical state.
    if (
      existingPrimary &&
      existingPrimary.artboardsByViewport &&
      !existingPrimary.artboardsByViewport[breakpoint]
    ) {
      if (hasDesignTree) {
        existingPrimary.artboardsByViewport[breakpoint] = artboard.id;
      }
      if (existingPrimary.viewport && existingPrimary.viewport !== breakpoint) {
        existingPrimary.viewport = undefined;
      }
      continue;
    }

    const variantIndex = states.filter((s) => s.surfaceId === surface.id).length;
    const stateId =
      variantIndex === 0 ? `${surface.id}:populated` : `${surface.id}:variant-${variantIndex + 1}`;
    const state: AppState = {
      id: stateId,
      surfaceId: surface.id,
      name: variantIndex === 0 ? `${surface.name} (Populated)` : artboard.name?.trim() || `${surface.name} #${variantIndex + 1}`,
      kind: variantIndex === 0 ? "populated" : "custom",
      ...(hasDesignTree
        ? {
            artboardId: artboard.id,
            artboardsByViewport: { [breakpoint]: artboard.id },
          }
        : {}),
      viewport: breakpoint,
      ...(artboard.screenPurpose?.trim() ? { description: artboard.screenPurpose.trim() } : {}),
    };

    states.push(state);
    if (!existingPrimary) {
      primaryStateBySurface.set(surface.id, state);
    }
  }

  return {
    id: opts?.id ?? "app-model-migrated",
    name: opts?.name ?? "Migrated App Model",
    platform: inferredPlatform,
    defaultViewports,
    surfaces,
    states,
    transitions: [],
    fixtures: [],
    acceptance: [],
  };
}
