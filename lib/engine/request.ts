// lib/engine/request.ts
// Shared request handling for the engine run routes: validate the body into an
// EngineInput and derive the caller's run-store / design-memory auth.

import type { AgentConvexAuth } from "@/lib/agent/convex-agent-client";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { getReferenceKind, sortReferencesByPriority } from "@/lib/canvas/reference-selection";
import type { EngineInput, EngineReference } from "./types";

const CONVEX_ID = /^[a-z0-9]{16,40}$/;

export type EngineRunRequestBody = {
  projectId?: string;
  mode?: "auto" | "screen" | "screen-set";
  target?: "editor" | "benchmark";
  prompt?: string;
  siteType?: string;
  siteName?: string;
  fidelityMode?: "close" | "balanced" | "push";
  breakpoint?: "desktop" | "mobile";
  references?: Array<Partial<EngineReference>>;
  tasteProfile?: EngineInput["tasteProfile"];
  designTokens?: EngineInput["designTokens"];
  answers?: Record<string, unknown>;
  screenId?: string;
};

const ROLES = new Set(["layout", "typography", "color", "imagery", "components", "mood", "ignore"]);

export function parseEngineReferences(refs: EngineRunRequestBody["references"]): EngineReference[] {
  const normalizedReferences: EngineReference[] = (Array.isArray(refs) ? refs : [])
    .filter((ref): ref is Partial<EngineReference> & { url: string } => Boolean(ref) && typeof ref.url === "string" && ref.url.length > 0)
    .map((ref, index) => {
      const id = typeof ref.id === "string" && ref.id ? ref.id.slice(0, 120) : `reference-${index + 1}`;
      const referenceKind =
        ref.referenceKind === "current-screen" || ref.referenceKind === "inspiration"
          ? ref.referenceKind
          : getReferenceKind({ id });
      return {
        id,
        url: ref.url.slice(0, 4096),
        weight: ref.weight === "primary" || ref.weight === "muted" ? ref.weight : "default",
        referenceKind,
        ...(ref.isStyleRef === true ? { isStyleRef: true } : {}),
        ...(typeof ref.annotation === "string" && ref.annotation.trim() ? { annotation: ref.annotation.trim().slice(0, 500) } : {}),
        ...(typeof ref.contentHash === "string" ? { contentHash: ref.contentHash.slice(0, 64) } : {}),
        ...(Array.isArray(ref.roles) && ref.roles.some((role) => ROLES.has(role))
          ? { roles: [...new Set(ref.roles.filter((role) => ROLES.has(role)))].slice(0, 3) as EngineReference["roles"] }
          : {}),
        ...(Array.isArray(ref.regions)
          ? (() => {
              const regions = ref.regions
                .filter((region) => region && ROLES.has(region.role) && Array.isArray(region.bbox) && region.bbox.length === 4 && region.bbox.every((n) => typeof n === "number" && n >= 0 && n <= 1))
                .slice(0, 8);
              return regions.length > 0 ? { regions } : {};
            })()
          : {}),
      };
    });
  return sortReferencesByPriority(normalizedReferences, (ref) => ref).slice(0, 12);
}

export function parseEngineInput(body: EngineRunRequestBody): { ok: true; input: EngineInput } | { ok: false; error: string } {
  const projectId = typeof body.projectId === "string" ? body.projectId.trim().slice(0, 120) : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
  if (!projectId || !prompt) return { ok: false, error: "projectId and prompt are required" };

  const references = parseEngineReferences(body.references);
  const answers = Object.fromEntries(
    Object.entries(body.answers && typeof body.answers === "object" ? body.answers : {})
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0].length <= 80)
      .slice(0, 3)
      .map(([id, answer]) => [id, answer.slice(0, 120)]),
  );

  return {
    ok: true,
    input: {
      projectId,
      mode: body.mode === "screen" || body.mode === "screen-set" ? body.mode : "auto",
      target: body.target === "benchmark" ? "benchmark" : "editor",
      prompt,
      ...(body.siteType ? { siteType: String(body.siteType).slice(0, 60) } : {}),
      ...(body.siteName ? { siteName: String(body.siteName).slice(0, 80) } : {}),
      fidelityMode: body.fidelityMode === "close" || body.fidelityMode === "push" ? body.fidelityMode : "balanced",
      ...(body.breakpoint === "mobile" || body.breakpoint === "desktop" ? { breakpoint: body.breakpoint } : {}),
      references,
      ...(body.tasteProfile && typeof body.tasteProfile === "object" ? { tasteProfile: body.tasteProfile } : {}),
      ...(body.designTokens && typeof body.designTokens === "object" ? { designTokens: body.designTokens } : {}),
      ...(Object.keys(answers).length > 0 ? { answers } : {}),
      ...(typeof body.screenId === "string" && body.screenId ? { screenId: body.screenId.slice(0, 200) } : {}),
    },
  };
}

/**
 * Signed-in editor on a Convex project → owner-scoped server access (service
 * secret + acting user), so runs land in `generationRuns` and read design
 * memory. Otherwise (local project / dev bypass) → no credentials: in-memory
 * run store and request-supplied taste.
 */
export function engineAuthFor(userId: string | null, projectId: string): AgentConvexAuth {
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (userId && serviceSecret && isConvexConfigured() && CONVEX_ID.test(projectId)) {
    return { serviceSecret, actingUserId: userId };
  }
  return {};
}
