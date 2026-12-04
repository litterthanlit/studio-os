"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { Check, ExternalLink, GitBranch, Lock, RefreshCw, Unlink } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";

type GitHubInstallation = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
};

type GitHubStatus = {
  configured: boolean;
  connected: boolean;
  appSlug?: string | null;
  installations?: GitHubInstallation[];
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
  const [justConnected, setJustConnected] = React.useState(false);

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
        connected: Boolean(data.connected),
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
          connected: Boolean(data.connected),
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

  async function handleConnect() {
    if (connecting) return;
    setConnecting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/github/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnTo: "/settings" }),
      });
      const data = (await res.json()) as {
        configured?: boolean;
        authorizeUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.authorizeUrl) {
        throw new Error(data.error || "Could not start GitHub connection.");
      }
      window.location.assign(data.authorizeUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start GitHub connection.");
      setConnecting(false);
    }
  }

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
          className="inline-flex rounded-[4px] bg-button-primary-bg px-3 py-2 text-[12px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover"
        >
          Sign in to connect GitHub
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
          <p className="flex items-center gap-1.5 text-[11px] text-text-muted">
            <Lock size={11.5} strokeWidth={1.7} className="shrink-0 text-accent" />
            <span>
              Read-only access (<code className="font-mono text-[10.5px]">contents: read</code>,{" "}
              <code className="font-mono text-[10.5px]">metadata: read</code>). Studio OS never writes or pushes to your repository.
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
        <div className="rounded-[4px] border border-border bg-bg-input px-3 py-2.5 text-[12px] text-text-secondary">
          GitHub App credentials are not configured on this deployment yet. You can still use{" "}
          <span className="font-medium text-text-primary">Upload Folder</span> in New Project to analyze local repositories offline.
        </div>
      ) : null}

      {installations.length > 0 ? (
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
                <GitBranch size={12} strokeWidth={1.6} className="text-accent" />
                <span className="font-mono text-[12px] text-text-primary">
                  {inst.accountLogin}
                </span>
                <span className="font-mono text-[10px] text-text-muted">
                  {inst.accountType} · {inst.repositorySelection === "all" ? "all repos" : "selected repos"}
                </span>
              </div>
            ))}
          </div>
        </div>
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
            className="inline-flex items-center gap-1.5 rounded-[4px] bg-accent px-3 py-2 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
          >
            <ExternalLink size={13} strokeWidth={1.6} />
            <span>
              {connecting
                ? "Redirecting…"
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
