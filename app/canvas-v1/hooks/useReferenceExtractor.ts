"use client";

/**
 * Auto-extraction hook — when reference items appear on the canvas without
 * `extracted` data, queue an analysis call via /api/ai/tag.
 *
 * On completion, dispatches UPDATE_ITEM to set `item.extracted`.
 * If the API is unavailable, skips silently.
 */

import { useEffect, useRef } from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { mapReferenceBatch, MAX_TAG_URL_LENGTH } from "@/lib/ai/reference-batch";
import type { ReferenceItem, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";

export function useReferenceExtractor(
  items: CanvasItem[],
  dispatch: React.Dispatch<CanvasAction>
) {
  const token = useAuthToken();
  const session = useRef<AbortController | null>(null);
  // Track which items we've already queued extraction for
  const processedRef = useRef<Set<string>>(new Set());
  // Track which items are currently being analyzed
  const analyzingRef = useRef<Set<string>>(new Set());

  // ApiAuthFetch supplies credentials. Cancel queued work when the session
  // changes, while letting an in-flight batch survive ordinary canvas edits.
  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    processedRef.current.clear();
    analyzingRef.current.clear();
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    const signal = session.current?.signal;
    if (!signal || (!token && process.env.NODE_ENV === "production")) return;
    const pending: ReferenceItem[] = [];
    for (const ref of items) {
      if (ref.kind !== "reference" || ref.extracted || processedRef.current.has(ref.id)) continue;
      processedRef.current.add(ref.id);
      // Avoid uploading images the tagger cannot fetch or will reject.
      if (!ref.imageUrl || ref.imageUrl.startsWith("blob:") || ref.imageUrl.length > MAX_TAG_URL_LENGTH) continue;
      analyzingRef.current.add(ref.id);
      pending.push(ref);
    }

    if (!pending.length) return;
    void mapReferenceBatch(pending, async (ref) => {
      if (signal.aborted) return;
      try {
        const res = await fetch("/api/ai/tag", {
          signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: ref.imageUrl, referenceId: ref.id }),
        });
        if (!res.ok) return;

        const data = await res.json();
        if (data.skipped || signal.aborted) return;
        const extracted = {
          colors: Array.isArray(data.colors) ? data.colors.slice(0, 6) : [],
          fonts: typeof data.typography === "string" && data.typography ? [data.typography] : [],
          tags: Array.isArray(data.tags) ? data.tags.slice(0, 10) : [],
        };
        dispatch({ type: "UPDATE_ITEM", itemId: ref.id, changes: { extracted } });
      } catch {
        // Tagging is optional. Leave the image usable if the API is down.
      } finally {
        if (!signal.aborted) analyzingRef.current.delete(ref.id);
      }
    });
  }, [items, dispatch, token]);

  return {
    isAnalyzing: (itemId: string) => analyzingRef.current.has(itemId),
  };
}
