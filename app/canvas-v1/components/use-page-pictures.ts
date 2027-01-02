"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { ownerRequest } from "@/app/cloud/editor/request";
import type { Id } from "@/convex/_generated/dataModel";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { markFitOnOpen } from "@/lib/canvas/fit-on-open";
import type { ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { PICTURED_PREFIX } from "@/lib/project-store";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { AT_ONCE, ownPictures, picturesOn, placePages, takenOff, wantedPictures, type OpenPage, type Shown } from "@/lib/repo/page-pictures";
import { uploadPictures } from "@/lib/repo/setup-requests";
import type { UploadedCapture } from "@/lib/repo/setup-steps";
import { useOpenPage } from "./ScreenEditor";

const AGAIN = 5_000;
/** The pages that had their picture on this canvas before, each with the page whose picture it shows. */
type Placed = Record<string, string>;
const placedKey = (projectId: string) => PICTURED_PREFIX + projectId;
function placedOn(projectId: string): Placed {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(placedKey(projectId)) ?? "{}");
    return typeof kept === "object" && kept && !Array.isArray(kept) ? kept as Placed : {};
  } catch { return {}; }
}
function notePlaced(projectId: string, more: Placed) {
  // Without it, a picture they removed can come back once.
  try { localStorage.setItem(placedKey(projectId), JSON.stringify({ ...placedOn(projectId), ...more })); } catch { /* A full browser still has the canvas. */ }
}

/** One build of one page is asked for once. A page that draws nothing would be asked for again and again. */
const askedFor = (page: OpenPage, route: string) => JSON.stringify([page.designId, page.commit, route]);

/** Takes a picture of the app that is open in the editor wherever the canvas lacks one, a few pages at a time.
 *  Nobody waits for it, so a failure stays quiet. Gives the pages that are new here, each in the place its picture will have. */
export function usePagePictures(projectId: string, canvas: string | undefined, token: string): ReferenceItem[] {
  const { state, dispatch, savedCanvasLoaded } = useCanvas();
  const convex = useConvex();
  const { opened, answer } = useOpenPage();
  const [asked, note] = useState<ReadonlySet<string>>(() => new Set());
  const [job, start] = useState<{ page: OpenPage; routes: string[] }>();
  const page = canvas && projectId && savedCanvasLoaded && opened?.projectId === projectId ? opened : undefined;
  const before = useMemo(() => projectId ? placedOn(projectId) : {}, [projectId]), [since, place] = useState<Placed>({});
  const shows = useMemo(() => ({ ...before, ...since }), [before, since]), placed = useMemo(() => new Set(Object.keys(shows)), [shows]);
  const own = useMemo(() => picturesOn(state.items), [state.items]), on = own.map(([route]) => route);
  const [last, see] = useState<Shown>({ on, off: [] });
  const shown = last.opened === opened && last.on.join() === on.join() ? last : takenOff(last, on, opened);
  if (shown !== last) see(shown);
  const { off } = shown;
  const wanted = useMemo(() => page ? wantedPictures(state.items, page, placed).filter(it => !off.includes(it) && !asked.has(askedFor(page, it))) : [],
    [page, state.items, placed, off, asked]);
  if (!job && page && wanted.length) start({ page, routes: wanted.slice(0, AT_ONCE) });
  const coming = useMemo(() => [...new Set([...job?.routes ?? [], ...wanted])].filter(it => !off.includes(it)), [job, wanted, off]);

  const ask = useEffectEvent(({ page, routes }: { page: OpenPage; routes: string[] }, signal: AbortSignal) =>
    ownerRequest({ action: "picture", projectId, designId: page.designId, routes }, token, signal) as Promise<{ pages: CapturedPage[]; commit: string | null }>);
  const finish = useEffectEvent((taken: UploadedCapture[], same: Placed, commit: string | null | undefined) => {
    if (!job) return;
    const pictures = taken.filter(it => !off.includes(it.path));
    if (pictures.length) dispatch({ type: "PLACE_PAGES", pictures, commit: commit ?? null });
    const more = { ...Object.fromEntries(taken.map(it => [it.path, it.path])), ...same };
    notePlaced(projectId, more);
    place(was => ({ ...was, ...more }));
    // Without an answer, the rest of this app wouldn't get one either.
    const done = commit === undefined ? coming : job.routes;
    note(was => new Set([...was, ...done.map(it => askedFor(job.page, it))]));
    start(undefined);
  });
  const seen = useRef({ build: "", pages: new Map<string, string>() });
  useEffect(() => {
    if (!job || !projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      const reply = await ask(job, signal).catch(async () => {
        await new Promise(done => setTimeout(done, AGAIN));
        return signal.aborted ? undefined : ask(job, signal);
      }).catch(() => undefined);
      const build = askedFor(job.page, "");
      if (seen.current.build !== build) seen.current = { build, pages: new Map() };
      const { own, same } = ownPictures(reply?.pages ?? [], job.page.route, seen.current.pages);
      const taken = own.length && !signal.aborted ? await uploadPictures(own, convex, projectId as Id<"projects">, signal) : [];
      if (!signal.aborted) finish(taken, same, reply?.commit);
    });
    return () => controller.abort();
  }, [job, projectId, convex]);

  // Without this, one that the import brought would come back in a later visit.
  useEffect(() => {
    if (projectId && off.length) notePlaced(projectId, Object.fromEntries(off.map(it => [it, it])));
  }, [projectId, off]);

  const pictures = useMemo(() => {
    const images = new Map(own);
    return [...own, ...Object.entries(shows).flatMap(([route, other]): [string, string][] => {
      const image = !images.has(route) && images.get(other);
      return image ? [[route, image]] : [];
    })];
  }, [own, shows]);
  useEffect(() => {
    if (page) answer?.({ pictures, coming });
  }, [page, answer, pictures, coming]);
  const places = useMemo(() => placePages(state.items, coming.map(path => ({ path, imageUrl: "", width: 0, height: 0 })), null)
    .slice(state.items.length) as ReferenceItem[], [state.items, coming]);
  const first = !state.items.length && !!places.length;
  // The view takes them all in, before there is anything to see.
  useLayoutEffect(() => { if (canvas && first) markFitOnOpen(canvas); }, [canvas, first]);
  return places;
}
