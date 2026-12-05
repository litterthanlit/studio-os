"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { ChevronDown, Loader2, Lock, Search } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { cn } from "@/lib/utils";
import type { GithubRepoSummary } from "@/lib/repo/github-app";
import { findInstalledRepo, parseRepoQuery, rankReposForPicker, type PickerRepo } from "@/lib/repo/repo-picker";

export type InstalledRepo = GithubRepoSummary & { installationId: number; accountLogin: string };

export type RepoPickTarget =
  | { kind: "installed"; repo: PickerRepo<InstalledRepo> }
  | { kind: "public"; fullName: string; githubConnected: boolean; githubConfigured: boolean };

type GitHubStatus = {
  configured: boolean;
  authMode?: "github-app" | "github-oauth" | "none";
  connected: boolean;
  accountLogin?: string | null;
  installations?: Array<{ accountLogin: string }>;
};

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC] focus-visible:ring-offset-1";

function GitHubMark({ className }: { className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

function parseRepoList(payload: unknown): InstalledRepo[] {
  const list = (payload as { repos?: unknown } | null)?.repos;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): InstalledRepo[] => {
    const rec = item as Partial<InstalledRepo> | null;
    if (!rec || typeof rec.fullName !== "string") return [];
    const [owner = "", name = rec.fullName] = rec.fullName.split("/");
    return [{
      id: typeof rec.id === "number" ? rec.id : 0,
      installationId: typeof rec.installationId === "number" ? rec.installationId : 0,
      accountLogin: typeof rec.accountLogin === "string" && rec.accountLogin ? rec.accountLogin : owner,
      fullName: rec.fullName,
      name: typeof rec.name === "string" ? rec.name : name,
      owner: typeof rec.owner === "string" ? rec.owner : owner,
      private: Boolean(rec.private),
      defaultBranch: typeof rec.defaultBranch === "string" ? rec.defaultBranch : "main",
      description: typeof rec.description === "string" ? rec.description : null,
      updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : null,
      htmlUrl: typeof rec.htmlUrl === "string" ? rec.htmlUrl : "",
      language: typeof rec.language === "string" ? rec.language : null,
      pushedAt: typeof rec.pushedAt === "string" ? rec.pushedAt : null,
    }];
  });
}

function mergeRepos(prev: InstalledRepo[], next: InstalledRepo[]): InstalledRepo[] {
  const byKey = new Map(prev.map((r) => [`${r.installationId}:${r.fullName.toLowerCase()}`, r]));
  for (const r of next) byKey.set(`${r.installationId}:${r.fullName.toLowerCase()}`, r);
  return [...byKey.values()];
}

/**
 * Opens the read-only GitHub connect popup. `onChange` runs when the popup reports a
 * connected or pending installation, so callers can refetch status.
 */
export function useGithubConnect(onChange: () => void) {
  const [connecting, setConnecting] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const popupCleanupRef = React.useRef<(() => void) | null>(null);
  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  });
  React.useEffect(() => () => popupCleanupRef.current?.(), []);

  async function connect() {
    if (connecting) return;
    popupCleanupRef.current?.();
    popupCleanupRef.current = null;
    setConnecting(true);
    setNotice(null);
    try {
      const res = await fetch("/api/auth/github/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnTo: "/home", popup: true }),
      });
      const data = (await res.json()) as { authorizeUrl?: string; error?: string };
      if (!res.ok || !data.authorizeUrl) throw new Error(data.error || "Could not start GitHub connection.");

      const width = 600;
      const height = 720;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
      const popup = window.open(
        data.authorizeUrl,
        "studio-os-github-auth",
        `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no`,
      );
      if (!popup) {
        window.location.assign(data.authorizeUrl);
        return;
      }

      const finish = () => {
        popupCleanupRef.current?.();
        popupCleanupRef.current = null;
        setConnecting(false);
      };
      const onMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const payload = event.data as { type?: unknown; status?: unknown } | null;
        if (!payload || payload.type !== "studio-os:github-auth") return;
        finish();
        if (payload.status === "connected") onChangeRef.current();
        else if (payload.status === "cancelled") setNotice("GitHub authorization was cancelled.");
        else if (payload.status === "pending") {
          setNotice("GitHub installation is pending approval.");
          onChangeRef.current();
        } else setNotice("Could not complete GitHub authorization. Try again.");
      };
      window.addEventListener("message", onMessage);
      const pollId = window.setInterval(() => {
        if (popup.closed) finish();
      }, 500);
      popupCleanupRef.current = () => {
        window.removeEventListener("message", onMessage);
        window.clearInterval(pollId);
      };
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not start GitHub connection.");
      setConnecting(false);
    }
  }

  return { connect, connecting, notice };
}

type Row =
  | { key: string; kind: "public"; fullName: string }
  | { key: string; kind: "installed"; repo: PickerRepo<InstalledRepo> };

export function RepoPicker({
  onPick,
  onStartBlank,
  onUploadFolder,
  hintRepoKey = null,
}: {
  onPick: (target: RepoPickTarget) => void;
  onStartBlank: () => void;
  onUploadFolder: () => void;
  hintRepoKey?: string | null;
}) {
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const signedOutOfStudio = convexReady && currentUser === null;
  const userPending = convexReady && currentUser === undefined;

  const [status, setStatus] = React.useState<GitHubStatus | null>(null);
  const [statusFailed, setStatusFailed] = React.useState(false);
  const [repos, setRepos] = React.useState<InstalledRepo[]>([]);
  const [reposLoading, setReposLoading] = React.useState(false);
  const [listError, setListError] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState("");
  const [account, setAccount] = React.useState<string | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [now] = React.useState(() => Date.now());
  const inputRef = React.useRef<HTMLInputElement>(null);
  const rowRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

  const connected = Boolean(status?.configured && status.connected);
  const isOAuth = status?.authMode === "github-oauth";

  const loadRepos = React.useCallback(async (term?: string) => {
    setReposLoading(true);
    setListError(null);
    try {
      const q = term?.trim();
      const res = await fetch(`/api/integrations/github/repos${q ? `?q=${encodeURIComponent(q)}` : ""}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Could not load your repos.");
      const next = parseRepoList(data);
      setRepos((prev) => (q ? mergeRepos(prev, next) : next));
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Could not load your repos.");
    } finally {
      setReposLoading(false);
    }
  }, []);

  const refreshStatus = React.useCallback(async () => {
    try {
      const res = await fetch("/api/integrations/github/status", { cache: "no-store" });
      const data = (await res.json()) as GitHubStatus & { error?: string };
      if (!res.ok) throw new Error(data.error || "status failed");
      const next: GitHubStatus = {
        configured: Boolean(data.configured),
        authMode: data.authMode,
        connected: Boolean(data.connected),
        accountLogin: data.accountLogin ?? null,
        installations: Array.isArray(data.installations) ? data.installations : [],
      };
      setStatus(next);
      setStatusFailed(false);
      if (next.configured && next.connected) void loadRepos();
    } catch {
      setStatusFailed(true);
    }
  }, [loadRepos]);

  React.useEffect(() => {
    if (userPending || signedOutOfStudio) return;
    // Fetching GitHub status on open is the external sync this effect exists for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshStatus();
  }, [userPending, signedOutOfStudio, refreshStatus]);

  const { connect: connectGithub, connecting, notice } = useGithubConnect(() => void refreshStatus());

  const parsed = parseRepoQuery(query);
  const urlFullName = parsed.kind === "url" ? parsed.fullName : null;
  const searchTerm = parsed.kind === "search" ? parsed.term : "";

  // Server-side search reaches repos beyond the first page of the listing.
  React.useEffect(() => {
    if (!connected || !searchTerm) return;
    const timer = window.setTimeout(() => void loadRepos(searchTerm), 300);
    return () => window.clearTimeout(timer);
  }, [connected, searchTerm, loadRepos]);

  const accounts = React.useMemo(() => {
    const logins = new Set<string>();
    for (const inst of status?.installations ?? []) if (inst.accountLogin) logins.add(inst.accountLogin);
    for (const r of repos) logins.add(r.accountLogin);
    if (logins.size === 0 && status?.accountLogin) logins.add(status.accountLogin);
    return [...logins];
  }, [status, repos]);

  const rows = React.useMemo((): Row[] => {
    if (urlFullName) {
      // A pasted URL of a repo the user already installed goes through the installation, not the public path.
      const installed = findInstalledRepo(repos, urlFullName);
      if (!installed) return [{ key: `public:${urlFullName}`, kind: "public", fullName: urlFullName }];
      const [repo] = rankReposForPicker([installed], { now });
      return [{ key: `${repo.installationId}:${repo.fullName}`, kind: "installed", repo }];
    }
    const scoped = account ? repos.filter((r) => r.accountLogin === account) : repos;
    return rankReposForPicker(scoped, { term: searchTerm, hintRepoKey, now }).map((repo) => ({
      key: `${repo.installationId}:${repo.fullName}`,
      kind: "installed",
      repo,
    }));
  }, [urlFullName, account, repos, searchTerm, hintRepoKey, now]);

  const focusedIndex = Math.min(activeIndex, Math.max(0, rows.length - 1));

  function publicTarget(fullName: string): RepoPickTarget {
    return { kind: "public", fullName, githubConnected: connected, githubConfigured: Boolean(status?.configured) };
  }

  function pickRow(row: Row) {
    if (row.kind === "public") onPick(publicTarget(row.fullName));
    else onPick({ kind: "installed", repo: row.repo });
  }

  function focusRow(index: number) {
    if (index < 0) {
      inputRef.current?.focus();
      return;
    }
    const next = Math.min(index, rows.length - 1);
    setActiveIndex(next);
    rowRefs.current[next]?.focus();
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      if ((urlFullName || searchTerm) && rows[0]) pickRow(rows[0]);
    } else if (e.key === "ArrowDown" && rows.length > 0) {
      e.preventDefault();
      focusRow(0);
    }
  }

  function onRowKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const moves: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1 };
    if (e.key in moves) {
      e.preventDefault();
      focusRow(moves[e.key]);
    }
  }

  const accountLabel = account ?? (accounts.length === 1 ? accounts[0] : "All accounts");
  const footerLink = cn("rounded-[2px] text-[13px] transition-colors", FOCUS_RING);

  let listBody: React.ReactNode = null;
  if (urlFullName || (connected && rows.length > 0)) {
    listBody = null;
  } else if (signedOutOfStudio) {
    listBody = (
      <EmptyArea>
        <span>Sign in to open your repos.</span>
        <a href="/auth/login?next=/home" className={cn("font-medium text-[#4B57DB] hover:text-[#3D49C7]", FOCUS_RING)}>
          Sign in
        </a>
      </EmptyArea>
    );
  } else if (userPending || (!status && !statusFailed) || (connected && reposLoading && repos.length === 0)) {
    listBody = (
      <EmptyArea>
        <Loader2 size={16} strokeWidth={1.5} className="animate-spin text-[#4B57DB]" aria-hidden="true" />
        <span>Loading your repos…</span>
      </EmptyArea>
    );
  } else if (status?.configured && !status.connected) {
    listBody = (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
        <button
          type="button"
          onClick={() => void connectGithub()}
          disabled={connecting}
          className={cn(
            "inline-flex h-10 items-center gap-2 rounded-[4px] bg-[#4B57DB] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:opacity-60",
            FOCUS_RING,
          )}
        >
          {connecting ? (
            <Loader2 size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
          ) : (
            <GitHubMark className="h-4 w-4" />
          )}
          {connecting ? "Connecting to GitHub…" : isOAuth ? "Continue with GitHub" : "Continue with GitHub (read-only)"}
        </button>
        <p className="max-w-[420px] text-[13px] leading-relaxed text-[#6B6B6B]">
          {isOAuth
            ? "GitHub OAuth requires the repo scope to list private repositories (includes write access on GitHub; Studio OS only reads). Use a GitHub App for strict read-only access."
            : "Read-only: Studio OS never writes to your repository."}
        </p>
      </div>
    );
  } else if (connected) {
    listBody = (
      <EmptyArea>
        <span>
          {listError ??
            (searchTerm ? `No repos match “${query.trim()}”.` : "No repos yet. Adjust GitHub access to add some.")}
        </span>
      </EmptyArea>
    );
  } else {
    listBody = (
      <EmptyArea>
        <span>Paste a public GitHub URL above to start.</span>
      </EmptyArea>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-[6px] border-[0.5px] border-[#EFEFEC] bg-white p-4">
      <div className="mb-2 flex h-12 items-stretch rounded-[4px] border border-[#E5E5E0] bg-white transition-[border-color,box-shadow] focus-within:border-[#D1E4FC] focus-within:ring-2 focus-within:ring-[#D1E4FC]/40">
        {connected && accounts.length > 0 ? (
          <div
            className="relative flex"
            onKeyDown={(e) => {
              if (e.key === "Escape" && accountMenuOpen) {
                e.stopPropagation();
                setAccountMenuOpen(false);
              }
            }}
          >
            <button
              type="button"
              aria-label={`Switch GitHub account (current: ${accountLabel})`}
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              onClick={() => setAccountMenuOpen((v) => !v)}
              className={cn(
                "flex h-full items-center gap-2 rounded-l-[4px] border-r border-[#EFEFEC] px-3.5 text-[14px] font-medium text-[#1A1A1A] hover:bg-[#FAFAF8]",
                FOCUS_RING,
              )}
            >
              <span aria-hidden="true" className="flex h-[22px] w-[22px] items-center justify-center rounded-[4px] bg-[#1A1A1A] text-[11px] text-white">
                {accountLabel.charAt(0).toUpperCase()}
              </span>
              <span className="max-w-[160px] truncate">{accountLabel}</span>
              <ChevronDown size={16} strokeWidth={1.5} className="text-[#6B6B6B]" aria-hidden="true" />
            </button>
            {accountMenuOpen ? (
              <div
                role="menu"
                aria-label="GitHub accounts"
                className="absolute left-0 top-[calc(100%+6px)] z-10 flex min-w-[220px] flex-col rounded-[4px] border border-[#E5E5E0] bg-white py-1 shadow-[0_2px_8px_rgba(0,0,0,0.06)]"
              >
                {(accounts.length > 1 ? [null, ...accounts] : accounts).map((login) => (
                  <button
                    key={login ?? "all"}
                    type="button"
                    role="menuitemradio"
                    aria-checked={account === login}
                    onClick={() => {
                      setAccount(login);
                      setAccountMenuOpen(false);
                      inputRef.current?.focus();
                    }}
                    className={cn("px-3 py-2 text-left text-[13px] text-[#1A1A1A] hover:bg-[#F5F5F0]", FOCUS_RING)}
                  >
                    {login ?? "All accounts"}
                  </button>
                ))}
                <div className="my-1 border-t-[0.5px] border-[#EFEFEC]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    void connectGithub();
                  }}
                  className={cn("px-3 py-2 text-left text-[13px] text-[#4B57DB] hover:bg-[#F5F5F0]", FOCUS_RING)}
                >
                  Add a GitHub account
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        <label htmlFor="repo-picker-query" className="flex flex-1 cursor-text items-center gap-2 px-3.5">
          <Search size={16} strokeWidth={1.5} className="shrink-0 text-[#6B6B6B]" aria-hidden="true" />
          <span className="sr-only">Search your repos, or paste any GitHub URL</span>
          <input
            ref={inputRef}
            id="repo-picker-query"
            type="text"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            data-prevent-modal-enter="true"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onInputKeyDown}
            placeholder="Search your repos, or paste any GitHub URL"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[#1A1A1A] outline-none placeholder:text-[#6B6B6B]"
          />
        </label>
        <span aria-hidden="true" className="flex items-center px-3.5 font-mono text-[11px] text-[#6B6B6B]">
          ↵
        </span>
      </div>

      {listBody ?? (
        <ul aria-label="Your repositories" className="flex max-h-[372px] flex-col gap-1.5 overflow-y-auto p-0.5">
          {rows.map((row, index) => {
            const flagged = row.kind === "installed" && row.repo.looksLikeYourApp;
            const name = row.kind === "public" ? row.fullName : row.repo.name;
            const fullName = row.kind === "public" ? row.fullName : row.repo.fullName;
            return (
              <li key={row.key}>
                <button
                  ref={(el) => {
                    rowRefs.current[index] = el;
                  }}
                  type="button"
                  tabIndex={index === focusedIndex ? 0 : -1}
                  aria-label={`Start from ${fullName}`}
                  title={fullName}
                  onFocus={() => setActiveIndex(index)}
                  onKeyDown={(e) => onRowKeyDown(e, index)}
                  onClick={() => pickRow(row)}
                  className={cn(
                    "group flex w-full items-center gap-3.5 rounded-[4px] border p-2.5 text-left transition-colors",
                    flagged
                      ? "border-[#D1E4FC] bg-[#EDF1FE]"
                      : "border-transparent hover:border-[#E5E5E0] hover:bg-[#FAFAF8] focus-visible:border-[#E5E5E0] focus-visible:bg-[#FAFAF8]",
                    FOCUS_RING,
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border text-[12px] font-semibold",
                      flagged ? "border-[#E5E5E0] bg-white text-[#1A1A1A]" : "border-[#EFEFEC] bg-[#F5F5F0] text-[#6B6B6B]",
                    )}
                  >
                    {(row.kind === "public" ? row.fullName.split("/")[1] ?? "" : row.repo.name).charAt(0).toUpperCase()}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[15px] font-medium text-[#1A1A1A]">{name}</span>
                      {row.kind === "installed" && row.repo.private ? (
                        <>
                          <Lock size={14} strokeWidth={1.5} className="shrink-0 text-[#6B6B6B]" aria-hidden="true" />
                          <span className="sr-only">Private</span>
                        </>
                      ) : null}
                      {flagged ? (
                        <span className="shrink-0 rounded-[2px] border border-[#D1E4FC] bg-white px-1.5 py-0.5 text-[12px] text-[#3D49C7]">
                          Looks like your app
                        </span>
                      ) : null}
                    </span>
                    <span className="truncate text-[13px] text-[#6B6B6B]">
                      {row.kind === "public" ? "Public repo from URL" : row.repo.meta}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-9 shrink-0 items-center rounded-[4px] px-4 text-[13px] font-medium transition-colors",
                      flagged || row.kind === "public"
                        ? "bg-[#4B57DB] text-white group-hover:bg-[#3D49C7]"
                        : "border border-[#E5E5E0] bg-white text-[#1A1A1A] group-hover:border-[#4B57DB]",
                    )}
                  >
                    {flagged ? "Start designing" : "Start"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {notice ? (
        <p role="status" className="px-2.5 text-[13px] text-[#6B6B6B]">
          {notice}
        </p>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t-[0.5px] border-[#EFEFEC] px-2.5 pb-0.5 pt-3.5 text-[13px] text-[#6B6B6B]">
        {status?.configured ? (
          <span>
            Missing a repo?{" "}
            <button
              type="button"
              onClick={() => void connectGithub()}
              disabled={connecting}
              className={cn(footerLink, "text-[#4B57DB] hover:text-[#3D49C7] disabled:opacity-60")}
            >
              Adjust GitHub access →
            </button>
          </span>
        ) : (
          <span />
        )}
        <span>
          <button type="button" onClick={onStartBlank} className={cn(footerLink, "text-[#6B6B6B] hover:text-[#1A1A1A]")}>
            Start blank
          </button>
          {" · "}
          <button type="button" onClick={onUploadFolder} className={cn(footerLink, "text-[#6B6B6B] hover:text-[#1A1A1A]")}>
            Upload a folder
          </button>
        </span>
      </div>
    </div>
  );
}

function EmptyArea({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-center gap-2 px-4 py-10 text-[13px] text-[#6B6B6B]" role="status">
      {children}
    </div>
  );
}
