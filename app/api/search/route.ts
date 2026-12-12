export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { API_LIMITS, readGuardedJson } from "@/lib/security/api-guard";

export type SearchResult = {
  id: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  title: string | null;
  board: string | null;
  tags: string[];
  mood: string | null;
  style: string | null;
  contentType: string | null;
  similarity: number;
};

export type SearchResponse = {
  results: SearchResult[];
  mode: "semantic" | "unavailable";
  query: string;
};

export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<{ query?: string; projectId?: string; limit?: number }>(req, {
    requireAuth: true,
    maxBytes: API_LIMITS.compositionRequestBytes,
    rateLimit: { namespace: "search", limit: 120, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;

  const query = guarded.body?.query;

  if (typeof query !== "string" || !query.trim()) {
    return NextResponse.json({ error: "query is required" }, { status: 400 });
  }

  // Semantic retrieval has no backing index yet. Preserve the endpoint's
  // unavailable response without sending the query to an embedding service.
  const response: SearchResponse = {
    results: [],
    mode: "unavailable",
    query: query.trim(),
  };
  return NextResponse.json(response);
}
