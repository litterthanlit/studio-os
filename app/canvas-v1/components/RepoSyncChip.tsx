"use client";

import * as React from "react";
import { RefreshCw, X } from "lucide-react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import type { UnifiedCanvasState } from "@/lib/canvas/unified-canvas-state";
import { resyncActions, type ResyncProjectRef } from "@/lib/repo/resync-project";
import { resolveResyncErrorActions, type SetupError } from "@/lib/repo/setup-requests";
import { useGithubConnect } from "@/components/github/useGithubConnect";
import { syncedLabel, useRepoResync } from "@/components/github/useRepoResync";

const PRIMARY_ACTION_BUTTON =
  "inline-flex h-7 cursor-pointer items-center justify-center rounded-[4px] bg-accent px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover aria-disabled:cursor-default aria-disabled:opacity-60";
const SECONDARY_ACTION_BUTTON =
  "inline-flex h-7 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--ed-border)] bg-[var(--ed-group)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--ed-panel)] aria-disabled:cursor-default aria-disabled:opacity-60";
const QUIET_ACTION_LINK =
  "inline-flex h-7 items-center justify-center rounded-[4px] px-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--text-primary)]";

export function RepoSyncErrorPopover({
  error,
  projectId,
  githubConfigured,
  unavailable,
  connecting,
  connectNotice,
  connectError,
  onRetry,
  onConnectGithub,
  onDismiss,
}: {
  error: SetupError;
  projectId: string;
  githubConfigured?: boolean;
  unavailable: boolean;
  connecting: boolean;
  connectNotice: string | null;
  connectError: string | null;
  onRetry: () => void;
  onConnectGithub: () => void;
  onDismiss: () => void;
}) {
  const actions = resolveResyncErrorActions(error, { projectId, githubConfigured });
  const hasActions = Boolean(
    actions.signInHref || actions.githubAction || actions.canRetry || (!actions.githubAction && actions.settingsHref),
  );

  return (
    <div
      role="alert"
      className="editor-menu absolute left-0 top-full z-50 mt-2 flex max-h-[calc(100dvh-112px)] w-[300px] max-w-[calc(100dvw-1rem)] flex-col gap-2.5 overflow-y-auto p-3 text-[13px] text-[var(--text-primary)]"
    >
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 leading-snug">{error.message}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss re-sync error"
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-[var(--ed-icon)] hover:bg-[var(--ed-group)] hover:text-[var(--text-primary)]"
        >
          <X size={12} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>
      {hasActions ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {actions.signInHref ? (
            <a href={actions.signInHref} className={PRIMARY_ACTION_BUTTON}>
              Sign in
            </a>
          ) : null}
          {actions.githubAction ? (
            <button
              type="button"
              onClick={() => {
                if (!connecting) onConnectGithub();
              }}
              aria-disabled={connecting}
              className={PRIMARY_ACTION_BUTTON}
            >
              {connecting ? "Connecting…" : actions.githubAction.label}
            </button>
          ) : null}
          {actions.canRetry ? (
            <button
              type="button"
              onClick={() => {
                if (!unavailable) onRetry();
              }}
              aria-disabled={unavailable}
              className={actions.githubAction ? SECONDARY_ACTION_BUTTON : PRIMARY_ACTION_BUTTON}
            >
              Try again
            </button>
          ) : null}
          {!actions.githubAction && actions.settingsHref ? (
            <a href={actions.settingsHref} className={QUIET_ACTION_LINK}>
              Settings
            </a>
          ) : null}
        </div>
      ) : null}
      {connectError ? (
        <p className="text-[12px] leading-snug text-[var(--destructive)]">{connectError}</p>
      ) : null}
      {connectNotice ? (
        <p className="text-[12px] leading-snug text-[var(--text-secondary)]">{connectNotice}</p>
      ) : null}
    </div>
  );
}

/**
 * The linked repo on the canvas rail: "owner/repo · main · synced 3 min ago". Pressing it re-reads
 * the repo and retakes the page captures into the open canvas, as one undoable step.
 */
export function RepoSyncChip({ project }: { project: ResyncProjectRef & { linkedRepo: NonNullable<ResyncProjectRef["linkedRepo"]> } }) {
  const { state, dispatch, isHydrated } = useCanvas();
  const stateRef = React.useRef(state);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    stateRef.current = state;
  }, [state]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [githubStatus, setGithubStatus] = React.useState<{ connected: boolean; configured: boolean } | null>(null);
  const [checkingGithub, setCheckingGithub] = React.useState(false);
  const { statuses, resync, dismiss, now, ready } = useRepoResync(githubStatus ?? undefined);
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

  const loadGithubStatus = React.useCallback(async () => {
    try {
      const res = await fetch("/api/integrations/github/status", { cache: "no-store" });
      if (!res.ok) return null;
      const data = (await res.json()) as { connected?: unknown; configured?: unknown };
      const next = { connected: Boolean(data.connected), configured: Boolean(data.configured) };
      if (mountedRef.current) setGithubStatus(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  const syncedAt = Math.max(repo.lastAnalyzedAt ?? 0, status?.status === "synced" ? status.at : 0) || undefined;
  const label = syncing ? "Re-syncing…" : (syncedLabel(syncedAt, now) ?? "not synced yet");
  const visible = `${repo.fullName}${repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""} · ${label}`;
  // aria-disabled, not disabled: a disabled button drops keyboard focus to the page.
  const unavailable = syncing || checkingGithub || !isHydrated || !ready;
  const unavailableRef = React.useRef(unavailable);
  React.useEffect(() => {
    unavailableRef.current = unavailable;
  }, [unavailable]);

  const startingRef = React.useRef(false);
  const runResync = React.useCallback(async () => {
    if (unavailableRef.current || startingRef.current) return;
    startingRef.current = true;
    try {
      let resolvedGithub = githubStatus ?? undefined;
      if (!githubStatus || !githubStatus.connected || status?.status === "error") {
        setCheckingGithub(true);
        try {
          resolvedGithub = (await loadGithubStatus()) ?? undefined;
        } finally {
          if (mountedRef.current) setCheckingGithub(false);
        }
      }
      if (!mountedRef.current) return;
      await resync(project, applyCanvas, resolvedGithub);
    } finally {
      startingRef.current = false;
    }
  }, [applyCanvas, githubStatus, loadGithubStatus, project, resync, status?.status]);

  const onGithubChanged = React.useCallback(() => {
    void (async () => {
      if (unavailableRef.current || startingRef.current) return;
      startingRef.current = true;
      try {
        setCheckingGithub(true);
        let fresh: { connected: boolean; configured: boolean } | null = null;
        try {
          fresh = await loadGithubStatus();
        } finally {
          if (mountedRef.current) setCheckingGithub(false);
        }
        if (!mountedRef.current || !fresh?.connected) return;
        await resync(project, applyCanvas, fresh);
      } finally {
        startingRef.current = false;
      }
    })();
  }, [applyCanvas, loadGithubStatus, project, resync]);

  const returnTo = `/canvas?project=${encodeURIComponent(project.id)}`;
  const github = useGithubConnect(onGithubChanged, returnTo);

  const announcement = syncing ? `Re-syncing ${repo.fullName}…` : status?.status === "synced" ? `${repo.fullName} synced just now` : "";

  return (
    <div className="min-w-0 max-w-[420px] max-lg:shrink-0 sm:relative">
      <button
        type="button"
        onClick={() => {
          if (!unavailable) void runResync();
        }}
        aria-disabled={unavailable}
        aria-label={`Re-sync ${visible}`}
        title="Re-read the repo and retake the page captures"
        className="group flex h-8 min-w-0 max-w-full cursor-pointer items-center gap-2 text-[13px] text-[var(--text-secondary)] aria-disabled:cursor-default"
      >
        <span className="editor-chip flex h-8 shrink-0 items-center gap-1.5 px-2 transition-colors group-hover:bg-[var(--ed-group)] group-aria-disabled:group-hover:bg-[var(--ed-panel)] lg:px-3">
          <RefreshCw
            size={14}
            strokeWidth={1.6}
            aria-hidden="true"
            className={syncing ? "shrink-0 animate-spin text-[var(--ed-icon)] motion-reduce:animate-none" : "shrink-0 text-[var(--ed-icon)]"}
          />
          <span className="hidden lg:inline">{label.charAt(0).toUpperCase() + label.slice(1)}</span>
        </span>
        <span className="editor-chip hidden h-8 min-w-0 items-center px-3 transition-colors group-hover:bg-[var(--ed-group)] group-aria-disabled:group-hover:bg-[var(--ed-panel)] lg:flex">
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
        <RepoSyncErrorPopover
          error={status.error}
          projectId={project.id}
          githubConfigured={githubStatus?.configured}
          unavailable={unavailable}
          connecting={github.connecting}
          connectNotice={github.notice}
          connectError={github.error}
          onRetry={() => void runResync()}
          onConnectGithub={() => void github.connect()}
          onDismiss={() => dismiss(project.id)}
        />
      ) : status?.status === "synced" && status.warnings && status.warnings.length > 0 ? (
        <div
          role="status"
          className="editor-menu absolute left-0 top-full z-50 mt-2 flex w-[300px] max-w-[calc(100dvw-1rem)] items-start gap-2 p-3 text-[12.5px] leading-snug text-[var(--text-primary)]"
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
