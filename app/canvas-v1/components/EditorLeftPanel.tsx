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
import { IconDesktopDevice, IconMobileDevice, IconPlus } from "./EditorIcons";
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
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              No references yet
            </p>
            <p className="mt-0.5 text-[10px] leading-snug text-[var(--text-muted)]">
              Drop or paste images on the canvas to anchor taste.
            </p>
            <button
              type="button"
              onClick={onAddClick}
              disabled={!canUpload || isUploading}
              className="mt-3 flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <IconPlus size={12} strokeWidth={1.4} />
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
                    <div className="truncate text-[11px] font-medium leading-tight text-[var(--text-primary)]">
                      {refItem.title || "Untitled"}
                    </div>
                    <div
                      className={cn(
                        "mt-0.5 truncate font-mono text-[9.5px] tabular-nums",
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

  const activeBreakpoint = state.activeBreakpoint ?? "desktop";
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
      className="editor-left-panel absolute top-[58px] left-3 bottom-3 z-20 flex w-[220px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-subtle)] bg-[var(--sidebar-bg)]"
      style={{ boxShadow: "var(--island-shadow)" }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void handleFilesSelected(e.target.files)}
      />

      {/* Single crisp header row: pill tabs (Layers | Sources) + inline breakpoint toggle or + Add */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-2">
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
                  "flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/40",
                  isActive
                    ? "bg-[var(--inspector-control-bg)] text-[var(--text-primary)]"
                    : "bg-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                )}
              >
                <span>{tab.label}</span>
                {tab.count !== null && (
                  <span className="font-mono text-[9.5px] tabular-nums opacity-80">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeTab === "layers" ? (
          <div className="grid w-[48px] shrink-0 grid-cols-2 gap-[2px] rounded-[4px] border border-[var(--border-subtle)] bg-[var(--inspector-control-bg)] p-[2px]">
            <button
              type="button"
              title="Desktop breakpoint"
              aria-label="Desktop breakpoint"
              aria-pressed={activeBreakpoint === "desktop"}
              onClick={() => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "desktop" })}
              className={cn(
                "flex h-[19px] cursor-pointer items-center justify-center rounded-[2.5px] transition-colors",
                activeBreakpoint === "desktop"
                  ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
                  : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              )}
            >
              <IconDesktopDevice size={11} strokeWidth={1.3} />
            </button>
            <button
              type="button"
              title="Mobile breakpoint"
              aria-label="Mobile breakpoint"
              aria-pressed={activeBreakpoint === "mobile"}
              onClick={() => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" })}
              className={cn(
                "flex h-[19px] cursor-pointer items-center justify-center rounded-[2.5px] transition-colors",
                activeBreakpoint === "mobile"
                  ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]"
                  : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              )}
            >
              <IconMobileDevice size={11} strokeWidth={1.3} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={triggerUpload}
            disabled={!imageUploader || isUploading}
            title="Add reference images"
            className="flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded-[4px] px-1.5 text-[10.5px] font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--inspector-control-bg)] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/50"
          >
            <IconPlus size={11} strokeWidth={1.4} />
            <span>{isUploading ? "Adding…" : "Add"}</span>
          </button>
        )}
      </div>

      {uploadError && (
        <div
          role="alert"
          className="shrink-0 border-b border-[var(--border-subtle)] px-2 py-1.5 text-[10.5px] leading-snug text-[var(--text-secondary)]"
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
    </aside>
  );
}
