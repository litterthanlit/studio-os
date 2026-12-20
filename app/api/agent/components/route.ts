import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  agentConvexAuthFromResult,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  agentGetComponentDecision,
  agentLoadRepoSnapshot,
  agentOpenOrResumeComponentDecision,
  agentRecordPreparedApproval,
  agentRecentComponentDecisions,
  agentSaveComponentExperiment,
} from "@/lib/agent/convex-agent-client";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "@/lib/components/live-component-adapter";
import {
  defaultHostCompatibilityMatrix,
  generateScopedPatch,
} from "@/lib/components/live-component-controls";
import {
  mergeStaticAnalysisIntoTrackedInventory,
  toIntegratedContextDimension,
} from "@/lib/components/analyzer/inventory-integrator";
import { inventoryAnalysis } from "@/lib/components/analyzer/validated-analysis";
import { generateAiSuggestedControls } from "@/lib/components/live-component-ai-controls";
import {
  getComponentPreparationStatus,
  needsHostedWorkspace,
  prepareComponent,
} from "@/lib/components/sandbox/prepare";
import { previewMetadata, contextValues } from "@/lib/components/sandbox/document";
import type { BuiltComponent } from "@/lib/components/sandbox/build";
import {
  isTrustedLocalWorkspaceAllowed,
  resolveAuthorizedComponentWorkspace,
} from "@/lib/components/live-component-workspace";
import { extractIntendedEditableChanges } from "@/lib/components/verification-contract";
import { buildPreApprovalVerificationDescriptor } from "@/lib/components/verification-descriptor";
import type {
  BindingInventory,
  BindingScalarValue,
  ComponentAlternative,
  EditScopeKind,
  RepoFileEntry,
} from "@/lib/components/live-component-types";

export const maxDuration = 300;

const VALID_SCOPES = new Set<EditScopeKind>([
  "this-use",
  "this-context",
  "shared-token",
  "all-uses",
]);

function isEditScope(value: unknown): value is EditScopeKind {
  return typeof value === "string" && VALID_SCOPES.has(value as EditScopeKind);
}

/**
 * POST /api/agent/components
 *
 * Actions:
 *  - `open`: open or resume a durable live component decision. If `repoFiles` are provided,
 *    verifies discovery and builds BindingInventory server-side instead of trusting caller data.
 *    Uses AI contextual control selection (constrained strictly to verified bindings, with
 *    labeled rules fallback). Returns top-level `projectId`, `decisionId`, `canvasUrl`, and
 *    `resumeUrl` so both embedded MCP Apps and browser links restore exact decision context.
 *  - `suggest_controls`: run AI contextual control selection on a verified BindingInventory.
 *  - `save_experiment`: persist verified binding tweaks, named alternatives (e.g. "B"),
 *    or annotations. NEVER approves targets or enqueues cloud implementation jobs.
 *  - `recent`: find a saved decision from a new host without a prior conversation.
 *  - `get`: fetch the latest durable decision + background cloud job status/evidence.
 */
export async function POST(req: NextRequest) {
  const auth = await authorizeAgentRequest(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const guarded = await readGuardedJson<Record<string, unknown>>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.compositionRequestBytes,
    rateLimit: {
      namespace: "agent-components",
      limit: 120,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(auth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const body = guarded.body ?? {};
  const action = typeof body.action === "string" ? body.action.trim() : "";

  if (action === "suggest_controls") {
    const inventory =
      body.inventory && typeof body.inventory === "object"
        ? (body.inventory as BindingInventory)
        : null;
    const intent = typeof body.intent === "string" ? body.intent.trim() : "";
    if (!inventory || !Array.isArray(inventory.bindings)) {
      return NextResponse.json({ error: "Verified inventory is required" }, { status: 400 });
    }
    const suggested = await generateAiSuggestedControls(inventory, intent);
    return NextResponse.json({ ok: true, suggested });
  }

  const requestedProjectId =
    typeof body.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : auth.boundProjectId ?? "";

  if (!requestedProjectId) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (auth.boundProjectId && requestedProjectId !== auth.boundProjectId) {
    return NextResponse.json(
      { error: "Token is bound to a different project" },
      { status: 403 },
    );
  }

  const convexAuth = agentConvexAuthFromResult(auth);
  const origin = canonicalOriginFromRequest(req);
  const decisionUrl = (decisionId: string) =>
    `${origin}/projects/${encodeURIComponent(requestedProjectId)}?decision=${encodeURIComponent(decisionId)}`;

  try {
    if (action === "recent") {
      const { decisions, hasMore } = await agentRecentComponentDecisions(
        convexAuth, requestedProjectId as Id<"projects">,
      );
      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        hasMore,
        decisions: decisions.map((entry) => ({ ...entry, resumeUrl: decisionUrl(entry.decisionId) })),
      });
    }

    if (action === "get") {
      const decisionId = typeof body.decisionId === "string" ? body.decisionId.trim() : "";
      if (!decisionId) {
        return NextResponse.json({ error: "decisionId is required" }, { status: 400 });
      }
      const decision = await agentGetComponentDecision(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        decisionId: decisionId as Id<"componentDecisions">,
      });
      const resumeUrl = decisionUrl(decision.decisionId);
      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        decisionId: decision.decisionId,
        canvasUrl: resumeUrl,
        resumeUrl,
        decision,
        hostCompatibility: defaultHostCompatibilityMatrix(),
      });
    }

    if (action === "preparation_status") {
      const snapshot = await agentLoadRepoSnapshot(
        convexAuth,
        requestedProjectId as Id<"projects">,
      ).catch(() => null);
      if (needsHostedWorkspace()) {
        return getComponentPreparationStatus({
          snapshot,
          projectId: requestedProjectId as Id<"projects">,
          actingUserId: auth.actingUserId,
          body,
        });
      }
      const linked = snapshot?.linkedRepo;
      const modPath = typeof body.modulePath === "string" ? body.modulePath.trim() : "";
      const expName = typeof body.exportName === "string" ? body.exportName.trim() : "";
      if (!modPath || !expName) {
        return NextResponse.json(
          {
            ok: false,
            code: "COMPONENT_PREPARATION_BLOCKED",
            reason: "INVALID_COMPONENT",
            error: "A concrete component target (modulePath and exportName) is required.",
            retryable: false,
          },
          { status: 422 },
        );
      }
      if (linked?.source === "github") {
        const reqRoot =
          typeof body.packageRoot === "string"
            ? body.packageRoot.trim().replace(/^\/+|\/+$/g, "")
            : undefined;
        const normReqRoot = reqRoot === "." ? "" : reqRoot;
        const linkedRoot = linked.rootPath ?? "";
        const expectedInstall = linked.installationId ?? null;
        if (
          (body.repoKey !== undefined && body.repoKey !== linked.fullName) ||
          (body.baseSha !== undefined &&
            body.baseSha !== "HEAD" &&
            linked.lastSyncedRef &&
            body.baseSha !== linked.lastSyncedRef) ||
          (body.rootPath !== undefined && body.rootPath !== linkedRoot) ||
          (body.installationId !== undefined && body.installationId !== expectedInstall) ||
          (normReqRoot !== undefined && linkedRoot && normReqRoot !== linkedRoot)
        ) {
          return NextResponse.json(
            {
              ok: false,
              code: "COMPONENT_PREPARATION_BLOCKED",
              reason: "PREPARATION_LINK_CHANGED",
              error: "The linked repository changed. Reopen the component from the current revision.",
              retryable: false,
            },
            { status: 409 },
          );
        }
      }
      // Read-only local status check: never starts builds, git fetches, or npm installs.
      return NextResponse.json(
        {
          ok: true,
          status: isTrustedLocalWorkspaceAllowed() ? "idle" : "blocked",
          ...(linked?.fullName ? { repoKey: linked.fullName } : {}),
          ...(linked?.lastSyncedRef ? { baseSha: linked.lastSyncedRef } : {}),
          ...(linked ? { rootPath: linked.rootPath ?? "", installationId: linked.installationId ?? null } : {}),
          ...(!isTrustedLocalWorkspaceAllowed()
            ? {
                code: "COMPONENT_PREPARATION_BLOCKED",
                reason: "TRUSTED_WORKSPACE_UNAVAILABLE",
                retryable: false,
              }
            : {}),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "open") {
      const decisionId =
        typeof body.decisionId === "string" && body.decisionId.trim()
          ? (body.decisionId.trim() as Id<"componentDecisions">)
          : undefined;
      const intent = typeof body.intent === "string" ? body.intent.trim() : undefined;
      const host = typeof body.host === "string" ? body.host.trim() : undefined;

      // An ID-only resume must keep its original source, even after a repository re-sync.
      const hasContextOverride = Boolean(
        body.context && typeof body.context === "object" && !Array.isArray(body.context) &&
        Object.keys(body.context).length,
      );
      const resuming = Boolean(decisionId && !hasContextOverride);
      const snapshot = resuming ? null : await agentLoadRepoSnapshot(
        convexAuth,
        requestedProjectId as Id<"projects">,
      ).catch(() => null);
      const linkedRepo = snapshot?.linkedRepo;

      const hosted = needsHostedWorkspace();
      if (!hosted && !resuming && linkedRepo?.source === "github") {
        const reqRepo = typeof body.repoKey === "string" ? body.repoKey.trim() : undefined;
        const reqSha =
          typeof body.baseSha === "string" && body.baseSha.trim() && body.baseSha.trim() !== "HEAD"
            ? body.baseSha.trim()
            : undefined;
        const linkedRoot = linkedRepo.rootPath ?? "";
        const expectedInstall = linkedRepo.installationId ?? null;
        if (
          (reqRepo !== undefined && reqRepo !== linkedRepo.fullName) ||
          (reqSha !== undefined &&
            linkedRepo.lastSyncedRef &&
            reqSha !== linkedRepo.lastSyncedRef) ||
          (body.rootPath !== undefined && body.rootPath !== linkedRoot) ||
          (body.installationId !== undefined && body.installationId !== expectedInstall)
        ) {
          return NextResponse.json(
            {
              ok: false,
              code: "COMPONENT_PREPARATION_BLOCKED",
              reason: "PREPARATION_LINK_CHANGED",
              error: "The linked repository changed. Reopen the component from the current revision.",
              retryable: false,
            },
            { status: 409 },
          );
        }
      }

      let resolvedRepoKey =
        typeof body.repoKey === "string" && body.repoKey.trim()
          ? body.repoKey.trim()
          : linkedRepo?.fullName ?? undefined;
      let resolvedBaseSha =
        typeof body.baseSha === "string" && body.baseSha.trim() && body.baseSha.trim() !== "HEAD"
          ? body.baseSha.trim()
          : linkedRepo?.lastSyncedRef ?? (typeof body.baseSha === "string" ? body.baseSha.trim() : undefined);
      let resolvedPackageRoot =
        typeof body.packageRoot === "string" && body.packageRoot.trim()
          ? body.packageRoot.trim()
          : linkedRepo?.rootPath ?? undefined;

      // Server-side verified discovery when real repoFiles or modulePath are provided.
      let verifiedInventory =
        body.inventory && typeof body.inventory === "object"
          ? (body.inventory as BindingInventory)
          : undefined;
      let resolvedComponentId = typeof body.componentId === "string" ? body.componentId : undefined;
      let resolvedExampleId = typeof body.exampleId === "string" ? body.exampleId : undefined;
      let resolvedModulePath = typeof body.modulePath === "string" ? body.modulePath : undefined;
      let resolvedExportName = typeof body.exportName === "string" ? body.exportName : undefined;
      let resolvedStack = typeof body.stack === "string" ? body.stack : undefined;
      let resolvedAdapterStatus =
        typeof body.adapterStatus === "string" ? body.adapterStatus : "source_confirmed";
      let workspaceFiles: RepoFileEntry[] | undefined;

      let prepared: BuiltComponent | undefined;
      // Only prepared, owner-scoped source can supply inventory in hosted mode.
      if (hosted || resuming) verifiedInventory = undefined;
      if (hosted && !resuming) {
        const result = await prepareComponent({
          snapshot,
          projectId: requestedProjectId as Id<"projects">,
          actingUserId: auth.actingUserId,
          body,
        });
        if (result instanceof NextResponse) return result;
        prepared = result;
        resolvedRepoKey = result.repoKey;
        resolvedBaseSha = result.baseSha;
        resolvedPackageRoot = result.packageRoot;
      }
      if (resuming && body.baseSha === "HEAD") resolvedBaseSha = undefined;

      if (
        (!decisionId || hasContextOverride) &&
        resolvedRepoKey &&
        resolvedModulePath &&
        resolvedExportName &&
        ((Array.isArray(body.repoFiles) && body.repoFiles.length > 0) || resolvedBaseSha)
      ) {
        const callerFiles = Array.isArray(body.repoFiles) ? (body.repoFiles as RepoFileEntry[]) : [];
        const ws = prepared ?? await resolveAuthorizedComponentWorkspace({
          repoKey: resolvedRepoKey,
          baseSha: resolvedBaseSha || "HEAD",
          packageRoot: resolvedPackageRoot,
          modulePath: resolvedModulePath,
          exportName: resolvedExportName,
          fallbackFiles: callerFiles,
        });
        resolvedRepoKey = ws.repoKey;
        resolvedBaseSha = ws.baseSha;
        if (ws.packageRoot) resolvedPackageRoot = ws.packageRoot;
        const repoFiles = ws.files.length > 0 ? ws.files : callerFiles;

        const catalog = discoverComponentCatalog({
          repoKey: resolvedRepoKey,
          commitSha: resolvedBaseSha || "HEAD",
          packageRoot: resolvedPackageRoot ?? "",
          files: repoFiles,
        });
        resolvedStack = catalog.stack;
        if (hosted && catalog.stack === "unsupported") {
          return NextResponse.json({ error: "The linked component stack is unsupported." }, { status: 422 });
        }
        if (catalog.stack === "unsupported") {
          resolvedAdapterStatus = "unsupported";
        } else {
          const normMod = resolvedModulePath.replace(/\\/g, "/").replace(/^\/+/, "");
          const targetComp = resolvedComponentId
            ? catalog.components.find((c) => c.id === resolvedComponentId)
            : catalog.components.find(
                (c) => c.exportName === resolvedExportName && c.modulePath === normMod,
              ) ?? catalog.components.find((c) => c.exportName === resolvedExportName);
          if (!targetComp || (hosted && (targetComp.modulePath !== normMod || targetComp.exportName !== resolvedExportName))) {
            return NextResponse.json(
              { error: `COMPONENT_NOT_FOUND: Could not verify component in repository files.` },
              { status: 404 },
            );
          }
          if (hosted && !contextValues.safeParse(body.context ?? {}).success) {
            return NextResponse.json({ error: "Invalid component context." }, { status: 400 });
          }
          // Never compile caller-provided files on the API server. Hosted metadata
          // comes only from the isolated, revision-bound worker. Local compilation
          // requires an explicitly trusted immutable checkout.
          let analysis = prepared?.analysis;
          if (!hosted && "immutableCheckoutDir" in ws && ws.immutableCheckoutDir && isTrustedLocalWorkspaceAllowed()) {
            const { analyzeComponentStatic } = await import("@/lib/components/analyzer/ts-component-analyzer");
            analysis = inventoryAnalysis.parse(analyzeComponentStatic({
              repoKey: resolvedRepoKey,
              commitSha: resolvedBaseSha,
              packageRoot: catalog.packageRoot,
              modulePath: targetComp.modulePath,
              exportName: targetComp.exportName,
              files: repoFiles,
            }));
          }
          const example = catalog.examples.find((item) =>
            item.componentId === targetComp.id && (!resolvedExampleId || item.id === resolvedExampleId),
          );
          // Generated previews can switch a discovered theme, but cannot obtain
          // a tracked instance or edit scope through static analysis.
          if (analysis && example?.source === "generated") {
            for (const dim of analysis.contexts.filter((c) => c.supportedByCurrentPreviewRenderer)) {
              if (!catalog.contextDimensions.some((d) => d.key === dim.key)) {
                catalog.contextDimensions.push(toIntegratedContextDimension(dim));
              }
            }
          }
          verifiedInventory = buildBindingInventory({
            catalog,
            files: repoFiles,
            componentId: targetComp.id,
            exampleId: resolvedExampleId,
            context:
              body.context && typeof body.context === "object" && !Array.isArray(body.context)
                ? (body.context as Record<string, string>)
                : undefined,
          });
          if (analysis && example && example.source !== "generated") {
            const merged = mergeStaticAnalysisIntoTrackedInventory({
              trackedInventory: verifiedInventory,
              analysis,
              selectedUsage: {
                exampleId: example.id,
                filePath: example.filePath,
                componentName: targetComp.exportName,
              },
            });
            if (!merged.ok) {
              return NextResponse.json({ code: merged.code, error: merged.error }, { status: 422 });
            }
            verifiedInventory = merged.inventory;
          }
          const dimensions = verifiedInventory.contextDimensions ?? [];
          if (hosted && (
            (resolvedExampleId && verifiedInventory.exampleId !== resolvedExampleId) ||
            Object.entries((body.context ?? {}) as Record<string, string>).some(([key, value]) =>
              !dimensions.some((d) => d.key === key && d.options.includes(value)))
          )) {
            return NextResponse.json({ error: "Unknown component example or context." }, { status: 422 });
          }
          resolvedComponentId = targetComp.id;
          resolvedExampleId = verifiedInventory.exampleId;
          resolvedModulePath = targetComp.modulePath;
          resolvedExportName = targetComp.exportName;
          resolvedAdapterStatus = targetComp.adapterStatus;

          // Return the key source + tracked usage + target files so the drawer's Source tab and
          // instance selector operate on the exact same resolved tracked files.
          const keyPaths = new Set<string>([targetComp.modulePath]);
          for (const st of verifiedInventory.sourceTargets) {
            if (st.filePath) keyPaths.add(st.filePath);
          }
          for (const b of verifiedInventory.bindings) {
            for (const s of b.scopes) {
              if (s.targetFile) keyPaths.add(s.targetFile);
            }
          }
          workspaceFiles = repoFiles.filter((f) => keyPaths.has(f.path)).slice(0, 12);
        }
      }

      // A new intent from another host must replace earlier suggestions in
      // the drawer too. Never pass a stale inventory back into the mutation.
      const resumeInventory = resuming && decisionId && intent
        ? (await agentGetComponentDecision(convexAuth, {
            projectId: requestedProjectId as Id<"projects">, decisionId,
          })).inventory
        : undefined;
      const controlsInventory = verifiedInventory ?? resumeInventory;
      const suggested = controlsInventory && intent
        ? await generateAiSuggestedControls(controlsInventory, intent)
        : undefined;

      const decision = await agentOpenOrResumeComponentDecision(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        ...(decisionId ? { decisionId } : {}),
        ...(resolvedComponentId ? { componentId: resolvedComponentId } : {}),
        ...(resolvedExampleId ? { exampleId: resolvedExampleId } : {}),
        ...(resolvedRepoKey ? { repoKey: resolvedRepoKey } : {}),
        ...(resolvedBaseSha ? { baseSha: resolvedBaseSha } : {}),
        ...(resolvedPackageRoot ? { packageRoot: resolvedPackageRoot } : {}),
        ...(resolvedModulePath ? { modulePath: resolvedModulePath } : {}),
        ...(resolvedExportName ? { exportName: resolvedExportName } : {}),
        ...(resolvedStack
          ? {
              stack: resolvedStack as
                | "react-storybook"
                | "react-vite"
                | "react-next"
                | "react-generic"
                | "unsupported",
            }
          : {}),
        ...(!resuming ? {
          adapterStatus: resolvedAdapterStatus as
            | "indexed" | "live_preview" | "needs_setup" | "source_confirmed" | "unsupported",
        } : {}),
        ...(!decisionId && !hasContextOverride ? { preserveInventory: true } : {}),
        ...(verifiedInventory
          ? { inventoryHash: verifiedInventory.inventoryHash, inventory: verifiedInventory }
          : !hosted && typeof body.inventoryHash === "string"
            ? { inventoryHash: body.inventoryHash }
            : {}),
        ...(intent ? { intent } : {}),
        ...(suggested ? { suggested } : {}),
        ...(host ? { host } : {}),
      });

      const resolvedSuggested = decision.lastSuggested?.inventoryHash === decision.inventoryHash
        ? decision.lastSuggested
        : null;

      const resumeUrl = decisionUrl(decision.decisionId);
      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        decisionId: decision.decisionId,
        canvasUrl: resumeUrl,
        resumeUrl,
        decision,
        ...(workspaceFiles ? { workspaceFiles } : {}),
        ...(prepared ? { preparation: previewMetadata(prepared) } : {}),
        suggested: resolvedSuggested,
        hostCompatibility: defaultHostCompatibilityMatrix(),
      });
    }

    if (action === "save_experiment") {
      const decisionId = typeof body.decisionId === "string" ? body.decisionId.trim() : "";
      const inventoryHash =
        typeof body.inventoryHash === "string" ? body.inventoryHash.trim() : "";
      const expectedRevision =
        typeof body.expectedRevision === "number" ? body.expectedRevision : NaN;
      const scope = isEditScope(body.scope) ? body.scope : null;

      if (!decisionId || !inventoryHash || !Number.isFinite(expectedRevision) || !scope) {
        return NextResponse.json(
          {
            error:
              "decisionId, expectedRevision, inventoryHash, and valid scope (this-use | this-context | shared-token | all-uses) are required",
          },
          { status: 400 },
        );
      }

      const rawValues =
        body.values && typeof body.values === "object" && !Array.isArray(body.values)
          ? (body.values as Record<string, BindingScalarValue>)
          : {};

      const annotation =
        body.annotation &&
        typeof body.annotation === "object" &&
        typeof (body.annotation as { text?: unknown }).text === "string"
          ? {
              text: String((body.annotation as { text: string }).text),
              ...(typeof (body.annotation as { state?: unknown }).state === "string"
                ? { state: String((body.annotation as { state: string }).state) }
                : {}),
            }
          : undefined;

      const decision = await agentSaveComponentExperiment(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        decisionId: decisionId as Id<"componentDecisions">,
        expectedRevision,
        inventoryHash,
        values: rawValues,
        scope,
        ...(typeof body.alternativeId === "string" ? { alternativeId: body.alternativeId } : {}),
        ...(typeof body.alternativeLabel === "string"
          ? { alternativeLabel: body.alternativeLabel }
          : {}),
        ...(annotation ? { annotation } : {}),
        ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
        ...(typeof body.host === "string" ? { host: body.host } : {}),
      });

      const resumeUrl = decisionUrl(decision.decisionId);
      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        decisionId: decision.decisionId,
        canvasUrl: resumeUrl,
        resumeUrl,
        decision,
      });
    }

    if (action === "prepare_approval") {
      const decisionId = typeof body.decisionId === "string" ? body.decisionId.trim() : "";
      const inventoryHash =
        typeof body.inventoryHash === "string" ? body.inventoryHash.trim() : "";
      const expectedRevision =
        typeof body.expectedRevision === "number" ? body.expectedRevision : NaN;
      const rawTargetFiles = Array.isArray(body.targetFiles)
        ? body.targetFiles.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : [];
      const alternativeId =
        typeof body.alternativeId === "string" && body.alternativeId.trim()
          ? body.alternativeId.trim()
          : undefined;
      const callSiteMatcher =
        typeof body.callSiteMatcher === "string" && body.callSiteMatcher.trim()
          ? body.callSiteMatcher.trim()
          : undefined;

      if (!decisionId || !inventoryHash || !Number.isFinite(expectedRevision) || rawTargetFiles.length === 0) {
        return NextResponse.json(
          {
            error:
              "decisionId, expectedRevision, inventoryHash, and non-empty targetFiles are required",
          },
          { status: 400 },
        );
      }

      const decision = await agentGetComponentDecision(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        decisionId: decisionId as Id<"componentDecisions">,
      });
      if (!decision) {
        return NextResponse.json({ error: "DECISION_NOT_FOUND" }, { status: 404 });
      }
      if (decision.revision !== expectedRevision) {
        return NextResponse.json({ error: "DECISION_REVISION_CONFLICT" }, { status: 409 });
      }
      if (decision.inventoryHash !== inventoryHash) {
        return NextResponse.json({ error: "INVENTORY_HASH_MISMATCH" }, { status: 409 });
      }

      const inventory = decision.inventory as BindingInventory;
      const alts = Array.isArray(decision.alternatives)
        ? (decision.alternatives as ComponentAlternative[])
        : [];
      let fullCandidateValues: Record<string, BindingScalarValue>;
      let frozenScope: EditScopeKind;
      let resolvedCallSiteMatcher: string | undefined;

      if (alternativeId !== undefined) {
        const explicitAlt = alts.find((a) => a.id === alternativeId);
        if (!explicitAlt) {
          return NextResponse.json(
            { error: `ALTERNATIVE_NOT_FOUND: Alternative "${alternativeId}" does not exist` },
            { status: 404 },
          );
        }
        fullCandidateValues = explicitAlt.values;
        frozenScope = explicitAlt.scope;
        resolvedCallSiteMatcher =
          callSiteMatcher || explicitAlt.callSiteMatcher || decision.workingCallSiteMatcher;
      } else {
        fullCandidateValues = (decision.workingValues ?? {}) as Record<string, BindingScalarValue>;
        frozenScope = decision.workingScope as EditScopeKind;
        if (
          decision.workingCallSiteMatcher &&
          callSiteMatcher &&
          callSiteMatcher !== decision.workingCallSiteMatcher
        ) {
          return NextResponse.json(
            {
              error:
                "TARGET_INSTANCE_UNSAVED: Selected target instance differs from the saved revision. Save the target instance before preparing approval.",
            },
            { status: 409 },
          );
        }
        resolvedCallSiteMatcher = callSiteMatcher || decision.workingCallSiteMatcher;
      }

      const extracted = extractIntendedEditableChanges(
        inventory,
        fullCandidateValues,
        resolvedCallSiteMatcher,
      );
      if (!extracted.ok) {
        return NextResponse.json({ error: `${extracted.code}: ${extracted.error}` }, { status: 409 });
      }

      let status: "ready" | "blocked" = "blocked";
      let blockers: Array<{ code: string; message: string }> = [];
      let descriptor: unknown = undefined;

      if (needsHostedWorkspace() || !isTrustedLocalWorkspaceAllowed()) {
        blockers = [
          {
            code: "TRUSTED_WORKSPACE_UNAVAILABLE",
            message: `Independent approval verification requires a trusted isolated verification workspace for ${decision.repoKey}@${decision.baseSha}. Hosted preview bundles cannot verify approvals and local checkouts are disabled in hosted deployments.`,
          },
        ];
      } else {
        const ws = await resolveAuthorizedComponentWorkspace({
          repoKey: decision.repoKey,
          baseSha: decision.baseSha,
          packageRoot: decision.packageRoot,
          modulePath: decision.modulePath,
          exportName: decision.exportName,
        });

        if (!ws.sourceGitRepoDir) {
          blockers = [
            {
              code: "SERVER_CHECKOUT_UNAVAILABLE",
              message: `No server-side immutable git checkout is available for ${decision.repoKey}@${decision.baseSha}. Independent verification remains blocked.`,
            },
          ];
        } else {
          const patch = generateScopedPatch({
            inventory,
            values: extracted.changes,
            scope: frozenScope,
            files: ws.files,
            ...(resolvedCallSiteMatcher ? { callSiteMatcher: resolvedCallSiteMatcher } : {}),
          });
          if (!patch.ok) {
            blockers = [
              {
                code: "PREVIEW_PATCH_GENERATION_FAILED",
                message: `Could not derive intended preview patch for pre-approval baseline capture: ${patch.error}`,
              },
            ];
          } else {
            const baselinesDir =
              process.env.STUDIO_OS_BASELINES_DIR?.trim() ||
              path.join(os.tmpdir(), "studio-os-approved-baselines");
            const built = await buildPreApprovalVerificationDescriptor({
              inventory,
              values: extracted.changes,
              callSiteMatcher: resolvedCallSiteMatcher,
              repoKey: decision.repoKey,
              baseSha: decision.baseSha,
              packageRoot: decision.packageRoot,
              modulePath: decision.modulePath,
              exportName: decision.exportName,
              scope: frozenScope,
              targetFiles: rawTargetFiles,
              baseRepoPath: ws.sourceGitRepoDir,
              nodeModulesDir: ws.nodeModulesDirs[0],
              intendedPreviewDiff: patch.unifiedDiff,
              baselinesDir,
            });
            if (built.ok) {
              status = "ready";
              descriptor = built.descriptor;
            } else {
              blockers = built.blockers;
            }
          }
        }
      }

      const recorded = await agentRecordPreparedApproval(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        decisionId: decisionId as Id<"componentDecisions">,
        expectedRevision,
        inventoryHash,
        ...(alternativeId ? { alternativeId } : {}),
        scope: frozenScope,
        ...(resolvedCallSiteMatcher ? { callSiteMatcher: resolvedCallSiteMatcher } : {}),
        targetFiles: rawTargetFiles,
        status,
        ...(blockers.length > 0 ? { blockers } : {}),
        ...(descriptor ? { descriptor } : {}),
      });

      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        decisionId,
        preparationId: recorded.preparationId,
        status: recorded.status,
        descriptorDigest: recorded.descriptorDigest,
        blockers: recorded.blockers,
      });
    }

    return NextResponse.json(
      {
        error:
          "Unsupported action. Use 'open', 'preparation_status', 'save_experiment', 'prepare_approval', 'suggest_controls', 'recent', or 'get'.",
      },
      { status: 400 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Component decision request failed";
    const status =
      message.includes("PROJECT_FORBIDDEN") || message.includes("FORBIDDEN")
        ? 403
        : message.includes("NOT_FOUND")
          ? 404
          : message.includes("CONFLICT") || message.includes("MISMATCH") || message.includes("INVALID")
            ? 409
            : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
