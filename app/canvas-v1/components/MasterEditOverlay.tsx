"use client";

/**
 * MasterEditOverlay — full-screen overlay for editing a component master (Track 3).
 *
 * Dims the canvas, renders the master tree in an isolated frame with amber border,
 * and provides Done/Cancel controls.
 */

import React from "react";
import type { MasterEditSession } from "@/lib/canvas/unified-canvas-state";
import type { ComponentMaster, DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";
import { designStyleToCSS } from "@/lib/canvas/design-style-to-css";
import { escapeCssAttributeValue } from "@/lib/canvas/design-motion";
import {
  INTERACTION_STATES,
  collectTreeStateCss,
  nodeNeedsInteractiveTabIndex,
  resolveNodeStyleForState,
  treeHasInteractionStates,
  type EditorInteractionState,
} from "@/lib/canvas/interaction-states";
import {
  variablesToCssVars,
  type BindableStyleKey,
  type DesignVariableStore,
  type TokenBindings,
} from "@/lib/canvas/design-variables";
import {
  getEffectiveRichText,
  sanitizeSpanHref,
  spanToInlineCss,
  textGradientToCss,
  type TextSpan,
} from "@/lib/canvas/rich-text";
import { dividerRuleStyle, withoutBorder } from "@/lib/canvas/node-content-style";
import { safeImageSrc, safeLinkHref } from "@/lib/security/safe-url";

function resolveMasterPreviewStyle(
  baseStyle: DesignNodeStyle,
  state: EditorInteractionState,
): DesignNodeStyle {
  const resolved = resolveNodeStyleForState(baseStyle, state);
  if (state === "default") return resolved;
  const stateOv = baseStyle.states?.[state];
  if (!stateOv || !resolved.tokenBindings) return resolved;

  const keysToStrip: BindableStyleKey[] = [];
  if (
    (stateOv.background !== undefined || (stateOv.gradient && stateOv.gradient.stops.length >= 2)) &&
    !stateOv.tokenBindings?.background &&
    resolved.tokenBindings.background
  ) {
    keysToStrip.push("background");
  }
  if (
    (stateOv.foreground !== undefined || (stateOv.textGradient && stateOv.textGradient.stops.length >= 2)) &&
    !stateOv.tokenBindings?.foreground &&
    resolved.tokenBindings.foreground
  ) {
    keysToStrip.push("foreground");
  }
  if (stateOv.borderColor !== undefined && !stateOv.tokenBindings?.borderColor && resolved.tokenBindings.borderColor) {
    keysToStrip.push("borderColor");
  }
  if (stateOv.borderRadius !== undefined && !stateOv.tokenBindings?.borderRadius && resolved.tokenBindings.borderRadius) {
    keysToStrip.push("borderRadius");
  }
  if (keysToStrip.length === 0) return resolved;

  const nextBindings: TokenBindings = { ...resolved.tokenBindings };
  for (const k of keysToStrip) delete nextBindings[k];
  const next: DesignNodeStyle = { ...resolved };
  if (Object.keys(nextBindings).length > 0) next.tokenBindings = nextBindings;
  else delete next.tokenBindings;
  return next;
}

function renderMasterRichTextSpans(
  spans: readonly TextSpan[],
  disableLinks: boolean,
): React.ReactNode {
  return spans.map((span, i) => {
    const safeHref = disableLinks ? undefined : sanitizeSpanHref(span.href);
    const inlineCss = spanToInlineCss(span) as React.CSSProperties;
    const hasInlineStyle = Object.keys(inlineCss).length > 0;
    if (safeHref) {
      if (span.code) {
        return (
          <a key={i} href={safeHref} target="_blank" rel="noopener noreferrer">
            <code style={hasInlineStyle ? inlineCss : undefined}>{span.text}</code>
          </a>
        );
      }
      return (
        <a
          key={i}
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          style={hasInlineStyle ? inlineCss : undefined}
        >
          {span.text}
        </a>
      );
    }
    if (span.code) {
      return (
        <code key={i} style={hasInlineStyle ? inlineCss : undefined}>
          {span.text}
        </code>
      );
    }
    if (hasInlineStyle) {
      return (
        <span key={i} style={inlineCss}>
          {span.text}
        </span>
      );
    }
    return <React.Fragment key={i}>{span.text}</React.Fragment>;
  });
}

// ── Lightweight master tree renderer ──────────────────────────────────────────
// Renders a DesignNode tree as static HTML/CSS for preview within the overlay.
// This is intentionally non-interactive — editing is done via the inspector.

function RenderMasterNode({
  node,
  activeInteractionState = "default",
  variableStore = null,
  selectedNodeId = null,
}: {
  node: DesignNode;
  activeInteractionState?: EditorInteractionState;
  variableStore?: DesignVariableStore | null;
  selectedNodeId?: string | null;
}) {
  const isSelectedMasterNode = Boolean(
    selectedNodeId && (selectedNodeId === node.id || selectedNodeId.endsWith(`::${node.id}`)),
  );
  const statePreviewAttr =
    isSelectedMasterNode && activeInteractionState !== "default"
      ? activeInteractionState
      : undefined;
  const effectiveStyle = statePreviewAttr
    ? resolveMasterPreviewStyle(node.style, activeInteractionState)
    : node.style;
  const renderNode = effectiveStyle === node.style ? node : { ...node, style: effectiveStyle };
  const cssStyle = designStyleToCSS(
    effectiveStyle,
    variableStore ? { variableStore } : undefined,
  );
  const tabIndex = nodeNeedsInteractiveTabIndex(node) ? 0 : undefined;

  // Text leaf nodes
  if (node.type === "text") {
    const richSpans = getEffectiveRichText(node.content);
    const hasBody = Boolean(richSpans || node.content?.text);
    if (hasBody) {
      const disableLinks = Boolean(safeLinkHref(node.content?.href));
      const renderedContent = richSpans
        ? renderMasterRichTextSpans(richSpans, disableLinks)
        : (node.content?.text ?? "");
      const gradTextCss = textGradientToCss(effectiveStyle.textGradient) as React.CSSProperties | null;
      const hasAnyStateTextGradient = Boolean(
        gradTextCss ||
          INTERACTION_STATES.some((s) => {
            const tg = node.style.states?.[s]?.textGradient;
            return Boolean(tg && tg.stops.length >= 2);
          }),
      );
      return (
        <div
          data-node-id={node.id}
          data-state-preview-active={statePreviewAttr}
          tabIndex={tabIndex}
          style={cssStyle}
        >
          {hasAnyStateTextGradient ? (
            <span data-text-gradient="true" style={gradTextCss ?? undefined}>
              {renderedContent}
            </span>
          ) : (
            renderedContent
          )}
        </div>
      );
    }
  }

  // Divider nodes
  if (node.type === "divider") {
    const hrStyle = dividerRuleStyle(
      renderNode,
      typeof cssStyle.borderColor === "string" ? cssStyle.borderColor : undefined,
    );
    return (
      <div
        data-node-id={node.id}
        data-state-preview-active={statePreviewAttr}
        tabIndex={tabIndex}
        style={withoutBorder(cssStyle)}
      >
        <hr style={hrStyle} />
      </div>
    );
  }

  // Image nodes
  if (node.type === "image" && safeImageSrc(node.content?.src)) {
    return (
      <div
        data-node-id={node.id}
        data-state-preview-active={statePreviewAttr}
        tabIndex={tabIndex}
        style={cssStyle}
      >
        <img
          src={safeImageSrc(node.content?.src)}
          alt={node.content?.alt || ""}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      </div>
    );
  }

  // Button leaf nodes
  if (node.type === "button" && (!node.children || node.children.length === 0)) {
    return (
      <button
        type="button"
        data-node-id={node.id}
        data-state-preview-active={statePreviewAttr}
        style={cssStyle}
      >
        {node.content?.label ?? node.content?.text ?? "Button"}
      </button>
    );
  }

  // Frame / container nodes
  return (
    <div
      data-node-id={node.id}
      data-state-preview-active={statePreviewAttr}
      tabIndex={tabIndex}
      style={cssStyle}
    >
      {node.children?.map((child) => (
        <RenderMasterNode
          key={child.id}
          node={child}
          activeInteractionState={activeInteractionState}
          variableStore={variableStore}
          selectedNodeId={selectedNodeId}
        />
      ))}
    </div>
  );
}

// ── MasterEditOverlay ─────────────────────────────────────────────────────────

type MasterEditOverlayProps = {
  masterEditSession: MasterEditSession;
  components: ComponentMaster[];
  dispatch: React.Dispatch<CanvasAction>;
  activeInteractionState?: EditorInteractionState;
  variableStore?: DesignVariableStore | null;
  selectedNodeId?: string | null;
};

export function MasterEditOverlay({
  masterEditSession,
  components,
  dispatch,
  activeInteractionState = "default",
  variableStore = null,
  selectedNodeId = null,
}: MasterEditOverlayProps) {
  const master = components.find((c) => c.id === masterEditSession.masterId);
  const masterName = master?.name ?? "Component";
  const cssVars = React.useMemo(() => variablesToCssVars(variableStore), [variableStore]);
  const masterStateCss = React.useMemo(() => {
    if (!master || !treeHasInteractionStates(master.tree)) return "";
    return collectTreeStateCss(master.tree, {
      selectorForNode: (id) =>
        `[data-master-state-scope="master-edit-preview"] [data-node-id="${escapeCssAttributeValue(id)}"]`,
      variableStore: variableStore ?? undefined,
      editorCanvas: true,
    }).css;
  }, [master, variableStore]);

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
          data-master-state-scope="master-edit-preview"
          className="min-w-[320px] rounded-[6px] border-2 border-amber-500 bg-[var(--card-bg)] p-4"
          style={{ ...cssVars, boxShadow: "var(--float-shadow)" }}
        >
          {masterStateCss && (
            <style data-master-state-style="master-edit-preview">{masterStateCss}</style>
          )}
          {master ? (
            <RenderMasterNode
              node={master.tree}
              activeInteractionState={activeInteractionState}
              variableStore={variableStore}
              selectedNodeId={selectedNodeId}
            />
          ) : (
            <p className="text-[12px] text-[var(--text-muted)]">Master not found</p>
          )}
        </div>
      </div>
    </div>
  );
}
