import { backupResponsiveCanvas } from "@/lib/project-store";
import { getNodeTree } from "./canvas-item-conversion";
import type { ArtboardItem, UnifiedCanvasState } from "./unified-canvas-state";
import type { DesignNode, DesignNodeStyle } from "./design-node";

// Screen sets also share a siteId. Only collapse pairs with the generator's
// breakpoint labels, matching content and no authored screen metadata.
function legacyBreakpointPair(group: readonly ArtboardItem[]) {
  if (group.length !== 2 || group.some((a) =>
    a.screenRole != null || a.screenPurpose != null ||
    a.captureSourceRoute != null || a.captureSourceTreeHash != null || !a.pageTree
  )) {
    return null;
  }

  const desktop = group.find((a) => a.breakpoint === "desktop");
  const mobile = group.find((a) => a.breakpoint === "mobile");
  if (!desktop || !mobile || !desktop.siteId || desktop.siteId !== mobile.siteId || desktop.id === mobile.id) {
    return null;
  }
  if (desktop.name !== "Desktop" && desktop.name !== `Desktop ${desktop.width}`) return null;
  if (mobile.name !== "Mobile" && mobile.name !== `Mobile ${mobile.width}`) return null;
  if (mobile.compiledCode && mobile.compiledCode !== desktop.compiledCode) return null;
  if (mobile.generationBaseline && JSON.stringify(mobile.generationBaseline) !== JSON.stringify(desktop.generationBaseline)) {
    return null;
  }

  return { desktop, mobile };
}

export function migrateToSingleArtboard(
  state: UnifiedCanvasState,
  projectId?: string,
): UnifiedCanvasState {
  const siteGroups = new Map<string, ArtboardItem[]>();
  const referenced = new Set<string>();
  for (const item of state.items) {
    if ((item.kind === "note" || item.kind === "sketch") && item.targetItemId) {
      referenced.add(item.targetItemId);
    }
    if (item.kind !== "artboard") continue;
    const group = siteGroups.get(item.siteId) ?? [];
    group.push(item);
    siteGroups.set(item.siteId, group);
  }
  // Keep the original artboard when a comment, sketch or decision targets it.
  for (const direction of state.agentDirections ?? []) {
    if (direction.targetItemId) referenced.add(direction.targetItemId);
    for (const message of direction.messages ?? []) {
      for (const ref of message.artifacts ?? []) referenced.add(ref.itemId);
      for (const option of message.options ?? []) {
        if (option.artifactItemId) referenced.add(option.artifactItemId);
      }
    }
  }

  const mergedTrees = new Map<string, DesignNode>();
  const mergedInto = new Map<string, string>();
  for (const group of siteGroups.values()) {
    const pair = legacyBreakpointPair(group);
    if (!pair || referenced.has(pair.mobile.id)) continue;
    const { desktop, mobile } = pair;
    const desktopTree = getNodeTree(desktop);
    const mobileTree = getNodeTree(mobile);
    if (!desktopTree || !mobileTree) continue;
    const tree = mergeOverrides(desktopTree, mobileTree);
    if (!tree) continue;
    mergedTrees.set(desktop.id, tree);
    mergedInto.set(mobile.id, desktop.id);
  }

  if (!mergedInto.size) return state;
  if (projectId !== undefined && !backupResponsiveCanvas(projectId, state)) return state;

  const items = state.items
    .filter((item) => !mergedInto.has(item.id))
    .map((item) => {
      const tree = mergedTrees.get(item.id);
      return tree && item.kind === "artboard" ? { ...item, pageTree: tree } : item;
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
function mergeOverrides(desktop: DesignNode, mobile: DesignNode): DesignNode | null {
  // Style overrides cannot express a different component, copy or layer order.
  if (
    !desktop.id || desktop.id !== mobile.id || !desktop.style || !mobile.style ||
    desktop.type !== mobile.type || desktop.name !== mobile.name ||
    desktop.isGroup !== mobile.isGroup ||
    (mobile.responsiveOverrides && JSON.stringify(mobile.responsiveOverrides) !== JSON.stringify(desktop.responsiveOverrides)) ||
    JSON.stringify(desktop.hidden) !== JSON.stringify(mobile.hidden) ||
    JSON.stringify(desktop.content) !== JSON.stringify(mobile.content) ||
    JSON.stringify(desktop.componentRef) !== JSON.stringify(mobile.componentRef)
  ) return null;

  const desktopChildren = desktop.children ?? [];
  const desktopIds = new Set(desktopChildren.map((child) => child.id));
  const mobileIds = new Set<string>();
  const children: DesignNode[] = [];
  let index = 0;
  for (const child of mobile.children ?? []) {
    if (mobileIds.has(child.id)) return null;
    mobileIds.add(child.id);
    if (!desktopIds.has(child.id)) {
      children.push({ ...child, hidden: { ...child.hidden, desktop: true } });
      continue;
    }
    const merged = mergeOverrides(desktopChildren[index++], child);
    if (!merged) return null;
    children.push(merged);
  }
  if (index !== desktopChildren.length) return null;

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

  return {
    ...desktop,
    responsiveOverrides: mergedMobileOverrides
      ? { ...desktop.responsiveOverrides, mobile: mergedMobileOverrides }
      : desktop.responsiveOverrides,
    children,
  };
}
