"use client";

import * as React from "react";
import { ChevronRight } from "lucide-react";
import type { PageNode } from "@/lib/canvas/compose";
import { findNodePath } from "@/lib/canvas/compose";

type BreadcrumbBarProps = {
  pageTree: PageNode;
  selectedNodeId: string | null;
  breakpointLabel: string;
  onSelectNode: (nodeId: string) => void;
  onAddToMultiSelect?: (nodeId: string) => void;
  onBreadcrumbHover?: (nodeId: string | null) => void;
};

function displayName(node: PageNode): string {
  if (node.name) return node.name;
  return node.type.charAt(0).toUpperCase() + node.type.slice(1);
}

export function BreadcrumbBar({
  pageTree,
  selectedNodeId,
  breakpointLabel,
  onSelectNode,
  onAddToMultiSelect,
  onBreadcrumbHover,
}: BreadcrumbBarProps) {
  const [hoveredBreadcrumbId, setHoveredBreadcrumbId] = React.useState<string | null>(null);
  const [showCmdHint, setShowCmdHint] = React.useState(false);

  const path = React.useMemo(() => {
    if (!selectedNodeId) return null;
    return findNodePath(pageTree, selectedNodeId);
  }, [pageTree, selectedNodeId]);

  // Notify parent of hover state changes
  React.useEffect(() => {
    onBreadcrumbHover?.(hoveredBreadcrumbId);
  }, [hoveredBreadcrumbId, onBreadcrumbHover]);

  if (!path || path.length === 0) return null;

  return (
    <div className="absolute bottom-12 left-1/2 z-30 -translate-x-1/2">
      <div
        className="flex items-center gap-1 rounded-[4px] border border-[var(--border-control)] bg-[var(--topbar-bg)] px-2.5 py-1 text-[11px]"
        style={{ boxShadow: "var(--float-shadow)" }}
      >
        {/* Breakpoint label as the root segment */}
        <span className="select-none font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
          {breakpointLabel}
        </span>

        {path.map((node, index) => {
          const isLast = index === path.length - 1;
          const isHovered = hoveredBreadcrumbId === node.id;

          return (
            <React.Fragment key={node.id}>
              <ChevronRight
                size={10}
                className="shrink-0 text-[var(--text-muted)] opacity-60"
                strokeWidth={1.5}
              />
              <button
                type="button"
                className={
                  isLast
                    ? `select-none whitespace-nowrap font-medium text-[var(--text-primary)] ${
                        isHovered ? "underline decoration-[var(--accent)] underline-offset-2" : ""
                      }`
                    : `cursor-pointer select-none whitespace-nowrap transition-colors ${
                        isHovered
                          ? "text-[var(--accent-text)] underline decoration-[var(--accent)] underline-offset-2"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`
                }
                onMouseEnter={() => {
                  setHoveredBreadcrumbId(node.id);
                  setShowCmdHint(true);
                }}
                onMouseLeave={() => {
                  setHoveredBreadcrumbId(null);
                  setShowCmdHint(false);
                }}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) {
                    // Cmd+Click (Mac) or Ctrl+Click (Windows): add to multi-select
                    e.preventDefault();
                    e.stopPropagation();
                    onAddToMultiSelect?.(node.id);
                  } else {
                    // Regular click: navigate to node (existing behavior)
                    onSelectNode(node.id);
                  }
                }}
              >
                {displayName(node)}
              </button>
            </React.Fragment>
          );
        })}
      </div>

      {/* Cmd+click hint tooltip */}
      {showCmdHint && hoveredBreadcrumbId && (
        <div
          className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[4px] border border-[var(--border-control)] bg-[var(--topbar-bg)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
          style={{ boxShadow: "var(--float-shadow)" }}
        >
          <span className="hidden sm:inline">Cmd+click to add to selection</span>
          <span className="sm:hidden">⌘+click to add</span>
        </div>
      )}
    </div>
  );
}
