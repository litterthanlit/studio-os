import {
  type DesignNode,
  type ComponentMaster,
  type DesignNodeStyle,
  type NodeOverride,
  ALLOWED_STYLE_FIELDS,
  findDesignNodeById,
  cloneDesignNodeWithIdMap,
} from "./design-node";
import { mergeTokenBindings } from "./breakpoint-override";
import { getBuiltinMaster } from "./component-builtins";
import {
  INTERACTION_STATES,
  INTERACTION_STATE_STYLE_KEYS,
  mergeInteractionStates,
  type InteractionStatesMap,
  type InteractionStyleOverride,
} from "./interaction-states";
import { hasRichFormatting, spansToPlainText } from "./rich-text";

// --- ID helpers ---

const COMPOSITE_SEPARATOR = "::";

export function isInstanceChild(nodeId: string): boolean {
  return nodeId.includes(COMPOSITE_SEPARATOR);
}

export function splitCompositeId(nodeId: string): [instanceId: string, masterNodeId: string] {
  const idx = nodeId.indexOf(COMPOSITE_SEPARATOR);
  if (idx === -1) throw new Error(`Not a composite ID: ${nodeId}`);
  return [nodeId.slice(0, idx), nodeId.slice(idx + COMPOSITE_SEPARATOR.length)];
}

export function makeCompositeId(instanceId: string, masterNodeId: string): string {
  return `${instanceId}${COMPOSITE_SEPARATOR}${masterNodeId}`;
}

// --- Override filtering ---

function filterAllowedInteractionStates(raw: unknown): InteractionStatesMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).length === 0) {
    // Preserve full clear tombstone `{}`
    return {};
  }
  const out: InteractionStatesMap = {};
  let hasAny = false;
  for (const state of INTERACTION_STATES) {
    if (!Object.prototype.hasOwnProperty.call(record, state)) continue;
    const rawOv = record[state];
    if (rawOv === undefined) {
      out[state] = undefined;
      hasAny = true;
      continue;
    }
    if (!rawOv || typeof rawOv !== "object" || Array.isArray(rawOv)) continue;
    const ovRecord = rawOv as Record<string, unknown>;
    if (Object.keys(ovRecord).length === 0) {
      // Preserve per-state clear tombstone `{}`
      out[state] = {};
      hasAny = true;
      continue;
    }
    const cleanOv: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(ovRecord)) {
      if (INTERACTION_STATE_STYLE_KEYS.has(k)) {
        cleanOv[k] = v;
      } else {
        console.warn(`[Track3] Rejected state override for forbidden field: ${state}.${k}`);
      }
    }
    if (Object.keys(cleanOv).length > 0) {
      out[state] = cleanOv as InteractionStyleOverride;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

export function filterAllowedOverrides(override: NodeOverride): NodeOverride {
  const result: NodeOverride = {};
  if (override.style) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(override.style)) {
      if (key === "states") {
        const cleanStates = filterAllowedInteractionStates(value);
        if (cleanStates !== undefined) {
          filtered.states = cleanStates;
        }
        continue;
      }
      if (ALLOWED_STYLE_FIELDS.has(key)) {
        filtered[key] = value;
      } else {
        console.warn(`[Track3] Rejected override for forbidden field: ${key}`);
      }
    }
    if (Object.keys(filtered).length > 0) {
      result.style = filtered as NodeOverride["style"];
    }
  }
  if (override.content) result.content = override.content;
  if (override.hidden) result.hidden = override.hidden;
  return result;
}

// --- Master lookup ---

export function findMaster(
  components: ComponentMaster[],
  masterId: string
): ComponentMaster | null {
  return components.find((c) => c.id === masterId) ?? getBuiltinMaster(masterId);
}

/**
 * Base tree for an instance before composite IDs and overrides.
 * Preset trees are expected to use the same master node IDs as `master.tree`.
 */
export function getInstanceBaseTree(
  master: ComponentMaster,
  presetId: string | null | undefined
): DesignNode {
  if (!presetId) return master.tree;
  const preset = master.presets?.find((p) => p.id === presetId);
  return preset?.tree ?? master.tree;
}

/** Stable fingerprint for memoizing `resolveTree` when master data is logically unchanged. */
export function computeComponentsResolveEpoch(
  components: readonly ComponentMaster[]
): string {
  return components
    .map((c) => {
      const presetKeys = (c.presets ?? [])
        .map((p) => p.id)
        .sort()
        .join(",");
      return `${c.id}:${c.version}:${presetKeys}`;
    })
    .join("|");
}

// --- Resolution ---

export function resolveInstance(
  instanceNode: DesignNode,
  master: ComponentMaster
): DesignNode {
  const ref = instanceNode.componentRef!;
  const baseTree = getInstanceBaseTree(master, ref.presetId);
  const { tree: clone } = cloneDesignNodeWithIdMap(
    baseTree,
    (masterNodeId) => makeCompositeId(instanceNode.id, masterNodeId)
  );

  // Apply overrides
  for (const [masterNodeId, override] of Object.entries(ref.overrides)) {
    const resolvedId = makeCompositeId(instanceNode.id, masterNodeId);
    const target = findDesignNodeById(clone, resolvedId);
    if (!target) continue; // orphaned override — skip silently
    if (override.style) {
      const mergedStyle: DesignNodeStyle = { ...target.style, ...override.style };
      if (target.style.tokenBindings !== undefined || override.style.tokenBindings !== undefined) {
        const mergedBindings = mergeTokenBindings(
          target.style.tokenBindings,
          override.style.tokenBindings,
        );
        if (mergedBindings) mergedStyle.tokenBindings = mergedBindings;
        else delete mergedStyle.tokenBindings;
      }
      if (target.style.states !== undefined || override.style.states !== undefined) {
        const mergedStates = mergeInteractionStates(target.style.states, override.style.states);
        if (mergedStates) mergedStyle.states = mergedStates;
        else delete mergedStyle.states;
      }
      target.style = mergedStyle;
    }
    if (override.content) {
      const mergedContent = { ...(target.content ?? {}), ...override.content };
      if (
        "richText" in override.content &&
        (override.content.richText === undefined ||
          override.content.richText === null ||
          (Array.isArray(override.content.richText) &&
            !hasRichFormatting(override.content.richText)))
      ) {
        delete mergedContent.richText;
      } else if (
        typeof override.content.text === "string" &&
        !("richText" in override.content) &&
        mergedContent.richText &&
        spansToPlainText(mergedContent.richText) !== override.content.text
      ) {
        delete mergedContent.richText;
      }
      target.content = mergedContent;
    }
    if (override.hidden) {
      target.hidden = { ...target.hidden, ...override.hidden };
    }
  }

  return clone;
}

/**
 * Walk a DesignNode tree and resolve all instance nodes.
 * Returns a NEW tree — does not mutate the source.
 * Non-instance nodes are shallow-cloned (children array is new, node objects are shared).
 */
export function resolveTree(
  tree: DesignNode,
  components: ComponentMaster[]
): DesignNode {
  if (tree.componentRef) {
    const master = findMaster(components, tree.componentRef.masterId);
    if (!master) {
      // Missing master — return a placeholder (idempotent across repeated passes)
      const suffix = " (missing component)";
      const baseName = typeof tree.name === "string" ? tree.name : "";
      return baseName.endsWith(suffix) ? tree : { ...tree, name: `${baseName}${suffix}` };
    }
    return resolveInstance(tree, master);
  }

  if (!tree.children || tree.children.length === 0) return tree;

  const resolvedChildren = tree.children.map((child) => resolveTree(child, components));
  // Only create a new node if children actually changed
  if (resolvedChildren.every((c, i) => c === tree.children![i])) return tree;
  return { ...tree, children: resolvedChildren };
}

/**
 * Resolve an instance and bake it into a regular DesignNode tree.
 * Fresh IDs (no composite IDs), no componentRef. Used for detach and delete-master.
 */
export function bakeInstance(
  instanceNode: DesignNode,
  master: ComponentMaster
): DesignNode {
  const resolved = resolveInstance(instanceNode, master);
  // Re-clone with fresh random IDs to strip composite IDs
  const { tree: baked } = cloneDesignNodeWithIdMap(resolved, () => {
    return `${resolved.type}-${Math.random().toString(36).slice(2, 10)}`;
  });
  // Ensure no componentRef leaks
  function stripComponentRef(node: DesignNode): DesignNode {
    if (node.componentRef) {
      const { componentRef: _, ...rest } = node;
      return { ...rest, children: rest.children?.map(stripComponentRef) } as DesignNode;
    }
    if (node.children) {
      return { ...node, children: node.children.map(stripComponentRef) };
    }
    return node;
  }
  return stripComponentRef(baked);
}
