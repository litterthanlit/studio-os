// lib/canvas/constraints.ts
// Pure isomorphic constraint math for responsive parent-resize pinning of absolute children.
// Zero React, DOM, or Node dependencies.

import type { Breakpoint, DesignNode, DesignNodeStyle } from "./design-node";
import { resolveEffectiveStyle } from "./breakpoint-override";

export const HORIZONTAL_CONSTRAINTS = ["left", "right", "left-right", "center", "scale"] as const;
export const VERTICAL_CONSTRAINTS = ["top", "bottom", "top-bottom", "center", "scale"] as const;

export type HorizontalConstraint = (typeof HORIZONTAL_CONSTRAINTS)[number];
export type VerticalConstraint = (typeof VERTICAL_CONSTRAINTS)[number];

export type NodeConstraints = {
  horizontal: HorizontalConstraint;
  vertical: VerticalConstraint;
};

export const DEFAULT_NODE_CONSTRAINTS: NodeConstraints = {
  horizontal: "left",
  vertical: "top",
};

const HORIZONTAL_SET = new Set<string>(HORIZONTAL_CONSTRAINTS);
const VERTICAL_SET = new Set<string>(VERTICAL_CONSTRAINTS);

/**
 * Strictly validates a raw constraint object. Returns undefined if invalid.
 */
export function sanitizeNodeConstraints(raw: unknown): NodeConstraints | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.horizontal !== "string" || !HORIZONTAL_SET.has(rec.horizontal)) return undefined;
  if (typeof rec.vertical !== "string" || !VERTICAL_SET.has(rec.vertical)) return undefined;
  return {
    horizontal: rec.horizontal as HorizontalConstraint,
    vertical: rec.vertical as VerticalConstraint,
  };
}

/**
 * True if constraints are unset or equal to the default top-left pin.
 */
export function isDefaultConstraints(c?: NodeConstraints | null): boolean {
  return !c || (c.horizontal === "left" && c.vertical === "top");
}

/**
 * Rounds to 2 decimal places to suppress floating-point noise while avoiding
 * cumulative integer rounding drift across smooth resize drags.
 */
export function roundConstraintPx(n: number): number {
  const rounded = Math.round(n * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Computes a child's updated rect when its parent resizes from `oldParent` to `newParent`.
 */
export function applyConstraintsToRect(
  rect: { x: number; y: number; width: number; height: number },
  oldParent: { width: number; height: number },
  newParent: { width: number; height: number },
  constraints?: NodeConstraints,
): { x: number; y: number; width: number; height: number } {
  const horizontal = constraints?.horizontal ?? DEFAULT_NODE_CONSTRAINTS.horizontal;
  const vertical = constraints?.vertical ?? DEFAULT_NODE_CONSTRAINTS.vertical;

  const dw = newParent.width - oldParent.width;
  const dh = newParent.height - oldParent.height;

  let nextX = rect.x;
  let nextWidth = rect.width;
  switch (horizontal) {
    case "left":
      break;
    case "right":
      nextX = rect.x + dw;
      break;
    case "left-right":
      nextWidth = Math.max(1, rect.width + dw);
      break;
    case "center":
      nextX = rect.x + dw / 2;
      break;
    case "scale":
      if (oldParent.width > 0) {
        const ratio = newParent.width / oldParent.width;
        nextX = rect.x * ratio;
        nextWidth = Math.max(1, rect.width * ratio);
      }
      break;
  }

  let nextY = rect.y;
  let nextHeight = rect.height;
  switch (vertical) {
    case "top":
      break;
    case "bottom":
      nextY = rect.y + dh;
      break;
    case "top-bottom":
      nextHeight = Math.max(1, rect.height + dh);
      break;
    case "center":
      nextY = rect.y + dh / 2;
      break;
    case "scale":
      if (oldParent.height > 0) {
        const ratio = newParent.height / oldParent.height;
        nextY = rect.y * ratio;
        nextHeight = Math.max(1, rect.height * ratio);
      }
      break;
  }

  return {
    x: roundConstraintPx(nextX),
    y: roundConstraintPx(nextY),
    width: roundConstraintPx(nextWidth),
    height: roundConstraintPx(nextHeight),
  };
}

/**
 * Applies layout constraints to direct absolute-positioned children when a parent node resizes.
 * Returns the original `parent` reference when nothing changes.
 */
export function applyConstraintsToDirectChildren(
  parent: DesignNode,
  oldParentSize: { width?: number; height?: number },
  newParentSize: { width?: number; height?: number },
  breakpoint: Breakpoint,
): DesignNode {
  if (!parent.children || parent.children.length === 0) return parent;

  const oldW = oldParentSize.width;
  const newW = newParentSize.width;
  const widthChanged =
    typeof oldW === "number" &&
    Number.isFinite(oldW) &&
    oldW > 0 &&
    typeof newW === "number" &&
    Number.isFinite(newW) &&
    newW > 0 &&
    oldW !== newW;

  const oldH = oldParentSize.height;
  const newH = newParentSize.height;
  const heightChanged =
    typeof oldH === "number" &&
    Number.isFinite(oldH) &&
    oldH > 0 &&
    typeof newH === "number" &&
    Number.isFinite(newH) &&
    newH > 0 &&
    oldH !== newH;

  if (!widthChanged && !heightChanged) return parent;

  const effOldParent = {
    width: widthChanged ? oldW : 100,
    height: heightChanged ? oldH : 100,
  };
  const effNewParent = {
    width: widthChanged ? newW : 100,
    height: heightChanged ? newH : 100,
  };

  let changed = false;
  const nextChildren = parent.children.map((child) => {
    const eff = resolveEffectiveStyle(child, breakpoint);
    if (eff.position !== "absolute") return child;

    const constraints = eff.constraints ?? DEFAULT_NODE_CONSTRAINTS;
    if (isDefaultConstraints(constraints)) return child;

    const curX = typeof eff.x === "number" && Number.isFinite(eff.x) ? eff.x : 0;
    const curY = typeof eff.y === "number" && Number.isFinite(eff.y) ? eff.y : 0;
    const hasNumericWidth = typeof eff.width === "number" && Number.isFinite(eff.width);
    const hasNumericHeight = typeof eff.height === "number" && Number.isFinite(eff.height);
    const curW = hasNumericWidth ? (eff.width as number) : 100;
    const curH = hasNumericHeight ? (eff.height as number) : 40;

    const nextRect = applyConstraintsToRect(
      { x: curX, y: curY, width: curW, height: curH },
      effOldParent,
      effNewParent,
      constraints,
    );

    const patch: Partial<DesignNodeStyle> = {};
    if (widthChanged && nextRect.x !== curX) {
      patch.x = nextRect.x;
    }
    if (heightChanged && nextRect.y !== curY) {
      patch.y = nextRect.y;
    }
    if (widthChanged && hasNumericWidth && nextRect.width !== curW) {
      patch.width = nextRect.width;
    }
    if (heightChanged && hasNumericHeight && nextRect.height !== curH) {
      patch.height = nextRect.height;
    }

    if (Object.keys(patch).length === 0) return child;
    changed = true;

    let updatedChild: DesignNode =
      breakpoint === "desktop"
        ? {
            ...child,
            style: {
              ...child.style,
              ...patch,
            },
          }
        : {
            ...child,
            responsiveOverrides: {
              ...child.responsiveOverrides,
              [breakpoint]: {
                ...(child.responsiveOverrides?.[breakpoint] ?? {}),
                ...patch,
              },
            },
          };

    if (patch.width !== undefined || patch.height !== undefined) {
      updatedChild = applyConstraintsToDirectChildren(
        updatedChild,
        {
          width: patch.width !== undefined ? curW : undefined,
          height: patch.height !== undefined ? curH : undefined,
        },
        {
          width: patch.width !== undefined ? nextRect.width : undefined,
          height: patch.height !== undefined ? nextRect.height : undefined,
        },
        breakpoint,
      );
    }

    return updatedChild;
  });

  if (!changed) return parent;
  return {
    ...parent,
    children: nextChildren,
  };
}
