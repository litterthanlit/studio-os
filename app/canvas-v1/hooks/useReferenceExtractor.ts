"use client";

/**
 * Auto-extraction hook — when reference items appear on the canvas without
 * `extracted` data, queue an analysis call via /api/ai/tag.
 *
 * On completion, dispatches UPDATE_ITEM to set `item.extracted`.
 * If the API is unavailable, skips silently.
 */

import { useEffect, useRef } from "react";
import { useStudioApi } from "@/hooks/use-studio-api";
import { mapReferenceBatch, MAX_TAG_URL_LENGTH } from "@/lib/ai/reference-batch";
import type { ReferenceItem, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";

export function useReferenceExtractor(
  items: CanvasItem[],
  dispatch: React.Dispatch<CanvasAction>
) {
  const studioApi = useStudioApi();
  const currentApi = useRef(studioApi);
  // Track which items we've already queued extraction for
  const processedRef = useRef<Set<string>>(new Set());
  // Track which items are currently being analyzed
  const analyzingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    // Auth can finish loading after the canvas. Retry untagged references once
    // with the new credentials and ignore responses from the previous session.
    if (currentApi.current !== studioApi) {
      currentApi.current = studioApi;
      processedRef.current.clear();
      analyzingRef.current.clear();
    }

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
      if (currentApi.current !== studioApi) return;
      try {
        const res = await studioApi("/api/ai/tag", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: ref.imageUrl, referenceId: ref.id }),
        });
        if (!res.ok) return;

        const data = await res.json();
        if (data.skipped || currentApi.current !== studioApi) return;
        const extracted = {
          colors: Array.isArray(data.colors) ? data.colors.slice(0, 6) : [],
          fonts: typeof data.typography === "string" && data.typography ? [data.typography] : [],
          tags: Array.isArray(data.tags) ? data.tags.slice(0, 10) : [],
        };
        dispatch({ type: "UPDATE_ITEM", itemId: ref.id, changes: { extracted } });
      } catch {
        // Tagging is optional. Leave the image usable if the API is down.
      } finally {
        if (currentApi.current === studioApi) analyzingRef.current.delete(ref.id);
      }
    });
  }, [items, dispatch, studioApi]);

  return {
    isAnalyzing: (itemId: string) => analyzingRef.current.has(itemId),
  };
}
