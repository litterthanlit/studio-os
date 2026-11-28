"use client";

import * as React from "react";
import { Star, EyeOff, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  createMoodboardReferenceItem,
  getEffectiveReferenceWeight,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { useCanvasImageUploader } from "@/lib/canvas/use-canvas-asset-upload";
import { withAssetIdentity } from "@/lib/canvas/use-data-url-asset-migration";
import { IconPlus } from "./EditorIcons";
import { LayersPanelV3 } from "./LayersPanelV3";

export type EditorLeftTabId = "layers" | "sources";

type EditorLeftPanelProps = {
  projectId: string;
  activeTab: EditorLeftTabId;
  onTabChange: (tab: EditorLeftTabId) => void;
};

const REF_IMAGE_MAX_DIM = 400;
const REF_IMAGE_FALLBACK = 200;

function referenceDisplaySize(width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: REF_IMAGE_FALLBACK, height: REF_IMAGE_FALLBACK };
  const longest = Math.max(width, height);
  const scale = longest > REF_IMAGE_MAX_DIM ? REF_IMAGE_MAX_DIM / longest : 1;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function SourcesTab({
  onAddClick,
  isUploading,
  canUpload,
}: {
  onAddClick: () => void;
  isUploading: boolean;
  canUpload: boolean;
}) {
  const { state, dispatch } = useCanvas();

  const refs = React.useMemo(
    () => state.items.filter((i): i is ReferenceItem => i.kind === "reference"),
    [state.items]
  );

  const toggleWeight = React.useCallback(
    (refItem: ReferenceItem, target: "primary" | "muted") => {
      const current = getEffectiveReferenceWeight(refItem);
      // Clearing an explicit weight can fall back to an automatic one (from
      // referenceConfidence), so turning off an automatic weight writes "default".
      const nextWeight =
        refItem.weight === target ? undefined : current === target ? "default" : target;
      dispatch({ type: "PUSH_HISTORY", description: "Updated reference weight" });
      dispatch({
        type: "UPDATE_ITEM",
        itemId: refItem.id,
        changes: { weight: nextWeight },
      });
    },
    [dispatch]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Reference list */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {refs.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[4px] border border-dashed border-[var(--border-subtle)] px-3 py-6 text-center">
            <Upload size={15} strokeWidth={1.5} className="mb-2 text-[var(--text-muted)]" />
            <p className="text-[12px] font-medium text-[var(--text-secondary)]">
              No references yet
            </p>
            <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
              Drop or paste images on the canvas to anchor taste.
            </p>
            <button
              type="button"
              onClick={onAddClick}
              disabled={!canUpload || isUploading}
              className="mt-3 flex h-7 cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <IconPlus size={12} strokeWidth={1.1} />
              <span>{isUploading ? "Adding…" : "Add images"}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1.5">
            {refs.map((refItem) => {
              const selected = state.selection.selectedItemIds.includes(refItem.id);
              const weight = getEffectiveReferenceWeight(refItem);
              const isPrimary = weight === "primary";
              const isMuted = weight === "muted";

              return (
                <div
                  key={refItem.id}
                  className={cn(
                    "group flex items-center gap-2 rounded-[4px] border p-1.5 transition-colors focus-within:ring-1 focus-within:ring-[var(--accent)]/50",
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-subtle)]"
                      : isPrimary
                        ? "border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] hover:border-[var(--border-control)]"
                        : "border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--border-control)] hover:bg-[var(--inspector-control-bg)]",
                    isMuted && "opacity-60"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => dispatch({ type: "SELECT_ITEM", itemId: refItem.id })}
                    aria-current={selected || undefined}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[3px] bg-transparent p-0 text-left focus-visible:outline-none"
                  >
                  {/* 28px swatch/thumb */}
                  <div className="size-7 shrink-0 overflow-hidden rounded-[3px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={refItem.imageUrl}
                      alt={refItem.title || "Reference"}
                      className="h-full w-full object-cover"
                    />
                  </div>

                  {/* Metadata */}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-medium leading-tight text-[var(--text-primary)]">
                      {refItem.title || "Untitled"}
                    </div>
                    <div
                      className={cn(
                        "mt-0.5 truncate font-mono text-[10.5px] tabular-nums",
                        isPrimary ? "text-[var(--accent-text)]" : "text-[var(--text-muted)]"
                      )}
                    >
                      {isPrimary ? "2x · Primary" : isMuted ? "Muted" : "1x · Active"}
                    </div>
                  </div>
                  </button>

                  {/* Subtle star / mute weight controls */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title={isPrimary ? "Remove star weight" : "Star as primary reference (2x)"}
                      aria-label={isPrimary ? "Remove star weight" : "Star as primary reference"}
                      aria-pressed={isPrimary}
                      onClick={() => toggleWeight(refItem, "primary")}
                      className={cn(
                        "flex size-[22px] cursor-pointer items-center justify-center rounded-[3px] transition-colors",
                        isPrimary
                          ? "bg-[var(--accent-subtle)] text-[var(--accent-text)]"
                          : "text-[var(--text-muted)] opacity-55 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
                      )}
                    >
                      <Star
                        size={12}
                        strokeWidth={1.6}
                        className={isPrimary ? "fill-current" : undefined}
                      />
                    </button>
                    <button
                      type="button"
                      title={isMuted ? "Unmute reference" : "Mute reference from taste (0x)"}
                      aria-label={isMuted ? "Unmute reference" : "Mute reference"}
                      aria-pressed={isMuted}
                      onClick={() => toggleWeight(refItem, "muted")}
                      className={cn(
                        "flex size-[22px] cursor-pointer items-center justify-center rounded-[3px] transition-colors",
                        isMuted
                          ? "bg-[var(--surface-hover)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] opacity-55 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
                      )}
                    >
                      <EyeOff size={12} strokeWidth={1.6} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const LEFT_PANEL_WIDTH_STORAGE_KEY = "studio-os:left-panel-width";
const LEFT_PANEL_DEFAULT_WIDTH = 240;
const LEFT_PANEL_MIN_WIDTH = 200;
const LEFT_PANEL_MAX_WIDTH = 360;

function clampLeftPanelWidth(w: number): number {
  return Math.min(LEFT_PANEL_MAX_WIDTH, Math.max(LEFT_PANEL_MIN_WIDTH, Math.round(w)));
}

export function EditorLeftPanel({
  projectId,
  activeTab,
  onTabChange,
}: EditorLeftPanelProps) {
  const { state, dispatch } = useCanvas();
  const imageUploader = useCanvasImageUploader();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = React.useState(false);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [panelWidth, setPanelWidth] = React.useState(LEFT_PANEL_DEFAULT_WIDTH);
  const [isResizing, setIsResizing] = React.useState(false);
  const resizeDragRef = React.useRef<{ startX: number; startWidth: number } | null>(null);
  const panelWidthRef = React.useRef(panelWidth);
  panelWidthRef.current = panelWidth;

  React.useEffect(() => {
    try {
      const stored = window.localStorage.getItem(LEFT_PANEL_WIDTH_STORAGE_KEY);
      if (!stored) return;
      const parsed = Number(stored);
      if (Number.isFinite(parsed) && parsed > 0) {
        setPanelWidth(clampLeftPanelWidth(parsed));
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const persistPanelWidth = React.useCallback((width: number) => {
    try {
      window.localStorage.setItem(LEFT_PANEL_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleResizePointerDown = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeDragRef.current = { startX: e.clientX, startWidth: panelWidthRef.current };
    setIsResizing(true);
  }, []);

  const handleResizePointerMove = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeDragRef.current) return;
    const next = clampLeftPanelWidth(
      resizeDragRef.current.startWidth + (e.clientX - resizeDragRef.current.startX)
    );
    setPanelWidth(next);
  }, []);

  const finishResize = React.useCallback(() => {
    if (!resizeDragRef.current) return;
    resizeDragRef.current = null;
    setIsResizing(false);
    persistPanelWidth(panelWidthRef.current);
  }, [persistPanelWidth]);

  const resetPanelWidth = React.useCallback(() => {
    setPanelWidth(LEFT_PANEL_DEFAULT_WIDTH);
    persistPanelWidth(LEFT_PANEL_DEFAULT_WIDTH);
  }, [persistPanelWidth]);

  const refCount = React.useMemo(
    () => state.items.filter((i) => i.kind === "reference").length,
    [state.items]
  );

  const handleFilesSelected = React.useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || !imageUploader) return;
      const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
      if (files.length === 0) return;

      setIsUploading(true);
      setUploadError(null);
      let failed = 0;
      let pushedHistory = false;
      try {
        const pendingRefs: ReferenceItem[] = [];
        for (let i = 0; i < files.length; i++) {
          try {
            const asset = await imageUploader.upload(files[i]);
            const dims = referenceDisplaySize(asset.width, asset.height);
            const refItem = createMoodboardReferenceItem({
              id: uid("ref"),
              imageUrl: asset.imageUrl,
              title: files[i].name,
              source: "upload",
              naturalWidth: dims.width,
              naturalHeight: dims.height,
              existingItems: [...state.items, ...pendingRefs],
              zIndex: state.items.length + i,
            });
            const storedRef = withAssetIdentity(refItem, asset);
            pendingRefs.push(storedRef);
            if (!pushedHistory) {
              dispatch({ type: "PUSH_HISTORY", description: "Added references" });
              pushedHistory = true;
            }
            dispatch({ type: "ADD_ITEM", item: storedRef });
          } catch {
            failed += 1;
          }
        }
        if (failed > 0) {
          setUploadError(
            failed === files.length
              ? "Upload failed. Try again."
              : `${failed} of ${files.length} images failed to upload.`
          );
        }
      } finally {
        setIsUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [dispatch, imageUploader, state.items]
  );

  const triggerUpload = React.useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  return (
    <aside
      className="editor-left-panel absolute top-[62px] left-3 bottom-3 z-20 flex flex-col overflow-hidden rounded-[6px] border border-[var(--border-subtle)] bg-[var(--sidebar-bg)]"
      style={{ width: panelWidth, boxShadow: "var(--island-shadow)" }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void handleFilesSelected(e.target.files)}
      />

      {/* Single crisp header row: pill tabs (Layers | Sources) + Add (when on Sources) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-2">
        <div
          className="flex min-w-0 items-center gap-1"
          role="tablist"
          aria-label="Left sidebar"
        >
          {(
            [
              { id: "layers" as const, label: "Layers", count: null },
              { id: "sources" as const, label: "Sources", count: refCount > 0 ? refCount : null },
            ] as const
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "flex h-7 cursor-pointer items-center gap-1 rounded-[4px] px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/40",
                  isActive
                    ? "bg-[var(--inspector-control-bg)] text-[var(--text-primary)]"
                    : "bg-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                )}
              >
                <span>{tab.label}</span>
                {tab.count !== null && (
                  <span className="font-mono text-[10.5px] tabular-nums opacity-80">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeTab === "sources" && (
          <button
            type="button"
            onClick={triggerUpload}
            disabled={!imageUploader || isUploading}
            title="Add reference images"
            className="flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-[4px] px-2 text-[11px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--inspector-control-bg)] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
          >
            <IconPlus size={12} strokeWidth={1.1} />
            <span>{isUploading ? "Adding…" : "Add"}</span>
          </button>
        )}
      </div>

      {uploadError && (
        <div
          role="alert"
          className="shrink-0 border-b border-[var(--border-subtle)] px-2 py-1.5 text-[11px] leading-snug text-[var(--text-secondary)]"
        >
          {uploadError}
        </div>
      )}

      {/* Mode content */}
      <div className="editor-left-panel-content flex min-h-0 min-w-0 flex-1 flex-col">
        {activeTab === "layers" && <LayersPanelV3 projectId={projectId} embedded />}

        {activeTab === "sources" && (
          <SourcesTab
            onAddClick={triggerUpload}
            isUploading={isUploading}
            canUpload={Boolean(imageUploader)}
          />
        )}
      </div>

      {/* Right-edge resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize left panel"
        aria-valuemin={LEFT_PANEL_MIN_WIDTH}
        aria-valuemax={LEFT_PANEL_MAX_WIDTH}
        aria-valuenow={panelWidth}
        title="Drag to resize · Double-click to reset"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onLostPointerCapture={finishResize}
        onDoubleClick={resetPanelWidth}
        className="group absolute top-0 right-0 bottom-0 z-30 w-1.5 cursor-col-resize touch-none select-none"
      >
        <span
          className={cn(
            "pointer-events-none absolute top-0 right-0 bottom-0 w-px transition-colors",
            isResizing ? "bg-[var(--accent)]" : "bg-transparent group-hover:bg-[var(--accent)]/60"
          )}
        />
      </div>
    </aside>
  );
}
