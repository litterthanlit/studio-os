import { NextRequest, NextResponse } from "next/server";
import { extractTasteProfile, type TasteExtractBody } from "@/lib/taste/extract-core";
import { parseEngineReferences, type EngineRunRequestBody } from "@/lib/engine/request";
import { resolveReferenceAssets } from "@/lib/engine/steps/resolveAssets";
import { referenceTasteKey, tasteExtractionInputs } from "@/lib/engine/reference-taste";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

/** POST /api/taste/extract — thin wrapper over lib/taste/extract-core. */
export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<TasteExtractBody & {
    canvasReferences?: EngineRunRequestBody["references"];
  }>(req, {
    requireAuth: true,
    maxBytes: API_LIMITS.aiRequestBytes,
    rateLimit: { namespace: "taste-extract", limit: 30, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;

  const scope = { source: "http" as const, userId: guarded.userId };
  if (Array.isArray(guarded.body.canvasReferences)) {
    const assets = resolveReferenceAssets(parseEngineReferences(guarded.body.canvasReferences));
    const referenceCacheKey = referenceTasteKey(assets);
    const result = await extractTasteProfile({
      projectId: guarded.body.projectId, prompt: guarded.body.prompt,
      references: tasteExtractionInputs(assets), tasteCacheKey: referenceCacheKey,
      forceRefresh: guarded.body.forceRefresh,
    }, scope);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    // The editor persists successful refreshes. Never replace the previous profile with a fallback.
    if (result.fallback) return NextResponse.json({ error: "Reference analysis unavailable" }, { status: 503 });
    return NextResponse.json({ ...result.profile, referenceCacheKey });
  }
  const result = await extractTasteProfile(guarded.body, scope);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result.profile);
}
