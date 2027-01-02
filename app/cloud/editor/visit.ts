import { savedPageFor } from "@/lib/editor/cloud/pages";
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
  // Use the same route evidence as the Edited badge. A partial list
  // cannot confirm a dynamic page, even when only one capture matches.
  if (!routes.includes(screen)) return;
  const page = [{ route: screen }];
  const matches = screens.filter(entry => entry.path && savedPageFor(page, entry.path, routes));
  return matches.length === 1 ? matches[0].id : undefined;
}

/** Every link inside the editor keeps the way back. */
export const pathFrom = (visit: Visit, params: Record<string, string> = {}) =>
  editorPath(visit.projectId, { ...params, ...(visit.canvas ? { canvas: visit.canvas, ...place(visit) } : {}) });

export const canvasPath = (visit: Visit) =>
  "/canvas?" + new URLSearchParams({ project: visit.canvas!, ...place(visit) });

/** A page of an app opens with the canvas behind it. `edit` is what the editor is asked for. */
export const pageQuery = (projectId: string, canvas: string, route?: string) =>
  pathFrom({ projectId, canvas, screen: route }, route ? { route } : {}).split("?")[1];
export const appPath = (canvas: string, edit: string) => "/canvas?" + new URLSearchParams({ project: canvas, edit });

/** With a key held, a link opens in a place of its own. */
export const plain = (event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) =>
  !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

/** A page by its path, or a component by the code that draws it. */
export type Wanted = { route: string } | { file: string; name: string };
export function wantedIn(params: URLSearchParams): Wanted | undefined {
  const route = params.get("route"), file = params.get("file"), name = params.get("name");
  return route ? { route } : file && name ? { file, name } : undefined;
}
/** Whether a link leads to a page, rather than to the list of them. */
export const opensPage = (params: URLSearchParams) => params.has("designId") || !!wantedIn(params);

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
