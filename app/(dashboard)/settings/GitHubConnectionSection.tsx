"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { Check, GitBranch, Lock, RefreshCw, Unlink } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { useGithubConnect } from "@/components/github/useGithubConnect";
import { syncedLabel, useRepoResync } from "@/components/github/useRepoResync";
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

type GitHubInstallation = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
};

type GitHubStatus = {
  configured: boolean;
  authMode?: "github-app" | "none";
  permissionModel?: "read-only" | "public-only";
  publicRepoImportEnabled?: boolean;
  connected: boolean;
  accountLogin?: string | null;
  appSlug?: string | null;
  installations?: GitHubInstallation[];
};

export function GitHubConnectionSection() {
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const signedIn = !convexReady || Boolean(currentUser);

  const [status, setStatus] = React.useState<GitHubStatus | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [disconnecting, setDisconnecting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [justConnected, setJustConnected] = React.useState(false);
  const [repoCount, setRepoCount] = React.useState<number | null>(null);

  const fetchStatus = React.useCallback(async () => {
    if (!signedIn) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/integrations/github/status", {
        cache: "no-store",
      });
      const data = (await res.json()) as GitHubStatus & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Could not check GitHub connection status.");
      }
      setStatus({
        configured: Boolean(data.configured),
        authMode: data.authMode,
        permissionModel: data.permissionModel,
        publicRepoImportEnabled: data.publicRepoImportEnabled,
        connected: Boolean(data.connected),
        accountLogin: data.accountLogin ?? null,
        appSlug: data.appSlug ?? null,
        installations: Array.isArray(data.installations) ? data.installations : [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check GitHub connection status.");
    } finally {
      setLoading(false);
    }
  }, [signedIn]);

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
    if (convexReady && currentUser === undefined) return;
    if (!signedIn) return;
    let cancelled = false;
    fetch("/api/integrations/github/status", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as GitHubStatus & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || "Could not check GitHub connection status.");
        }
        if (cancelled) return;
        setStatus({
          configured: Boolean(data.configured),
          authMode: data.authMode,
          publicRepoImportEnabled: data.publicRepoImportEnabled,
          connected: Boolean(data.connected),
          accountLogin: data.accountLogin ?? null,
          appSlug: data.appSlug ?? null,
          installations: Array.isArray(data.installations) ? data.installations : [],
          });
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Could not check GitHub connection status."
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [convexReady, currentUser, signedIn]);

  const {
    connect: handleConnect,
    connecting,
    notice,
    error: connectError,
  } = useGithubConnect(() => {
    setJustConnected(true);
    setError(null);
    void fetchStatus();
  }, "/settings");

  const { projects } = useStudioProjects();
  const linkedProjects = projects.filter((project) => project.linkedRepo?.source === "github");
  const resyncGithub = React.useMemo(
    () => ({ connected: Boolean(status?.connected), configured: Boolean(status?.configured) }),
    [status?.connected, status?.configured],
  );
  const { statuses: resyncStatuses, resync, now, ready: resyncReady } = useRepoResync(resyncGithub);

  const connected = Boolean(status?.connected);
  React.useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    fetch("/api/integrations/github/repos", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as { repos?: unknown[] };
        if (!cancelled) setRepoCount(res.ok && Array.isArray(data.repos) ? data.repos.length : null);
      })
      .catch(() => {
        if (!cancelled) setRepoCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [connected, justConnected]);

  async function handleDisconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    setError(null);
    setJustConnected(false);
    try {
      const res = await fetch("/api/integrations/github/disconnect", {
        method: "POST",
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Could not disconnect GitHub.");
      }
      await fetchStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect GitHub.");
    } finally {
      setDisconnecting(false);
    }
  }

  if (convexReady && currentUser === undefined) {
    return <p className="text-[13px] text-text-muted">Loading GitHub connection…</p>;
  }

  if (!signedIn) {
    return (
      <div className="space-y-3">
        <p className="text-[13px] text-text-secondary">
          Connect a GitHub account to import design tokens, fonts, routes, and component libraries from your repositories.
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

  const visibleStatus = signedIn ? status : null;
  const installations = visibleStatus?.installations ?? [];
  const statusLabel =
    loading || (signedIn && !visibleStatus && !error)
      ? "Checking…"
      : !visibleStatus?.configured
        ? "Unavailable"
        : visibleStatus.connected
          ? "Connected"
          : "Not connected";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-[13px] text-text-secondary">
            Import Tailwind tokens, CSS variables, typography, routes, and component catalogs directly when starting a project.
          </p>
          <p className="flex items-start gap-1.5 text-[11px] text-text-muted">
            <Lock size={11.5} strokeWidth={1.7} className="mt-0.5 shrink-0 text-accent" />
            <span>
              Read-only access (<code className="font-mono text-[10.5px]">contents: read</code>,{" "}
              <code className="font-mono text-[10.5px]">metadata: read</code>). Studio OS never
              writes or pushes to your repository.
            </span>
          </p>
        </div>

        <span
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
          Private repository access is not available on this deployment. Public GitHub URL import and
          Upload Folder still work.
        </p>
      ) : null}

      {visibleStatus?.connected && installations.length > 0 ? (
        <div className="space-y-2">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Connected accounts
          </div>
          <div className="flex flex-wrap gap-2">
            {installations.map((inst) => (
              <div
                key={inst.installationId}
                className="inline-flex items-center gap-2 rounded-[4px] border border-border bg-bg-input px-2.5 py-1.5"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <GitBranch size={12} strokeWidth={1.6} className="text-accent" />
                <span className="font-mono text-[12px] text-text-primary">
                  @{inst.accountLogin}
                </span>
                <span className="font-mono text-[10px] text-text-muted">
                  {inst.accountType} · {inst.repositorySelection === "all" ? "all repos" : "selected repos"}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {visibleStatus?.connected && repoCount !== null ? (
        <p className="text-[12px] text-text-secondary">
          {repoCount >= 100 ? "100+" : repoCount} {repoCount === 1 ? "repository" : "repositories"} available to Studio OS.
        </p>
      ) : null}

      {linkedProjects.length > 0 ? (
        <div className="space-y-2">
          <div className="mono-kicker text-text-secondary">
            Linked projects
          </div>
          <ul className="divide-y divide-border rounded-[6px] border border-border">
            {linkedProjects.map((project) => {
              const repo = project.linkedRepo!;
              const state = resyncStatuses[project.id];
              const syncing = state?.status === "syncing";
              const syncedAt = Math.max(repo.lastAnalyzedAt ?? 0, state?.status === "synced" ? state.at : 0) || undefined;
              return (
                <li key={project.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] text-text-primary">{project.name}</div>
                    <div className="truncate font-mono text-[11px] text-text-secondary">
                      {repo.fullName}
                      {repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""}
                      {repo.rootPath ? ` · ${repo.rootPath}` : ""}
                      {" · "}
                      {syncing ? "Re-syncing…" : (syncedLabel(syncedAt, now) ?? "not synced yet")}
                    </div>
                    {/* Only real changes are announced, never the ticking "synced N min ago". */}
                    <span className="sr-only" role="status" aria-live="polite">
                      {syncing
                        ? `Re-syncing ${project.name}…`
                        : state?.status === "synced"
                          ? `${project.name} synced just now`
                          : ""}
                    </span>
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
                      void resync({ id: project.id, convexProjectId: project.convexProjectId, linkedRepo: repo });
                    }}
                    // aria-disabled, not disabled: a disabled button drops keyboard focus to the page.
                    aria-disabled={syncing || !resyncReady}
                    aria-label={`${syncing ? "Re-syncing" : "Re-sync"} ${project.name} from ${repo.fullName}`}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border border-border px-2.5 py-1.5 text-[12px] text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary aria-disabled:opacity-50"
                  >
                    <RefreshCw
                      size={12}
                      strokeWidth={1.6}
                      aria-hidden="true"
                      className={syncing ? "animate-spin motion-reduce:animate-none" : ""}
                    />
                    <span>{syncing ? "Re-syncing…" : "Re-sync"}</span>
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

      {error || connectError ? (
        <p role="alert" className="text-[12px] text-red-500">
          {error ?? connectError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {visibleStatus?.configured ? (
          <button
            type="button"
            onClick={() => void handleConnect()}
            disabled={connecting || loading}
            className="inline-flex items-center gap-2 rounded-[4px] bg-accent px-3 py-2 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            <GitHubMark className="h-4 w-4 shrink-0" />
            <span>
              {connecting
                ? "Connecting…"
                : visibleStatus.connected
                  ? "Reconnect / Manage Repos"
                  : "Connect GitHub"}
            </span>
          </button>
        ) : null}

        {visibleStatus?.connected ? (
          <button
            type="button"
            onClick={() => void handleDisconnect()}
            disabled={disconnecting || loading}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-border px-3 py-2 text-[12px] text-red-500 transition-colors hover:border-red-500/40 hover:bg-red-500/5 hover:text-red-600 disabled:opacity-50"
          >
            <Unlink size={13} strokeWidth={1.6} />
            <span>{disconnecting ? "Disconnecting…" : "Disconnect"}</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => void fetchStatus()}
          disabled={loading}
          aria-label="Refresh GitHub connection status"
          className="inline-flex items-center gap-1.5 rounded-[4px] border border-border px-2.5 py-2 text-[12px] text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
        >
          <RefreshCw size={12.5} strokeWidth={1.6} className={loading ? "animate-spin" : ""} />
          <span>Refresh</span>
        </button>
      </div>
    </div>
  );
}
