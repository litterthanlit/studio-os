import { pageFor } from "@/lib/editor/cloud/pages";
import type { Catalog } from "@/lib/editor/cloud/session";
import { editorPath } from "@/lib/editor/cloud/link";
import { projectRemoved } from "@/lib/project-deletion";

/** Where the person came from, so the way back leads to the screen they left. */
export type Visit = { projectId: string; canvas?: string; item?: string; screen?: string };

export const visitIn = (params: URLSearchParams): Visit => ({
  projectId: params.get("projectId")!, canvas: params.get("canvas") ?? undefined, item: params.get("item") ?? undefined,
  screen: params.get("screen") ?? undefined,
});

/** Another page is another screen on the canvas. A part belongs to the screen they came from. */
export const visitTo = (visit: Visit, route?: string): Visit =>
  route ? { projectId: visit.projectId, canvas: visit.canvas, screen: route } : visit;

const place = ({ item, screen }: Visit) => ({ ...(item ? { item } : {}), ...(screen ? { screen } : {}) });

export function matchesCanvas(query: string, canvas: string, projectId?: string) {
  const params = new URLSearchParams(query);
  return !!projectId && params.getAll("canvas").length === 1 && params.get("canvas") === canvas &&
    params.getAll("projectId").length === 1 && params.get("projectId") === projectId;
}

export function returnScreen({ item, screen }: Visit, screens: { id: string; path?: string }[], routes: string[]) {
  if (item) return screens.find(entry => entry.id === item)?.id;
  if (!screen) return;
  const exact = screens.find(entry => entry.path === screen);
  if (exact) return exact.id;
  // A static route such as /orders/new outranks /orders/[id]. Without
  // a concrete address, never guess which of several captures to select.
  if (!routes.includes(screen)) return;
  const pages = routes.map(route => ({ route }));
  const matches = screens.filter(entry => entry.path && pageFor(pages, entry.path)?.route === screen);
  return matches.length === 1 ? matches[0].id : undefined;
}

/** Every link inside the editor keeps the way back. */
export const pathFrom = (visit: Visit, params: Record<string, string> = {}) =>
  editorPath(visit.projectId, { ...params, ...(visit.canvas ? { canvas: visit.canvas, ...place(visit) } : {}) });

export const canvasPath = (visit: Visit) =>
  "/canvas?" + new URLSearchParams({ project: visit.canvas!, ...place(visit) });

/** One click belongs to one freshly mounted editor frame. Tab storage
 * survives Back, and a copied URL must never inherit permission to run. */
export function takeEdit(projectId: string, route: string | null) {
  if (typeof window === "undefined" || !route) return false;
  const frame = window.frameElement;
  if (!frame) return false;
  const requested = frame.getAttribute("data-open-page");
  frame.removeAttribute("data-open-page");
  return requested === JSON.stringify([projectId, route]);
}

const stopped = "studio:stopped";
const stops = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(stopped) ?? "[]");
    return Array.isArray(kept) ? kept : [];
  } catch { return []; }
};
/** A saved design whose newest build drew nothing. Building the same code once more would only make them wait again. */
export const hasStopped = (designId: string) => stops().includes(designId);
export function noteStopped(designId: string) {
  try { localStorage.setItem(stopped, JSON.stringify([designId, ...stops().filter(it => it !== designId)].slice(0, 50))); } catch { /* It tries again next time. */ }
}

const key = (ownerId: string, projectId: string) => "studio:agreed:" + JSON.stringify([ownerId, projectId]);
/** Everything the owner is shown before the first run. Newer code, or any other change to it, asks again. */
const scope = ({ repo, root, commit, install, prepare, workspaces, sharedFiles, omitted }: Catalog) =>
  JSON.stringify([repo, root, commit, install, prepare, workspaces, sharedFiles, omitted]);

export function hasAgreed(ownerId: string, projectId: string, catalog: Catalog) {
  try { return localStorage.getItem(key(ownerId, projectId)) === scope(catalog); } catch { return false; }
}
export function agree(ownerId: string, projectId: string, catalog: Catalog) {
  if (projectRemoved(ownerId, projectId)) return;
  try { localStorage.setItem(key(ownerId, projectId), scope(catalog)); } catch { /* It asks next time. */ }
}
