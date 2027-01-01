"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { Check, GitBranch, Lock, RefreshCw, Unlink } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { clearIssue, rememberResponse } from "@/lib/feedback";
import { SendFeedback } from "@/components/modals/send-feedback";
import { readWithin } from "@/lib/repo/setup-requests";
import { BlockedInstallationNotes } from "@/components/github/BlockedInstallationNotes";
import { useGithubStatus } from "@/components/github/useGithubStatus";
import { GITHUB_WAIT_MS, githubFailure, useGithubConnect } from "@/components/github/useGithubConnect";
import { resyncKey, syncedLabel, useRepoResync } from "@/components/github/useRepoResync";
import { useStudioProjects } from "@/hooks/use-studio-projects";

function GitHubMark({ className }: { className?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function GitHubConnectionSection() {
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  if (convexReady && currentUser === undefined) {
    return <p role="status" className="text-[13px] text-text-muted">Checking sign-in…</p>;
  }

  if (convexReady && !currentUser?._id) {
    return (
      <div className="space-y-3">
        <p className="text-[13px] text-text-secondary">
          Connect GitHub to bring your app’s pages, styles and components into Studio.
        </p>
        <div className="flex items-center gap-2 text-[11px] text-text-muted">
          <Lock size={12} strokeWidth={1.6} className="shrink-0 text-accent" />
          <span>Read-only access. Studio OS never writes or pushes to your repository.</span>
        </div>
        <a
          href="/auth/login?next=/settings"
          className="inline-flex items-center gap-2 rounded-[4px] bg-button-primary-bg px-3 py-2 text-[12px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover"
        >
          <GitHubMark className="h-4 w-4 shrink-0" />
          <span>Sign in to connect GitHub</span>
        </a>
      </div>
    );
  }

  // The account list, pending checks and connection popup all belong to this person.
  return <GitHubAccount key={currentUser?._id ?? "local"} />;
}

type GitHubAction =
  | { kind: "connect"; code?: number }
  | { kind: "disconnect"; code?: number; message: string };

function GitHubAccount() {
  const { status: visibleStatus, installations = [], error: statusError, refresh, dismiss } = useGithubStatus("settings");
  const [disconnecting, setDisconnecting] = React.useState(false);
  const [action, setAction] = React.useState<GitHubAction | null>(null);
  const [justConnected, setJustConnected] = React.useState(false);
  const error = action?.kind === "disconnect" ? action : statusError;
  const loading = !visibleStatus && !error;
  const disconnect = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => disconnect.current?.abort(), []);

  function fetchStatus() {
    setAction(null);
    return refresh();
  }

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("github") === "connected") {
      params.delete("github");
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
      window.history.replaceState(null, "", nextUrl);
      Promise.resolve().then(() => setJustConnected(true));
    }
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void refresh(); });
    return () => { cancelled = true; };
  }, [refresh]);

  const {
    connect,
    connecting,
    notice,
    error: connectError,
  } = useGithubConnect(result => {
    setJustConnected(result === "connected");
    void fetchStatus();
  }, "/settings");

  // Keep the 403 reconnect button available, but report only the latest action.
  const hasError = action?.kind === "connect" ? !!connectError : !!error;
  function handleConnect() {
    clearIssue("settings");
    setAction({ kind: "connect" });
    void connect(response => {
      rememberResponse("settings", response);
      setAction({ kind: "connect", code: response.status });
    });
  }

  const { projects } = useStudioProjects();
  const linkedProjects = projects.filter((project) => project.linkedRepo?.source === "github");
  const { statusFor, resync, checkSave, now, ready } = useRepoResync(visibleStatus, linkedProjects);
  const resyncReady = ready && !!visibleStatus && !disconnecting && !error;

  function disconnectFailed(res?: Response) {
    // A lost write reply can also surface as a gateway error. Check the
    // account again before offering another change.
    dismiss();
    setAction({
      kind: "disconnect",
      code: res?.status,
      message: res?.status === 401 || res?.status === 429
        ? githubFailure("check your GitHub connection", res)
        : "Studio couldn’t confirm that GitHub disconnected. Refresh to check, then try again.",
    });
  }

  async function handleDisconnect() {
    if (disconnect.current) return;
    const caller = new AbortController();
    disconnect.current = caller;
    clearIssue("settings");
    setDisconnecting(true);
    setAction(null);
    setJustConnected(false);
    try {
      const res = await readWithin(caller.signal, GITHUB_WAIT_MS, signal =>
        fetch("/api/integrations/github/disconnect", { method: "POST", signal }));
      if (caller.signal.aborted) return;
      if (!res.ok) {
        rememberResponse("settings", res);
        disconnectFailed(res);
        return;
      }
      await fetchStatus();
    } catch {
      if (!caller.signal.aborted) disconnectFailed();
    } finally {
      disconnect.current = null;
      if (!caller.signal.aborted) setDisconnecting(false);
    }
  }

  const statusLabel = loading ? "Checking GitHub…" : error ? "Check connection" : !visibleStatus?.configured ? "Unavailable"
    : visibleStatus.connected ? "Connected" : "Not connected";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-[13px] text-text-secondary">
            Studio reads the files and project details you choose. It also checks GitHub for your public website to get page pictures.
          </p>
          <p className="flex items-start gap-1.5 text-[12px] text-text-secondary">
            <Lock size={11.5} strokeWidth={1.7} className="mt-0.5 shrink-0 text-accent" />
            <span>Read-only access. Studio never changes your GitHub repository.</span>
          </p>
          <details className="text-[12px] text-text-secondary">
            <summary className="shell-focus w-fit cursor-pointer py-1 underline">GitHub permissions</summary>
            <p>Studio asks GitHub for <code>contents: read</code>, <code>metadata: read</code> and <code>deployments: read</code>.</p>
          </details>
        </div>

        <span
          role="status"
          className={
            visibleStatus?.connected
              ? "inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-mono text-[11px] text-emerald-600 dark:text-emerald-400"
              : "inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-border bg-bg-input px-2 py-1 font-mono text-[11px] text-text-muted"
          }
        >
          <span
            className={
              visibleStatus?.connected
                ? "h-1.5 w-1.5 rounded-full bg-emerald-500"
                : "h-1.5 w-1.5 rounded-full bg-text-muted/60"
            }
          />
          {statusLabel}
        </span>
      </div>

      {justConnected && visibleStatus?.connected ? (
        <div className="flex items-center gap-2 rounded-[4px] border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-700 dark:text-emerald-300">
          <Check size={14} strokeWidth={1.75} className="shrink-0" />
          <span>GitHub repository access is connected and ready in New Project.</span>
        </div>
      ) : null}

      {visibleStatus && !visibleStatus.configured ? (
        <p className="rounded-[6px] border border-border bg-bg-input p-3.5 text-[12px] text-text-secondary">
          Studio can’t connect to private repositories here. Public GitHub URL import and
          Upload Folder still work.
        </p>
      ) : null}

      {installations.length > 0 ? (
        <div className="space-y-2">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            GitHub accounts
          </div>
          <div className="flex flex-wrap gap-2">
            {installations.map((inst) => (
              <div
                key={inst.installationId}
                className="inline-flex items-center gap-2 rounded-[4px] border border-border bg-bg-input px-2.5 py-1.5"
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${inst.blockedReason ? "bg-amber-500" : "bg-emerald-500"}`}
                />
                <GitBranch size={12} strokeWidth={1.6} className="text-accent" />
                <span className="font-mono text-[12px] text-text-primary">
                  @{inst.accountLogin}
                </span>
                <span className="font-mono text-[10px] text-text-muted">
                  {inst.accountType} ·{" "}
                  {inst.blockedReason ? "paused" : inst.repositorySelection === "all" ? "all repos" : "selected repos"}
                </span>
              </div>
            ))}
          </div>
          <BlockedInstallationNotes installations={installations} className="text-[12px] text-text-secondary" />
        </div>
      ) : null}

      {linkedProjects.length > 0 ? (
        <div className="space-y-2">
          <div className="mono-kicker text-text-secondary">
            Linked projects
          </div>
          <ul className="divide-y divide-border rounded-[6px] border border-border">
            {linkedProjects.map((project) => {
              const repo = project.linkedRepo!;
              const state = statusFor(project);
              const syncing = state?.status === "syncing";
              const pending = syncing && state.pending;
              const warnings = state?.status === "synced" ? state.warnings : undefined;
              const syncedAt = Math.max(repo.lastAnalyzedAt ?? 0, state?.status === "synced" ? state.at : 0) || undefined;
              return (
                <li key={resyncKey(project, project.ownerId)} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] text-text-primary">{project.name}</div>
                    <div className="truncate font-mono text-[11px] text-text-secondary">
                      {repo.fullName}
                      {repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""}
                      {repo.rootPath ? ` · ${repo.rootPath}` : ""}
                      {" · "}
                      {pending ? "Save pending" : syncing ? "Re-syncing…" : (syncedLabel(syncedAt, now) ?? "not synced yet")}
                    </div>
                    {/* Only real changes are announced, never the ticking "synced N min ago". */}
                    <span className="sr-only" role="status" aria-live="polite">
                      {pending ? "" : syncing
                        ? `Re-syncing ${project.name}…`
                        : state?.status === "synced"
                          ? `${project.name} synced just now`
                          : ""}
                    </span>
                    {pending ? (
                      <p role="status" className="mt-1 text-[12px] text-text-secondary">
                        {pending}{" "}
                        <button type="button" className="shell-focus underline" onClick={() => checkSave(project)}>Check save</button>
                      </p>
                    ) : null}
                    {warnings?.length ? (
                      <div role="status" className="mt-1 space-y-1 text-[12px] wrap-anywhere text-text-secondary">
                        {warnings.map((warning, index) => <p key={index}>{warning}</p>)}
                      </div>
                    ) : null}
                    {state?.status === "error" ? (
                      <p role="alert" className="mt-1 text-[12px] text-red-500">
                        {state.error.message}
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (syncing || !resyncReady) return;
                      void resync(project);
                    }}
                    // aria-disabled, not disabled: a disabled button drops keyboard focus to the page.
                    aria-disabled={syncing || !resyncReady}
                    aria-label={pending ? `Save pending for ${project.name}` : `${syncing ? "Re-syncing" : "Re-sync"} ${project.name} from ${repo.fullName}`}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-border px-2.5 py-1.5 text-[12px] text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary aria-disabled:opacity-50"
                  >
                    <RefreshCw
                      size={12}
                      strokeWidth={1.6}
                      aria-hidden="true"
                      className={syncing && !pending ? "animate-spin motion-reduce:animate-none" : ""}
                    />
                    <span>{pending ? "Save pending" : syncing ? "Re-syncing…" : "Re-sync"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="text-[12px] text-text-secondary">
          {notice}
        </p>
      ) : null}

      {hasError ? (
        <p role="alert" className="text-[12px] text-error">
          {action?.kind === "connect" ? connectError : error?.message}
          {(action ?? statusError)?.code === 401 && <> <a href="/auth/login?next=/settings" className="shell-focus underline">Sign in</a></>}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {visibleStatus?.configured || statusError?.code === 403 ? (
          <button
            type="button"
            onClick={handleConnect}
            disabled={connecting || loading || disconnecting}
            className="inline-flex items-center gap-2 rounded-[4px] bg-accent px-3 py-2 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            <GitHubMark className="h-4 w-4 shrink-0" />
            <span>
              {connecting
                ? "Connecting…"
                : installations.length > 0
                  ? "Reconnect / Manage Repos"
                  : "Connect GitHub"}
            </span>
          </button>
        ) : null}

        {installations.length > 0 ? (
          <button
            type="button"
            onClick={() => void handleDisconnect()}
            disabled={disconnecting || loading || connecting}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-border px-3 py-2 text-[12px] text-red-500 transition-colors hover:border-red-500/40 hover:bg-red-500/5 hover:text-red-600 disabled:opacity-50"
          >
            <Unlink size={13} strokeWidth={1.6} />
            <span>{disconnecting ? "Disconnecting…" : "Disconnect"}</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => void fetchStatus()}
          disabled={loading || disconnecting || connecting}
          aria-label="Refresh GitHub connection status"
          className="inline-flex items-center gap-1.5 rounded-[4px] border border-border px-2.5 py-2 text-[12px] text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
        >
          <RefreshCw size={12.5} strokeWidth={1.6} className={loading ? "animate-spin motion-reduce:animate-none" : ""} />
          <span>Refresh</span>
        </button>
        {hasError && <SendFeedback screen="settings" />}
      </div>
    </div>
  );
}
