// lib/repo/page-pictures.ts
// Pictures that Studio takes of pages it built itself. The canvas shows an app with them that has no public address.

import { CAPTURE_REFERENCE_ID_PREFIX, isCapturedPageReference } from "@/lib/canvas/reference-selection";
import type { CanvasItem, ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { liveRoute, screenRoute } from "@/lib/cloud/canvas";
import type { PageLink } from "@/lib/editor/page/protocol";
import type { CapturedPage } from "@/lib/repo/capture-pages";
import { mergeDiscoveredNavigationPaths, MOST_PAGES } from "@/lib/repo/capture-paths";
import { SCREEN_GAP, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_X, SCREEN_Y, type UploadedCapture } from "@/lib/repo/setup-steps";

/** In one request, so that each picture is on the canvas soon after it was taken. */
export const AT_ONCE = 3;

/** What the editor says about the page that is open in it. */
export type OpenPage = {
  projectId: string;
  designId: string;
  route: string;
  /** The code it was built from. */
  commit: string | null;
  /** The other addresses of an app that draws them all, the most useful first. */
  others: string[];
};

/** The pages that an app's links lead to: Home, then its navigation, then what a page mentions. The ones that are `known` stay in front. */
export function linkedPages(links: PageLink[], known = ["/"]) {
  const families = new Set<string>();
  let reading = false;
  const navLinks = links.filter(({ to, in: place }) => {
    // Every link above the text counts. After that, one order or one product stands for all of them.
    reading ||= place === "main";
    const family = to.slice(0, to.lastIndexOf("/"));
    return !reading || !family || (!families.has(family) && families.add(family));
  }).map((it, order) => ({ href: it.to, tier: it.in, order }));
  const found = mergeDiscoveredNavigationPaths({ baseUrl: "https://app.invalid", navLinks, staticPaths: [],
    visitedPaths: new Set(), capturedFinalPaths: new Set(), maxAdditional: Infinity });
  return [...new Set([...known, ...found.filter(route => liveRoute("screen", route))])].slice(0, MOST_PAGES);
}

/** The page that a picture on the canvas shows. Older canvases don't say what kind of picture it is. */
function pageOn(item: CanvasItem) {
  return item.kind === "reference" && isCapturedPageReference(item) ? screenRoute({ ...item, referenceKind: "current-screen" }) : undefined;
}

export const picturesOn = (items: CanvasItem[]) => items.flatMap((item): [route: string, image: string][] => {
  const route = pageOn(item);
  return route ? [[route, (item as ReferenceItem).imageUrl]] : [];
});

/** The pages with a picture on the canvas, the ones that they took off it, and the build that each page was last asked for. */
export type Shown = { on: string[]; off: string[]; asked: ReadonlyMap<string, string>; opened?: OpenPage };

/** A picture that they take off the canvas stays off it until they open that page again. Then it can be asked for again. */
export function takenOff(was: Shown, on: string[], opened?: OpenPage): Shown {
  const off = new Set([...was.off, ...was.on].filter(route => !on.includes(route))), asked = new Map(was.asked);
  if (opened && opened !== was.opened && off.delete(opened.route)) asked.delete(opened.route);
  return { on, opened, off: [...off], asked };
}

/** The pages to take a picture of: the open one when it has none or its code is newer, and each of the others once.
 *  `placed` are the ones that had theirs before. Without it, a picture they removed would come back. */
export function wantedPictures(items: CanvasItem[], page: OpenPage, placed: ReadonlySet<string>) {
  const shown = new Map<string, ReferenceItem>();
  for (const item of items) {
    const route = pageOn(item);
    if (route && !shown.has(route)) shown.set(route, item as ReferenceItem);
  }
  const here = shown.get(page.route);
  // A picture of the public site is right for as long as that is. Re-sync looks after it.
  const stale = !here || (!here.sourceUrl && (here.captureCommit ?? null) !== page.commit);
  const room = MOST_PAGES - shown.size - (here ? 0 : 1);
  return [...(stale ? [page.route] : []), ...page.others.filter(route => !shown.has(route) && !placed.has(route)).slice(0, Math.max(0, room))];
}

/** Which of these pictures the canvas gets. Home often only leads to another page. Two addresses that show the same page have one
 *  picture between them, and the page that is open always has its own. `seen` says for each page which address had it first. */
export function ownPictures(pages: CapturedPage[], open: string, seen: Map<string, string>) {
  const same: Record<string, string> = {};
  const own = pages.flatMap(it => {
    if (!it.ok) return [];
    const route = it.requestedPath ?? it.path, first = seen.get(it.path);
    if (first && first !== route && route !== open) {
      same[route] = first;
      return [];
    }
    if (!first) seen.set(it.path, route);
    return { ...it, path: route };
  });
  return { own, same };
}

/** A page that has a picture gets the new one in its place. Every other one takes the first place of the import's grid that is free. */
export function placePages(items: CanvasItem[], pictures: UploadedCapture[], commit: string | null): CanvasItem[] {
  const next = [...items];
  const taken = (x: number, y: number) => next.some(it =>
    it.x < x + SCREEN_WIDTH && it.x + it.width > x && it.y < y + SCREEN_HEIGHT && it.y + it.height > y);
  for (const { path, imageUrl, storageId, contentHash } of pictures) {
    const picture = { imageUrl, storageId, contentHash, captureCommit: commit ?? undefined };
    const at = next.findIndex(it => pageOn(it) === path);
    if (at >= 0) {
      // What was read from the old picture goes with it.
      next[at] = { ...next[at] as ReferenceItem, ...picture, extracted: undefined, compositionAnalysis: undefined, perception: undefined };
      continue;
    }
    let x = SCREEN_X, y = SCREEN_Y;
    for (let n = 1; taken(x, y); n++) {
      x = SCREEN_X + (n % 3) * (SCREEN_WIDTH + SCREEN_GAP);
      y = SCREEN_Y + Math.floor(n / 3) * (SCREEN_HEIGHT + SCREEN_GAP);
    }
    let id = CAPTURE_REFERENCE_ID_PREFIX + "studio" + path.replace(/[^a-z0-9]+/gi, "-").slice(0, 48);
    while (next.some(it => it.id === id)) id += "-2";
    next.push({
      id, kind: "reference", x, y, width: SCREEN_WIDTH, height: SCREEN_HEIGHT, locked: false,
      zIndex: Math.max(0, ...next.map(it => it.zIndex ?? 0)) + 1,
      title: path, captureSourceRoute: path, referenceKind: "current-screen", weight: "default", ...picture,
    });
  }
  return next;
}
