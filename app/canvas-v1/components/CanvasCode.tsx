"use client";

import * as React from "react";
import { Pause, Play, RotateCcw, Hand } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvasDispatch, useCanvasSelector } from "@/lib/canvas/canvas-store";
import {
  defaultCodeViewMode,
  isPreviewableCodeLanguage,
  sanitizePreviewUrl,
  type CodeItem,
  type CodeViewMode,
} from "@/lib/canvas/unified-canvas-state";
import {
  buildCodePreviewSrcDoc,
  isCrossOriginPreviewUrl,
  PREVIEW_BRIDGE_SOURCE_EVENT,
  PREVIEW_PAUSE_COMMAND_EVENT,
} from "@/lib/canvas/code-preview-doc";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { HandlePosition } from "../hooks/useResize";
import { ResizeHandles } from "./ResizeHandles";
import { SelectionOutlineOverlay } from "./SelectionOutlineOverlay";
import { BrainstormOptionBadge, useBrainstormOptionForItem } from "./BrainstormOptionBadge";

type CanvasCodeProps = {
  item: CodeItem;
  designTokens?: DesignSystemTokens | null;
  isDragging?: boolean;
  isResizing?: boolean;
  onPointerDown?: (e: React.PointerEvent, itemId: string, x: number, y: number) => void;
  onResizeHandlePointerDown?: (
    e: React.PointerEvent,
    itemId: string,
    handle: HandlePosition,
    itemX: number,
    itemY: number,
    itemW: number,
    itemH: number
  ) => void;
  onSketchOver?: (itemId: string, directionId?: string) => void;
};

export const CanvasCode = React.memo(function CanvasCode({
  item,
  designTokens,
  isDragging,
  isResizing,
  onPointerDown,
  onResizeHandlePointerDown,
  onSketchOver,
}: CanvasCodeProps) {
  const dispatch = useCanvasDispatch();
  const isSelected = useCanvasSelector((s) => s.selection.selectedItemIds.includes(item.id));
  const zoom = useCanvasSelector((s) => (isSelected ? s.viewport.zoom : 1));
  const brainstormMatch = useBrainstormOptionForItem(item.id);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(item.content);
  const [replayKey, setReplayKey] = React.useState(0);
  const [paused, setPaused] = React.useState(false);
  const [interacting, setInteracting] = React.useState(false);
  const [previewErrorState, setPreviewErrorState] = React.useState<{
    key: string;
    message: string;
  } | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);

  const safeUrl = sanitizePreviewUrl(item.previewUrl);
  const canPreview = Boolean(safeUrl) || isPreviewableCodeLanguage(item.language);
  const mode: CodeViewMode =
    canPreview &&
    (item.viewMode === "preview" ||
      (item.viewMode === undefined && defaultCodeViewMode(item.language, safeUrl) === "preview"))
      ? "preview"
      : "code";
  const previewRunKey = `${mode}:${safeUrl ?? ""}:${item.language}:${item.content}:${replayKey}`;
  const previewError =
    previewErrorState?.key === previewRunKey ? previewErrorState.message : null;
  const effectiveInteracting = isSelected && interacting;

  React.useEffect(() => {
    if (!editing) setDraft(item.content);
  }, [item.content, editing]);

  React.useEffect(() => {
    if (editing) textareaRef.current?.focus();
  }, [editing]);

  React.useEffect(() => {
    if (mode !== "preview") return;
    const handleMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as { type?: unknown; status?: unknown; message?: unknown } | null;
      if (!data || typeof data !== "object" || data.type !== PREVIEW_BRIDGE_SOURCE_EVENT) return;
      if (data.status === "error") {
        setPreviewErrorState({
          key: previewRunKey,
          message:
            typeof data.message === "string" && data.message
              ? data.message
              : "Preview runtime error",
        });
      } else if (data.status === "ready") {
        setPreviewErrorState(null);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [mode, previewRunKey]);

  const postPauseToFrame = React.useCallback((nextPaused: boolean) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: PREVIEW_PAUSE_COMMAND_EVENT, paused: nextPaused },
        "*"
      );
    } catch {
      // ignore cross-frame messaging errors before frame mount
    }
  }, []);

  React.useEffect(() => {
    if (mode === "preview") {
      postPauseToFrame(paused);
    }
  }, [mode, paused, postPauseToFrame]);

  const commit = React.useCallback(() => {
    setEditing(false);
    if (draft === item.content) return;
    dispatch({ type: "PUSH_HISTORY", description: "Edit code" });
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { content: draft } as Partial<CodeItem>,
    });
  }, [dispatch, draft, item.content, item.id]);

  const setViewMode = React.useCallback(
    (nextMode: CodeViewMode) => {
      if (nextMode === mode) return;
      setEditing(false);
      if (nextMode === "code") setInteracting(false);
      dispatch({
        type: "PUSH_HISTORY",
        description: nextMode === "preview" ? "Switch to live preview" : "Switch to code view",
      });
      dispatch({
        type: "UPDATE_ITEM",
        itemId: item.id,
        changes: { viewMode: nextMode } as Partial<CodeItem>,
      });
    },
    [dispatch, item.id, mode]
  );

  const isDarkTheme =
    typeof document !== "undefined" &&
    Boolean(document.querySelector('.editor-shell[data-editor-theme="dark"]'));

  const previewDoc = React.useMemo(() => {
    if (mode !== "preview" || safeUrl) return null;
    return buildCodePreviewSrcDoc({
      content: item.content,
      language: item.language,
      theme: isDarkTheme ? "dark" : "light",
      designTokens,
    });
  }, [mode, safeUrl, item.content, item.language, isDarkTheme, designTokens]);

  const allowCrossOriginUrl =
    Boolean(safeUrl) &&
    typeof window !== "undefined" &&
    isCrossOriginPreviewUrl(safeUrl!, window.location.origin);

  const wrapperStyle = React.useMemo<React.CSSProperties>(
    () => ({
      left: item.x,
      top: item.y,
      width: item.width,
      height: item.height,
      zIndex: item.zIndex,
    }),
    [item.x, item.y, item.width, item.height, item.zIndex]
  );

  const cardStyle = React.useMemo<React.CSSProperties>(
    () => ({
      boxShadow:
        isDragging || isResizing
          ? "var(--float-shadow)"
          : "var(--artboard-shadow, 0 1px 2px rgba(0,0,0,0.06), 0 8px 20px rgba(0,0,0,0.08))",
    }),
    [isDragging, isResizing]
  );

  return (
    <div
      data-canvas-item-id={item.id}
      data-code-item="true"
      data-code-mode={mode}
      className={cn(
        "absolute",
        brainstormMatch?.isUnpickedInPickedRound &&
          "opacity-55 hover:opacity-100 transition-opacity",
      )}
      style={wrapperStyle}
    >
      {brainstormMatch && (
        <BrainstormOptionBadge
          itemId={item.id}
          direction={brainstormMatch.direction}
          option={brainstormMatch.option}
          optionMessageId={brainstormMatch.messageId}
          isPicked={brainstormMatch.isPicked}
          offsetY={8}
          onSketchOver={onSketchOver}
        />
      )}
      <div
        className={cn(
          "relative flex h-full w-full flex-col overflow-hidden rounded-[4px] border bg-[var(--card-bg)] transition-[border-color,box-shadow] duration-150",
          isSelected
            ? "border-[#4B57DB]"
            : "border-[var(--border-control)] hover:outline hover:outline-1 hover:outline-[#4B57DB]/45"
        )}
        style={cardStyle}
        onPointerDown={(e) => {
          if (editing || effectiveInteracting) {
            e.stopPropagation();
            return;
          }
          onPointerDown?.(e, item.id, item.x, item.y);
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (!isSelected) setInteracting(false);
          dispatch({
            type: "SELECT_ITEM",
            itemId: item.id,
            addToSelection: e.shiftKey,
          });
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (mode === "preview") {
            setInteracting(true);
            return;
          }
          setDraft(item.content);
          setEditing(true);
        }}
      >
        {isSelected && <SelectionOutlineOverlay color="#4B57DB" zoom={zoom} offsetPx={-0.5} />}

        {/* Compact header */}
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--inspector-surface)] px-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
              {item.name}
            </span>
            <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
              {safeUrl ? "LIVE" : item.language}
            </span>
          </div>

          <div
            className="flex shrink-0 items-center gap-1"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {mode === "preview" && (
              <>
                <button
                  type="button"
                  aria-label="Replay preview"
                  title="Replay animations"
                  onClick={() => {
                    setPaused(false);
                    setReplayKey((k) => k + 1);
                  }}
                  className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-[2px] text-[var(--text-muted)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw size={11} strokeWidth={1.6} />
                </button>
                <button
                  type="button"
                  aria-label={paused ? "Play animations" : "Pause animations"}
                  aria-pressed={paused}
                  title={paused ? "Play animations" : "Pause animations"}
                  onClick={() => setPaused((p) => !p)}
                  className={cn(
                    "flex h-5 w-5 cursor-pointer items-center justify-center rounded-[2px] transition-colors",
                    paused
                      ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {paused ? <Play size={11} strokeWidth={1.6} /> : <Pause size={11} strokeWidth={1.6} />}
                </button>
                <button
                  type="button"
                  aria-label="Interact with preview"
                  aria-pressed={effectiveInteracting}
                  title={effectiveInteracting ? "Lock canvas drag" : "Interact with preview"}
                  onClick={() => {
                    if (!isSelected) {
                      dispatch({ type: "SELECT_ITEM", itemId: item.id });
                      setInteracting(true);
                      return;
                    }
                    setInteracting((prev) => !prev);
                  }}
                  className={cn(
                    "flex h-5 cursor-pointer items-center gap-1 rounded-[2px] px-1.5 text-[10px] font-medium transition-colors",
                    effectiveInteracting
                      ? "bg-[#4B57DB] text-[#FFFFFF]"
                      : "text-[var(--text-muted)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <Hand size={10} strokeWidth={1.6} />
                  <span>{effectiveInteracting ? "Live" : "Interact"}</span>
                </button>
              </>
            )}

            {canPreview && (
              <div
                role="group"
                aria-label="Canvas code view mode"
                className="flex items-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] p-[1px]"
              >
                {(["preview", "code"] as const).map((tab) => {
                  const active = mode === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      aria-label={tab === "preview" ? "Preview mode" : "Code mode"}
                      aria-pressed={active}
                      onClick={() => setViewMode(tab)}
                      className={cn(
                        "h-4 cursor-pointer rounded-[2px] px-1.5 text-[10px] font-medium capitalize transition-colors",
                        active
                          ? "bg-[var(--card-bg)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      )}
                    >
                      {tab}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Body: Live Sandboxed Preview OR Code View */}
        {mode === "preview" ? (
          <div className="relative min-h-0 flex-1 bg-[var(--card-bg)]">
            {safeUrl ? (
              <iframe
                key={`${safeUrl}:${replayKey}`}
                ref={iframeRef}
                src={safeUrl}
                title={item.name}
                sandbox={allowCrossOriginUrl ? "allow-scripts allow-same-origin allow-forms" : "allow-scripts"}
                onLoad={() => {
                  if (paused) postPauseToFrame(true);
                }}
                className={cn("h-full w-full border-0 bg-transparent", !effectiveInteracting && "pointer-events-none")}
              />
            ) : previewDoc && previewDoc.kind !== "empty" ? (
              <iframe
                key={replayKey}
                ref={iframeRef}
                srcDoc={previewDoc.html}
                title={item.name}
                sandbox="allow-scripts"
                onLoad={() => {
                  if (paused) postPauseToFrame(true);
                }}
                className={cn("h-full w-full border-0 bg-transparent", !effectiveInteracting && "pointer-events-none")}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center px-4 text-center text-[11.5px] text-[var(--text-muted)]">
                Paste HTML, TSX, SVG, CSS, or a live URL in the inspector, or push via MCP <span className="ml-1 font-mono text-[var(--text-secondary)]">add_code_item</span>.
              </div>
            )}

            {/* Cover layer intercepts canvas drag/select until Interact / double-click */}
            {!effectiveInteracting && (
              <div
                aria-hidden="true"
                className="absolute inset-0 cursor-pointer"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (!isSelected) dispatch({ type: "SELECT_ITEM", itemId: item.id });
                  setInteracting(true);
                }}
              />
            )}

            {previewError && (
              <div
                role="alert"
                className="absolute right-2 bottom-2 left-2 flex items-center justify-between gap-2 rounded-[4px] border border-red-500/40 bg-[var(--card-bg)] px-2.5 py-1.5 font-mono text-[10.5px] text-red-500"
              >
                <span className="truncate">{previewError}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPreviewErrorState(null);
                  }}
                  className="shrink-0 cursor-pointer text-[10px] underline"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        ) : editing ? (
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setDraft(item.content);
                setEditing(false);
              }
              e.stopPropagation();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            spellCheck={false}
            className="min-h-0 flex-1 resize-none bg-[var(--card-bg)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] outline-none"
          />
        ) : (
          <pre className="min-h-0 flex-1 overflow-hidden whitespace-pre-wrap break-words bg-[var(--card-bg)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
            {item.content || (
              <span className="text-[var(--text-placeholder)]">Double-click to edit</span>
            )}
          </pre>
        )}
      </div>

      {isSelected && onResizeHandlePointerDown && (
        <ResizeHandles
          width={item.width}
          height={item.height}
          zoom={zoom}
          onHandlePointerDown={(e, handle) =>
            onResizeHandlePointerDown(e, item.id, handle, item.x, item.y, item.width, item.height)
          }
        />
      )}
    </div>
  );
});
