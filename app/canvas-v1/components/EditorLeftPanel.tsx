"use client";

import * as React from "react";
import { useRailResize } from "../hooks/useRailResize";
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
import { useRepoSnapshot } from "@/lib/repo/use-repo-snapshot";
import type { RepoComponentSummary } from "@/lib/repo/repo-types";
import { RepoComponents } from "./RepoComponents";
import { VariablesPanel } from "./VariablesPanel";

export type EditorLeftTabId = "layers" | "sources" | "tokens";

type EditorLeftPanelProps = {
  projectId: string;
  activeTab: EditorLeftTabId;
  onFocusItems: (ids: string[]) => void;
  onFitScreens: () => void;
  onTabChange: (tab: EditorLeftTabId) => void;
  onEditLiveComponent?: (component: RepoComponentSummary) => void;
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
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[4px] bg-transparent p-0 text-left focus-visible:outline-none"
                  >
                  {/* 28px swatch/thumb */}
                  <div className="size-7 shrink-0 overflow-hidden rounded-[4px] border border-[var(--border-control)] bg-[var(--inspector-control-bg)]">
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
                        isPrimary ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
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
                        "flex size-[22px] cursor-pointer items-center justify-center rounded-[4px] transition-colors",
                        isPrimary
                          ? "bg-[var(--ed-group)] text-[var(--text-primary)]"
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
                        "flex size-[22px] cursor-pointer items-center justify-center rounded-[4px] transition-colors",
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
  onFocusItems,
  onFitScreens,
  onEditLiveComponent,
}: EditorLeftPanelProps) {
  const { state, dispatch } = useCanvas();
  const imageUploader = useCanvasImageUploader();
  const { snapshot } = useRepoSnapshot(projectId);
  const components = snapshot?.components ?? [];
  const [sourceView, setSourceView] = React.useState<"components" | "images">("components");
  const showComponents = components.length > 0 && sourceView === "components";
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = React.useState(false);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const { width: panelWidth, resizing: isResizing, handleProps: resizeHandleProps } = useRailResize({
    side: "left",
    storageKey: "studio-os:left-panel-width",
    defaultWidth: 240,
    minWidth: 200,
    maxWidth: 360,
  });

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
      className="editor-left-panel editor-panel absolute top-[68px] left-3 bottom-3 z-20 flex flex-col overflow-hidden"
      style={{ width: panelWidth }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void handleFilesSelected(e.target.files)}
      />

      {/* Keep all three tabs legible at the minimum rail width. */}
      <div className="flex shrink-0 items-center justify-between gap-1 px-1.5 pb-1 pt-1.5">
        <div
          className="flex min-w-0 flex-1 items-center gap-[2px] rounded-[10px] bg-[var(--ed-group)] p-1"
          role="tablist"
          aria-label="Left sidebar"
        >
          {(
            [
              { id: "layers" as const, label: "Layers" },
              { id: "sources" as const, label: "Sources" },
              { id: "tokens" as const, label: "Tokens" },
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
                  "flex h-7 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-[4px] px-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/40",
                  isActive
                    ? "bg-[var(--ed-field)] text-[var(--ed-text)] shadow-[var(--ed-shadow-row)]"
                    : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>

      </div>

      {uploadError && (
        <div
          role="alert"
          className="shrink-0 px-2 py-1.5 text-[11px] leading-snug text-[var(--text-secondary)]"
        >
          {uploadError}
        </div>
      )}

      {/* Mode content */}
      <div className="editor-left-panel-content flex min-h-0 min-w-0 flex-1 flex-col">
        {activeTab === "layers" && <LayersPanelV3 projectId={projectId} embedded onFocusItems={onFocusItems} onFitScreens={onFitScreens} />}

        {activeTab === "sources" && (
          <div className="flex items-center gap-1 px-2 py-1 text-[12px] text-[var(--text-secondary)]">
            {!!components.length && (
              <button type="button" aria-pressed={showComponents} onClick={() => setSourceView("components")}
                className="cursor-pointer rounded-[4px] p-1.5 hover:bg-[var(--ed-group)] aria-pressed:bg-[var(--ed-group)]">
                Components
              </button>
            )}
            <button type="button" aria-pressed={!showComponents} onClick={() => setSourceView("images")}
              className="cursor-pointer rounded-[4px] p-1.5 hover:bg-[var(--ed-group)] aria-pressed:bg-[var(--ed-group)]">
              Images {refCount || ""}
            </button>
            {!showComponents && (
              <button type="button" onClick={triggerUpload} disabled={!imageUploader || isUploading}
                title="Add reference images" aria-label="Add reference images"
                className="ml-auto cursor-pointer rounded-[4px] p-1.5 hover:bg-[var(--ed-group)] disabled:opacity-45">
                <IconPlus size={14} strokeWidth={1.4} />
              </button>
            )}
          </div>
        )}
        {activeTab === "sources" && showComponents && (
          <RepoComponents components={components} onEditLiveComponent={onEditLiveComponent} />
        )}
        {activeTab === "sources" && !showComponents && (
          <SourcesTab
            onAddClick={triggerUpload}
            isUploading={isUploading}
            canUpload={Boolean(imageUploader)}
          />
        )}

        {activeTab === "tokens" && <VariablesPanel projectId={projectId} />}
      </div>

      {/* Right-edge resize handle */}
      <div
        {...resizeHandleProps}
        aria-label="Resize left panel"
        className="group absolute top-0 right-0 bottom-0 z-30 w-1.5 cursor-col-resize touch-none select-none [@media(max-width:920px)]:hidden"
      >
        <span
          className={cn(
            "pointer-events-none absolute top-0 right-0 bottom-0 w-px transition-colors",
            isResizing ? "bg-[var(--accent)]" : "bg-transparent group-hover:bg-[var(--accent)]/60 group-focus-visible:bg-[var(--accent)]"
          )}
        />
      </div>
    </aside>
  );
}
