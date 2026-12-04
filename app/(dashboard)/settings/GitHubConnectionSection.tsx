"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { Check, ChevronDown, ExternalLink, GitBranch, Lock, RefreshCw, Unlink } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";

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
  authMode?: "github-app" | "github-oauth" | "none";
  permissionModel?: "read-only" | "oauth-repo-scope" | "public-only";
  publicRepoImportEnabled?: boolean;
  connected: boolean;
  accountLogin?: string | null;
  appSlug?: string | null;
  installations?: GitHubInstallation[];
  manifest?: Record<string, unknown>;
};

export function GitHubConnectionSection() {
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const signedIn = !convexReady || Boolean(currentUser);

  const [status, setStatus] = React.useState<GitHubStatus | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [connecting, setConnecting] = React.useState(false);
  const [disconnecting, setDisconnecting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [justConnected, setJustConnected] = React.useState(false);
  const [showSetupGuide, setShowSetupGuide] = React.useState(false);

  const popupCleanupRef = React.useRef<(() => void) | null>(null);

  const cleanupPopupListeners = React.useCallback(() => {
    if (popupCleanupRef.current) {
      popupCleanupRef.current();
      popupCleanupRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      cleanupPopupListeners();
    };
  }, [cleanupPopupListeners]);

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
        manifest: data.manifest,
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
          manifest: data.manifest,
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

  async function handleConnect() {
    if (connecting) return;
    cleanupPopupListeners();
    setConnecting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/auth/github/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnTo: "/settings", popup: true }),
      });
      const data = (await res.json()) as {
        configured?: boolean;
        authorizeUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.authorizeUrl) {
        throw new Error(data.error || "Could not start GitHub connection.");
      }

      const width = 600;
      const height = 720;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
      const popup = window.open(
        data.authorizeUrl,
        "studio-os-github-auth",
        `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no`
      );

      if (!popup) {
        window.location.assign(data.authorizeUrl);
        return;
      }

      const onMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const payload = event.data as { type?: unknown; status?: unknown } | null;
        if (!payload || payload.type !== "studio-os:github-auth") return;

        cleanupPopupListeners();
        setConnecting(false);

        if (payload.status === "connected") {
          setJustConnected(true);
          setNotice(null);
          setError(null);
          void fetchStatus();
        } else if (payload.status === "cancelled") {
          setNotice("GitHub authorization was cancelled.");
        } else if (payload.status === "pending") {
          setNotice("GitHub installation is pending approval.");
          void fetchStatus();
        } else {
          setError("Could not complete GitHub authorization. Please try again.");
        }
      };

      window.addEventListener("message", onMessage);
      const pollId = window.setInterval(() => {
        if (popup.closed) {
          cleanupPopupListeners();
          setConnecting(false);
        }
      }, 500);

      popupCleanupRef.current = () => {
        window.removeEventListener("message", onMessage);
        window.clearInterval(pollId);
      };
    } catch (err) {
      cleanupPopupListeners();
      setError(err instanceof Error ? err.message : "Could not start GitHub connection.");
      setConnecting(false);
    }
  }

  async function handleDisconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    setError(null);
    setNotice(null);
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
  const oauthAccountLogin = visibleStatus?.accountLogin ?? null;
  const statusLabel =
    loading || (signedIn && !visibleStatus && !error)
      ? "Checking…"
      : !visibleStatus?.configured
        ? "App not configured"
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
            {visibleStatus?.authMode === "github-oauth" ? (
              <span>
                GitHub OAuth requires the <code className="font-mono text-[10.5px]">repo</code>{" "}
                scope to list private repositories (which includes write access on GitHub, though
                Studio OS only issues read requests). Configure a GitHub App for GitHub-enforced
                read-only access (<code className="font-mono text-[10.5px]">contents: read</code>).
              </span>
            ) : (
              <span>
                Read-only access (<code className="font-mono text-[10.5px]">contents: read</code>,{" "}
                <code className="font-mono text-[10.5px]">metadata: read</code>). Studio OS never
                writes or pushes to your repository.
              </span>
            )}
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
        <div className="space-y-3 rounded-[6px] border border-border bg-bg-input p-3.5 text-[12px] text-text-secondary">
          <div className="space-y-1">
            <p className="font-medium text-text-primary">
              GitHub OAuth is not configured on this deployment yet
            </p>
            <p className="text-text-secondary">
              <span className="font-medium text-text-primary">Public GitHub URL import</span> and{" "}
              <span className="font-medium text-text-primary">Upload Folder</span> already work with zero setup.
              To import private repositories, create a GitHub App in one click or add OAuth credentials.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {visibleStatus.manifest ? (
              <form
                action="https://github.com/settings/apps/new"
                method="POST"
                target="_blank"
                rel="noopener noreferrer"
              >
                <input
                  type="hidden"
                  name="manifest"
                  value={JSON.stringify(visibleStatus.manifest)}
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                >
                  <GitHubMark className="h-4 w-4 shrink-0" />
                  <span>1-Click Create GitHub App</span>
                  <ExternalLink size={12} strokeWidth={1.6} />
                </button>
              </form>
            ) : null}

            <button
              type="button"
              onClick={() => setShowSetupGuide((prev) => !prev)}
              aria-expanded={showSetupGuide}
              className="inline-flex items-center gap-1.5 rounded-[4px] border border-border bg-card-bg px-2.5 py-1.5 text-[11.5px] text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary"
            >
              <span>Environment setup options</span>
              <ChevronDown
                size={13}
                strokeWidth={1.6}
                className={showSetupGuide ? "rotate-180 transition-transform" : "transition-transform"}
              />
            </button>
          </div>

          {showSetupGuide ? (
            <div className="space-y-2 rounded-[4px] border border-border bg-card-bg p-3 text-[11.5px] text-text-secondary">
              <div>
                <span className="font-medium text-text-primary">Option A — 2-env-var GitHub OAuth App:</span>{" "}
                Set <code className="font-mono text-[10.5px]">GITHUB_CLIENT_ID</code> and{" "}
                <code className="font-mono text-[10.5px]">GITHUB_CLIENT_SECRET</code>.
              </div>
              <div>
                <span className="font-medium text-text-primary">Option B — 5-env-var GitHub App:</span>{" "}
                Set <code className="font-mono text-[10.5px]">GITHUB_APP_ID</code>,{" "}
                <code className="font-mono text-[10.5px]">GITHUB_APP_SLUG</code>,{" "}
                <code className="font-mono text-[10.5px]">GITHUB_APP_PRIVATE_KEY</code>,{" "}
                <code className="font-mono text-[10.5px]">GITHUB_CLIENT_ID</code>, and{" "}
                <code className="font-mono text-[10.5px]">GITHUB_CLIENT_SECRET</code>.
              </div>
            </div>
          ) : null}
        </div>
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
      ) : visibleStatus?.connected ? (
        <div className="space-y-2">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-text-muted">
            Connected account
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="inline-flex items-center gap-2 rounded-[4px] border border-border bg-bg-input px-2.5 py-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <GitHubMark className="h-3.5 w-3.5 text-text-primary" />
              <span className="font-mono text-[12px] text-text-primary">
                {oauthAccountLogin ? `@${oauthAccountLogin}` : "GitHub OAuth"}
              </span>
              <span className="font-mono text-[10px] text-text-muted">
                OAuth · repo scope
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="text-[12px] text-text-secondary">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-[12px] text-red-500">
          {error}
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
                  ? visibleStatus.authMode === "github-oauth"
                    ? "Reconnect"
                    : "Reconnect / Manage Repos"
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
