"use client";

import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { LiveComponentPanel } from "./LiveComponentPanel";
import {
  PreparationError,
  requestComponent,
  type ApproximateTheme,
} from "@/lib/components/component-preparation-client";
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
import type { CanvasEmbedConfig } from "@/lib/embed/embed-bridge";
import type { RepoComponentSummary } from "@/lib/repo/repo-types";

type LiveComponentDrawerProps = {
  projectId: string;
  decisionId: string | null;
  selectedComponent: RepoComponentSummary | null;
  onDecisionChange: (decisionId: string | null) => void;
  onClose: () => void;
  embedConfig?: CanvasEmbedConfig;
  onExperimentSaved?: (saved: { projectId: string; decisionId: string; revision: number }) => void;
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

type OpenedComponent = {
  projectId: string;
  decisionId: string;
  files: Record<string, string>;
  approximateTheme?: ApproximateTheme;
};

export function LiveComponentDrawer(props: LiveComponentDrawerProps) {
  const [opened, setOpened] = useState<OpenedComponent | null>(null);
  const { projectId, decisionId, selectedComponent } = props;
  if (!decisionId && !selectedComponent) return null;

  // Switching targets unmounts the previous request and its iframe. Hand off
  // only the source files returned for the exact decision we just opened.
  const key = decisionId
    ? [projectId, decisionId]
    : [projectId, selectedComponent?.filePath, selectedComponent?.name];
  return (
    <ComponentSession
      key={JSON.stringify(key)}
      {...props}
      opened={opened?.projectId === projectId && opened.decisionId === decisionId ? opened : null}
      onOpened={setOpened}
    />
  );
}

function ComponentSession({
  projectId,
  decisionId,
  selectedComponent,
  onDecisionChange,
  onClose,
  embedConfig,
  onExperimentSaved,
  opened,
  onOpened,
}: LiveComponentDrawerProps & {
  opened: OpenedComponent | null;
  onOpened: (component: OpenedComponent) => void;
}) {
  const [sourceFiles, setSourceFiles] = useState<Record<string, string>>(opened?.files ?? {});
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<PreparationError | null>(null);
  const [approximateTheme, setApproximateTheme] = useState(opened?.approximateTheme);
  const [preparing, setPreparing] = useState(false);
  const [approvalFailure, setApprovalFailure] = useState<{ key: string; message: string } | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [retryCounter, setRetryCounter] = useState(0);
  const retryPreview = useRef(false);
  const [contextRequest, setContextRequest] = useState<{
    values: Record<string, string>;
    retry?: boolean;
  } | null>(null);

  function fail(error: unknown) {
    setStatusNote(null);
    setLoadError(error instanceof PreparationError
      ? error
      : new PreparationError(error instanceof Error ? error.message : "Could not load component.", true));
  }

  function retry() {
    setLoadError(null);
    if (contextRequest) {
      setContextRequest({ ...contextRequest, retry: true });
    } else {
      retryPreview.current = Boolean(previewKey);
      setRetryCounter((n) => n + 1);
    }
  }

  const decision = useQuery(
    api.componentDecisions.getDecision,
    decisionId
      ? {
          projectId: projectId as Id<"projects">,
          decisionId: decisionId as Id<"componentDecisions">,
        }
      : "skip",
  );

  const host = embedConfig?.host ?? "web";
  // A mutation may resolve after this frame is closed, navigated to a new
  // decision, or attached to a different host. Never notify a stale session.
  const activeSession = useRef<object | null>(null);
  useLayoutEffect(() => {
    activeSession.current = {};
    return () => { activeSession.current = null; };
  }, [projectId, decisionId, host, embedConfig?.parentOrigin, embedConfig?.decisionSeq]);

  const approvalReady = hasPreparedIntent(decision?.currentApprovalManifest?.producerMetadata);
  const approvalKey = `${decisionId}:${decision?.revision}`;
  const approvalError = approvalFailure?.key === approvalKey ? approvalFailure.message : null;

  const saveExperimentMutation = useMutation(api.componentDecisions.saveExperiment);
  const approveDecisionMutation = useMutation(api.componentDecisions.approveDecision);
  const authorizeJobMutation = useMutation(api.componentDecisions.authorizeImplementationJob);
  const revokeJobMutation = useMutation(api.componentDecisions.revokeImplementationJob);

  const finishOpening = useEffectEvent((component: OpenedComponent) => {
    onOpened(component);
    onDecisionChange(component.decisionId);
  });

  // Preserve the single-file path for local previews. When the source file
  // is unavailable, the server can discover it in the authorized checkout.
  const filePath = selectedComponent?.filePath;
  const name = selectedComponent?.name;
  useEffect(() => {
    if (!filePath || !name || decisionId) return;
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      setStatusNote(`Loading ${name} from the linked repository…`);
      try {
        const response = await fetch("/api/agent/repo-file", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          body: JSON.stringify({ projectId, path: filePath }),
        });
        const source = (await response.json().catch(() => ({}))) as RepoFileApiResponse;
        if ([401, 403, 429].includes(response.status)) {
          throw new Error(source.error || `Could not read ${filePath} (HTTP ${response.status})`);
        }
        const parsed = parseRepoFilesResponse(source, filePath);
        const local = response.ok && parsed.ok && !source.files?.some((entry) => entry.truncated)
          ? parsed
          : null;
        const result = await requestComponent("/api/agent/components", {
          action: "open",
          projectId,
          ...(local ? {
            repoKey: local.repoKey,
            ...(local.rootPath ? { packageRoot: local.rootPath } : {}),
            baseSha: local.ref,
            repoFiles: local.filesList,
          } : {}),
          modulePath: normalizeSlash(filePath),
          exportName: name,
          host,
        }, { signal, onProgress: setStatusNote, retry: retryCounter > 0 });
        if (signal.aborted) return;
        if (!result.decisionId) throw new Error("Could not open live component decision.");
        const files = { ...local?.filesMap };
        for (const file of result.workspaceFiles ?? []) {
          if (file.path && typeof file.content === "string") {
            files[normalizeSlash(file.path)] = file.content;
          }
        }
        finishOpening({
          projectId,
          decisionId: result.decisionId,
          files,
          approximateTheme: result.preparation?.approximateTheme,
        });
      } catch (error) {
        if (!signal.aborted) fail(error);
      }
    })();
    return () => controller.abort();
  }, [filePath, name, decisionId, projectId, host, retryCounter]);

  // Fresh resume flow: decision loaded from Convex, fetch pinned source files at decision.baseSha.
  const decisionModulePath = decision?.modulePath ? normalizeSlash(decision.modulePath) : null;
  const hasPrimarySource = decisionModulePath ? Boolean(sourceFiles[decisionModulePath]) : false;

  useEffect(() => {
    if (!decision || !decisionModulePath || hasPrimarySource) return;
    const controller = new AbortController();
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
        // The repo-file reader caps a request at eight unique paths. Load the
        // rest of the binding targets at the same revision before showing B.
        const files: RepoFileApiEntry[] = [];
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        for (let offset = 0; offset < pathsToFetch.length; offset += 8) {
          const paths = pathsToFetch.slice(offset, offset + 8);
          const fileRes = await fetch("/api/agent/repo-file", {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId, paths, ref: decision.baseSha }),
          });
          const batch = (await fileRes.json().catch(() => ({}))) as RepoFileApiResponse;
          if (!fileRes.ok) {
            throw new Error(
              batch.error ||
                `Could not restore ${decisionModulePath} at ${decision.baseSha.slice(0, 7)} (HTTP ${fileRes.status})`,
            );
          }
          if (batch.projectId !== projectId || batch.fullName !== decision.repoKey || batch.ref !== decision.baseSha) {
            throw new PreparationError("This project no longer matches the saved repository revision.", false);
          }
          files.push(...(batch.files ?? []));
        }
        const parsed = parseRepoFilesResponse({ files }, decisionModulePath);
        if (!parsed.ok) {
          throw new Error(parsed.error);
        }
        if (!controller.signal.aborted) {
          setSourceFiles((prev) => ({ ...prev, ...parsed.filesMap }));
          setStatusNote(null);
        }
      } catch (error) {
        if (!controller.signal.aborted) fail(error);
      }
    })();
    return () => controller.abort();
  }, [decision, decisionModulePath, hasPrimarySource, projectId, retryCounter]);

  // Keep the request stable while Convex streams unrelated updates. Saved
  // overrides are sampled on the first frame and sent live by the panel later.
  const previewKey = decision && hasPrimarySource
    ? JSON.stringify([decision.repoKey, decision.baseSha, decision.modulePath,
        decision.exportName, decision.packageRoot, decision.inventory?.context])
    : null;
  const requestDetails = useEffectEvent(() => {
    if (!decision) throw new Error("Decision unavailable.");
    const entries = Object.entries(sourceFiles).map(([path, content]) => ({ path, content }));
    const component = {
      projectId,
      repoKey: decision.repoKey,
      baseSha: decision.baseSha,
      modulePath: decision.modulePath,
      exportName: decision.exportName,
      packageRoot: decision.packageRoot,
    };
    const inventory = decision.inventory as BindingInventory;
    const overrides = computePreviewOverrides(inventory, decision.workingValues ?? {});
    const instance = parseCallSiteInstance(
      decision.workingCallSiteMatcher ?? decision.currentApprovalManifest?.callSiteMatcher,
    );
    return {
      open: { ...component, action: "open", decisionId, repoFiles: entries, host },
      preview: {
        ...component,
        files: entries,
        context: inventory?.context ?? {},
        initialProps: { ...instance.props, ...overrides.props },
        initialCssVars: overrides.cssVars,
        ...(instance.childrenText ? { childrenText: instance.childrenText } : {}),
      },
    };
  });

  // An HTTP response can arrive before the corresponding Convex update.
  // Never send another preview request using the previous context.
  const contextSynced = contextRequest && Object.entries(contextRequest.values)
    .every(([key, value]) => decision?.inventory?.context?.[key] === value);
  if (contextSynced) setContextRequest(null);

  useEffect(() => {
    if (!contextRequest) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      setPreviewHtml(null);
      setLoadError(null);
      setStatusNote("Updating component context…");
      try {
        const result = await requestComponent("/api/agent/components", {
          ...requestDetails().open,
          context: contextRequest.values,
        }, { signal, onProgress: setStatusNote, retry: contextRequest.retry });
        if (signal.aborted) return;
        if (result.decisionId !== decisionId) throw new Error("Could not update this decision.");
        setApproximateTheme(result.preparation?.approximateTheme);
        setStatusNote("Restoring the selected context…");
        timer = setTimeout(() => fail(new Error("The new context has not synced. Retry to reconnect.")), 15_000);
      } catch (error) {
        if (!signal.aborted) fail(error);
      }
    })();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [contextRequest, decisionId]);

  useEffect(() => {
    if (!previewKey || contextRequest) return;
    const retry = retryPreview.current;
    retryPreview.current = false;
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      setPreviewHtml(null);
      setStatusNote("Preparing the preview…");
      setLoadError(null);
      try {
        const result = await requestComponent(
          "/api/agent/components/preview",
          requestDetails().preview,
          { signal, onProgress: setStatusNote, retry },
        );
        if (signal.aborted) return;
        if (!result.html) throw new Error("Studio returned an empty preview.");
        setPreviewHtml(result.html);
        setApproximateTheme(result.preparation?.approximateTheme);
        setStatusNote(null);
      } catch (error) {
        if (!signal.aborted) fail(error);
      }
    })();
    return () => controller.abort();
  }, [previewKey, contextRequest, retryCounter]);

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

  const latestJob = decision?.jobs?.[0];

  return (
    <aside
      aria-label="Live component inspector drawer"
      className="fixed top-[var(--rail-top,68px)] right-3 z-40 max-h-[calc(100dvh-var(--rail-top,68px)-12px)] w-[420px] max-w-[calc(100dvw-24px)] overflow-y-auto overscroll-contain rounded-panel shadow-lg"
    >
      {decision ? (
        <LiveComponentPanel
          inventory={decision.inventory as BindingInventory}
          sourceFiles={sourceFiles}
          adapterStatus={decision.adapterStatus as ComponentAdapterStatus}
          previewHtml={previewHtml}
          previewError={loadError?.message}
          previewStatus={statusNote}
          approximateTheme={previewHtml ? approximateTheme : undefined}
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
          onRetryLoad={loadError?.retryable === false ? undefined : retry}
          onRequestAiControls={handleRequestAiControls}
          embedded={Boolean(embedConfig)}
          onSaveExperiment={async (payload) => {
            const session = activeSession.current;
            const saved = await saveExperimentMutation({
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
              requestId: `${host}-${decision.revision}-${crypto.getRandomValues(new Uint32Array(4)).join("-")}`,
              host,
            });
            if (!session || activeSession.current !== session) return;
            if (
              !saved || saved.projectId !== projectId || saved.decisionId !== decisionId ||
              !Number.isSafeInteger(saved.revision) || saved.revision !== decision.revision + 1
            ) {
              throw new Error("Could not confirm the saved component revision.");
            }
            onExperimentSaved?.({ projectId, decisionId: saved.decisionId, revision: saved.revision });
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
          onChangeContext={(values) => setContextRequest({ values })}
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
          <p role={loadError ? "alert" : "status"} className={loadError ? "text-red-700" : "text-neutral-500"}>
            {loadError?.message || statusNote || "Loading decision state from Convex…"}
          </p>
          {loadError?.retryable ? (
            <button
              type="button"
              onClick={retry}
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
