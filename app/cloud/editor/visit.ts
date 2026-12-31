import type { Catalog } from "@/lib/editor/cloud/session";
import { editorPath } from "@/lib/editor/cloud/link";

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

/** Every link inside the editor keeps the way back. */
export const pathFrom = (visit: Visit, params: Record<string, string> = {}) =>
  editorPath(visit.projectId, { ...params, ...(visit.canvas ? { canvas: visit.canvas, ...place(visit) } : {}) });

export const canvasPath = (visit: Visit) =>
  "/canvas?" + new URLSearchParams({ project: visit.canvas!, ...place(visit) });

const pressed = "studio:edit";

/** Edit on the canvas leaves this in the tab. A link from anywhere else can't, so it never starts a build by itself. */
export function pressEdit(projectId: string, route: string) {
  try { sessionStorage.setItem(pressed, JSON.stringify([projectId, route])); } catch { /* The page asks before it runs. */ }
}
export function takeEdit(projectId: string, route: string | null) {
  try {
    const left = sessionStorage.getItem(pressed);
    sessionStorage.removeItem(pressed);
    return left === JSON.stringify([projectId, route]);
  } catch { return false; }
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
  try { localStorage.setItem(key(ownerId, projectId), scope(catalog)); } catch { /* It asks next time. */ }
}
