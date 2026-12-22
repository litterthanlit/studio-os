export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { TagError, tagReference, type TagFailureCode } from "@/lib/ai/tagger";
import { MAX_TAG_URL_LENGTH } from "@/lib/ai/reference-batch";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

const FAILURES: Record<TagFailureCode, { status: number; error: string }> = {
  AI_UNAVAILABLE: { status: 503, error: "AI is unavailable" },
  AI_BUSY: { status: 429, error: "AI is busy" },
  AI_UNREADABLE: { status: 502, error: "The AI answer could not be read" },
  IMAGE_UNREADABLE: { status: 422, error: "The image could not be read" },
};

export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<{ referenceId?: string; imageUrl?: string; archetype?: string }>(req, {
    requireAuth: true,
    maxBytes: API_LIMITS.compositionRequestBytes,
    rateLimit: { namespace: "ai-tag", limit: 120, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;

  const { referenceId, imageUrl, archetype } = guarded.body;
  if (typeof imageUrl !== "string" || !imageUrl) {
    return NextResponse.json({ error: "imageUrl is required" }, { status: 400 });
  }
  if (imageUrl.length > MAX_TAG_URL_LENGTH) {
    return NextResponse.json({ error: "imageUrl is too long" }, { status: 413 });
  }

  // Blob URLs can't be fetched server-side — skip tagging silently
  if (imageUrl.startsWith("blob:")) {
    return NextResponse.json({ skipped: true, reason: "blob url" });
  }

  void referenceId;

  try {
    return NextResponse.json(await tagReference(imageUrl, archetype));
  } catch (error) {
    const { code, providerStatus, retryAfterSeconds } = error instanceof TagError ? error : new TagError("AI_UNAVAILABLE");
    console.error(JSON.stringify({ event: "ai_failure", route: "/api/ai/tag", code, providerStatus }));
    const { status, error: message } = FAILURES[code];
    const retryAfter = retryAfterSeconds ?? (code === "AI_BUSY" ? 10 : null);
    return NextResponse.json(
      { error: message, code },
      { status, ...(retryAfter ? { headers: { "Retry-After": String(retryAfter) } } : {}) },
    );
  }
}
