"use client";

/**
 * MasterEditOverlay — full-screen overlay for editing a component master (Track 3).
 *
 * Dims the canvas, renders the master tree in an isolated frame with amber border,
 * and provides Done/Cancel controls.
 */

import React from "react";
import type { MasterEditSession } from "@/lib/canvas/unified-canvas-state";
import type { ComponentMaster } from "@/lib/canvas/design-node";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import { designStyleToCSS } from "@/lib/canvas/design-style-to-css";
import type { DesignNode } from "@/lib/canvas/design-node";

// ── Lightweight master tree renderer ──────────────────────────────────────────
// Renders a DesignNode tree as static HTML/CSS for preview within the overlay.
// This is intentionally non-interactive — editing is done via the inspector.

function RenderMasterNode({ node }: { node: DesignNode }) {
  const cssStyle = designStyleToCSS(node.style);

  // Text leaf nodes
  if (node.type === "text" && node.content?.text) {
    return <div style={cssStyle}>{node.content.text}</div>;
  }

  // Image nodes
  if (node.type === "image" && node.content?.src) {
    return (
      <div style={cssStyle}>
        <img
          src={node.content.src}
          alt={node.content.alt || ""}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      </div>
    );
  }

  // Frame / container nodes
  return (
    <div style={cssStyle}>
      {node.children?.map((child) => (
        <RenderMasterNode key={child.id} node={child} />
      ))}
    </div>
  );
}

// ── MasterEditOverlay ─────────────────────────────────────────────────────────

type MasterEditOverlayProps = {
  masterEditSession: MasterEditSession;
  components: ComponentMaster[];
  dispatch: React.Dispatch<CanvasAction>;
};

export function MasterEditOverlay({
  masterEditSession,
  components,
  dispatch,
}: MasterEditOverlayProps) {
  const master = components.find((c) => c.id === masterEditSession.masterId);
  const masterName = master?.name ?? "Component";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/45">
      {/* Top banner */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-amber-500/35 bg-[var(--topbar-bg)] px-4">
        <div className="flex items-center gap-2">
          <div className="h-2 w-2 rounded-full bg-amber-500" />
          <span className="rounded-[2px] bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-amber-500">
            Master
          </span>
          <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
            Editing: {masterName}
          </span>
          {masterEditSession.dirty && (
            <span className="font-mono text-[10.5px] text-amber-500">(unsaved changes)</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => dispatch({ type: "CANCEL_MASTER_EDIT" })}
            className="h-7 cursor-pointer rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => dispatch({ type: "COMMIT_MASTER_EDIT" })}
            className="h-7 cursor-pointer rounded-[4px] bg-[var(--accent)] px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
          >
            Done
          </button>
        </div>
      </div>

      {/* Master tree preview area */}
      <div className="flex flex-1 items-start justify-center overflow-auto p-8">
        <div
          className="min-w-[320px] rounded-[6px] border-2 border-amber-500 bg-[var(--card-bg)] p-4"
          style={{ boxShadow: "var(--float-shadow)" }}
        >
          {master ? (
            <RenderMasterNode node={master.tree} />
          ) : (
            <p className="text-[12px] text-[var(--text-muted)]">Master not found</p>
          )}
        </div>
      </div>
    </div>
  );
}
