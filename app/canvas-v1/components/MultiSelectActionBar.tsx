"use client";

/**
 * MultiSelectActionBar — shown above the inspector when multiple nodes
 * are selected. Provides align, distribute, and group/ungroup actions.
 */

import * as React from "react";
import { Group, Ungroup } from "lucide-react";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconDistribute,
} from "@/components/icons/studio-icons";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { allAbsolute, allSameParent } from "@/lib/canvas/multi-select-helpers";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import type { DesignNode } from "@/lib/canvas/design-node";
import { isDesignNodeTree } from "@/lib/canvas/compose";
import type { ArtboardItem } from "@/lib/canvas/unified-canvas-state";
import type { AlignDirection, DistributeAxis } from "@/lib/canvas/multi-select-helpers";

// ─── Action Button ──────────────────────────────────────────────────────────

function ActionButton({
  icon: Icon,
  iconClassName,
  label,
  disabled,
  onClick,
}: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  iconClassName?: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-[26px] w-[26px] items-center justify-center rounded-[4px] border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
        disabled
          ? "cursor-not-allowed border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] opacity-45"
          : "cursor-pointer border-[var(--border-control)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
      )}
    >
      <Icon size={13.5} strokeWidth={1.35} className={iconClassName} />
    </button>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export function MultiSelectActionBar() {
  const { state, dispatch } = useCanvas();
  const { selection, items } = state;
  const { selectedNodeIds, activeItemId } = selection;

  // Find the active artboard + tree
  const activeArtboard = React.useMemo(() => {
    if (!activeItemId) return null;
    const item = items.find((i) => i.id === activeItemId);
    return item?.kind === "artboard" ? (item as ArtboardItem) : null;
  }, [items, activeItemId]);

  const tree: DesignNode | null = React.useMemo(() => {
    if (!activeArtboard || !isDesignNodeTree(activeArtboard.pageTree)) return null;
    return activeArtboard.pageTree as DesignNode;
  }, [activeArtboard]);

  // Compute capabilities
  const isAbsolute = React.useMemo(() => {
    if (!tree || selectedNodeIds.length < 2) return false;
    return allAbsolute(selectedNodeIds, tree);
  }, [tree, selectedNodeIds]);

  const sameParent = React.useMemo(() => {
    if (!tree || selectedNodeIds.length < 2) return null;
    return allSameParent(selectedNodeIds, tree);
  }, [tree, selectedNodeIds]);

  // Check if primary node is a group (for ungroup)
  const primaryNode = React.useMemo(() => {
    if (!tree || !selection.selectedNodeId) return null;
    return findDesignNodeById(tree, selection.selectedNodeId);
  }, [tree, selection.selectedNodeId]);

  const isPrimaryGroup = primaryNode?.isGroup === true;

  const canAlign = isAbsolute;
  const canDistribute = isAbsolute && selectedNodeIds.length >= 3;
  const canGroup = isAbsolute && sameParent !== null;
  const canUngroup = isPrimaryGroup && selectedNodeIds.length === 1;

  // ── Handlers ────────────────────────────────────────────────────────

  const handleAlign = React.useCallback(
    (direction: AlignDirection) => {
      if (!activeItemId) return;
      dispatch({ type: "ALIGN_NODES", itemId: activeItemId, direction });
    },
    [dispatch, activeItemId]
  );

  const handleDistribute = React.useCallback(
    (axis: DistributeAxis) => {
      if (!activeItemId) return;
      dispatch({ type: "DISTRIBUTE_NODES", itemId: activeItemId, axis });
    },
    [dispatch, activeItemId]
  );

  const handleGroup = React.useCallback(() => {
    if (!activeItemId) return;
    dispatch({ type: "GROUP_NODES", itemId: activeItemId });
  }, [dispatch, activeItemId]);

  const handleUngroup = React.useCallback(() => {
    if (!activeItemId || !selection.selectedNodeId) return;
    dispatch({ type: "UNGROUP_NODES", itemId: activeItemId, nodeId: selection.selectedNodeId });
  }, [dispatch, activeItemId, selection.selectedNodeId]);

  // Don't render if not in multi-select
  if (selectedNodeIds.length < 2) return null;

  return (
    <div className="border-b border-[var(--border-subtle)] bg-[var(--topbar-bg)]">
      {/* Header */}
      <div className="px-3 pt-2.5 pb-1.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
          {selectedNodeIds.length} nodes selected
        </span>
      </div>

      {/* Align row */}
      <div className="px-3 pb-1.5">
        <div className="flex items-center gap-1">
          <ActionButton
            icon={IconAlignLeft}
            label="Align Left"
            disabled={!canAlign}
            onClick={() => handleAlign("left")}
          />
          <ActionButton
            icon={IconAlignCenter}
            label="Align Center Horizontal"
            disabled={!canAlign}
            onClick={() => handleAlign("centerH")}
          />
          <ActionButton
            icon={IconAlignRight}
            label="Align Right"
            disabled={!canAlign}
            onClick={() => handleAlign("right")}
          />

          <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

          <ActionButton
            icon={IconAlignLeft}
            iconClassName="rotate-90"
            label="Align Top"
            disabled={!canAlign}
            onClick={() => handleAlign("top")}
          />
          <ActionButton
            icon={IconAlignCenter}
            iconClassName="rotate-90"
            label="Align Center Vertical"
            disabled={!canAlign}
            onClick={() => handleAlign("centerV")}
          />
          <ActionButton
            icon={IconAlignRight}
            iconClassName="rotate-90"
            label="Align Bottom"
            disabled={!canAlign}
            onClick={() => handleAlign("bottom")}
          />
        </div>
      </div>

      {/* Distribute + Group row */}
      <div className="px-3 pb-2.5">
        <div className="flex items-center gap-1">
          <ActionButton
            icon={IconDistribute}
            label="Distribute Horizontal"
            disabled={!canDistribute}
            onClick={() => handleDistribute("horizontal")}
          />
          <ActionButton
            icon={IconDistribute}
            iconClassName="rotate-90"
            label="Distribute Vertical"
            disabled={!canDistribute}
            onClick={() => handleDistribute("vertical")}
          />

          <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

          {canUngroup ? (
            <ActionButton
              icon={Ungroup}
              label="Ungroup"
              onClick={handleUngroup}
            />
          ) : (
            <ActionButton
              icon={Group}
              label="Group"
              disabled={!canGroup}
              onClick={handleGroup}
            />
          )}
        </div>
      </div>
    </div>
  );
}
