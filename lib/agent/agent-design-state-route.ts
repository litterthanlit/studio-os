// lib/agent/agent-design-state-route.ts
// For agent routes authorized without a project scope (design contract, visual
// review, request design): when a projectId is present and taste or tokens were
// not passed, load the project's stored design state if the caller may access it.

import type { NextRequest } from "next/server";
import type { DesignSystemTokens } from "@/lib/canvas/generate-system";
import type { TasteProfile } from "@/types/taste-profile";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
  type AgentAuthResult,
} from "./agent-api-auth";
import { resolveAgentDesignState } from "./agent-design-state";

export type OptionalProjectDesignStateResult =
  | {
      ok: true;
      projectId: string | null;
      tasteProfile: TasteProfile | null;
      designTokens: DesignSystemTokens | null;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

export async function resolveDesignStateForOptionalProject(
  req: NextRequest | Request,
  projectId: string | null | undefined,
  passed: { tasteProfile?: TasteProfile | null; designTokens?: DesignSystemTokens | null },
  preAuth?: AgentAuthResult,
): Promise<OptionalProjectDesignStateResult> {
  const tasteProfile = passed.tasteProfile ?? null;
  const designTokens = passed.designTokens ?? null;

  const auth = preAuth ?? (await authorizeAgentRequest(req));
  if (!auth.ok) {
    return { ok: false, status: auth.status, error: auth.error };
  }

  const trimmedProjectId = projectId?.trim() || "";
  if (auth.boundProjectId && trimmedProjectId && trimmedProjectId !== auth.boundProjectId) {
    return { ok: false, status: 403, error: "Token is scoped to a different project" };
  }

  const effectiveProjectId = trimmedProjectId || auth.boundProjectId || "";
  let verifiedProjectAuth: Awaited<ReturnType<typeof authorizeAgentProjectAccess>> | null = null;
  if (auth.boundProjectId) {
    const projectAuth = await authorizeAgentProjectAccess(req, effectiveProjectId, auth);
    if (!projectAuth.ok) {
      return { ok: false, status: projectAuth.status, error: projectAuth.error };
    }
    verifiedProjectAuth = projectAuth;
  }

  if ((tasteProfile && designTokens) || !effectiveProjectId) {
    return { ok: true, projectId: effectiveProjectId || null, tasteProfile, designTokens };
  }

  const projectAuth =
    verifiedProjectAuth ?? (await authorizeAgentProjectAccess(req, effectiveProjectId, auth));
  if (!projectAuth.ok || !projectAuth.projectId) {
    return { ok: true, projectId: effectiveProjectId, tasteProfile, designTokens };
  }

  const design = await resolveAgentDesignState({
    auth: agentConvexAuthFromResult(projectAuth),
    projectId: projectAuth.projectId,
    tasteProfile,
    designTokens,
  });
  return {
    ok: true,
    projectId: effectiveProjectId,
    tasteProfile: design.tasteProfile,
    designTokens: design.storedDesignTokens,
  };
}
