"use client";

/**
 * Auto-extraction hook — when reference items appear on the canvas without
 * `extracted` data, queue an analysis call via /api/ai/tag.
 *
 * Requests and answers belong to an image, not to an item: a recapture, re-sync
 * or undo keeps the item id and swaps its image. An item only takes the answer
 * for the image it shows, via UPDATE_ITEM on `item.extracted`.
 *
 * A failed image stays unanalyzed. In one visit an image is sent at most
 * MAX_TRIES times. Nothing more is sent once the service says it cannot answer,
 * or has been busy or out of reach MAX_TRIES times in a row. "Try again", a new
 * session or a new visit starts over.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { MAX_TAG_URL_LENGTH } from "@/lib/ai/reference-batch";
import type { TagFailureCode } from "@/lib/ai/tagger";
import { isCapturedPageReference } from "@/lib/canvas/reference-selection";
import type { ReferenceItem, CanvasItem } from "@/lib/canvas/unified-canvas-state";
import type { CanvasAction } from "@/lib/canvas/canvas-reducer";

/** `empty` marks an image the model had nothing to say about. */
type Extracted = NonNullable<ReferenceItem["extracted"]> & { empty?: true };

const CONCURRENT = 3;
const MAX_TRIES = 3;
const BACKOFF_MS = [2_000, 8_000];
const MAX_WAIT_MS = 60_000;

/** `code` is null for a request the service will never accept. */
type ImageFailure = { code: TagFailureCode | null; tries: number; waiting: boolean };
type ServiceFailure = { code: "AI_UNAVAILABLE" | "AI_BUSY"; strikes: number; hold: "none" | "wait" | "stop" };
type Visit = {
  answers: ReadonlyMap<string, Extracted>;
  images: ReadonlyMap<string, ImageFailure>;
  service: ServiceFailure | null;
};
/** `isFinal` marks a service that will not answer until someone fixes it. */
type Outcome = { extracted: Extracted } | { code: TagFailureCode | null; retryAfterMs: number; isFinal?: boolean };

const NEW_VISIT: Visit = { answers: new Map(), images: new Map(), service: null };

/**
 * False for tagged items and for images the tagger cannot fetch or will reject.
 * Older versions saved a failed analysis as three empty lists with no `empty` mark.
 */
function needsAnalysis(item: CanvasItem): item is ReferenceItem {
  if (item.kind !== "reference" || !item.imageUrl) return false;
  if (item.imageUrl.startsWith("blob:") || item.imageUrl.length > MAX_TAG_URL_LENGTH) return false;
  const found = item.extracted;
  return !found || (!found.colors.length && !found.fonts.length && !found.tags.length && !("empty" in found));
}

function imageKey(ref: ReferenceItem): string {
  return `${ref.contentHash ?? ""} ${ref.imageUrl}`;
}

async function analyze(ref: ReferenceItem, signal: AbortSignal): Promise<Outcome> {
  try {
    const res = await fetch("/api/ai/tag", {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageUrl: ref.imageUrl, referenceId: ref.id }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data) {
      if (data.skipped) return { code: null, retryAfterMs: 0 };
      const extracted: Extracted = {
        colors: Array.isArray(data.colors) ? data.colors.slice(0, 6) : [],
        fonts: typeof data.typography === "string" && data.typography ? [data.typography] : [],
        tags: Array.isArray(data.tags) ? data.tags.slice(0, 10) : [],
      };
      if (!extracted.colors.length && !extracted.fonts.length && !extracted.tags.length) extracted.empty = true;
      return { extracted };
    }
    const retryAfterMs = Number(res.headers?.get("retry-after")) * 1000 || 0;
    if (data?.code && data.code !== "AI_UNAVAILABLE") return { code: data.code, retryAfterMs };
    // No code: the route's own guard, or the platform in front of it.
    if (res.status === 429 || res.status === 504) return { code: "AI_BUSY", retryAfterMs };
    if (res.status >= 400 && res.status < 500) return { code: null, retryAfterMs };
    // An answer that names no time to come back will not change by asking again.
    return { code: "AI_UNAVAILABLE", retryAfterMs, isFinal: !retryAfterMs };
  } catch {
    return { code: "AI_UNAVAILABLE", retryAfterMs: 0 };
  }
}

export function useReferenceExtractor(
  items: CanvasItem[],
  dispatch: React.Dispatch<CanvasAction>
) {
  const token = useAuthToken();
  const enabled = !!token || process.env.NODE_ENV !== "production";
  const requests = useRef(new Map<string, AbortController>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [visit, setVisit] = useState(NEW_VISIT);
  const { answers } = visit;
  // `visit` with the answers that arrived since the last render. Decide what to
  // send from this: `requests` has already let go of those images.
  const latest = useRef(NEW_VISIT);

  const save = useCallback((next: Visit) => {
    latest.current = next;
    setVisit(next);
  }, []);

  const startOver = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current.clear();
    save({ ...NEW_VISIT, answers: latest.current.answers });
  }, [save]);

  const later = useCallback((ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      run();
    }, ms);
    timers.current.add(timer);
  }, []);

  const record = useCallback((key: string, outcome: Outcome) => {
    const { answers, images, service } = latest.current;
    const waiting = service?.hold === "wait";
    if ("extracted" in outcome) {
      // An answer proves the service is back, but does not cut a requested wait short.
      save({ answers: new Map(answers).set(key, outcome.extracted), images, service: waiting ? { ...service, strikes: 0 } : null });
      return;
    }
    const { code, retryAfterMs, isFinal } = outcome;
    const tries = code ? (images.get(key)?.tries ?? 0) + 1 : MAX_TRIES;
    const backoff = code === "AI_UNREADABLE" || code === "IMAGE_UNREADABLE" ? BACKOFF_MS[tries - 1] : undefined;
    const next = new Map(images).set(key, { code, tries, waiting: backoff !== undefined });
    if (backoff !== undefined) {
      later(backoff, () => {
        const failure = latest.current.images.get(key);
        if (failure) save({ ...latest.current, images: new Map(latest.current.images).set(key, { ...failure, waiting: false }) });
      });
    }
    if (code !== "AI_BUSY" && code !== "AI_UNAVAILABLE") {
      save({ answers, images: next, service: waiting || service?.hold === "stop" ? service : null });
      return;
    }
    if (isFinal) {
      save({ answers, images: next, service: { code, strikes: MAX_TRIES, hold: "stop" } });
      return;
    }
    // Requests that were already out when the first one failed count once.
    if (service && service.hold !== "none") {
      save({ answers, images: next, service });
      return;
    }
    const strikes = (service?.strikes ?? 0) + 1;
    const wait = Math.max(retryAfterMs, BACKOFF_MS[strikes - 1] ?? 0);
    const stop = strikes >= MAX_TRIES || wait > MAX_WAIT_MS;
    save({ answers, images: next, service: { code, strikes, hold: stop ? "stop" : "wait" } });
    if (!stop) {
      later(wait, () => {
        const current = latest.current.service;
        if (current?.hold === "wait") save({ ...latest.current, service: { ...current, hold: "none" } });
      });
    }
  }, [later, save]);

  // ApiAuthFetch supplies credentials. Cancel queued work when the session
  // changes, while letting in-flight requests survive ordinary canvas edits.
  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const controller of active.values()) controller.abort();
      active.clear();
      startOver();
    };
  }, [token, startOver]);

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
    const { answers, images, service } = latest.current;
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

    if (service && service.hold !== "none") return;
    for (const [key, ref] of wanted) {
      if (active.size >= CONCURRENT) break;
      const failure = images.get(key);
      if (active.has(key) || failure?.waiting || (failure && failure.tries >= MAX_TRIES)) continue;
      const controller = new AbortController();
      active.set(key, controller);
      void analyze(ref, controller.signal).then((outcome) => {
        if (controller.signal.aborted) return;
        active.delete(key);
        record(key, outcome);
      });
    }
  }, [items, visit, enabled, token, record]);

  const stopped = visit.service?.hold === "stop" ? visit.service.code : null;
  const gaveUp = (ref: ReferenceItem) => {
    const failure = visit.images.get(imageKey(ref));
    return !!failure && failure.tries >= MAX_TRIES;
  };
  const unanalyzed = (ref: ReferenceItem) => enabled && needsAnalysis(ref) && !answers.has(imageKey(ref));
  const failed = items.filter((item): item is ReferenceItem =>
    // A screen is the app itself. It works the same without colors and tags read from it.
    item.kind === "reference" && !isCapturedPageReference(item) && unanalyzed(item) && visit.images.get(imageKey(item))?.code !== null
    && (!!stopped || gaveUp(item))).length;

  return {
    isAnalyzing: (ref: ReferenceItem) => unanalyzed(ref) && !stopped && !gaveUp(ref),
    failure: failed ? failureMessage(stopped, failed) : null,
    retry: startOver,
  };
}

function failureMessage(stopped: ServiceFailure["code"] | null, count: number): string {
  const images = count === 1 ? "1 image" : `${count} images`;
  if (!stopped) return `Couldn't analyze ${images}.`;
  return `AI is ${stopped === "AI_BUSY" ? "busy" : "unavailable"}, so ${images} ${count === 1 ? "wasn't" : "weren't"} analyzed.`;
}
