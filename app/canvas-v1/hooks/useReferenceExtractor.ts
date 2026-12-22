"use client";

/**
 * Auto-extraction hook — when reference items appear on the canvas without
 * `extracted` data, queue an analysis call via /api/ai/tag.
 *
 * Requests and answers belong to an image, not to an item: a recapture, re-sync
 * or undo keeps the item id and swaps its image. An item only takes the answer
 * for the image it shows, via UPDATE_ITEM on `item.extracted`.
 * If the API is unavailable, skips silently.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { mapReferenceBatch, MAX_TAG_URL_LENGTH } from "@/lib/ai/reference-batch";
import type { ReferenceItem, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";

type Extracted = NonNullable<ReferenceItem["extracted"]>;

/** False for tagged items and for images the tagger cannot fetch or will reject. */
function needsAnalysis(item: CanvasItem): item is ReferenceItem {
  return item.kind === "reference" && !item.extracted && !!item.imageUrl
    && !item.imageUrl.startsWith("blob:") && item.imageUrl.length <= MAX_TAG_URL_LENGTH;
}

function imageKey(ref: ReferenceItem): string {
  return `${ref.contentHash ?? ""} ${ref.imageUrl}`;
}

export function useReferenceExtractor(
  items: CanvasItem[],
  dispatch: React.Dispatch<CanvasAction>
) {
  const token = useAuthToken();
  const enabled = !!token || process.env.NODE_ENV !== "production";
  const requests = useRef(new Map<string, AbortController>());
  // Null means the analysis failed. It is not tried again until the session changes.
  const [answers, setAnswers] = useState<ReadonlyMap<string, Extracted | null>>(() => new Map());

  // ApiAuthFetch supplies credentials. Cancel queued work when the session
  // changes, while letting an in-flight batch survive ordinary canvas edits.
  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
      setAnswers((prev) => new Map([...prev].filter(([, extracted]) => extracted)));
    };
  }, [token]);

  // A layout effect sees the items of the commit it runs in, so an image swap
  // that was still queued when the answer arrived cannot slip in between.
  useLayoutEffect(() => {
    for (const ref of items) {
      const extracted = needsAnalysis(ref) && answers.get(imageKey(ref));
      if (extracted) dispatch({ type: "UPDATE_ITEM", itemId: ref.id, changes: { extracted } });
    }
  }, [items, answers, dispatch]);

  useEffect(() => {
    if (!enabled) return;
    const active = requests.current;
    const wanted = new Map<string, ReferenceItem>();
    for (const ref of items) {
      if (needsAnalysis(ref) && !answers.has(imageKey(ref))) wanted.set(imageKey(ref), ref);
    }
    for (const [key, controller] of active) {
      if (wanted.has(key)) continue;
      controller.abort();
      active.delete(key);
    }

    const pending: { key: string; ref: ReferenceItem; signal: AbortSignal }[] = [];
    for (const [key, ref] of wanted) {
      if (active.has(key)) continue;
      const controller = new AbortController();
      active.set(key, controller);
      pending.push({ key, ref, signal: controller.signal });
    }

    if (!pending.length) return;
    void mapReferenceBatch(pending, async ({ key, ref, signal }) => {
      if (signal.aborted) return;
      let extracted: Extracted | null = null;
      try {
        const res = await fetch("/api/ai/tag", {
          signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageUrl: ref.imageUrl, referenceId: ref.id }),
        });
        const data = res.ok ? await res.json() : { skipped: true };
        if (!data.skipped) {
          extracted = {
            colors: Array.isArray(data.colors) ? data.colors.slice(0, 6) : [],
            fonts: typeof data.typography === "string" && data.typography ? [data.typography] : [],
            tags: Array.isArray(data.tags) ? data.tags.slice(0, 10) : [],
          };
        }
      } catch {
        // Tagging is optional. Leave the image usable if the API is down.
      }
      if (!signal.aborted) setAnswers((prev) => new Map(prev).set(key, extracted));
    });
  }, [items, answers, enabled, token]);

  return {
    isAnalyzing: (ref: ReferenceItem) => enabled && needsAnalysis(ref) && !answers.has(imageKey(ref)),
  };
}
