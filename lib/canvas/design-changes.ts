import type { CSSProperties } from "react";
import type { DesignNode, DesignNodeContent, DesignNodeStyle } from "./design-node";
import { designStyleToCSS } from "./design-style-to-css";
import { serializeInlineStyle } from "./design-node-to-html";
import { getNodeTree } from "./canvas-item-conversion";
import { resolveTree } from "./component-resolver";
import type { CanvasItem, UnifiedCanvasState } from "./unified-canvas-state";

export type CssChange = { property: string; before: string | null; after: string | null };

export type NodeRef = {
  itemId: string;
  itemName: string | null;
  nodeId: string;
  /** Node names from the item's root down to this node. */
  path: string[];
  type: DesignNode["type"];
  /** The node's own text, shortened: what to search for in source code. */
  text: string | null;
};

export type DesignChange =
  | { kind: "item-added" | "item-removed"; itemId: string; itemKind: CanvasItem["kind"]; itemName: string | null }
  | { kind: "node-added"; node: NodeRef; parentId: string | null; index: number }
  | { kind: "node-removed"; node: NodeRef; parentId: string | null }
  | { kind: "node-moved"; node: NodeRef; fromParentId: string | null; toParentId: string | null; fromIndex: number; toIndex: number }
  | { kind: "content-changed"; node: NodeRef; field: keyof DesignNodeContent; before: string | null; after: string | null }
  | { kind: "style-changed"; node: NodeRef; breakpoint: "desktop" | "mobile"; css: CssChange[] }
  | { kind: "visibility-changed"; node: NodeRef; breakpoint: "desktop" | "mobile"; hidden: boolean }
  | { kind: "renamed"; node: NodeRef; before: string; after: string };

const TEXT_LIMIT = 80;
const CONTENT_FIELDS = [
  "text", "subtext", "kicker", "label", "href", "src", "alt", "icon", "price", "badge", "meta",
] as const satisfies ReadonlyArray<keyof DesignNodeContent>;

function kebab(property: string): string {
  return property.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

/** One CSS property as the exporter writes it: `{ fontSize: 18 }` gives "18px". */
function cssValue(property: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  // serializeInlineStyle adds px to any number it does not know as unitless.
  if (property === "aspectRatio" && typeof value === "number") return String(value);
  const declaration = serializeInlineStyle({ [property]: value } as CSSProperties);
  const colon = declaration.indexOf(":");
  if (colon < 0) return null;
  return declaration.slice(colon + 1).replace(/;\s*$/, "").trim() || null;
}

function cssOf(style: DesignNodeStyle | undefined): Record<string, string> {
  const css = designStyleToCSS(style ?? ({} as DesignNodeStyle)) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [property, value] of Object.entries(css)) {
    // The prefixed copy of a property repeats the unprefixed one.
    if (property.startsWith("Webkit")) continue;
    const text = cssValue(property, value);
    if (text !== null) out[kebab(property)] = text;
  }
  // The cover image is not a CSS property of the node: the exporter renders it as an <img>.
  if (style?.coverImage) out["cover-image"] = `url(${style.coverImage})`;
  if (style?.coverSize) out["cover-size"] = String(style.coverSize);
  if (style?.coverPosition) out["cover-position"] = String(style.coverPosition);
  return out;
}

function diffCss(before: Record<string, string>, after: Record<string, string>): CssChange[] {
  const changes: CssChange[] = [];
  for (const property of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const a = before[property] ?? null;
    const b = after[property] ?? null;
    if (a !== b) changes.push({ property, before: a, after: b });
  }
  return changes;
}

/** Indexes of one longest strictly increasing run in `values`. */
function longestIncreasingRun(values: number[]): Set<number> {
  const length = values.map(() => 1);
  const previous = values.map(() => -1);
  let best = values.length ? 0 : -1;
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < i; j++) {
      if (values[j] < values[i] && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        previous[i] = j;
      }
    }
    if (length[i] > length[best]) best = i;
  }
  const run = new Set<number>();
  for (let i = best; i >= 0; i = previous[i]) run.add(i);
  return run;
}

function mobileStyle(node: DesignNode): DesignNodeStyle {
  return { ...node.style, ...(node.responsiveOverrides?.mobile ?? {}) } as DesignNodeStyle;
}

function shorten(value: string | undefined): string | null {
  if (!value) return null;
  const flat = value.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  return flat.length > TEXT_LIMIT ? `${flat.slice(0, TEXT_LIMIT - 1)}…` : flat;
}

type Located = { node: DesignNode; parentId: string | null; index: number; path: string[] };

function locate(root: DesignNode): Map<string, Located> {
  const map = new Map<string, Located>();
  const visit = (node: DesignNode, parentId: string | null, index: number, path: string[]) => {
    const here = [...path, node.name];
    // A repeated id is kept once (the first); the validator renames duplicates on write.
    if (!map.has(node.id)) map.set(node.id, { node, parentId, index, path: here });
    (node.children ?? []).forEach((child, i) => visit(child, node.id, i, here));
  };
  visit(root, null, 0, []);
  return map;
}

function itemName(item: CanvasItem): string | null {
  const name = (item as { name?: unknown }).name;
  return typeof name === "string" && name ? name : null;
}

/**
 * `textFrom` is the node as the agent last saw it: its text is what still stands in the
 * agent's source code, so that is the text to search for.
 */
function refOf(item: CanvasItem, located: Located, textFrom: DesignNode = located.node): NodeRef {
  const content = textFrom.content;
  return {
    itemId: item.id,
    itemName: itemName(item),
    nodeId: located.node.id,
    path: located.path,
    type: located.node.type,
    text: shorten(content?.text ?? content?.label ?? content?.alt),
  };
}

function diffTrees(item: CanvasItem, beforeRoot: DesignNode, afterRoot: DesignNode): DesignChange[] {
  const before = locate(beforeRoot);
  const after = locate(afterRoot);
  const changes: DesignChange[] = [];
  const removed = new Set<string>();
  const added = new Set<string>();

  for (const [id, was] of before) {
    if (after.has(id)) continue;
    removed.add(id);
    // Report the top of a removed subtree only.
    if (was.parentId !== null && removed.has(was.parentId)) continue;
    if (was.parentId !== null && !after.has(was.parentId)) continue;
    changes.push({ kind: "node-removed", node: refOf(item, was), parentId: was.parentId });
  }

  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was) {
      added.add(id);
      if (now.parentId !== null && !before.has(now.parentId)) continue;
      changes.push({ kind: "node-added", node: refOf(item, now), parentId: now.parentId, index: now.index });
      continue;
    }
    const ref = refOf(item, now, was.node);
    if (was.parentId !== now.parentId) {
      changes.push({ kind: "node-moved", node: ref, fromParentId: was.parentId, toParentId: now.parentId, fromIndex: was.index, toIndex: now.index });
    }
    if (was.node.name !== now.node.name) {
      changes.push({ kind: "renamed", node: ref, before: was.node.name, after: now.node.name });
    }
    for (const field of CONTENT_FIELDS) {
      const a = was.node.content?.[field] ?? null;
      const b = now.node.content?.[field] ?? null;
      if (a !== b) changes.push({ kind: "content-changed", node: ref, field, before: a, after: b });
    }
    const desktop = diffCss(cssOf(was.node.style), cssOf(now.node.style));
    if (desktop.length) changes.push({ kind: "style-changed", node: ref, breakpoint: "desktop", css: desktop });
    // Mobile: what a phone sees, minus what the desktop change already says.
    const desktopKey = new Set(desktop.map((c) => `${c.property}|${c.before}|${c.after}`));
    const mobile = diffCss(cssOf(mobileStyle(was.node)), cssOf(mobileStyle(now.node))).filter(
      (c) => !desktopKey.has(`${c.property}|${c.before}|${c.after}`),
    );
    if (mobile.length) changes.push({ kind: "style-changed", node: ref, breakpoint: "mobile", css: mobile });
    for (const breakpoint of ["desktop", "mobile"] as const) {
      const a = Boolean(was.node.hidden?.[breakpoint]);
      const b = Boolean(now.node.hidden?.[breakpoint]);
      if (a !== b) changes.push({ kind: "visibility-changed", node: ref, breakpoint, hidden: b });
    }
  }

  // A reorder inside one parent: the children that keep their relative order stay put; only
  // the others are reported, so moving one child gives one entry.
  for (const [id, now] of after) {
    const was = before.get(id);
    if (!was || was.parentId !== now.parentId) continue;
    const keptBefore = (was.node.children ?? []).map((c) => c.id).filter((c) => after.get(c)?.parentId === id);
    const keptAfter = (now.node.children ?? []).map((c) => c.id).filter((c) => before.get(c)?.parentId === id);
    if (keptBefore.join("\n") === keptAfter.join("\n")) continue;
    const oldPosition = new Map(keptBefore.map((childId, i) => [childId, i]));
    const stay = longestIncreasingRun(keptAfter.map((childId) => oldPosition.get(childId) ?? -1));
    keptAfter.forEach((childId, i) => {
      if (stay.has(i)) return;
      const child = after.get(childId)!;
      const old = before.get(childId)!;
      changes.push({ kind: "node-moved", node: refOf(item, child, old.node), fromParentId: id, toParentId: id, fromIndex: old.index, toIndex: child.index });
    });
  }
  return changes;
}

/** Everything that differs between two canvas states, in terms a coding agent can act on. */
export function diffCanvasDesign(before: UnifiedCanvasState, after: UnifiedCanvasState): DesignChange[] {
  const changes: DesignChange[] = [];
  const beforeItems = new Map(before.items.map((item) => [item.id, item]));
  const afterItems = new Map(after.items.map((item) => [item.id, item]));
  for (const [id, item] of beforeItems) {
    if (!afterItems.has(id) && getNodeTree(item)) {
      changes.push({ kind: "item-removed", itemId: id, itemKind: item.kind, itemName: itemName(item) });
    }
  }
  // Component instances are compared as the designer sees them: an edit to a master, or to an
  // instance's overrides, is reported at each instance.
  const resolved = (item: CanvasItem, state: UnifiedCanvasState): DesignNode | null => {
    const tree = getNodeTree(item);
    return tree ? resolveTree(tree, state.components ?? []) : null;
  };
  for (const [id, item] of afterItems) {
    const tree = resolved(item, after);
    if (!tree) continue;
    const was = beforeItems.get(id);
    const wasTree = was ? resolved(was, before) : null;
    if (!was || !wasTree) {
      changes.push({ kind: "item-added", itemId: id, itemKind: item.kind, itemName: itemName(item) });
      continue;
    }
    changes.push(...diffTrees(item, wasTree, tree));
  }
  return changes;
}

function where(node: NodeRef): string {
  const label = `${node.itemName ?? node.itemId}: ${node.path.join(" > ")} [${node.nodeId}]`;
  return node.text ? `${label} ("${node.text}")` : label;
}

/** The change list as short lines an agent can read without parsing JSON. */
export function describeDesignChanges(changes: DesignChange[]): string {
  if (changes.length === 0) return "No design changes.";
  return changes
    .map((change) => {
      switch (change.kind) {
        case "item-added":
          return `Added ${change.itemKind} "${change.itemName ?? change.itemId}". Read it with get_screen_design.`;
        case "item-removed":
          return `Removed ${change.itemKind} "${change.itemName ?? change.itemId}".`;
        case "node-added":
          return `Added ${change.node.type} at ${where(change.node)}, position ${change.index + 1}. Read it with get_node.`;
        case "node-removed":
          return `Removed ${change.node.type} at ${where(change.node)}.`;
        case "node-moved":
          return change.fromParentId === change.toParentId
            ? `Moved ${where(change.node)} from position ${change.fromIndex + 1} to ${change.toIndex + 1}.`
            : `Moved ${where(change.node)} to a different parent, position ${change.toIndex + 1}.`;
        case "content-changed":
          return `${where(change.node)}: ${change.field} changed from ${JSON.stringify(change.before)} to ${JSON.stringify(change.after)}.`;
        case "renamed":
          return `Renamed layer "${change.before}" to "${change.after}".`;
        case "visibility-changed":
          return `${where(change.node)}: ${change.hidden ? "hidden" : "shown"} on ${change.breakpoint}.`;
        case "style-changed":
          return `${where(change.node)} (${change.breakpoint}): ${change.css
            .map((c) => `${c.property}: ${c.before ?? "unset"} -> ${c.after ?? "unset"}`)
            .join("; ")}.`;
      }
    })
    .join("\n");
}
