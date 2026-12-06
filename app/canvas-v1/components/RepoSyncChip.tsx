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
        className="flex h-8 min-w-0 max-w-[280px] cursor-pointer items-center gap-1.5 rounded-[6px] px-2 font-mono text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60 aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
      >
        <RefreshCw
          size={11}
          strokeWidth={1.6}
          aria-hidden="true"
          className={syncing ? "shrink-0 animate-spin motion-reduce:animate-none" : "shrink-0"}
        />
        <span className="truncate">{visible}</span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
      {status?.status === "error" ? (
        <div
          role="alert"
          className="absolute left-0 top-full z-50 mt-2 flex w-[280px] items-start gap-2 rounded-[6px] border border-[var(--dock-border)] bg-[var(--inspector-bg)] p-2.5 text-[12px] text-[var(--text-primary)]"
          style={{ boxShadow: "var(--island-shadow)" }}
        >
          <span className="min-w-0 flex-1">{status.error.message}</span>
          <button
            type="button"
            onClick={() => dismiss(project.id)}
            aria-label="Dismiss re-sync error"
            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
          >
            <X size={12} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
