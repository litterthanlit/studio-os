"use client";

import * as React from "react";

export const GITHUB_WAIT_MS = 20_000;

/** GitHub and the service in front of it can send back internal details. */
export function githubFailure(step: "check your GitHub connection" | "load your GitHub repositories" | "open GitHub", res?: Response) {
  if (res?.status === 401) return "Your Studio session has ended. Sign in again to continue.";
  if (res?.status === 403) return "Studio can’t access this account. Reconnect your personal GitHub account.";
  if (res?.status === 429) {
    const seconds = Number(res.headers.get("retry-after"));
    const minutes = Math.ceil(seconds / 60);
    const wait = Number.isFinite(seconds) && seconds > 0
      ? seconds < 60 ? seconds + (seconds === 1 ? " second" : " seconds") : minutes + (minutes === 1 ? " minute" : " minutes")
      : "a few minutes";
    return `You’ve reached the GitHub request limit. Try again in ${wait}.`;
  }
  return `Studio couldn’t ${step}. ${res ? "Try again in a moment." : "Check your connection and try again."}`;
}

/**
 * Opens the read-only GitHub connect popup. `onChange` runs when the popup reports a
 * connected or pending installation, or is closed, so callers can refetch status. `returnTo` is where GitHub
 * sends the browser if the popup is blocked and the flow runs as a full-page redirect.
 * Failures come back as `error`; neutral outcomes (cancelled, pending) as `notice`.
 */
export function useGithubConnect(onChange: (result?: "connected") => void, returnTo: string = "/home") {
  const [connecting, setConnecting] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const active = React.useRef<AbortController | null>(null);
  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  });
  React.useEffect(() => () => active.current?.abort(), []);

  async function connect(onFailedResponse?: (response: Response) => void) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const finish = () => {
      if (signal.aborted) return false;
      controller.abort();
      setConnecting(false);
      setNotice(null);
      return true;
    };
    let cleanup: (() => void) | undefined;
    let deadline = window.setTimeout(() => {
      if (finish()) setError(githubFailure("open GitHub"));
    }, GITHUB_WAIT_MS);
    signal.onabort = () => {
      window.clearTimeout(deadline);
      cleanup?.();
      active.current = null;
    };
    setConnecting(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/github/install", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnTo, popup: true }),
      });
      const data = res.ok ? await res.json() : null;
      if (signal.aborted) return;
      if (typeof data?.authorizeUrl !== "string" || !data.authorizeUrl) {
        finish();
        setError(githubFailure("open GitHub", res));
        if (!res.ok) onFailedResponse?.(res);
        return;
      }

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

      setNotice("Finish connecting in the GitHub window. Close it to try again here.");
      window.clearTimeout(deadline);
      // The GitHub connection request itself expires in ten minutes.
      deadline = window.setTimeout(() => {
        if (finish()) setError("The GitHub connection expired. Close the GitHub window and try again.");
      }, 10 * 60_000);
      const onMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const payload = event.data as { type?: unknown; status?: unknown } | null;
        if (!payload || payload.type !== "studio-os:github-auth" || !finish()) return;
        if (payload.status === "connected") onChangeRef.current("connected");
        else if (payload.status === "cancelled") setNotice("GitHub wasn’t connected. You can try again.");
        else if (payload.status === "pending") {
          setNotice("GitHub is waiting for approval. Try again once access is approved.");
          onChangeRef.current();
        } else setError("Studio couldn’t connect to GitHub. Try again.");
      };
      window.addEventListener("message", onMessage);
      // GitHub's configure page does not redirect back for an existing installation, so a closed
      // popup may still mean access changed: refetch (idempotent) whenever it closes.
      const pollId = window.setInterval(() => {
        if (signal.aborted) return;
        if (!popup.closed) return;
        finish();
        onChangeRef.current();
      }, 500);
      cleanup = () => {
        window.removeEventListener("message", onMessage);
        window.clearInterval(pollId);
      };
    } catch {
      if (finish()) setError(githubFailure("open GitHub"));
    }
  }

  return { connect, connecting, notice, error };
}
