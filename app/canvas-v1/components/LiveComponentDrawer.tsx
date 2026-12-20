"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { LiveComponentPanel } from "./LiveComponentPanel";
import { computePreviewOverrides } from "@/lib/components/live-component-controls";
import { hasPreparedIntent, parseCallSiteInstance } from "@/lib/components/verification-contract";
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

type RepoFileApiEntry = {
  path?: string;
  content?: string;
  truncated?: boolean;
  error?: string;
};

type RepoFileApiResponse = {
  projectId?: string;
  fullName?: string;
  rootPath?: string | null;
  ref?: string;
  files?: RepoFileApiEntry[];
  /** Legacy compatibility aliases if ever supplied by older stubs. */
  repo?: string;
  content?: string;
  error?: string;
};

function normalizeSlash(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "");
}

function parseRepoFilesResponse(
  fileJson: RepoFileApiResponse,
  primaryPath: string,
): {
  ok: true;
  repoKey: string;
  rootPath: string | null;
  ref: string;
  filesMap: Record<string, string>;
  filesList: Array<{ path: string; content: string }>;
  warnings: string[];
} | {
  ok: false;
  error: string;
} {
  const repoKey =
    (typeof fileJson.fullName === "string" && fileJson.fullName.trim()) ||
    (typeof fileJson.repo === "string" && fileJson.repo.trim()) ||
    "linked/repo";
  const rootPath =
    typeof fileJson.rootPath === "string" && fileJson.rootPath.trim()
      ? normalizeSlash(fileJson.rootPath.trim())
      : null;
  const ref =
    (typeof fileJson.ref === "string" && fileJson.ref.trim()) || "HEAD";

  const filesMap: Record<string, string> = {};
  const warnings: string[] = [];
  const normPrimary = normalizeSlash(primaryPath);

  if (Array.isArray(fileJson.files) && fileJson.files.length > 0) {
    let primaryError: string | null = null;
    for (const entry of fileJson.files) {
      const entryPath = typeof entry.path === "string" ? normalizeSlash(entry.path) : "";
      if (!entryPath) continue;
      if (typeof entry.error === "string" && entry.error.trim()) {
        if (entryPath === normPrimary) {
          primaryError = `${entryPath}: ${entry.error}`;
        } else {
          warnings.push(`${entryPath}: ${entry.error}`);
        }
        continue;
      }
      if (typeof entry.content === "string") {
        filesMap[entryPath] = entry.content;
      }
    }
    if (primaryError) {
      return { ok: false, error: primaryError };
    }
    if (!(normPrimary in filesMap)) {
      return {
        ok: false,
        error: `Repository file response did not include readable content for ${primaryPath}.`,
      };
    }
  } else if (typeof fileJson.content === "string") {
    filesMap[normPrimary] = fileJson.content;
  } else {
    return {
      ok: false,
      error: fileJson.error || `Could not read ${primaryPath} from repository.`,
    };
  }

  const filesList = Object.entries(filesMap).map(([path, content]) => ({ path, content }));
  return { ok: true, repoKey, rootPath, ref, filesMap, filesList, warnings };
}

type WorkspacePrepStepView = {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  detail?: string;
};

type WorkspacePreparationView = {
  state: "queued" | "fetching_source" | "installing_dependencies" | "discovering_components" | "ready" | "failed";
  progressPct: number;
  stepMessage: string;
  steps?: WorkspacePrepStepView[];
  stack?: string;
  componentCount?: number;
  stylePaths?: string[];
  discoveredProviders?: string[];
  attemptCount?: number;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  retryable?: boolean;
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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [preparingWorkspace, setPreparingWorkspace] = useState(false);
  const [workspacePrep, setWorkspacePrep] = useState<WorkspacePreparationView | null>(null);
  const [approvalFailure, setApprovalFailure] = useState<{ key: string; message: string } | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [retryCounter, setRetryCounter] = useState(0);
  const lastPreviewBuildKeyRef = useRef<string | null>(null);
  const autoProvisionedKeysRef = useRef<Set<string>>(new Set());

  const decision = useQuery(
    api.componentDecisions.getDecision,
    decisionId
      ? {
          projectId: projectId as Id<"projects">,
          decisionId: decisionId as Id<"componentDecisions">,
        }
      : "skip",
  );

  const approvalReady = hasPreparedIntent(decision?.currentApprovalManifest?.producerMetadata);
  const approvalKey = `${decisionId}:${decision?.revision}`;
  const approvalError = approvalFailure?.key === approvalKey ? approvalFailure.message : null;

  const saveExperimentMutation = useMutation(api.componentDecisions.saveExperiment);
  const approveDecisionMutation = useMutation(api.componentDecisions.approveDecision);
  const authorizeJobMutation = useMutation(api.componentDecisions.authorizeImplementationJob);
  const revokeJobMutation = useMutation(api.componentDecisions.revokeImplementationJob);

  const runWorkspacePreparation = useCallback(
    async (opts?: { forceRetry?: boolean; repoKey?: string; baseSha?: string; packageRoot?: string; modulePath?: string; exportName?: string }) => {
      const repoKey = opts?.repoKey ?? decision?.repoKey ?? "";
      const baseSha = opts?.baseSha ?? decision?.baseSha ?? "";
      const packageRoot = opts?.packageRoot ?? decision?.packageRoot ?? "";
      const modulePath = opts?.modulePath ?? decision?.modulePath;
      const exportName = opts?.exportName ?? decision?.exportName;
      if (!repoKey || !/^[0-9a-f]{40}$/i.test(baseSha)) return false;

      setPreparingWorkspace(true);
      setWorkspacePrep({
        state: "fetching_source",
        progressPct: 15,
        stepMessage: `Provisioning ${repoKey}@${baseSha.slice(0, 7)} from empty cache…`,
        steps: [
          { id: "fetching_source", label: "Fetch pinned repository revision", status: "running" },
          { id: "installing_dependencies", label: "Install isolated dependencies (--ignore-scripts)", status: "pending" },
          { id: "discovering_components", label: "Discover components, styles & providers", status: "pending" },
        ],
      });
      try {
        const res = await fetch("/api/agent/components", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "prepare_workspace",
            projectId,
            repoKey,
            baseSha,
            packageRoot,
            ...(modulePath ? { modulePath } : {}),
            ...(exportName ? { exportName } : {}),
            ...(opts?.forceRetry ? { forceRetry: true } : {}),
          }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          error?: string;
          retryable?: boolean;
          preparation?: WorkspacePreparationView;
        };
        if (json.preparation) {
          setWorkspacePrep(json.preparation);
        }
        if (!res.ok || !json.ok) {
          setWorkspacePrep((prev) => ({
            ...(prev ?? { state: "failed", progressPct: 0, stepMessage: json.error || "Workspace preparation failed." }),
            state: "failed",
            stepMessage: json.error || "Workspace preparation failed.",
            lastErrorCode: json.code || "WORKSPACE_PREPARATION_FAILED",
            lastErrorMessage: json.error || `Workspace preparation failed (HTTP ${res.status})`,
            retryable: json.retryable ?? true,
          }));
          return false;
        }
        lastPreviewBuildKeyRef.current = null;
        setPreviewError(null);
        setLoadError(null);
        setRetryCounter((n) => n + 1);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Workspace preparation request failed";
        setWorkspacePrep({
          state: "failed",
          progressPct: 0,
          stepMessage: msg,
          lastErrorCode: "NETWORK_ERROR",
          lastErrorMessage: msg,
          retryable: true,
        });
        return false;
      } finally {
        setPreparingWorkspace(false);
      }
    },
    [decision, projectId],
  );

  // Reset loaded files/preview when switching to a different decision.
  const prevDecisionIdRef = useRef<string | null>(decisionId);
  useEffect(() => {
    if (prevDecisionIdRef.current && decisionId && prevDecisionIdRef.current !== decisionId) {
      setSourceFiles({});
      setPreviewHtml(null);
      setPreviewError(null);
      setLoadError(null);
      lastPreviewBuildKeyRef.current = null;
    }
    prevDecisionIdRef.current = decisionId;
  }, [decisionId]);

  // 1) Open flow: user clicked "Edit live" on a component in the Components browser.
  useEffect(() => {
    if (!selectedComponent || decisionId) return;
    let cancelled = false;
    (async () => {
      setLoadError(null);
      setPreviewError(null);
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
        const fileJson = (await fileRes.json().catch(() => ({}))) as RepoFileApiResponse;
        if (!fileRes.ok) {
          throw new Error(
            fileJson.error || `Could not read ${selectedComponent.filePath} (HTTP ${fileRes.status})`,
          );
        }
        const parsed = parseRepoFilesResponse(fileJson, selectedComponent.filePath);
        if (!parsed.ok) {
          throw new Error(parsed.error);
        }
        if (cancelled) return;

        setSourceFiles(parsed.filesMap);

        const openRes = await fetch("/api/agent/components", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "open",
            projectId,
            repoKey: parsed.repoKey,
            ...(parsed.rootPath ? { packageRoot: parsed.rootPath } : {}),
            baseSha: parsed.ref,
            modulePath: normalizeSlash(selectedComponent.filePath),
            exportName: selectedComponent.name,
            repoFiles: parsed.filesList,
            host: "web",
          }),
        });
        const openJson = (await openRes.json().catch(() => ({}))) as {
          ok?: boolean;
          decisionId?: string;
          workspaceFiles?: Array<{ path: string; content: string }>;
          error?: string;
        };
        if (!openRes.ok || !openJson.decisionId) {
          throw new Error(openJson.error || "Could not open live component decision");
        }
        if (!cancelled) {
          if (Array.isArray(openJson.workspaceFiles) && openJson.workspaceFiles.length > 0) {
            setSourceFiles((prev) => {
              const merged = { ...prev };
              for (const wf of openJson.workspaceFiles!) {
                if (wf.path && typeof wf.content === "string") {
                  merged[normalizeSlash(wf.path)] = wf.content;
                }
              }
              return merged;
            });
          }
          onDecisionChange(openJson.decisionId);
          setStatusNote(null);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "Failed to load component";
          setLoadError(msg);
          setPreviewError(msg);
          setStatusNote(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedComponent, decisionId, projectId, onDecisionChange, retryCounter]);

  // 2) Fresh resume flow: decision loaded from Convex, fetch pinned source files at decision.baseSha.
  const decisionModulePath = decision?.modulePath ? normalizeSlash(decision.modulePath) : null;
  const hasPrimarySource = decisionModulePath ? Boolean(sourceFiles[decisionModulePath]) : false;

  useEffect(() => {
    if (!decision || !decisionModulePath || hasPrimarySource) return;
    let cancelled = false;
    (async () => {
      setLoadError(null);
      setStatusNote(`Restoring ${decision.exportName} at ${decision.baseSha.slice(0, 7)}...`);
      try {
        const inventory = decision.inventory as BindingInventory | undefined;
        const candidatePaths = new Set<string>([decisionModulePath]);
        if (inventory?.sourceTargets) {
          for (const st of inventory.sourceTargets) {
            if (st.filePath) candidatePaths.add(normalizeSlash(st.filePath));
          }
        }
        if (inventory?.bindings) {
          for (const b of inventory.bindings) {
            for (const s of b.scopes ?? []) {
              if (s.targetFile && candidatePaths.size < 12) {
                candidatePaths.add(normalizeSlash(s.targetFile));
              }
            }
          }
          for (const b of inventory.bindings) {
            if (b.sourceFile && candidatePaths.size < 12) {
              candidatePaths.add(normalizeSlash(b.sourceFile));
            }
          }
        }
        const pathsToFetch = [...candidatePaths].slice(0, 12);
        const fileRes = await fetch("/api/agent/repo-file", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            path: decisionModulePath,
            paths: pathsToFetch,
            ...(decision.baseSha && decision.baseSha !== "HEAD" ? { ref: decision.baseSha } : {}),
          }),
        });
        const fileJson = (await fileRes.json().catch(() => ({}))) as RepoFileApiResponse;
        if (!fileRes.ok) {
          throw new Error(
            fileJson.error ||
              `Could not restore ${decisionModulePath} at ${decision.baseSha.slice(0, 7)} (HTTP ${fileRes.status})`,
          );
        }
        const parsed = parseRepoFilesResponse(fileJson, decisionModulePath);
        if (!parsed.ok) {
          throw new Error(parsed.error);
        }
        if (!cancelled) {
          setSourceFiles((prev) => ({ ...prev, ...parsed.filesMap }));
          setStatusNote(null);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "Failed to restore pinned component files";
          setLoadError(msg);
          setPreviewError(msg);
          setStatusNote(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [decision, decisionModulePath, hasPrimarySource, projectId, retryCounter]);

  const sourceFilesKey = useMemo(
    () =>
      Object.keys(sourceFiles)
        .sort()
        .map((k) => `${k}:${sourceFiles[k]!.length}`)
        .join("|"),
    [sourceFiles],
  );

  // 3) Build isolated live preview bundle once source files + decision are ready,
  // embedding saved workingValues on frame 1 so initial paint matches saved state.
  useEffect(() => {
    if (!decision || !sourceFilesKey) return;
    const entries = Object.entries(sourceFiles).map(([path, content]) => ({ path, content }));
    if (entries.length === 0) return;

    const inventory = decision.inventory as BindingInventory;
    const contextKey = JSON.stringify(inventory?.context ?? {});
    const buildKey = `${String(decision.decisionId)}::${decision.modulePath}::${decision.exportName}::${contextKey}::${sourceFilesKey}::${retryCounter}`;
    if (lastPreviewBuildKeyRef.current === buildKey) return;
    lastPreviewBuildKeyRef.current = buildKey;

    const savedValues = (decision.workingValues ?? {}) as Record<string, BindingScalarValue>;
    const initialOverrides = computePreviewOverrides(inventory, savedValues);
    const savedMatcher =
      decision.workingCallSiteMatcher ?? decision.currentApprovalManifest?.callSiteMatcher;
    const initialInstance = parseCallSiteInstance(savedMatcher);

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/agent/components/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            repoKey: decision.repoKey,
            baseSha: decision.baseSha,
            files: entries,
            modulePath: decision.modulePath,
            exportName: decision.exportName,
            packageRoot: decision.packageRoot,
            context: inventory?.context ?? {},
            initialProps: { ...initialInstance.props, ...initialOverrides.props },
            initialCssVars: initialOverrides.cssVars,
            ...(initialInstance.childrenText ? { childrenText: initialInstance.childrenText } : {}),
          }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          html?: string;
          code?: string;
          error?: string;
        };
        if (!cancelled) {
          if (json.ok && json.html) {
            setPreviewHtml(json.html);
            setPreviewError(null);
          } else {
            setPreviewHtml(null);
            setPreviewError(json.error || "Isolated preview unavailable");
            const autoKey = `${decision.repoKey}@${decision.baseSha}:${decision.packageRoot}`;
            if (
              json.code === "SERVER_CHECKOUT_UNAVAILABLE" &&
              !autoProvisionedKeysRef.current.has(autoKey)
            ) {
              autoProvisionedKeysRef.current.add(autoKey);
              void runWorkspacePreparation({
                repoKey: decision.repoKey,
                baseSha: decision.baseSha,
                packageRoot: decision.packageRoot,
                modulePath: decision.modulePath,
                exportName: decision.exportName,
              });
            }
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
  }, [decision, projectId, sourceFiles, sourceFilesKey, retryCounter, runWorkspacePreparation]);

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
    [decision],
  );

  const handleChangeContext = useCallback(
    async (nextContext: Record<string, string>) => {
      if (!decision) return;
      const entries = Object.entries(sourceFiles).map(([path, content]) => ({ path, content }));
      setStatusNote("Updating component context...");
      try {
        const res = await fetch("/api/agent/components", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "open",
            projectId,
            decisionId: decision.decisionId,
            repoKey: decision.repoKey,
            packageRoot: decision.packageRoot,
            baseSha: decision.baseSha,
            modulePath: decision.modulePath,
            exportName: decision.exportName,
            context: nextContext,
            repoFiles: entries,
            host: "web",
          }),
        });
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Failed to switch context (HTTP ${res.status})`);
        }
        lastPreviewBuildKeyRef.current = null;
        setRetryCounter((n) => n + 1);
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : "Failed to switch context");
      } finally {
        setStatusNote(null);
      }
    },
    [decision, projectId, sourceFiles],
  );

  if (!decisionId && !selectedComponent) return null;

  const latestJob = decision?.jobs?.[0];

  return (
    <aside
      aria-label="Live component inspector drawer"
      className="fixed top-14 right-4 z-40 max-h-[calc(100vh-5rem)] w-[420px] max-w-[calc(100vw-2rem)] overflow-y-auto shadow-lg"
    >
      {workspacePrep && (workspacePrep.state !== "ready" || preparingWorkspace) ? (
        <div
          data-testid="workspace-preparation-banner"
          className={`mb-2 rounded-panel border p-3 text-xs space-y-2 ${
            workspacePrep.state === "failed"
              ? "border-red-200 bg-red-50 text-red-900"
              : "border-neutral-200 bg-white text-neutral-800"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {workspacePrep.state === "failed"
                ? "Workspace setup failed"
                : "Preparing isolated repository workspace…"}
            </span>
            <span className="tabular-nums text-[11px] text-neutral-500">
              {workspacePrep.progressPct}%
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200">
            <div
              className={`h-full transition-all ${
                workspacePrep.state === "failed" ? "bg-red-600" : "bg-neutral-900"
              }`}
              style={{ width: `${Math.max(4, Math.min(100, workspacePrep.progressPct))}%` }}
            />
          </div>
          <p className="text-[11px]">
            {workspacePrep.lastErrorCode ? `[${workspacePrep.lastErrorCode}] ` : ""}
            {workspacePrep.lastErrorMessage || workspacePrep.stepMessage}
          </p>
          {workspacePrep.steps && workspacePrep.steps.length > 0 ? (
            <ul className="space-y-1 text-[11px] text-neutral-600">
              {workspacePrep.steps.map((step) => (
                <li key={step.id} className="flex items-center justify-between gap-2">
                  <span>{step.label}</span>
                  <span className="font-mono text-[10px] uppercase">
                    {step.status}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {workspacePrep.state === "failed" && workspacePrep.retryable !== false ? (
            <button
              type="button"
              disabled={preparingWorkspace}
              onClick={() => void runWorkspacePreparation({ forceRetry: true })}
              className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-800 hover:bg-red-50 disabled:opacity-50"
            >
              {preparingWorkspace ? "Retrying setup…" : "Retry workspace setup"}
            </button>
          ) : null}
        </div>
      ) : null}
      {decision ? (
        <LiveComponentPanel
          inventory={decision.inventory as BindingInventory}
          sourceFiles={sourceFiles}
          adapterStatus={decision.adapterStatus as ComponentAdapterStatus}
          previewHtml={previewHtml}
          previewError={previewError || loadError}
          initialIntent={decision.lastIntent ?? ""}
          initialSuggested={(decision.lastSuggested as SuggestedInspector | null) ?? null}
          initialScope={decision.workingScope as EditScopeKind}
          initialValues={decision.workingValues as Record<string, BindingScalarValue>}
          callSiteMatcher={
            decision.workingCallSiteMatcher ?? decision.currentApprovalManifest?.callSiteMatcher
          }
          approvedCallSiteMatcher={decision.currentApprovalManifest?.callSiteMatcher}
          approvedScope={decision.currentApprovalManifest?.scope as EditScopeKind | undefined}
          approvedRevision={decision.currentApprovalManifest?.revision}
          annotations={decision.annotations as ComponentAnnotationPin[]}
          decisionId={String(decision.decisionId)}
          revision={decision.revision}
          approvalId={decision.currentApprovalId}
          approvalHash={decision.currentApprovalHash}
          approvalReady={approvalReady}
          preparing={preparing}
          approvalError={approvalError}
          jobState={latestJob?.state}
          patchDigest={latestJob?.patchDigest}
          verificationStatus={
            (latestJob?.verificationStatus as ComponentVerificationStatus | undefined) ?? "unverified"
          }
          resumeUrl={
            typeof window !== "undefined"
              ? `${window.location.origin}/projects/${projectId}?decision=${decision.decisionId}`
              : undefined
          }
          onRetryLoad={() => {
            lastPreviewBuildKeyRef.current = null;
            setLoadError(null);
            setPreviewError(null);
            setRetryCounter((n) => n + 1);
          }}
          onRequestAiControls={handleRequestAiControls}
          onSaveExperiment={async (payload) => {
            await saveExperimentMutation({
              projectId: projectId as Id<"projects">,
              decisionId: decision.decisionId as Id<"componentDecisions">,
              expectedRevision: decision.revision,
              inventoryHash: decision.inventoryHash,
              values: payload.values,
              scope: payload.scope,
              ...(payload.callSiteMatcher ? { callSiteMatcher: payload.callSiteMatcher } : {}),
              ...(payload.alternativeLabel
                ? { alternativeId: "B", alternativeLabel: payload.alternativeLabel }
                : {}),
              ...(payload.annotation ? { annotation: { text: payload.annotation } } : {}),
              requestId: `web-${decision.revision}-${Date.now()}`,
              host: "web",
            });
          }}
          onApproveTarget={async (payload) => {
            setPreparing(true);
            setApprovalFailure(null);
            try {
              const prepRes = await fetch("/api/agent/components", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "prepare_approval",
                  projectId,
                  decisionId: decision.decisionId,
                  expectedRevision: decision.revision,
                  inventoryHash: decision.inventoryHash,
                  targetFiles: payload.targetFiles,
                  ...(payload.callSiteMatcher ? { callSiteMatcher: payload.callSiteMatcher } : {}),
                }),
              });
              const prepJson = (await prepRes.json().catch(() => ({}))) as {
                ok?: boolean;
                error?: string;
                preparationId?: string;
                status?: "ready" | "blocked";
                blockers?: Array<{ code: string; message: string }>;
              };
              if (!prepRes.ok || !prepJson.ok || !prepJson.preparationId) {
                throw new Error(
                  prepJson.error || `Pre-approval verification preparation failed (HTTP ${prepRes.status})`,
                );
              }
              if (prepJson.status !== "ready" || prepJson.blockers?.length) {
                throw new Error(prepJson.blockers?.map((b) => b.message).join(" ") ||
                  "Verification could not be prepared for this selection.");
              }
              await approveDecisionMutation({
                projectId: projectId as Id<"projects">,
                decisionId: decision.decisionId as Id<"componentDecisions">,
                expectedRevision: decision.revision,
                inventoryHash: decision.inventoryHash,
                targetFiles: payload.targetFiles,
                preparationId: prepJson.preparationId as Id<"componentApprovalPreparations">,
                ...(payload.callSiteMatcher ? { callSiteMatcher: payload.callSiteMatcher } : {}),
                ...(payload.siblingCallSites && payload.siblingCallSites.length > 0
                  ? { siblingCallSites: payload.siblingCallSites }
                  : {}),
              });
            } catch (error) {
              setApprovalFailure({
                key: approvalKey,
                message: error instanceof Error ? error.message : "Could not approve this target.",
              });
            } finally {
              setPreparing(false);
            }
          }}
          onAuthorizeCloudJob={async (executor) => {
            if (!approvalReady || preparing || approvalError || !decision.currentApprovalId || !decision.currentApprovalHash) return;
            await authorizeJobMutation({
              projectId: projectId as Id<"projects">,
              decisionId: decision.decisionId as Id<"componentDecisions">,
              approvalId: decision.currentApprovalId,
              approvalHash: decision.currentApprovalHash,
              executor,
              idempotencyKey: `web-job-${decision.currentApprovalHash.slice(0, 16)}`,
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
          onChangeContext={handleChangeContext}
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
          <p className={loadError ? "text-red-700" : "text-neutral-500"}>
            {loadError || previewError || statusNote || "Loading decision state from Convex..."}
          </p>
          {loadError ? (
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                setPreviewError(null);
                setRetryCounter((n) => n + 1);
              }}
              className="rounded-md border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-800 hover:bg-neutral-50"
            >
              Retry loading component
            </button>
          ) : null}
        </div>
      )}
    </aside>
  );
}
