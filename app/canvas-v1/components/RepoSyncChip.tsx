"use client";

import * as React from "react";
import { RefreshCw, X } from "lucide-react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import type { UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import { resyncActions, type ResyncProjectRef } from "@/lib/repo/resync-project";
import { syncedLabel, useRepoResync } from "@/components/github/useRepoResync";

/**
 * The linked repo on the canvas rail: "owner/repo · main · synced 3 min ago". Pressing it re-reads
 * the repo and retakes the page captures into the open canvas, as one undoable step.
 */
export function RepoSyncChip({ project }: { project: ResyncProjectRef & { linkedRepo: NonNullable<ResyncProjectRef["linkedRepo"]> } }) {
  const { state, dispatch, isHydrated } = useCanvas();
  const stateRef = React.useRef(state);
  React.useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { statuses, resync, dismiss, now, ready } = useRepoResync();
  const status = statuses[project.id];
  const repo = project.linkedRepo;
  const syncing = status?.status === "syncing";

  const applyCanvas = React.useCallback(
    (merge: (canvas: UnifiedCanvasState) => UnifiedCanvasState) => {
      const current = stateRef.current;
      // The reducer ignores item changes while a component master is open; the history entry would be empty.
      if (current.masterEditSession) throw new Error("Finish editing the component, then re-sync.");
      const next = merge(current);
      for (const action of resyncActions(current, next)) dispatch(action);
      return next;
    },
    [dispatch],
  );

  const syncedAt = Math.max(repo.lastAnalyzedAt ?? 0, status?.status === "synced" ? status.at : 0) || undefined;
  const label = syncing ? "Re-syncing…" : (syncedLabel(syncedAt, now) ?? "not synced yet");
  const visible = `${repo.fullName}${repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""} · ${label}`;
  // aria-disabled, not disabled: a disabled button drops keyboard focus to the page.
  const unavailable = syncing || !isHydrated || !ready;
  const announcement = syncing ? `Re-syncing ${repo.fullName}…` : status?.status === "synced" ? `${repo.fullName} synced just now` : "";

  return (
    <div className="relative hidden min-w-0 md:block">
      <button
        type="button"
        onClick={() => {
          if (!unavailable) void resync(project, applyCanvas);
        }}
        aria-disabled={unavailable}
        aria-label={`Re-sync ${visible}`}
        title="Re-read the repo and retake the page captures"
        className="group flex h-8 min-w-0 max-w-[420px] cursor-pointer items-center gap-2 text-[13px] text-[var(--text-secondary)] aria-disabled:cursor-default"
      >
        <span className="editor-chip flex h-8 shrink-0 items-center gap-1.5 px-3 transition-colors group-hover:bg-[var(--ed-group)] group-aria-disabled:group-hover:bg-[var(--ed-panel)]">
          <RefreshCw
            size={14}
            strokeWidth={1.6}
            aria-hidden="true"
            className={syncing ? "shrink-0 animate-spin text-[var(--ed-icon)] motion-reduce:animate-none" : "shrink-0 text-[var(--ed-icon)]"}
          />
          <span>{label.charAt(0).toUpperCase() + label.slice(1)}</span>
        </span>
        <span className="editor-chip flex h-8 min-w-0 items-center px-3 transition-colors group-hover:bg-[var(--ed-group)] group-aria-disabled:group-hover:bg-[var(--ed-panel)]">
          <span className="truncate">
            {repo.fullName}
            {repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""}
          </span>
        </span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
      {status?.status === "error" ? (
        <div
          role="alert"
          className="editor-menu absolute left-0 top-full z-50 mt-2 flex w-[280px] items-start gap-2 p-3 text-[13px] text-[var(--text-primary)]"
        >
          <span className="min-w-0 flex-1">{status.error.message}</span>
          <button
            type="button"
            onClick={() => dismiss(project.id)}
            aria-label="Dismiss re-sync error"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--ed-icon)] hover:bg-[var(--ed-group)] hover:text-[var(--text-primary)]"
          >
            <X size={12} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>
      ) : status?.status === "synced" && status.warnings && status.warnings.length > 0 ? (
        <div
          role="status"
          className="editor-menu absolute left-0 top-full z-50 mt-2 flex w-[300px] items-start gap-2 p-3 text-[12.5px] leading-snug text-[var(--text-primary)]"
        >
          <span className="min-w-0 flex-1">{status.warnings[0]}</span>
          <button
            type="button"
            onClick={() => dismiss(project.id)}
            aria-label="Dismiss re-sync warning"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--ed-icon)] hover:bg-[var(--ed-group)] hover:text-[var(--text-primary)]"
          >
            <X size={12} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
