"use client";

import { useState } from "react";
import { postToEmbedHost, type CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import type { RepoComponentSummary } from "@/lib/repo/repo-types";

export function useLiveComponentSession(
  projectId: string,
  initialDecisionId: string | null,
  embedConfig?: CanvasEmbedConfig,
) {
  const source = JSON.stringify([projectId, initialDecisionId, embedConfig?.decisionSeq]);
  const [session, setSession] = useState<{
    source: string;
    decisionId: string | null;
    selectedComponent: RepoComponentSummary | null;
  }>({ source, decisionId: initialDecisionId, selectedComponent: null });

  if (session.source !== source) {
    // Includes an explicit close or a repeated host navigation after local dismissal.
    setSession({ source, decisionId: initialDecisionId, selectedComponent: null });
  }

  function select(decisionId: string | null, selectedComponent: RepoComponentSummary | null = null) {
    setSession({ source, decisionId, selectedComponent });
    if (embedConfig) return;
    const url = new URL(window.location.href);
    if (url.pathname !== "/canvas" || url.searchParams.get("project") !== projectId) return;
    if (decisionId) url.searchParams.set("decision", decisionId);
    else url.searchParams.delete("decision");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }

  return {
    ...session,
    edit: (component: RepoComponentSummary) => select(null, component),
    close: () => select(null),
    onDecisionChange: (decisionId: string | null) => select(decisionId),
    onExperimentSaved(saved: { projectId: string; decisionId: string; revision: number }) {
      const origin = embedConfig?.parentOrigin;
      if (embedConfig?.host !== "mcp-app" || !origin || origin === "*") return;
      if (saved.decisionId !== session.decisionId) return;
      postToEmbedHost({ type: "studio-os:component-saved", ...saved }, origin);
    },
  };
}
