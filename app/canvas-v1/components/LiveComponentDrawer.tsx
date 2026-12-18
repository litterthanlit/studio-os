"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { LiveComponentPanel } from "./LiveComponentPanel";
import type {
  BindingInventory,
  BindingScalarValue,
  ComponentAdapterStatus,
  ComponentAnnotationPin,
  ComponentVerificationStatus,
  EditScopeKind,
  SuggestedInspector,
} from "@/lib/components/live-component-types";
import type { RepoComponentSummary } from "@/lib/repo/repo-types";

type LiveComponentDrawerProps = {
  projectId: string;
  decisionId: string | null;
  selectedComponent: RepoComponentSummary | null;
  onDecisionChange: (decisionId: string | null) => void;
  onClose: () => void;
};

export function LiveComponentDrawer({
  projectId,
  decisionId,
  selectedComponent,
  onDecisionChange,
  onClose,
}: LiveComponentDrawerProps) {
  const [sourceFiles, setSourceFiles] = useState<Record<string, string>>({});
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const decision = useQuery(
    api.componentDecisions.getDecision,
    decisionId
      ? {
          projectId: projectId as Id<"projects">,
          decisionId: decisionId as Id<"componentDecisions">,
        }
      : "skip",
  );

  const saveExperimentMutation = useMutation(api.componentDecisions.saveExperiment);
  const approveDecisionMutation = useMutation(api.componentDecisions.approveDecision);
  const authorizeJobMutation = useMutation(api.componentDecisions.authorizeImplementationJob);
  const revokeJobMutation = useMutation(api.componentDecisions.revokeImplementationJob);

  // When a user clicks "Edit live" on a component in the Components browser, fetch its real source
  // via /api/agent/repo-file and open/create a verified component decision + isolated preview bundle.
  useEffect(() => {
    if (!selectedComponent || decisionId) return;
    let cancelled = false;
    (async () => {
      setStatusNote(`Loading ${selectedComponent.name} from linked repository...`);
      try {
        const fileRes = await fetch("/api/agent/repo-file", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            path: selectedComponent.filePath,
          }),
        });
        if (!fileRes.ok) {
          throw new Error(`Could not read ${selectedComponent.filePath} (HTTP ${fileRes.status})`);
        }
        const fileJson = (await fileRes.json()) as { content?: string; ref?: string; repo?: string };
        if (cancelled || !fileJson.content) return;

        const filesPayload = [{ path: selectedComponent.filePath, content: fileJson.content }];
        setSourceFiles({ [selectedComponent.filePath]: fileJson.content });

        const openRes = await fetch("/api/agent/components", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "open",
            projectId,
            repoKey: fileJson.repo || "linked/repo",
            baseSha: fileJson.ref || "HEAD",
            modulePath: selectedComponent.filePath,
            exportName: selectedComponent.name,
            repoFiles: filesPayload,
            host: "web",
          }),
        });
        const openJson = (await openRes.json()) as {
          ok?: boolean;
          decisionId?: string;
          error?: string;
        };
        if (!openRes.ok || !openJson.decisionId) {
          throw new Error(openJson.error || "Could not open live component decision");
        }
        if (!cancelled) {
          onDecisionChange(openJson.decisionId);
          setStatusNote(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : "Failed to load component");
          setStatusNote(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedComponent, decisionId, projectId, onDecisionChange]);

  // Build isolated live preview bundle whenever we have real source files + an active decision.
  useEffect(() => {
    if (!decision) return;
    const entries = Object.entries(sourceFiles).map(([path, content]) => ({ path, content }));
    if (entries.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/agent/components/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            files: entries,
            modulePath: decision.modulePath,
            exportName: decision.exportName,
            context: (decision.inventory as BindingInventory)?.context ?? {},
          }),
        });
        const json = (await res.json()) as { ok?: boolean; html?: string; error?: string };
        if (!cancelled) {
          if (json.ok && json.html) {
            setPreviewHtml(json.html);
            setPreviewError(null);
          } else {
            setPreviewHtml(null);
            setPreviewError(json.error || "Isolated preview unavailable");
          }
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewHtml(null);
          setPreviewError(err instanceof Error ? err.message : "Preview request failed");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [decision, sourceFiles]);

  const handleRequestAiControls = useCallback(
    async (intent: string): Promise<SuggestedInspector | null> => {
      if (!decision?.inventory) return null;
      const res = await fetch("/api/agent/components", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "suggest_controls",
          inventory: decision.inventory,
          intent,
        }),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { suggested?: SuggestedInspector };
      return json.suggested ?? null;
    },
    [decision?.inventory],
  );

  if (!decisionId && !selectedComponent) return null;

  const latestJob = decision?.jobs?.[0];

  return (
    <aside
      aria-label="Live component inspector drawer"
      className="fixed top-14 right-4 z-40 max-h-[calc(100vh-5rem)] w-[420px] max-w-[calc(100vw-2rem)] overflow-y-auto shadow-lg"
    >
      {decision ? (
        <LiveComponentPanel
          inventory={decision.inventory as BindingInventory}
          sourceFiles={sourceFiles}
          adapterStatus={decision.adapterStatus as ComponentAdapterStatus}
          previewHtml={previewHtml}
          previewError={previewError}
          initialIntent={decision.lastIntent ?? ""}
          initialSuggested={(decision.lastSuggested as SuggestedInspector | null) ?? null}
          initialScope={decision.workingScope as EditScopeKind}
          initialValues={decision.workingValues as Record<string, BindingScalarValue>}
          annotations={decision.annotations as ComponentAnnotationPin[]}
          decisionId={String(decision.decisionId)}
          revision={decision.revision}
          approvalId={decision.currentApprovalId}
          approvalHash={decision.currentApprovalHash}
          jobState={latestJob?.state}
          verificationStatus={
            (latestJob?.verificationStatus as ComponentVerificationStatus | undefined) ?? "unverified"
          }
          resumeUrl={
            typeof window !== "undefined"
              ? `${window.location.origin}/projects/${projectId}?decision=${decision.decisionId}`
              : undefined
          }
          onRequestAiControls={handleRequestAiControls}
          onSaveExperiment={async (payload) => {
            await saveExperimentMutation({
              projectId: projectId as Id<"projects">,
              decisionId: decision.decisionId as Id<"componentDecisions">,
              expectedRevision: decision.revision,
              inventoryHash: decision.inventoryHash,
              values: payload.values,
              scope: payload.scope,
              ...(payload.alternativeLabel
                ? { alternativeId: "B", alternativeLabel: payload.alternativeLabel }
                : {}),
              ...(payload.annotation ? { annotation: { text: payload.annotation } } : {}),
              requestId: `web-${Date.now()}`,
              host: "web",
            });
          }}
          onApproveTarget={async (payload) => {
            await approveDecisionMutation({
              projectId: projectId as Id<"projects">,
              decisionId: decision.decisionId as Id<"componentDecisions">,
              expectedRevision: decision.revision,
              inventoryHash: decision.inventoryHash,
              targetFiles: payload.targetFiles,
              ...(payload.callSiteMatcher ? { callSiteMatcher: payload.callSiteMatcher } : {}),
            });
          }}
          onAuthorizeCloudJob={async (executor) => {
            if (!decision.currentApprovalId || !decision.currentApprovalHash) return;
            await authorizeJobMutation({
              projectId: projectId as Id<"projects">,
              decisionId: decision.decisionId as Id<"componentDecisions">,
              approvalId: decision.currentApprovalId,
              approvalHash: decision.currentApprovalHash,
              executor,
              idempotencyKey: `web-job-${decision.currentApprovalHash.slice(0, 12)}-${Date.now()}`,
            });
          }}
          onRevokeCloudJob={async () => {
            if (!latestJob?.jobId) return;
            await revokeJobMutation({
              projectId: projectId as Id<"projects">,
              jobId: latestJob.jobId as Id<"componentJobs">,
              reason: "Revoked from Studio OS canvas",
            });
          }}
          onClose={onClose}
        />
      ) : (
        <div className="rounded-panel border border-neutral-200 bg-white p-4 text-xs text-neutral-700 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-neutral-900">
              {selectedComponent?.name ?? "Resuming live component decision"}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-neutral-200 px-2 py-0.5 text-[11px]"
            >
              Close
            </button>
          </div>
          <p className="text-neutral-500">
            {previewError || statusNote || "Loading decision state from Convex..."}
          </p>
        </div>
      )}
    </aside>
  );
}
