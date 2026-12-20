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
  agentGetWorkspacePreparation,
  agentLoadRepoSnapshot,
  agentOpenOrResumeComponentDecision,
  agentRecordPreparedApproval,
  agentSaveComponentExperiment,
  agentUpdateWorkspacePreparationProgress,
  agentUpsertWorkspacePreparation,
} from "@/lib/agent/convex-agent-client";
import { resolveReadOnlyRepoTokenForProject } from "@/lib/agent/agent-repo-context";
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
import { generateAiSuggestedControls } from "@/lib/components/live-component-ai-controls";
import {
  provisionZeroSetupWorkspace,
  resolveAuthorizedComponentWorkspace,
} from "@/lib/components/live-component-workspace";
import { WorkspaceProvisionError } from "@/lib/components/repo-workspace-provisioner";
import { extractIntendedEditableChanges } from "@/lib/components/verification-contract";
import { buildPreApprovalVerificationDescriptor } from "@/lib/components/verification-descriptor";
import type {
  BindingInventory,
  BindingScalarValue,
  ComponentAlternative,
  EditScopeKind,
  RepoFileEntry,
} from "@/lib/components/live-component-types";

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

  try {
    if (action === "get") {
      const decisionId = typeof body.decisionId === "string" ? body.decisionId.trim() : "";
      if (!decisionId) {
        return NextResponse.json({ error: "decisionId is required" }, { status: 400 });
      }
      const decision = await agentGetComponentDecision(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        decisionId: decisionId as Id<"componentDecisions">,
      });
      const resumeUrl = `${origin}/projects/${requestedProjectId}?decision=${decision.decisionId}`;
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

    if (action === "open") {
      const decisionId =
        typeof body.decisionId === "string" && body.decisionId.trim()
          ? (body.decisionId.trim() as Id<"componentDecisions">)
          : undefined;
      const intent = typeof body.intent === "string" ? body.intent.trim() : undefined;
      const host = typeof body.host === "string" ? body.host.trim() : undefined;

      // Resolve authoritative linked repository metadata (fullName, rootPath, lastSyncedRef) when available.
      const snapshot = await agentLoadRepoSnapshot(
        convexAuth,
        requestedProjectId as Id<"projects">,
      ).catch(() => null);
      const linkedRepo = snapshot?.linkedRepo;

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

      const hasContextOverride = Boolean(
        body.context &&
          typeof body.context === "object" &&
          !Array.isArray(body.context) &&
          Object.keys(body.context as Record<string, unknown>).length > 0,
      );

      if (
        (!decisionId || hasContextOverride) &&
        resolvedRepoKey &&
        resolvedModulePath &&
        resolvedExportName &&
        ((Array.isArray(body.repoFiles) && body.repoFiles.length > 0) || resolvedBaseSha)
      ) {
        const callerFiles = Array.isArray(body.repoFiles) ? (body.repoFiles as RepoFileEntry[]) : [];
        let githubToken: string | null = null;
        if (linkedRepo?.installationId) {
          githubToken = await resolveReadOnlyRepoTokenForProject({
            ownerId: auth.actingUserId,
            installationId: linkedRepo.installationId,
          }).catch(() => null);
        }
        const ws = await resolveAuthorizedComponentWorkspace({
          repoKey: resolvedRepoKey,
          baseSha: resolvedBaseSha || "HEAD",
          packageRoot: resolvedPackageRoot,
          modulePath: resolvedModulePath,
          exportName: resolvedExportName,
          fallbackFiles: callerFiles,
          githubToken,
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
        if (catalog.stack === "unsupported") {
          resolvedAdapterStatus = "unsupported";
        } else {
          const normMod = resolvedModulePath.replace(/\\/g, "/").replace(/^\/+/, "");
          const targetComp = resolvedComponentId
            ? catalog.components.find((c) => c.id === resolvedComponentId)
            : catalog.components.find(
                (c) => c.exportName === resolvedExportName && c.modulePath === normMod,
              ) ?? catalog.components.find((c) => c.exportName === resolvedExportName);
          if (!targetComp) {
            return NextResponse.json(
              { error: `COMPONENT_NOT_FOUND: Could not verify component in repository files.` },
              { status: 404 },
            );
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

      const suggested =
        verifiedInventory && intent
          ? await generateAiSuggestedControls(verifiedInventory, intent)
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
        adapterStatus: resolvedAdapterStatus as
          | "indexed"
          | "live_preview"
          | "needs_setup"
          | "source_confirmed"
          | "unsupported",
        ...(verifiedInventory
          ? { inventoryHash: verifiedInventory.inventoryHash, inventory: verifiedInventory }
          : typeof body.inventoryHash === "string"
            ? { inventoryHash: body.inventoryHash }
            : {}),
        ...(intent ? { intent } : {}),
        ...(suggested ? { suggested } : {}),
        ...(host ? { host } : {}),
      });

      const resolvedSuggested =
        suggested ??
        decision.lastSuggested ??
        (decision.inventory && intent
          ? await generateAiSuggestedControls(decision.inventory as BindingInventory, intent)
          : null);

      const resumeUrl = `${origin}/projects/${requestedProjectId}?decision=${decision.decisionId}`;
      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        decisionId: decision.decisionId,
        canvasUrl: resumeUrl,
        resumeUrl,
        decision,
        ...(workspaceFiles ? { workspaceFiles } : {}),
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

      const resumeUrl = `${origin}/projects/${requestedProjectId}?decision=${decision.decisionId}`;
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

      const snapForPrep = await agentLoadRepoSnapshot(
        convexAuth,
        requestedProjectId as Id<"projects">,
      ).catch(() => null);
      let prepGithubToken: string | null = null;
      if (snapForPrep?.linkedRepo?.installationId) {
        prepGithubToken = await resolveReadOnlyRepoTokenForProject({
          ownerId: auth.actingUserId,
          installationId: snapForPrep.linkedRepo.installationId,
        }).catch(() => null);
      }

      const ws = await resolveAuthorizedComponentWorkspace({
        repoKey: decision.repoKey,
        baseSha: decision.baseSha,
        packageRoot: decision.packageRoot,
        modulePath: decision.modulePath,
        exportName: decision.exportName,
        githubToken: prepGithubToken,
      });

      let status: "ready" | "blocked" = "blocked";
      let blockers: Array<{ code: string; message: string }> = [];
      let descriptor: unknown = undefined;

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

    if (action === "get_workspace_status") {
      const snapshot = await agentLoadRepoSnapshot(
        convexAuth,
        requestedProjectId as Id<"projects">,
      ).catch(() => null);
      const linkedRepo = snapshot?.linkedRepo;
      const repoKey =
        typeof body.repoKey === "string" && body.repoKey.trim()
          ? body.repoKey.trim()
          : linkedRepo?.fullName ?? undefined;
      const baseSha =
        typeof body.baseSha === "string" && body.baseSha.trim() && body.baseSha.trim() !== "HEAD"
          ? body.baseSha.trim()
          : linkedRepo?.lastSyncedRef ?? undefined;
      const packageRoot =
        typeof body.packageRoot === "string"
          ? body.packageRoot.trim()
          : linkedRepo?.rootPath ?? undefined;

      const preparation = await agentGetWorkspacePreparation(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        ...(repoKey ? { repoKey } : {}),
        ...(baseSha ? { baseSha } : {}),
        ...(packageRoot !== undefined ? { packageRoot } : {}),
      });

      return NextResponse.json({
        ok: true,
        projectId: requestedProjectId,
        preparation,
      });
    }

    if (action === "prepare_workspace") {
      const snapshot = await agentLoadRepoSnapshot(
        convexAuth,
        requestedProjectId as Id<"projects">,
      ).catch(() => null);
      const linkedRepo = snapshot?.linkedRepo;
      const repoKey =
        typeof body.repoKey === "string" && body.repoKey.trim()
          ? body.repoKey.trim()
          : linkedRepo?.fullName ?? "";
      const baseSha =
        typeof body.baseSha === "string" && body.baseSha.trim() && body.baseSha.trim() !== "HEAD"
          ? body.baseSha.trim()
          : linkedRepo?.lastSyncedRef ?? "";
      const packageRoot =
        typeof body.packageRoot === "string"
          ? body.packageRoot.trim()
          : linkedRepo?.rootPath ?? "";
      const forceRetry = body.forceRetry === true;
      const modulePath = typeof body.modulePath === "string" ? body.modulePath.trim() : undefined;
      const exportName = typeof body.exportName === "string" ? body.exportName.trim() : undefined;

      if (!repoKey || !/^[0-9a-f]{40}$/i.test(baseSha)) {
        return NextResponse.json(
          {
            ok: false,
            code: "INVALID_REPO_SPEC",
            error: "A linked repository with a pinned 40-character commit SHA is required to prepare the workspace.",
            retryable: false,
          },
          { status: 400 },
        );
      }

      let githubToken: string | null = null;
      if (linkedRepo?.installationId) {
        try {
          githubToken = await resolveReadOnlyRepoTokenForProject({
            ownerId: auth.actingUserId,
            installationId: linkedRepo.installationId,
          });
        } catch (err) {
          return NextResponse.json(
            {
              ok: false,
              code: "REPO_AUTH_REQUIRED",
              error:
                err instanceof Error
                  ? `Read-only GitHub access unavailable (${err.message}). Reconnect the repository and retry.`
                  : "Read-only GitHub access unavailable.",
              retryable: true,
            },
            { status: 403 },
          );
        }
      }

      const prepRow = await agentUpsertWorkspacePreparation(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        repoKey,
        baseSha,
        packageRoot,
        forceRetry,
      });

      let latestPrep = prepRow;
      try {
        const summary = await provisionZeroSetupWorkspace({
          repoKey,
          baseSha,
          packageRoot,
          modulePath,
          exportName,
          githubToken,
          onProgress: async (progress) => {
            latestPrep = await agentUpdateWorkspacePreparationProgress(convexAuth, {
              projectId: requestedProjectId as Id<"projects">,
              preparationId: prepRow._id as Id<"repoWorkspacePreparations">,
              state: progress.state,
              progressPct: progress.progressPct,
              stepMessage: progress.stepMessage,
              steps: progress.steps,
              ...(progress.depsFingerprint ? { depsFingerprint: progress.depsFingerprint } : {}),
              ...(progress.stack ? { stack: progress.stack } : {}),
              ...(progress.componentCount !== undefined ? { componentCount: progress.componentCount } : {}),
              ...(progress.stylePaths ? { stylePaths: progress.stylePaths } : {}),
              ...(progress.discoveredProviders ? { discoveredProviders: progress.discoveredProviders } : {}),
              ...(progress.lastErrorCode ? { lastErrorCode: progress.lastErrorCode } : {}),
              ...(progress.lastErrorMessage ? { lastErrorMessage: progress.lastErrorMessage } : {}),
              ...(progress.retryable !== undefined ? { retryable: progress.retryable } : {}),
            });
          },
        });

        return NextResponse.json({
          ok: true,
          projectId: requestedProjectId,
          preparation: latestPrep,
          workspace: {
            repoKey: summary.repoKey,
            baseSha: summary.baseSha,
            packageRoot: summary.packageRoot,
            depsFingerprint: summary.depsFingerprint,
            stack: summary.stack,
            componentCount: summary.componentCount,
            stylePaths: summary.stylePaths,
            discoveredProviders: summary.discoveredProviders,
            installedPackageCount: summary.installedPackages.length,
            skippedSpecifiers: summary.skippedSpecifiers,
            fromCache: summary.fromCache,
          },
        });
      } catch (err) {
        const provErr =
          err instanceof WorkspaceProvisionError
            ? err
            : new WorkspaceProvisionError(
                "SOURCE_FETCH_FAILED",
                err instanceof Error ? err.message : "Workspace preparation failed.",
                true,
              );
        const status =
          provErr.code === "REPO_AUTH_REQUIRED"
            ? 403
            : provErr.code === "REVISION_NOT_FOUND"
              ? 404
              : provErr.code === "INVALID_REPO_SPEC" || provErr.code === "UNSAFE_REPO_TREE"
                ? 422
                : 500;
        return NextResponse.json(
          {
            ok: false,
            code: provErr.code,
            error: provErr.message,
            retryable: provErr.retryable,
            preparation: latestPrep,
          },
          { status },
        );
      }
    }

    return NextResponse.json(
      {
        error:
          "Unsupported action. Use 'open', 'save_experiment', 'prepare_approval', 'prepare_workspace', 'get_workspace_status', 'suggest_controls', or 'get'.",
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
