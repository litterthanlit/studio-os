import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
} from "@/lib/agent/agent-api-auth";
import { agentRateLimitSubject } from "@/lib/agent/agent-rate-limit";
import { getArtboardTree } from "@/lib/agent/canvas-agent-ops";
import { agentLoadCanvas } from "@/lib/agent/convex-agent-client";
import { normalizeRemoteCanvasState } from "@/lib/canvas/canvas-convex-sync";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";
import { runStressTestMatrix } from "@/lib/stress-test/runner";
import { isStressRecipeId, STRESS_RECIPE_IDS, type StressRecipeId } from "@/lib/stress-test/types";

export const maxDuration = 60;

/**
 * At most one stress-test matrix run in flight per caller on this server instance.
 */
const inFlight = new Map<string, boolean>();

/**
 * POST /api/agent/stress-test
 * Body: { projectId, artboardId, recipes? }
 *
 * Read-only 14-recipe stress-test matrix for a canvas artboard. Never mutates the canvas
 * and never leaks raw internal errors.
 */
export async function POST(req: NextRequest) {
  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }

  const guarded = await readGuardedJson<{
    projectId?: unknown;
    artboardId?: unknown;
    recipes?: unknown;
  }>(req, {
    requireAuth: false,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: {
      namespace: "agent-stress-test",
      limit: 15,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
    },
  });
  if (!guarded.ok) return guarded.response;

  const { projectId, artboardId, recipes } = guarded.body ?? {};

  if (typeof projectId !== "string" || !projectId.trim()) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }
  if (typeof artboardId !== "string" || !artboardId.trim()) {
    return NextResponse.json({ error: "artboardId is required" }, { status: 400 });
  }

  let validatedRecipes: StressRecipeId[] | undefined;
  if (recipes !== undefined) {
    if (!Array.isArray(recipes) || recipes.length === 0 || recipes.length > STRESS_RECIPE_IDS.length) {
      return NextResponse.json(
        { error: `recipes must be an array of 1–${STRESS_RECIPE_IDS.length} valid recipe IDs` },
        { status: 400 },
      );
    }
    const invalid = recipes.find((r) => !isStressRecipeId(r));
    if (invalid !== undefined) {
      return NextResponse.json(
        { error: "recipes contains an invalid stress-test recipe ID" },
        { status: 400 },
      );
    }
    if (new Set(recipes).size !== recipes.length) {
      return NextResponse.json(
        { error: "recipes must not contain duplicate recipe IDs" },
        { status: 400 },
      );
    }
    validatedRecipes = recipes as StressRecipeId[];
  }

  const auth = await authorizeAgentProjectAccess(req, projectId, preAuth);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const slot = agentRateLimitSubject(preAuth) ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "A stress test is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);

  try {
    const convexAuth = agentConvexAuthFromResult(auth);
    const doc = await agentLoadCanvas(convexAuth, auth.projectId!);
    const canvasState = doc?.state
      ? normalizeRemoteCanvasState(doc.state)
      : normalizeRemoteCanvasState(null);

    const tree = getArtboardTree(canvasState, artboardId);
    if (!tree) {
      return NextResponse.json(
        { error: "Artboard not found or not a DesignNode tree" },
        { status: 404 },
      );
    }

    const matrix = await runStressTestMatrix({
      tree,
      recipes: validatedRecipes,
      deadlineMs: 35_000,
    });

    return NextResponse.json(
      {
        projectId: auth.projectId!,
        artboardId,
        ...matrix,
      },
      { status: 200 },
    );
  } catch {
    return NextResponse.json({ error: "Stress test failed" }, { status: 502 });
  } finally {
    inFlight.delete(slot);
  }
}
