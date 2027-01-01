"use client";

import * as React from "react";
import { clearIssue, rememberResponse } from "@/lib/feedback";
import { INSTALLATION_BLOCK_MESSAGE } from "@/lib/repo/installation-access";
import { GITHUB_WAIT_MS, githubFailure } from "./useGithubConnect";

type Installation = {
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  blockedReason?: string | null;
};
type Status = { configured: boolean; connected: boolean };
type Check = {
  checking?: boolean;
  status?: Status;
  installations?: Installation[];
  error?: { message: string; code?: number };
};

async function readStatus(signal: AbortSignal) {
  const res = await fetch("/api/integrations/github/status", { cache: "no-store", signal });
  if (!res.ok || signal.aborted) return { res };
  const data = await res.json() as (Status & { installations?: Installation[] }) | null;
  if (typeof data?.configured !== "boolean" || typeof data.connected !== "boolean") return { res };
  const installations = data.installations ?? [];
  // Only display the explanations Studio supplies for paused installations.
  if (!Array.isArray(installations) || !installations.every(inst =>
    Number.isSafeInteger(inst?.installationId) && typeof inst.accountLogin === "string" &&
    (inst.accountType === "User" || inst.accountType === "Organization") &&
    (inst.repositorySelection === "all" || inst.repositorySelection === "selected") &&
    (inst.blockedReason == null || Object.values(INSTALLATION_BLOCK_MESSAGE).includes(inst.blockedReason))
  )) return { res };
  return { res, status: { configured: data.configured, connected: data.connected }, installations };
}

/** One check per mounted account. A late response cannot restore old access or start a re-sync. */
export function useGithubStatus(screen: "settings" | "canvas") {
  const [check, setCheck] = React.useState<Check>({});
  const active = React.useRef<AbortController | null>(null);
  const mounted = React.useRef(true);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const refresh = React.useCallback(async () => {
    if (!mounted.current) return;
    active.current?.abort();
    if (screen === "settings") clearIssue(screen);
    const controller = new AbortController();
    active.current = controller;
    setCheck({ checking: true });

    // Aborting fetch alone may leave a pending body read. Release both callers on time.
    const stopped = new Promise<undefined>(resolve => { controller.signal.onabort = () => resolve(undefined); });
    const timer = window.setTimeout(() => controller.abort(), GITHUB_WAIT_MS);
    try {
      const result = await Promise.race([readStatus(controller.signal).catch(() => undefined), stopped]);
      if (active.current !== controller) return;
      if (!result?.status) {
        const res = result?.res;
        if (res) rememberResponse(screen, res);
        setCheck({ error: { code: res?.status, message: githubFailure("check your GitHub connection", res) } });
        return;
      }
      setCheck({ status: result.status, installations: result.installations });
      return result.status;
    } finally {
      window.clearTimeout(timer);
      if (active.current === controller) active.current = null;
    }
  }, [screen]);

  return { ...check, refresh, dismiss: () => setCheck({}) };
}
