import { NextRequest, NextResponse } from "next/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  agentConvexAuthFromResult,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import {
  agentGetComponentDecision,
  agentOpenOrResumeComponentDecision,
  agentSaveComponentExperiment,
} from "@/lib/agent/convex-agent-client";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { canonicalOriginFromRequest } from "@/lib/security/origin";
import {
  defaultHostCompatibilityMatrix,
  selectSuggestedControls,
} from "@/lib/components/live-component-controls";
import type {
  BindingInventory,
  BindingScalarValue,
  EditScopeKind,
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
 *  - `open`: open or resume a durable live component decision, returning the verified
 *    BindingInventory, SuggestedInspector for `intent`, host compatibility matrix,
 *    and secure web fallback `resumeUrl`.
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
      return NextResponse.json({
        ok: true,
        decision,
        resumeUrl: `${origin}/projects/${requestedProjectId}?decision=${decision.decisionId}`,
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
      const inventory =
        body.inventory && typeof body.inventory === "object"
          ? (body.inventory as BindingInventory)
          : undefined;
      const suggested =
        inventory && intent ? selectSuggestedControls(inventory, intent) : undefined;

      const decision = await agentOpenOrResumeComponentDecision(convexAuth, {
        projectId: requestedProjectId as Id<"projects">,
        ...(decisionId ? { decisionId } : {}),
        ...(typeof body.componentId === "string" ? { componentId: body.componentId } : {}),
        ...(typeof body.exampleId === "string" ? { exampleId: body.exampleId } : {}),
        ...(typeof body.repoKey === "string" ? { repoKey: body.repoKey } : {}),
        ...(typeof body.baseSha === "string" ? { baseSha: body.baseSha } : {}),
        ...(typeof body.packageRoot === "string" ? { packageRoot: body.packageRoot } : {}),
        ...(typeof body.modulePath === "string" ? { modulePath: body.modulePath } : {}),
        ...(typeof body.exportName === "string" ? { exportName: body.exportName } : {}),
        ...(typeof body.stack === "string"
          ? {
              stack: body.stack as
                | "react-storybook"
                | "react-vite"
                | "react-next"
                | "react-generic"
                | "unsupported",
            }
          : {}),
        ...(typeof body.adapterStatus === "string"
          ? {
              adapterStatus: body.adapterStatus as
                | "indexed"
                | "live_preview"
                | "needs_setup"
                | "source_confirmed"
                | "unsupported",
            }
          : {}),
        ...(typeof body.inventoryHash === "string" ? { inventoryHash: body.inventoryHash } : {}),
        ...(inventory ? { inventory } : {}),
        ...(intent ? { intent } : {}),
        ...(suggested ? { suggested } : {}),
        ...(host ? { host } : {}),
      });

      const resolvedSuggested =
        decision.lastSuggested ??
        (decision.inventory && intent
          ? selectSuggestedControls(decision.inventory as BindingInventory, intent)
          : undefined);

      return NextResponse.json({
        ok: true,
        decision,
        suggested: resolvedSuggested ?? null,
        resumeUrl: `${origin}/projects/${requestedProjectId}?decision=${decision.decisionId}`,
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

      return NextResponse.json({
        ok: true,
        decision,
        resumeUrl: `${origin}/projects/${requestedProjectId}?decision=${decision.decisionId}`,
      });
    }

    return NextResponse.json(
      { error: "Unsupported action. Use 'open', 'save_experiment', or 'get'." },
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
