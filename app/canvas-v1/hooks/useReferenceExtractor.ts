"use client";

/**
 * Auto-extraction hook — when reference items appear on the canvas without
 * `extracted` data, queue an analysis call via /api/ai/tag.
 *
 * On completion, dispatches UPDATE_ITEM to set `item.extracted`.
 * If the API is unavailable, skips silently.
 */

import { useEffect, useRef, useState } from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { mapReferenceBatch, MAX_TAG_URL_LENGTH } from "@/lib/ai/reference-batch";
import { useCanvasStateGetter } from "@/lib/canvas/canvas-store";
import type { ReferenceItem, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";

export function useReferenceExtractor(
  projectId: string,
  items: CanvasItem[],
  dispatch: React.Dispatch<CanvasAction>
) {
  const token = useAuthToken();
  const getCanvas = useCanvasStateGetter();
  const jobs = useRef(new Map<string, { ref: ReferenceItem; controller: AbortController }>());
  const [analyzing, setAnalyzing] = useState<ReadonlySet<string>>(() => new Set());

  // ApiAuthFetch supplies credentials. Cancel queued work when the session
  // changes, while letting an in-flight batch survive ordinary canvas edits.
  useEffect(() => {
    const active = jobs.current;
    return () => {
      for (const job of active.values()) job.controller.abort();
      active.clear();
    };
  }, [projectId, token]);

  useEffect(() => {
    if (!token && process.env.NODE_ENV === "production") return;
    const active = jobs.current;
    const pending = [];
    const seen = new Set<string>();
    for (const ref of items) {
      if (ref.kind !== "reference" || ref.extracted || !ref.imageUrl) continue;
      if (ref.imageUrl.startsWith("blob:") || ref.imageUrl.length > MAX_TAG_URL_LENGTH) continue;
      seen.add(ref.id);
      // Recapture keeps the item ID. A move, resize or note keeps the image.
      const previous = active.get(ref.id);
      if (previous && sameImage(previous.ref, ref)) continue;
      previous?.controller.abort();
      const job = { ref, controller: new AbortController() };
      active.set(ref.id, job);
      pending.push(job);
    }
    for (const [id, job] of active) {
      if (seen.has(id)) continue;
      job.controller.abort();
      active.delete(id);
    }

    if (!pending.length) return;
    void mapReferenceBatch(pending, async ({ ref, controller }) => {
      const { signal } = controller;
      if (signal.aborted) return;
      setAnalyzing((ids) => new Set(ids).add(ref.id));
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
        const current = getCanvas().items.find((item) => item.id === ref.id);
        if (current?.kind !== "reference" || current.extracted || !sameImage(current, ref)) return;
        const extracted = {
          colors: Array.isArray(data.colors) ? data.colors.slice(0, 6) : [],
          fonts: typeof data.typography === "string" && data.typography ? [data.typography] : [],
          tags: Array.isArray(data.tags) ? data.tags.slice(0, 10) : [],
        };
        dispatch({ type: "UPDATE_ITEM", itemId: ref.id, changes: { extracted } });
      } catch {
        // Tagging is optional. Leave the image usable if the API is down.
      } finally {
        if (!active.has(ref.id) || active.get(ref.id)?.controller === controller) {
          setAnalyzing((ids) => {
            const next = new Set(ids);
            next.delete(ref.id);
            return next;
          });
        }
      }
    });
  }, [items, dispatch, token, projectId, getCanvas]);

  return {
    isAnalyzing: (itemId: string) => analyzing.has(itemId),
  };
}

function sameImage(a: ReferenceItem, b: ReferenceItem): boolean {
  return a.imageUrl === b.imageUrl && a.contentHash === b.contentHash && a.storageId === b.storageId;
}
