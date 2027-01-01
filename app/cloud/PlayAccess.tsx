"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { GITHUB_WAIT_MS, useGithubConnect } from "@/components/github/useGithubConnect";
import { useRepoResync } from "@/components/github/useRepoResync";
import type { LinkedRepoInfo } from "@/lib/repo/repo-types";

type Match = { fullName: string; accountLogin: string; defaultBranch: string; installationId: number; id: number };
type Installation = { accountLogin: string; accountType: "User" | "Organization"; blockedReason: string | null };

// A public import can already have a SHA. Check the actual personal grant,
// including the repo selection. A popup message alone never authorizes Play.
export function PlayAccess({ projectId, slug, name, repo }: {
  projectId: string; slug: string; name: string; repo: LinkedRepoInfo;
}) {
  const [source] = useState(repo); // The parent keys this gate by project and link.
  const [check, recheck] = useState({ afterConnect: false });
  const [access, setAccess] = useState<Match | "connect" | "fork" | "failed" | "unavailable">();
  const { resync, statuses, checkSave, ready } = useRepoResync();
  const status = statuses[slug];
  const pending = status?.status === "syncing" && status.pending;
  const github = useGithubConnect((result) => {
    setAccess(undefined);
    recheck({ afterConnect: result === "connected" });
  }, "/cloud?projectId=" + encodeURIComponent(projectId));

  const sync = useEffectEvent((match: Match) => {
    void resync({ id: slug, convexProjectId: projectId, linkedRepo: {
      ...source, installationId: match.installationId, githubRepoId: match.id, defaultBranch: source.defaultBranch || match.defaultBranch,
    } }, undefined, { connected: true, configured: true, play: true });
  });

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Both lookups share one deadline, including any stalled response bodies.
    const deadline = window.setTimeout(() => {
      controller.abort();
      setAccess("failed");
    }, GITHUB_WAIT_MS);
    async function lookup() {
      const url = "/api/integrations/github/repos?q=" + encodeURIComponent(source.fullName);
      const response = await fetch(url, { signal, cache: "no-store" });
      if (signal.aborted) return;
      if (response.status === 501) return setAccess("unavailable");
      if (!response.ok) throw new Error();
      const { repos } = await response.json() as { repos: Match[] };
      if (signal.aborted) return;
      const owner = source.fullName.split("/")[0].toLowerCase();
      const match = repos.find(r => r.fullName.toLowerCase() === source.fullName.toLowerCase()
        && r.accountLogin.toLowerCase() === owner
        && (!source.githubRepoId || r.id === source.githubRepoId));
      if (match) {
        setAccess(match);
        if (check.afterConnect) sync(match);
        return;
      }
      // An empty repository search can also mean an owned repo wasn't selected.
      // Check every account, even on a fresh visit after a full-page redirect.
      const accounts = await fetch("/api/integrations/github/status", { signal, cache: "no-store" });
      if (signal.aborted) return;
      if (!accounts.ok) throw new Error();
      const { installations } = await accounts.json() as { installations: Installation[] };
      if (signal.aborted) return;
      const personal = installations.filter(i => i.accountType === "User" && !i.blockedReason);
      const owns = personal.some(i => i.accountLogin.toLowerCase() === owner);
      const organization = installations.some(i => i.accountType === "Organization" && i.accountLogin.toLowerCase() === owner);
      setAccess(organization || (personal.length > 0 && !owns) ? "fork" : "connect");
    }
    void lookup().catch(() => { if (!signal.aborted) setAccess("failed"); })
      .finally(() => window.clearTimeout(deadline));
    return () => {
      window.clearTimeout(deadline);
      controller.abort();
    };
  }, [ready, check, source]);

  const busy = github.connecting || status?.status === "syncing" || !access;
  if (access === "fork") return <main className="ce-root ce-center">
    <section className="ce-launch ce-panel">
      <h1>Play with your own copy</h1>
      <p>Play works with repositories owned by your personal GitHub account.
        Fork <strong>{source.fullName}</strong> on GitHub, then choose New project to open the fork in Studio.</p>
      <div className="ce-row">
        <a href={`https://github.com/${source.fullName.split("/").map(encodeURIComponent).join("/")}/fork`}
          target="_blank" rel="noopener noreferrer">Fork on GitHub</a>
        <a href="/home">View projects</a>
      </div>
    </section>
  </main>;
  return <main className="ce-root ce-center">
    <section className="ce-launch ce-panel">
      <h1>Open {name} in Play</h1>
      <p>Play needs access to <strong>{repo.fullName}</strong> on your personal GitHub account.
        Studio will re-sync {repo.rootPath || "this app"} and ask before running it.</p>
      <p role="status">{pending || github.error || github.notice || (status?.status === "error" ? status.error.message :
        access === "unavailable" ? "GitHub connection is unavailable on this Studio deployment." :
        access === "failed" ? "Couldn’t check GitHub access. Check your connection and try again." :
        access === "connect" && check.afterConnect ? "Choose this repository in your GitHub App settings." :
        status?.status === "synced" ? "Check access in Settings if the preview doesn’t open." : "")}</p>
      {pending ? <button className="ce-primary" onClick={() => checkSave({ id: slug, convexProjectId: projectId })}>
        Check save
      </button> : access !== "unavailable" && <button className="ce-primary" disabled={busy}
        onClick={() => {
          if (access === "connect") void github.connect();
          else { setAccess(undefined); recheck({ afterConnect: access !== "failed" }); }
        }}>
        {github.connecting ? "Waiting for GitHub…" : status?.status === "syncing" ? "Re-syncing…" :
          !access ? "Checking access…" : access === "connect" ? "Connect GitHub" :
          access === "failed" ? "Try again" : "Re-sync & open Play"}
      </button>}
      <div className="ce-row"><a href="/home">View projects</a><a href="/settings">GitHub settings</a></div>
    </section>
  </main>;
}
