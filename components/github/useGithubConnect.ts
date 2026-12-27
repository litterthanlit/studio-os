"use client";

import * as React from "react";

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
    setError(null);
    try {
      const res = await fetch("/api/auth/github/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnTo, popup: true }),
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
        if (payload.status === "connected") onChangeRef.current("connected");
        else if (payload.status === "cancelled") setNotice("GitHub authorization was cancelled.");
        else if (payload.status === "pending") {
          setNotice("GitHub installation is pending approval.");
          onChangeRef.current();
        } else setError("Could not complete GitHub authorization. Try again.");
      };
      window.addEventListener("message", onMessage);
      // GitHub's configure page does not redirect back for an existing installation, so a closed
      // popup may still mean access changed: refetch (idempotent) whenever it closes.
      const pollId = window.setInterval(() => {
        if (!popup.closed) return;
        finish();
        onChangeRef.current();
      }, 500);
      popupCleanupRef.current = () => {
        window.removeEventListener("message", onMessage);
        window.clearInterval(pollId);
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start GitHub connection.");
      setConnecting(false);
    }
  }

  return { connect, connecting, notice, error };
}
