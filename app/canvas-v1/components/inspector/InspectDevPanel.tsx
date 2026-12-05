"use client";

import * as React from "react";
import { Check, Copy, X } from "lucide-react";
import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import { designNodeToTSX } from "@/lib/canvas/design-node-to-tsx";
import type { CanvasItem } from "@/lib/canvas/unified-canvas-state";

type InspectDevPanelProps = {
  node: DesignNode | null;
  effectiveStyle: DesignNodeStyle | null;
  canvasItem: CanvasItem | null;
  measuredSize?: { width: number; height: number } | null;
  onExit: () => void;
};

function formatPadding(p: DesignNodeStyle["padding"]): { top: number; right: number; bottom: number; left: number } {
  if (!p) return { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    top: p.top ?? 0,
    right: p.right ?? 0,
    bottom: p.bottom ?? 0,
    left: p.left ?? 0,
  };
}

function buildCssDeclarations(style: DesignNodeStyle, widthLabel: string, heightLabel: string): string {
  const lines: string[] = [
    `width: ${widthLabel};`,
    `height: ${heightLabel};`,
  ];

  if (style.display) lines.push(`display: ${style.display};`);
  if (style.flexDirection) lines.push(`flex-direction: ${style.flexDirection};`);
  if (style.justifyContent) lines.push(`justify-content: ${style.justifyContent};`);
  if (style.alignItems) lines.push(`align-items: ${style.alignItems};`);
  if (style.gap !== undefined) lines.push(`gap: ${typeof style.gap === "number" ? `${style.gap}px` : style.gap};`);

  if (style.padding) {
    const pad = formatPadding(style.padding);
    if (pad.top || pad.right || pad.bottom || pad.left) {
      lines.push(`padding: ${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px;`);
    }
  }

  if (style.background && style.background !== "transparent") {
    lines.push(`background: ${style.background};`);
  }
  if (style.foreground) lines.push(`color: ${style.foreground};`);
  if (style.borderColor && style.borderWidth) {
    lines.push(`border: ${style.borderWidth}px solid ${style.borderColor};`);
  }
  if (style.borderRadius !== undefined) {
    lines.push(
      `border-radius: ${typeof style.borderRadius === "number" ? `${style.borderRadius}px` : JSON.stringify(style.borderRadius)};`,
    );
  }
  if (style.opacity !== undefined && style.opacity !== 1) {
    lines.push(`opacity: ${style.opacity};`);
  }
  if (style.fontFamily) lines.push(`font-family: ${style.fontFamily};`);
  if (style.fontSize) lines.push(`font-size: ${style.fontSize}px;`);
  if (style.fontWeight) lines.push(`font-weight: ${style.fontWeight};`);
  if (style.lineHeight) lines.push(`line-height: ${style.lineHeight};`);
  if (style.letterSpacing != null) lines.push(`letter-spacing: ${style.letterSpacing}em;`);
  if (style.fontStyle) lines.push(`font-style: ${style.fontStyle};`);
  if (style.textDecoration) lines.push(`text-decoration: ${style.textDecoration};`);
  if (style.textTransform) lines.push(`text-transform: ${style.textTransform};`);
  if (style.fontVariantNumeric) lines.push(`font-variant-numeric: ${style.fontVariantNumeric};`);
  if (style.textAlign) lines.push(`text-align: ${style.textAlign};`);

  return lines.join("\n");
}

function CopyButton({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className="flex h-6 cursor-pointer items-center gap-1 rounded-[5px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
    >
      {copied ? <Check size={11} className="text-[#10B981]" /> : <Copy size={11} />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

/**
 * Right-rail Inspect / Dev Mode panel (`⇧D` or dock `</>` toggle):
 * box model metrics, token chips, computed CSS, and copyable JSX/TSX.
 */
export function InspectDevPanel({
  node,
  effectiveStyle,
  canvasItem,
  measuredSize,
  onExit,
}: InspectDevPanelProps) {
  const [tab, setTab] = React.useState<"css" | "tsx">("css");

  const resolvedWidth =
    measuredSize?.width ??
    (typeof effectiveStyle?.width === "number" ? effectiveStyle.width : canvasItem?.width ?? 0);
  const resolvedHeight =
    measuredSize?.height ??
    (typeof effectiveStyle?.height === "number" ? effectiveStyle.height : canvasItem?.height ?? 0);

  const widthLabel =
    typeof effectiveStyle?.width === "string"
      ? effectiveStyle.width
      : `${Math.round(resolvedWidth)}px`;
  const heightLabel =
    typeof effectiveStyle?.height === "string"
      ? effectiveStyle.height
      : `${Math.round(resolvedHeight)}px`;

  const padding = formatPadding(effectiveStyle?.padding);

  const cssCode = React.useMemo(() => {
    if (effectiveStyle) {
      return buildCssDeclarations(effectiveStyle, widthLabel, heightLabel);
    }
    if (canvasItem) {
      return `width: ${Math.round(canvasItem.width)}px;\nheight: ${Math.round(canvasItem.height)}px;`;
    }
    return "";
  }, [effectiveStyle, widthLabel, heightLabel, canvasItem]);

  const tsxCode = React.useMemo(() => {
    if (!node) return "";
    try {
      return designNodeToTSX(node, {
        componentName: (node.name || "Component").replace(/[^a-zA-Z0-9]/g, "") || "Component",
      });
    } catch {
      return "";
    }
  }, [node]);

  const tokenChips = React.useMemo(() => {
    if (!effectiveStyle) return [];
    const chips: { label: string; value: string; swatch?: string }[] = [];
    if (effectiveStyle.background && effectiveStyle.background !== "transparent") {
      chips.push({ label: "Bg", value: effectiveStyle.background, swatch: effectiveStyle.background });
    }
    if (effectiveStyle.foreground) {
      chips.push({ label: "Text", value: effectiveStyle.foreground, swatch: effectiveStyle.foreground });
    }
    if (effectiveStyle.borderColor) {
      chips.push({
        label: "Border",
        value: `${effectiveStyle.borderWidth ?? 1}px ${effectiveStyle.borderColor}`,
        swatch: effectiveStyle.borderColor,
      });
    }
    if (effectiveStyle.fontFamily || effectiveStyle.fontSize) {
      chips.push({
        label: "Type",
        value: `${effectiveStyle.fontFamily ?? "Sans"} · ${effectiveStyle.fontSize ?? 14}px`,
      });
    }
    if (typeof effectiveStyle.borderRadius === "number" && effectiveStyle.borderRadius > 0) {
      chips.push({ label: "Radius", value: `${effectiveStyle.borderRadius}px` });
    }
    return chips;
  }, [effectiveStyle]);

  return (
    <div data-inspect-dev-panel="true" className="flex flex-col">
      {/* Mode banner */}
      <div className="flex items-center justify-between border-b border-[var(--inspector-divider,var(--inspector-border))] bg-[var(--accent-subtle)] px-3 py-2">
        <span className="font-mono text-[11px] font-medium text-[var(--accent-text)]">
          Inspect · Dev Mode
        </span>
        <button
          type="button"
          onClick={onExit}
          className="flex h-6 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent)]/15"
        >
          <X size={11} />
          <span>Exit</span>
        </button>
      </div>

      {!node && !canvasItem ? (
        <div className="px-4 py-6 text-[12px] leading-relaxed text-[var(--text-secondary)]">
          Hover or click any frame, text, vector, or component on the canvas to inspect dimensions, spacing, CSS, and TSX.
        </div>
      ) : (
        <div className="space-y-4 p-4">
          {/* Box model preview */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">Box Model</div>
            <div className="rounded-[6px] border border-dashed border-[var(--inspector-control-border)] bg-[var(--inspector-surface)] p-2 text-center font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
              <div className="mb-1">{padding.top}</div>
              <div className="flex items-center justify-between gap-1.5">
                <span className="w-6">{padding.left}</span>
                <div className="flex-1 rounded-[5px] border border-[var(--accent)]/45 bg-[var(--accent-subtle)] px-2 py-2 font-medium text-[var(--text-primary)]">
                  {Math.round(resolvedWidth)} × {Math.round(resolvedHeight)}
                </div>
                <span className="w-6">{padding.right}</span>
              </div>
              <div className="mt-1">{padding.bottom}</div>
            </div>
          </div>

          {/* Style tokens */}
          {tokenChips.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">Properties</div>
              <div className="flex flex-wrap gap-1.5">
                {tokenChips.map((chip) => (
                  <button
                    key={`${chip.label}-${chip.value}`}
                    type="button"
                    title="Click to copy value"
                    onClick={() => void navigator.clipboard?.writeText(chip.value)}
                    className="flex h-6 cursor-pointer items-center gap-1.5 rounded-[5px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 font-mono text-[10.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--inspector-surface-hover)]"
                  >
                    {chip.swatch && (
                      <span
                        className="size-2.5 shrink-0 rounded-[2px] border border-black/20"
                        style={{ backgroundColor: chip.swatch }}
                      />
                    )}
                    <span className="text-[var(--text-muted)]">{chip.label}</span>
                    <span>{chip.value}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Code block (CSS | TSX) */}
          {(cssCode || tsxCode) && (
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-[2px] rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px]">
                  <button
                    type="button"
                    onClick={() => setTab("css")}
                    className={`h-6 cursor-pointer rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
                      tab === "css"
                        ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    CSS
                  </button>
                  {tsxCode && (
                    <button
                      type="button"
                      onClick={() => setTab("tsx")}
                      className={`h-6 cursor-pointer rounded-[4px] px-2 text-[11px] font-medium transition-colors ${
                        tab === "tsx"
                          ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      TSX
                    </button>
                  )}
                </div>
                <CopyButton
                  label={tab === "css" ? "Copy CSS" : "Copy TSX"}
                  text={tab === "css" || !tsxCode ? cssCode : tsxCode}
                />
              </div>

              <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-all rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-3 font-mono text-[10.5px] leading-[1.55] text-[var(--text-secondary)]">
                {tab === "css" || !tsxCode ? cssCode : tsxCode}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
