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
  agentSaveComponentExperiment,
} from "@/lib/agent/convex-agent-client";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import {
  buildBindingInventory,
  discoverComponentCatalog,
} from "@/lib/components/live-component-adapter";
import { defaultHostCompatibilityMatrix } from "@/lib/components/live-component-controls";
import { generateAiSuggestedControls } from "@/lib/components/live-component-ai-controls";
import { resolveAuthorizedComponentWorkspace } from "@/lib/components/live-component-workspace";
import type {
  BindingInventory,
  BindingScalarValue,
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

      if (
        !decisionId &&
        resolvedRepoKey &&
        resolvedModulePath &&
        resolvedExportName &&
        ((Array.isArray(body.repoFiles) && body.repoFiles.length > 0) || resolvedBaseSha)
      ) {
        const callerFiles = Array.isArray(body.repoFiles) ? (body.repoFiles as RepoFileEntry[]) : [];
        const ws = await resolveAuthorizedComponentWorkspace({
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

    return NextResponse.json(
      { error: "Unsupported action. Use 'open', 'save_experiment', 'suggest_controls', or 'get'." },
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
