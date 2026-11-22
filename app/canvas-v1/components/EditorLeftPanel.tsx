"use client";

import * as React from "react";
import { Monitor, Smartphone, Star, EyeOff, Plus, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  createMoodboardReferenceItem,
  getEffectiveReferenceWeight,
  type ReferenceItem,
} from "@/lib/canvas/unified-canvas-state";
import { useCanvasImageUploader } from "@/lib/canvas/use-canvas-asset-upload";
import { withAssetIdentity } from "@/lib/canvas/use-data-url-asset-migration";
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

function SourcesTab() {
  const { state, dispatch } = useCanvas();
  const imageUploader = useCanvasImageUploader();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = React.useState(false);

  const refs = React.useMemo(
    () => state.items.filter((i): i is ReferenceItem => i.kind === "reference"),
    [state.items]
  );

  const primaryCount = React.useMemo(
    () => refs.filter((r) => getEffectiveReferenceWeight(r) === "primary").length,
    [refs]
  );
  const mutedCount = React.useMemo(
    () => refs.filter((r) => getEffectiveReferenceWeight(r) === "muted").length,
    [refs]
  );

  const handleFilesSelected = React.useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || !imageUploader) return;
      const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
      if (files.length === 0) return;

      setIsUploading(true);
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
            dispatch({ type: "PUSH_HISTORY", description: "Added reference" });
            dispatch({ type: "ADD_ITEM", item: storedRef });
          } catch {
            // Skip files that fail to process
          }
        }
      } finally {
        setIsUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [dispatch, imageUploader, state.items]
  );

  const toggleWeight = React.useCallback(
    (refItem: ReferenceItem, target: "primary" | "muted") => {
      const current = getEffectiveReferenceWeight(refItem);
      const nextWeight = current === target ? "default" : target;
      dispatch({ type: "PUSH_HISTORY", description: "Updated reference weight" });
      dispatch({
        type: "UPDATE_ITEM",
        itemId: refItem.id,
        changes: { weight: nextWeight } as Partial<ReferenceItem>,
      });
    },
    [dispatch]
  );

  const countSummary = React.useMemo(() => {
    if (refs.length === 0) return "0 refs";
    const parts = [`${refs.length} ${refs.length === 1 ? "ref" : "refs"}`];
    if (primaryCount > 0) parts.push(`${primaryCount} starred`);
    if (mutedCount > 0) parts.push(`${mutedCount} muted`);
    return parts.join(" · ");
  }, [refs.length, primaryCount, mutedCount]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void handleFilesSelected(e.target.files)}
      />

      {/* Compact subheader with counts + Add button */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3">
        <span className="truncate font-mono text-[10px] uppercase tracking-[1px] text-[var(--section-label)]">
          {countSummary}
        </span>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={!imageUploader || isUploading}
          title="Add reference images"
          className="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40"
        >
          <Plus size={12} strokeWidth={1.5} />
          <span>{isUploading ? "Adding…" : "Add"}</span>
        </button>
      </div>

      {/* Reference list */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {refs.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[4px] border border-dashed border-[var(--border-subtle)] px-3 py-6 text-center">
            <Upload size={16} strokeWidth={1.5} className="mb-2 text-[var(--text-muted)]" />
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              No references yet
            </p>
            <p className="mt-0.5 text-[10px] leading-snug text-[var(--text-muted)]">
              Drop or paste images on the canvas to anchor taste.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!imageUploader || isUploading}
              className="mt-3 flex h-7 cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40"
            >
              <Plus size={13} strokeWidth={1.5} />
              <span>Add images</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            {refs.map((refItem) => {
              const selected = state.selection.selectedItemIds.includes(refItem.id);
              const weight = getEffectiveReferenceWeight(refItem);
              const isPrimary = weight === "primary";
              const isMuted = weight === "muted";

              return (
                <div
                  key={refItem.id}
                  onClick={() => dispatch({ type: "SELECT_ITEM", itemId: refItem.id })}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      dispatch({ type: "SELECT_ITEM", itemId: refItem.id });
                    }
                  }}
                  className={cn(
                    "group flex cursor-pointer items-center gap-2 rounded-[4px] border px-1.5 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40",
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-subtle)]"
                      : "border-transparent bg-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--surface-hover)]",
                    isMuted && "opacity-55"
                  )}
                >
                  {/* 40px thumbnail */}
                  <div className="size-10 shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--surface)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={refItem.imageUrl}
                      alt={refItem.title || "Reference"}
                      className="h-full w-full object-cover"
                    />
                  </div>

                  {/* Metadata */}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                      {refItem.title || "Untitled"}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[9px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      {isPrimary ? "Primary · 2x" : isMuted ? "Muted · 0x" : "Active · 1x"}
                    </div>
                  </div>

                  {/* Star / Mute weight controls */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title={isPrimary ? "Remove star weight" : "Star as primary reference (2x)"}
                      aria-label={isPrimary ? "Remove star weight" : "Star as primary reference"}
                      aria-pressed={isPrimary}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleWeight(refItem, "primary");
                      }}
                      className={cn(
                        "flex size-6 cursor-pointer items-center justify-center rounded-[4px] transition-colors",
                        isPrimary
                          ? "text-[var(--accent)] bg-[var(--accent-subtle)]"
                          : "text-[var(--text-muted)] opacity-60 hover:bg-[var(--surface)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                      )}
                    >
                      <Star
                        size={13}
                        strokeWidth={1.5}
                        className={isPrimary ? "fill-current" : undefined}
                      />
                    </button>
                    <button
                      type="button"
                      title={isMuted ? "Unmute reference" : "Mute reference from taste (0x)"}
                      aria-label={isMuted ? "Unmute reference" : "Mute reference"}
                      aria-pressed={isMuted}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleWeight(refItem, "muted");
                      }}
                      className={cn(
                        "flex size-6 cursor-pointer items-center justify-center rounded-[4px] transition-colors",
                        isMuted
                          ? "text-[var(--text-primary)] bg-[var(--surface)]"
                          : "text-[var(--text-muted)] opacity-60 hover:bg-[var(--surface)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                      )}
                    >
                      <EyeOff size={13} strokeWidth={1.5} />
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
  const activeBreakpoint = state.activeBreakpoint ?? "desktop";
  const refCount = React.useMemo(
    () => state.items.filter((i) => i.kind === "reference").length,
    [state.items]
  );

  return (
    <aside className="editor-left-panel relative z-20 flex h-full min-h-0 w-[240px] min-w-[240px] max-w-[240px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--sidebar-bg)]">
      {/* Top segmented 2-tab header: Layers | Sources */}
      <div
        className="flex h-9 shrink-0 items-stretch border-b border-[var(--border-subtle)] bg-[var(--sidebar-bg)] px-1"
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
                "relative flex flex-1 cursor-pointer items-center justify-center gap-1.5 border-none bg-transparent px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/40",
                isActive
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              )}
            >
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                  {tab.count}
                </span>
              )}
              {isActive && (
                <span
                  className="pointer-events-none absolute inset-x-2 bottom-0 h-[1.5px] bg-[var(--accent)]"
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Mode content */}
      <div className="editor-left-panel-content flex min-h-0 min-w-0 flex-1 flex-col">
        {activeTab === "layers" && (
          <>
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3">
              <span className="font-mono text-[10px] uppercase tracking-[1px] text-[var(--section-label)]">
                Tree
              </span>
              <div className="flex h-[22px] overflow-hidden rounded-[2px] border border-[var(--border-control)]">
                <button
                  type="button"
                  title="Desktop breakpoint"
                  aria-label="Desktop breakpoint"
                  aria-pressed={activeBreakpoint === "desktop"}
                  onClick={() => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "desktop" })}
                  className={cn(
                    "flex w-6 cursor-pointer items-center justify-center transition-colors",
                    activeBreakpoint === "desktop"
                      ? "bg-[var(--accent-subtle)] text-[var(--accent)]"
                      : "bg-[var(--card-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <Monitor size={12} strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  title="Mobile breakpoint"
                  aria-label="Mobile breakpoint"
                  aria-pressed={activeBreakpoint === "mobile"}
                  onClick={() => dispatch({ type: "SET_ACTIVE_BREAKPOINT", breakpoint: "mobile" })}
                  className={cn(
                    "flex w-6 cursor-pointer items-center justify-center border-l border-[var(--border-control)] transition-colors",
                    activeBreakpoint === "mobile"
                      ? "bg-[var(--accent-subtle)] text-[var(--accent)]"
                      : "bg-[var(--card-bg)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <Smartphone size={12} strokeWidth={1.5} />
                </button>
              </div>
            </div>
            <LayersPanelV3 projectId={projectId} embedded />
          </>
        )}

        {activeTab === "sources" && <SourcesTab />}
      </div>
    </aside>
  );
}
