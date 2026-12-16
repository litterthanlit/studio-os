import { backupResponsiveCanvas } from "@/lib/project-store";
import { getNodeTree, withUpdatedTree } from "./canvas-item-conversion";
import type { ArtboardItem, UnifiedCanvasState } from "./unified-canvas-state";
import type { DesignNode, DesignNodeStyle } from "./design-node";

// The breakpoint generator creates Desktop/Mobile clones. A style override
// cannot express different copy, component identities or missing layers.
function sharesDesktopContent(desktop: DesignNode, mobile: DesignNode): boolean {
  if (
    !desktop.id || desktop.id !== mobile.id ||
    desktop.type !== mobile.type ||
    desktop.name !== mobile.name ||
    JSON.stringify(desktop.content) !== JSON.stringify(mobile.content) ||
    JSON.stringify(desktop.componentRef) !== JSON.stringify(mobile.componentRef)
  ) {
    return false;
  }
  if (!desktop.children?.length) return true;
  const mobileChildren = new Map(mobile.children?.map((child) => [child.id, child]));
  return desktop.children.every((child) => {
    const counterpart = mobileChildren.get(child.id);
    return counterpart && sharesDesktopContent(child, counterpart);
  });
}

// Screen sets also share a siteId. Only collapse pairs with the generator's
// breakpoint labels, matching content and no authored screen metadata.
function legacyBreakpointPair(group: readonly ArtboardItem[]) {
  if (group.length !== 2 || group.some((a) => a.screenRole != null || a.screenPurpose != null)) {
    return null;
  }

  const desktop = group.find((a) => a.breakpoint === "desktop");
  const mobile = group.find((a) => a.breakpoint === "mobile");
  if (!desktop || !mobile || !desktop.siteId || desktop.siteId !== mobile.siteId || desktop.id === mobile.id) {
    return null;
  }
  if (desktop.name !== "Desktop" && desktop.name !== `Desktop ${desktop.width}`) return null;
  if (mobile.name !== "Mobile" && mobile.name !== `Mobile ${mobile.width}`) return null;

  const desktopTree = getNodeTree(desktop);
  const mobileTree = getNodeTree(mobile);
  if (!desktopTree || !mobileTree || !sharesDesktopContent(desktopTree, mobileTree)) {
    return null;
  }
  return { desktop, mobile, desktopTree, mobileTree };
}

export function isLegacyBreakpointPair(group: readonly ArtboardItem[]): boolean {
  return legacyBreakpointPair(group) !== null;
}

export function migrateToSingleArtboard(
  state: UnifiedCanvasState,
  projectId?: string,
): UnifiedCanvasState {
  const siteGroups = new Map<string, ArtboardItem[]>();
  for (const item of state.items) {
    if (item.kind !== "artboard") continue;
    const group = siteGroups.get(item.siteId) ?? [];
    group.push(item);
    siteGroups.set(item.siteId, group);
  }

  const mergedTrees = new Map<string, DesignNode>();
  const mergedInto = new Map<string, string>();
  for (const group of siteGroups.values()) {
    const pair = legacyBreakpointPair(group);
    if (!pair) continue;
    const { desktop, mobile, desktopTree, mobileTree } = pair;
    mergedTrees.set(desktop.id, mergeOverrides(desktopTree, mobileTree));
    mergedInto.set(mobile.id, desktop.id);
  }

  if (!mergedInto.size) return state;
  if (projectId !== undefined && !backupResponsiveCanvas(projectId, state)) return state;

  const items = state.items
    .filter((item) => !mergedInto.has(item.id))
    .map((item) => {
      const tree = mergedTrees.get(item.id);
      return tree ? withUpdatedTree(item, tree) : item;
    });

  const remap = (id: string) => mergedInto.get(id) ?? id;
  const { activeItemId, selectedItemIds } = state.selection;
  return {
    ...state,
    items,
    selection: {
      ...state.selection,
      activeItemId: activeItemId ? remap(activeItemId) : null,
      selectedItemIds: [...new Set(selectedItemIds.map(remap))],
    },
    exportArtifact: state.exportArtifact
      ? { ...state.exportArtifact, itemId: remap(state.exportArtifact.itemId) }
      : null,
    activeBreakpoint: state.activeBreakpoint ?? "desktop",
  };
}

/**
 * Walk two parallel DesignNode trees and merge style diffs into responsiveOverrides.mobile.
 * Existing overrides on the desktop tree are preserved (win over inferred diffs).
 */
function mergeOverrides(desktop: DesignNode, mobile: DesignNode): DesignNode {
  const styleKeys = Object.keys(mobile.style ?? {}) as (keyof DesignNodeStyle)[];
  const diffs: Partial<DesignNodeStyle> = {};

  for (const key of styleKeys) {
    const dVal = (desktop.style as Record<string, unknown>)?.[key];
    const mVal = (mobile.style as Record<string, unknown>)?.[key];
    if (JSON.stringify(dVal) !== JSON.stringify(mVal)) {
      (diffs as Record<string, unknown>)[key] = mVal;
    }
  }

  // Merge with existing overrides (existing overrides win)
  const existingOverrides = desktop.responsiveOverrides?.mobile ?? {};
  const mergedMobileOverrides =
    Object.keys(diffs).length > 0 || Object.keys(existingOverrides).length > 0
      ? { ...diffs, ...existingOverrides }
      : undefined;

  // Recurse children by matching ids
  const mobileChildren = new Map(mobile.children?.map((child) => [child.id, child]));
  const mergedChildren = (desktop.children ?? []).map((child) =>
    mergeOverrides(child, mobileChildren.get(child.id)!)
  );

  // Mobile-only nodes (exist in mobile but not in desktop) — hidden on desktop
  const desktopIds = new Set(desktop.children?.map((c) => c.id) ?? []);
  const mobileOnly = (mobile.children ?? [])
    .filter((mc) => !desktopIds.has(mc.id))
    .map((mc) => ({
      ...mc,
      hidden: { ...mc.hidden, desktop: true },
    }));

  return {
    ...desktop,
    responsiveOverrides: mergedMobileOverrides
      ? { ...desktop.responsiveOverrides, mobile: mergedMobileOverrides }
      : desktop.responsiveOverrides,
    children: [...mergedChildren, ...mobileOnly],
  };
}
