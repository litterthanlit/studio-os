"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { Check, ChevronDown, Loader2, Search } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { rememberResponse } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import type { GithubRepoSummary } from "@/lib/repo/github-app";
import { BlockedInstallationNotes } from "@/components/github/BlockedInstallationNotes";
import { GITHUB_WAIT_MS, githubFailure, useGithubConnect } from "@/components/github/useGithubConnect";
import { relativeProjectTime } from "@/lib/studio-projects";
import { findInstalledRepo, parseRepoQuery, rankReposForPicker, type PickerRepo } from "@/lib/repo/repo-picker";
import { normalizeRepoKey } from "@/lib/repo/repo-types";

export type InstalledRepo = GithubRepoSummary & { installationId: number; accountLogin: string };

export type RepoPickTarget =
  | { kind: "installed"; repo: PickerRepo<InstalledRepo> }
  | { kind: "public"; fullName: string; githubConnected: boolean; githubConfigured: boolean };

type GitHubStatus = {
  configured: boolean;
  authMode?: "github-app" | "none";
  connected: boolean;
  accountLogin?: string | null;
  installations?: Array<{ installationId: number; accountLogin: string; blockedReason?: string | null }>;
};

type ListError = { message: string; missingAccounts?: string[] };

function partialList(warnings: Array<{ code: string; accountLogin: string }>): ListError | null {
  const missing = warnings.filter(w =>
    w.code === "installation_fetch_failed" || w.code === "installation_revoked" || w.code === "installation_incomplete");
  if (!missing.length) return null;
  return {
    missingAccounts: missing.map(w => w.accountLogin.toLowerCase()),
    message: missing.some(w => w.code === "installation_revoked")
      ? "GitHub access changed. Choose Adjust GitHub access to reconnect."
      : missing.some(w => w.code === "installation_incomplete")
        ? "Only some repositories are shown. Choose Adjust GitHub access to select the repositories you need."
        : "Some GitHub repositories didn’t load. Try again to see the rest.",
  };
}

const FOCUS_RING = "shell-focus";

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

type Row =
  | { key: string; kind: "public"; fullName: string }
  | { key: string; kind: "installed"; repo: PickerRepo<InstalledRepo> };

type PickerProps = {
  onPick: (target: RepoPickTarget) => void;
  onStartBlank: () => void;
  onUploadFolder: () => void;
  hintRepoKey?: string | null;
  connectedRepoKeys?: ReadonlySet<string>;
};

function requestDeadline(controller: AbortController, expired: () => void) {
  const timer = window.setTimeout(() => {
    controller.abort();
    expired();
  }, GITHUB_WAIT_MS);
  const clear = () => window.clearTimeout(timer);
  controller.signal.onabort = clear;
  return clear;
}

export function RepoPicker(props: PickerProps) {
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  // Never reuse a previous person's private results, account menu or popup.
  return <Picker key={currentUser?._id ?? String(currentUser)} {...props}
    signedOutOfStudio={convexReady && currentUser === null}
    userPending={convexReady && currentUser === undefined} />;
}

function Picker({
  onPick, onStartBlank, onUploadFolder, hintRepoKey = null, connectedRepoKeys, signedOutOfStudio, userPending,
}: PickerProps & { signedOutOfStudio: boolean; userPending: boolean }) {
  const [signInIssue, setSignInIssue] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<GitHubStatus | null>(null);
  const [statusFailed, setStatusFailed] = React.useState(false);
  const [statusError, setStatusError] = React.useState<string | null>(null);
  const [repos, setRepos] = React.useState<InstalledRepo[]>([]);
  const [reposLoading, setReposLoading] = React.useState(false);
  const [listError, setListError] = React.useState<ListError | null>(null);
  const [query, setQuery] = React.useState("");
  const [account, setAccount] = React.useState<string | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [now] = React.useState(() => Date.now());
  const inputRef = React.useRef<HTMLInputElement>(null);
  const accountButton = React.useRef<HTMLButtonElement>(null);
  const accountMenu = React.useRef<HTMLDivElement>(null);
  const rowRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const reposReqIdRef = React.useRef(0);
  const reposAbortRef = React.useRef<AbortController | null>(null);
  const statusReqIdRef = React.useRef(0);
  const statusAbortRef = React.useRef<AbortController | null>(null);

  const connected = Boolean(status?.configured && status.connected);

  React.useEffect(() => {
    if (!userPending) return;
    const timer = window.setTimeout(() => {
      setSignInIssue("Studio couldn’t confirm your account. Check your connection and sign in again.");
    }, GITHUB_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [userPending]);

  // One listing per open or access change; search filters it on the client.
  const loadRepos = React.useCallback(async () => {
    const reqId = ++reposReqIdRef.current;
    reposAbortRef.current?.abort();
    const controller = new AbortController();
    reposAbortRef.current = controller;

    setRepos([]);
    setReposLoading(true);
    setListError(null);
    const clear = requestDeadline(controller, () => {
      reposReqIdRef.current++;
      setListError({ message: githubFailure("load your GitHub repositories") });
      setReposLoading(false);
    });
    try {
      const res = await fetch("/api/integrations/github/repos", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (reqId !== reposReqIdRef.current) return;
      if (!res.ok) {
        rememberResponse("import", res);
        const message = githubFailure("load your GitHub repositories", res);
        if (res.status === 401) {
          setStatus(null);
          setSignInIssue(message);
        } else setListError({ message });
        return;
      }
      const data = await res.json();
      if (reqId !== reposReqIdRef.current) return;
      if (!Array.isArray(data?.repos)) throw new Error();
      if (Array.isArray(data.warnings)) setListError(partialList(data.warnings));
      setRepos(parseRepoList(data));
    } catch {
      if (reqId !== reposReqIdRef.current) return;
      setListError({ message: githubFailure("load your GitHub repositories") });
    } finally {
      clear();
      if (reqId === reposReqIdRef.current) {
        setReposLoading(false);
      }
    }
  }, []);

  const refreshStatus = React.useCallback(async () => {
    const reqId = ++statusReqIdRef.current;
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;

    // Access may have changed. Invalidate the old list before asking again.
    reposReqIdRef.current++;
    reposAbortRef.current?.abort();
    setRepos([]);
    setListError(null);
    setReposLoading(false);
    setAccount(null);
    setStatus(null);
    setStatusFailed(false);
    setStatusError(null);
    const fail = (res?: Response) => {
      setStatusError(githubFailure("check your GitHub connection", res));
      setStatusFailed(true);
    };
    const clear = requestDeadline(controller, () => {
      statusReqIdRef.current++;
      fail();
    });
    try {
      const res = await fetch("/api/integrations/github/status", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (reqId !== statusReqIdRef.current) return;
      if (!res.ok) {
        rememberResponse("import", res);
        if (res.status === 401) return setSignInIssue(githubFailure("check your GitHub connection", res));
        return fail(res);
      }
      const data = (await res.json()) as GitHubStatus;
      if (reqId !== statusReqIdRef.current) return;
      if (typeof data?.configured !== "boolean" || typeof data.connected !== "boolean") return fail(res);
      const next: GitHubStatus = {
        configured: Boolean(data.configured),
        authMode: data.authMode,
        connected: Boolean(data.connected),
        accountLogin: data.accountLogin ?? null,
        installations: Array.isArray(data.installations) ? data.installations : [],
      };
      setStatus(next);
      if (next.configured && next.connected) void loadRepos();
    } catch {
      if (reqId !== statusReqIdRef.current) return;
      fail();
    } finally {
      clear();
    }
  }, [loadRepos]);

  React.useEffect(() => {
    return () => {
      reposReqIdRef.current += 1;
      statusReqIdRef.current += 1;
      reposAbortRef.current?.abort();
      statusAbortRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    if (userPending || signedOutOfStudio) return;
    // Fetching GitHub status on open is the external sync this effect exists for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshStatus();
  }, [userPending, signedOutOfStudio, refreshStatus]);

  const { connect: connectGithub, connecting, notice, error: connectError } = useGithubConnect(() => void refreshStatus());

  const parsed = parseRepoQuery(query);
  const urlFullName = parsed.kind === "url" ? parsed.fullName : null;
  const searchTerm = parsed.kind === "search" ? parsed.term : "";

  const accounts = React.useMemo(() => {
    const logins = new Set<string>();
    for (const inst of status?.installations ?? []) {
      if (inst.accountLogin && !inst.blockedReason) logins.add(inst.accountLogin);
    }
    for (const r of repos) logins.add(r.accountLogin);
    if (logins.size === 0 && status?.accountLogin) logins.add(status.accountLogin);
    return [...logins];
  }, [status, repos]);

  const rows = React.useMemo((): Row[] => {
    // Pasting a link and pressing Enter must not downgrade an installed repo
    // to a public import while the account lookup is still in flight.
    if (!status || reposLoading || (listError && !listError.missingAccounts)) return [];
    if (urlFullName) {
      // A pasted URL of a repo the user already installed goes through the installation, not the public path.
      const installed = findInstalledRepo(repos, urlFullName);
      if (!installed && listError?.missingAccounts?.includes(urlFullName.split("/")[0].toLowerCase())) return [];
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
  }, [status, reposLoading, listError, urlFullName, account, repos, searchTerm, hintRepoKey, now]);

  const focusedIndex = Math.min(activeIndex, Math.max(0, rows.length - 1));

  React.useLayoutEffect(() => {
    if (accountMenuOpen) accountMenu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [accountMenuOpen]);

  function onAccountKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && accountMenuOpen) {
      event.stopPropagation();
      setAccountMenuOpen(false);
      accountButton.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (!accountMenuOpen) return setAccountMenuOpen(true);
    const buttons = Array.from(accountMenu.current!.querySelectorAll("button"));
    const index = buttons.findIndex(button => button === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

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
      if ((urlFullName || searchTerm) && selectedRow) pickRow(selectedRow);
    } else if (e.key === "ArrowDown" && rows.length > 0) {
      e.preventDefault();
      focusRow(0);
    }
  }

  function onRowKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const moves: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1 };
    if (e.key === "Enter") {
      e.preventDefault();
      pickRow(rows[index]);
    } else if (e.key in moves) {
      e.preventDefault();
      focusRow(moves[e.key]);
    }
  }

  const accountLabel = account ?? (accounts.length === 1 ? accounts[0] : "All accounts");
  const footerLink = cn("rounded-panel px-1 text-[13px] transition-colors", FOCUS_RING);

  const listAlert = connected && listError ? (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-panel bg-shell-input px-3 py-2 text-[13px] text-shell-text">
      <span>{listError.message}</span>
      <button
        type="button"
        onClick={() => void loadRepos()}
        className={cn("min-h-11 shrink-0 rounded-panel px-2 font-medium text-accent-text hover:underline", FOCUS_RING)}
      >
        Retry
      </button>
    </div>
  ) : null;

  let listBody: React.ReactNode = null;
  if (rows.length > 0) {
    listBody = null;
  } else if (signedOutOfStudio || signInIssue) {
    listBody = (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-[13px] text-shell-secondary" role={signInIssue ? "alert" : "status"}>
        <span>{signInIssue ?? "Sign in to open your repos."}</span>
        <a href="/auth/login?next=/home" className={cn("font-medium text-accent-text hover:underline", FOCUS_RING)}>
          Sign in
        </a>
      </div>
    );
  } else if (userPending || (!status && !statusFailed) || (connected && reposLoading && repos.length === 0)) {
    listBody = (
      <EmptyArea>
        <Loader2 size={16} strokeWidth={1.5} className="animate-spin text-accent motion-reduce:animate-none" aria-hidden="true" />
        <span>{userPending ? "Checking your sign-in…" : !status ? "Checking GitHub…" : "Loading your repos…"}</span>
      </EmptyArea>
    );
  } else if (statusFailed && !status) {
    listBody = (
      <div
        role="alert"
        className="flex flex-col items-center gap-3 px-4 py-10 text-center text-[13px] text-shell-secondary"
      >
        <span className="text-shell-text">{statusError}</span>
        <button
          type="button"
          onClick={() => void refreshStatus()}
          className={cn(
            "inline-flex h-9 items-center rounded-panel bg-shell-input px-3.5 text-[13px] font-medium text-shell-text transition-opacity hover:opacity-80",
            FOCUS_RING,
          )}
        >
          Retry
        </button>
      </div>
    );
  } else if (status?.configured && !status.connected) {
    listBody = (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
        <button
          type="button"
          onClick={() => void connectGithub()}
          disabled={connecting}
          className="shell-button-primary inline-flex h-11 items-center gap-2 px-5 text-[14px]"
        >
          {connecting ? (
            <Loader2 size={16} strokeWidth={1.5} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <GitHubMark className="h-4 w-4" />
          )}
          {connecting ? "Connecting to GitHub…" : "Continue with GitHub (read-only)"}
        </button>
        <p className="max-w-[420px] text-[13px] leading-relaxed text-shell-secondary">
          Studio OS only reads your repository.
        </p>
      </div>
    );
  } else if (listAlert) {
    listBody = listAlert;
  } else if (connected) {
    listBody = (
      <EmptyArea>
        <span>
          {searchTerm ? `No repos match “${query.trim()}”.` : "No repos yet. Adjust GitHub access to add some."}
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

  const selectedRow = listBody === null ? rows[focusedIndex] : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="shell-field flex h-12 items-stretch">
        {connected && accounts.length > 0 ? (
          <div
            className="relative flex"
            onKeyDown={onAccountKeyDown}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setAccountMenuOpen(false);
            }}
          >
            <button
              ref={accountButton}
              type="button"
              aria-label={`Switch GitHub account (current: ${accountLabel})`}
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              onClick={() => setAccountMenuOpen((v) => !v)}
              className={cn(
                "flex h-full items-center gap-1.5 rounded-l-panel pl-3.5 pr-2 text-[13px] font-medium text-shell-text hover:bg-shell-hover",
                FOCUS_RING,
              )}
            >
              <span className="max-w-24 truncate sm:max-w-[120px]">{accountLabel}</span>
              <ChevronDown size={14} strokeWidth={1.5} className="text-shell-secondary" aria-hidden="true" />
            </button>
            {accountMenuOpen ? (
              <div
                ref={accountMenu}
                role="menu"
                aria-label="GitHub accounts"
                className="absolute left-0 top-[calc(100%+6px)] z-10 flex min-w-[220px] flex-col surface-overlay rounded-panel py-1"
              >
                {(accounts.length > 1 ? [null, ...accounts] : accounts).map((login) => (
                  <button
                    key={login ?? "all"}
                    type="button"
                    role="menuitemradio"
                    aria-checked={accounts.length === 1 || account === login}
                    onClick={() => {
                      setAccount(login);
                      setAccountMenuOpen(false);
                      inputRef.current?.focus();
                    }}
                    className={cn("px-3 py-2.5 text-left text-[13px] text-shell-text hover:bg-shell-hover", FOCUS_RING)}
                  >
                    {login ?? "All accounts"}
                  </button>
                ))}
                <div className="my-1 border-t border-shell-hairline" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    accountButton.current?.focus();
                    void connectGithub();
                  }}
                  disabled={connecting}
                  className={cn("px-3 py-2.5 text-left text-[13px] text-accent-text hover:bg-shell-hover", FOCUS_RING)}
                >
                  Add a GitHub account
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        <label htmlFor="repo-picker-query" className="flex min-w-0 flex-1 cursor-text items-center gap-2.5 px-3.5">
          <Search size={16} strokeWidth={1.5} className="shrink-0 text-shell-secondary" aria-hidden="true" />
          <span className="sr-only">Search your repos, or paste any GitHub URL</span>
          <input
            ref={inputRef}
            id="repo-picker-query"
            type="text"
            autoFocus
            autoComplete="off"
            disabled={signedOutOfStudio || userPending || Boolean(signInIssue)}
            spellCheck={false}
            data-prevent-modal-enter="true"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onInputKeyDown}
            placeholder="Repo or URL"
            className="min-w-0 flex-1 bg-transparent text-base text-shell-text outline-none placeholder:text-shell-secondary sm:text-[14px]"
          />
        </label>
      </div>

      <p className="text-[13px] leading-relaxed text-shell-secondary">
        To edit a Next.js or Vite React app, choose your own connected GitHub repository.
        Pages behind sign-in open signed out.{" "}
        <a className="shell-focus underline underline-offset-2" href="/project-data" target="_blank" rel="noopener noreferrer">What Studio reads, runs and stores</a>
      </p>
      {listBody ?? (
        <ul aria-label="Your repositories" className="-mx-2 flex max-h-[300px] flex-col gap-0.5 overflow-y-auto p-1">
          {rows.map((row, index) => {
            const flagged = row.kind === "installed" && row.repo.looksLikeYourApp;
            const fullName = row.kind === "public" ? row.fullName : row.repo.fullName;
            const repoKey = normalizeRepoKey(fullName);
            const alreadyConnected = Boolean(repoKey && connectedRepoKeys?.has(repoKey));
            const pushed = row.kind === "installed" ? (row.repo.pushedAt ?? row.repo.updatedAt) : null;
            return (
              <li key={row.key}>
                <button
                  ref={(el) => {
                    rowRefs.current[index] = el;
                  }}
                  type="button"
                  tabIndex={index === focusedIndex ? 0 : -1}
                  title={row.kind === "public" ? "Public repo from URL" : row.repo.meta}
                  aria-pressed={index === focusedIndex}
                  onFocus={() => setActiveIndex(index)}
                  onClick={() => setActiveIndex(index)}
                  onDoubleClick={() => pickRow(row)}
                  onKeyDown={(e) => onRowKeyDown(e, index)}
                  className={cn(
                    "group flex min-h-12 w-full items-center gap-3 rounded-panel px-3 py-2 text-left transition-colors duration-(--duration-fast)",
                    index === focusedIndex ? "bg-shell-hover" : "hover:bg-shell-hover",
                    FOCUS_RING,
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-panel bg-shell-text text-[12px] font-medium text-shell-page"
                  >
                    {fullName.charAt(0).toUpperCase()}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:contents">
                    <span className="w-full min-w-0 text-[14px] wrap-anywhere text-shell-text sm:w-auto sm:flex-1">{fullName}</span>
                    {alreadyConnected || flagged || (row.kind === "installed" && row.repo.private) ? (
                      <span className="flex flex-wrap gap-2 sm:contents">
                        {alreadyConnected ? (
                          <span className="shrink-0 rounded-[6px] bg-shell-input px-2 py-0.5 text-[12px] text-shell-secondary">
                            Connected
                          </span>
                        ) : flagged ? (
                          <span className="shrink-0 rounded-[6px] bg-accent-subtle px-2 py-0.5 text-[12px] text-accent-text">
                            Suggested
                          </span>
                        ) : null}
                        {row.kind === "installed" && row.repo.private ? (
                          <span className="shrink-0 rounded-[6px] bg-shell-input px-2 py-0.5 text-[12px] text-shell-secondary">
                            <span className="sr-only">Private</span>
                            <span aria-hidden="true">Private</span>
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                  {pushed ? (
                    <span className="hidden w-14 shrink-0 text-right text-[13px] text-shell-secondary sm:block">{relativeProjectTime(pushed)}</span>
                  ) : null}
                  <span className="size-4 shrink-0 text-accent-text" aria-hidden="true">
                    {index === focusedIndex && <Check size={16} strokeWidth={2} />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {rows.length ? listAlert : null}
      <BlockedInstallationNotes
        installations={status?.installations ?? []}
        className="text-[13px] leading-relaxed text-shell-secondary"
      />

      {connectError ? (
        <p role="alert" className="text-[13px] text-shell-text">
          {connectError}
        </p>
      ) : null}

      {notice ? (
        <p role="status" className="text-[13px] text-shell-secondary">
          {notice}
        </p>
      ) : null}

      <div className="flex flex-col gap-3">
        {selectedRow ? (
          <button
            type="button"
            onClick={() => pickRow(selectedRow)}
            className="shell-button-primary h-12 w-full text-[14px]"
          >
            Continue
          </button>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-x-5 text-[13px] text-shell-secondary">
          <button type="button" onClick={onStartBlank} className={cn(footerLink, "min-h-11 underline underline-offset-2 hover:text-shell-text")}>
            Start blank
          </button>
          <button type="button" onClick={onUploadFolder} className={cn(footerLink, "min-h-11 underline underline-offset-2 hover:text-shell-text")}>
            Upload a folder
          </button>
          {status?.configured ? (
            <button
              type="button"
              onClick={() => void connectGithub()}
              disabled={connecting}
              className={cn(footerLink, "min-h-11 text-accent-text hover:underline disabled:opacity-60")}
            >
              Missing a repo? Adjust GitHub access
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function EmptyArea({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-center gap-2 px-4 py-10 text-[13px] text-shell-secondary" role="status">
      {children}
    </div>
  );
}
