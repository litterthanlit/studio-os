"use client";

/**
 * MultiSelectActionBar — shown in the inspector for both:
 * - Mode A: multi-node V6 selection inside an active ArtboardItem or FrameItem
 * - Mode B: multi-item canvas selection (excluding locked items from mutations)
 *
 * Provides Align, Distribute, Tidy Up, Swap, Smart Spacing (Gap), and Group/Ungroup.
 */

import * as React from "react";
import {
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignHorizontalSpaceBetween,
  AlignVerticalSpaceBetween,
  ArrowLeftRight,
  Group,
  LayoutGrid,
  Minus,
  Plus,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import {
  allAbsolute,
  allSameParent,
  getCommonSelectionGap,
  normalizeSelection,
} from "@/lib/canvas/multi-select-helpers";
import type {
  AlignDirection,
  DistributeAxis,
  LayoutRect,
} from "@/lib/canvas/multi-select-helpers";
import { resolveEffectiveStyle } from "@/lib/canvas/breakpoint-override";
import { artboardBreakpoint } from "@/lib/canvas/responsive-tree";
import { findDesignNodeById } from "@/lib/canvas/design-node";
import type { DesignNode } from "@/lib/canvas/design-node";
import type { ArtboardItem, FrameItem } from "@/lib/canvas/unified-canvas-state";

// ─── Action Button Primitives ────────────────────────────────────────────────

function ActionButton({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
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
        "flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[4px] border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
        disabled
          ? "cursor-not-allowed border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] opacity-45"
          : "cursor-pointer border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
      )}
    >
      <Icon size={14} strokeWidth={1.5} />
    </button>
  );
}

function LabeledActionButton({
  icon: Icon,
  text,
  ariaLabel,
  title,
  disabled,
  onClick,
  className,
}: {
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  text: string;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title ?? ariaLabel}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-[26px] min-w-0 items-center justify-center gap-1 rounded-[4px] border px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50",
        disabled
          ? "cursor-not-allowed border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] text-[var(--text-muted)] opacity-45"
          : "cursor-pointer border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]",
        className
      )}
    >
      <Icon size={14} strokeWidth={1.5} className="shrink-0" />
      <span className="truncate">{text}</span>
    </button>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────

export function MultiSelectActionBar() {
  const { state, dispatch } = useCanvas();
  const { selection, items } = state;
  const { selectedNodeIds, selectedItemIds, activeItemId } = selection;

  // ── Mode A: Multi-Node V6 Selection (artboard OR frame) ──────────────
  const activeNodeContainer = React.useMemo((): ArtboardItem | FrameItem | null => {
    const candidateId =
      activeItemId ?? (selectedItemIds.length === 1 ? selectedItemIds[0] : null);
    if (!candidateId) return null;
    const item = items.find((i) => i.id === candidateId);
    if (!item || (item.kind !== "artboard" && item.kind !== "frame")) return null;
    return item;
  }, [items, activeItemId, selectedItemIds]);

  const tree: DesignNode | null = React.useMemo(() => {
    if (!activeNodeContainer) return null;
    return getNodeTree(activeNodeContainer);
  }, [activeNodeContainer]);

  const activeBreakpoint = state.activeBreakpoint ?? "desktop";
  const breakpoint = React.useMemo(
    () =>
      activeNodeContainer?.kind === "artboard"
        ? artboardBreakpoint(activeNodeContainer, activeBreakpoint)
        : activeBreakpoint,
    [activeNodeContainer, activeBreakpoint]
  );

  const normalizedNodeIds = React.useMemo(() => {
    if (!tree || selectedNodeIds.length < 2) return [];
    return normalizeSelection(selectedNodeIds, tree);
  }, [tree, selectedNodeIds]);

  const isMultiNodeMode = Boolean(
    activeNodeContainer && tree && normalizedNodeIds.length >= 2
  );

  const isAbsoluteNodes = React.useMemo(() => {
    if (!isMultiNodeMode || !tree) return false;
    if (breakpoint === "desktop") {
      return allAbsolute(normalizedNodeIds, tree);
    }
    return normalizedNodeIds.every((id) => {
      const node = findDesignNodeById(tree, id);
      return Boolean(
        node && resolveEffectiveStyle(node, breakpoint).position === "absolute"
      );
    });
  }, [isMultiNodeMode, tree, normalizedNodeIds, breakpoint]);

  const sameParent = React.useMemo(() => {
    if (!isMultiNodeMode || !tree) return null;
    return allSameParent(normalizedNodeIds, tree);
  }, [isMultiNodeMode, tree, normalizedNodeIds]);

  const canSwapNodes = React.useMemo(() => {
    if (!isMultiNodeMode || !tree || normalizedNodeIds.length !== 2 || sameParent === null) {
      return false;
    }
    const nodeA = findDesignNodeById(tree, normalizedNodeIds[0]!);
    const nodeB = findDesignNodeById(tree, normalizedNodeIds[1]!);
    if (!nodeA || !nodeB) return false;
    const isAbsA = resolveEffectiveStyle(nodeA, breakpoint).position === "absolute";
    const isAbsB = resolveEffectiveStyle(nodeB, breakpoint).position === "absolute";
    return isAbsA === isAbsB;
  }, [isMultiNodeMode, tree, normalizedNodeIds, sameParent, breakpoint]);

  // ── Mode B: Multi-Item Canvas Selection ──────────────────────────────
  const selectedItems = React.useMemo(() => {
    if (selectedItemIds.length < 2) return [];
    const idSet = new Set(selectedItemIds);
    return items.filter((item) => idSet.has(item.id));
  }, [items, selectedItemIds]);

  const unlockedItems = React.useMemo(
    () => selectedItems.filter((item) => !item.locked),
    [selectedItems]
  );

  const unlockedItemIds = React.useMemo(
    () => unlockedItems.map((item) => item.id),
    [unlockedItems]
  );

  const isMultiItemMode = !isMultiNodeMode && selectedItems.length >= 2;

  // ── Unified Capabilities ─────────────────────────────────────────────
  const canAlign = isMultiNodeMode
    ? isAbsoluteNodes
    : unlockedItems.length >= 2;
  const canDistribute = isMultiNodeMode
    ? isAbsoluteNodes && normalizedNodeIds.length >= 3
    : unlockedItems.length >= 3;
  const canTidyUp = isMultiNodeMode
    ? isAbsoluteNodes && sameParent !== null && normalizedNodeIds.length >= 2
    : unlockedItems.length >= 2;
  const canSwap = isMultiNodeMode
    ? canSwapNodes
    : unlockedItems.length === 2;
  const showSpacing = canTidyUp;

  const canGroup =
    isMultiNodeMode &&
    activeNodeContainer?.kind === "artboard" &&
    isAbsoluteNodes &&
    sameParent !== null;

  // ── Common Selection Gap ─────────────────────────────────────────────
  const selectionRects = React.useMemo((): LayoutRect[] => {
    if (!showSpacing) return [];
    if (isMultiNodeMode && tree) {
      const rects: LayoutRect[] = [];
      for (const id of normalizedNodeIds) {
        const node = findDesignNodeById(tree, id);
        if (!node) continue;
        const eff = resolveEffectiveStyle(node, breakpoint);
        rects.push({
          id,
          x: eff.x ?? 0,
          y: eff.y ?? 0,
          width: typeof eff.width === "number" ? eff.width : 0,
          height: typeof eff.height === "number" ? eff.height : 0,
        });
      }
      return rects;
    }
    return unlockedItems.map((item) => ({
      id: item.id,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
    }));
  }, [showSpacing, isMultiNodeMode, tree, normalizedNodeIds, breakpoint, unlockedItems]);

  const commonGap = React.useMemo(
    () => (selectionRects.length >= 2 ? getCommonSelectionGap(selectionRects) : null),
    [selectionRects]
  );

  // ── Smart Spacing Input State ────────────────────────────────────────
  const [gapDraft, setGapDraft] = React.useState("");
  const [isGapFocused, setIsGapFocused] = React.useState(false);
  const skipGapBlurRef = React.useRef(false);

  // ── Handlers (all actions are self-snapshotting in canvas-reducer) ───
  const handleAlign = React.useCallback(
    (direction: AlignDirection) => {
      if (isMultiNodeMode && activeNodeContainer) {
        dispatch({ type: "ALIGN_NODES", itemId: activeNodeContainer.id, direction });
        return;
      }
      if (isMultiItemMode && unlockedItemIds.length >= 2) {
        dispatch({ type: "ALIGN_ITEMS", itemIds: unlockedItemIds, direction });
      }
    },
    [dispatch, isMultiNodeMode, activeNodeContainer, isMultiItemMode, unlockedItemIds]
  );

  const handleDistribute = React.useCallback(
    (axis: DistributeAxis) => {
      if (isMultiNodeMode && activeNodeContainer) {
        dispatch({ type: "DISTRIBUTE_NODES", itemId: activeNodeContainer.id, axis });
        return;
      }
      if (isMultiItemMode && unlockedItemIds.length >= 3) {
        dispatch({ type: "DISTRIBUTE_ITEMS", itemIds: unlockedItemIds, axis });
      }
    },
    [dispatch, isMultiNodeMode, activeNodeContainer, isMultiItemMode, unlockedItemIds]
  );

  const handleTidyUp = React.useCallback(
    (gap?: number) => {
      if (isMultiNodeMode && activeNodeContainer) {
        dispatch({
          type: "TIDY_UP_NODES",
          itemId: activeNodeContainer.id,
          nodeIds: normalizedNodeIds,
          ...(gap !== undefined ? { gap } : {}),
        });
        return;
      }
      if (isMultiItemMode && unlockedItemIds.length >= 2) {
        dispatch({
          type: "TIDY_UP_ITEMS",
          itemIds: unlockedItemIds,
          ...(gap !== undefined ? { gap } : {}),
        });
      }
    },
    [
      dispatch,
      isMultiNodeMode,
      activeNodeContainer,
      normalizedNodeIds,
      isMultiItemMode,
      unlockedItemIds,
    ]
  );

  const handleSwap = React.useCallback(() => {
    if (isMultiNodeMode && activeNodeContainer && normalizedNodeIds.length === 2) {
      dispatch({
        type: "SWAP_NODES",
        itemId: activeNodeContainer.id,
        nodeIds: [normalizedNodeIds[0]!, normalizedNodeIds[1]!],
      });
      return;
    }
    if (isMultiItemMode && unlockedItemIds.length === 2) {
      dispatch({
        type: "SWAP_ITEMS",
        itemIds: [unlockedItemIds[0]!, unlockedItemIds[1]!],
      });
    }
  }, [
    dispatch,
    isMultiNodeMode,
    activeNodeContainer,
    normalizedNodeIds,
    isMultiItemMode,
    unlockedItemIds,
  ]);

  const handleGroup = React.useCallback(() => {
    if (!activeNodeContainer) return;
    dispatch({ type: "GROUP_NODES", itemId: activeNodeContainer.id });
  }, [dispatch, activeNodeContainer]);

  const commitGapDraft = React.useCallback(
    (raw: string, force: boolean) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || parsed < 0) return;
      const nextGap = Math.round(parsed);
      if (!force && commonGap !== null && nextGap === commonGap) return;
      handleTidyUp(nextGap);
    },
    [commonGap, handleTidyUp]
  );

  const handleStepGap = React.useCallback(
    (delta: number) => {
      const base = commonGap ?? 16;
      const nextGap = Math.max(0, base + delta);
      handleTidyUp(nextGap);
    },
    [commonGap, handleTidyUp]
  );

  if (!isMultiNodeMode && !isMultiItemMode) return null;

  const lockedCount = isMultiItemMode
    ? selectedItems.length - unlockedItems.length
    : 0;
  const displayedGapValue = isGapFocused
    ? gapDraft
    : commonGap !== null
      ? String(commonGap)
      : "";

  return (
    <div className="border-b border-[var(--inspector-border)] bg-[var(--inspector-bg)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
          {isMultiNodeMode
            ? `${normalizedNodeIds.length} nodes selected`
            : `${selectedItems.length} items selected`}
        </span>
        {lockedCount > 0 && (
          <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {lockedCount} locked
          </span>
        )}
      </div>

      {/* Align row (6 icons) */}
      <div className="px-3 pb-1.5">
        <div className="flex items-center gap-1">
          <ActionButton
            icon={AlignHorizontalJustifyStart}
            label="Align Left"
            disabled={!canAlign}
            onClick={() => handleAlign("left")}
          />
          <ActionButton
            icon={AlignHorizontalJustifyCenter}
            label="Align Center Horizontal"
            disabled={!canAlign}
            onClick={() => handleAlign("centerH")}
          />
          <ActionButton
            icon={AlignHorizontalJustifyEnd}
            label="Align Right"
            disabled={!canAlign}
            onClick={() => handleAlign("right")}
          />

          <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

          <ActionButton
            icon={AlignVerticalJustifyStart}
            label="Align Top"
            disabled={!canAlign}
            onClick={() => handleAlign("top")}
          />
          <ActionButton
            icon={AlignVerticalJustifyCenter}
            label="Align Center Vertical"
            disabled={!canAlign}
            onClick={() => handleAlign("centerV")}
          />
          <ActionButton
            icon={AlignVerticalJustifyEnd}
            label="Align Bottom"
            disabled={!canAlign}
            onClick={() => handleAlign("bottom")}
          />
        </div>
      </div>

      {/* Distribute & Arrange row */}
      <div className="px-3 pb-2">
        <div className="flex items-center gap-1">
          <ActionButton
            icon={AlignHorizontalSpaceBetween}
            label="Distribute Horizontal"
            disabled={!canDistribute}
            onClick={() => handleDistribute("horizontal")}
          />
          <ActionButton
            icon={AlignVerticalSpaceBetween}
            label="Distribute Vertical"
            disabled={!canDistribute}
            onClick={() => handleDistribute("vertical")}
          />

          <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

          <LabeledActionButton
            icon={LayoutGrid}
            text="Tidy up"
            ariaLabel="Tidy up selection"
            disabled={!canTidyUp}
            onClick={() => handleTidyUp()}
            className="flex-1"
          />
          <LabeledActionButton
            icon={ArrowLeftRight}
            text="Swap"
            ariaLabel="Swap selection"
            disabled={!canSwap}
            onClick={handleSwap}
          />
        </div>
      </div>

      {/* Smart Spacing input */}
      {showSpacing && (
        <div className="px-3 pb-2">
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="multi-select-spacing-input"
              className="w-[34px] shrink-0 text-[11px] font-normal text-[var(--text-muted)]"
            >
              Gap
            </label>
            <div className="relative flex min-w-0 flex-1 items-center">
              <input
                id="multi-select-spacing-input"
                type="number"
                min={0}
                step={1}
                aria-label="Selection spacing"
                placeholder={commonGap !== null ? String(commonGap) : "Mixed"}
                value={displayedGapValue}
                onFocus={(e) => {
                  skipGapBlurRef.current = false;
                  setGapDraft(commonGap !== null ? String(commonGap) : "");
                  setIsGapFocused(true);
                  e.currentTarget.select();
                }}
                onChange={(e) => setGapDraft(e.target.value)}
                onBlur={() => {
                  if (skipGapBlurRef.current) {
                    skipGapBlurRef.current = false;
                  } else {
                    commitGapDraft(gapDraft, false);
                  }
                  setIsGapFocused(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    skipGapBlurRef.current = true;
                    commitGapDraft(gapDraft, true);
                    setIsGapFocused(false);
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    skipGapBlurRef.current = true;
                    setGapDraft(commonGap !== null ? String(commonGap) : "");
                    setIsGapFocused(false);
                    e.currentTarget.blur();
                  }
                }}
                className="h-[26px] w-full min-w-0 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] pr-6 pl-2 font-mono text-[11.5px] tabular-nums text-[var(--inspector-control-text)] placeholder:text-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]/20 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <span className="pointer-events-none absolute right-2 font-mono text-[10px] text-[var(--text-muted)]">
                px
              </span>
            </div>
            <button
              type="button"
              title="Decrease spacing by 4px"
              aria-label="Decrease selection spacing"
              onClick={() => handleStepGap(-4)}
              className="flex h-[26px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
            >
              <Minus size={12} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              title="Increase spacing by 4px"
              aria-label="Increase selection spacing"
              onClick={() => handleStepGap(4)}
              className="flex h-[26px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
            >
              <Plus size={12} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      )}

      {/* Group row (Mode A only) */}
      {isMultiNodeMode && (
        <div className="px-3 pb-2.5">
          <div className="flex items-center gap-1">
            <LabeledActionButton
              icon={Group}
              text="Group"
              ariaLabel="Group"
              disabled={!canGroup}
              onClick={handleGroup}
            />
          </div>
        </div>
      )}
    </div>
  );
}

