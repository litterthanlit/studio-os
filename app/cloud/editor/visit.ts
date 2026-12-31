import type { Catalog } from "@/lib/editor/cloud/session";
import { editorPath } from "@/lib/editor/cloud/link";

/** Where the person came from, so the way back leads to the screen they left. */
export type Visit = { projectId: string; canvas?: string; item?: string };

export const visitIn = (params: URLSearchParams): Visit => ({
  projectId: params.get("projectId")!, canvas: params.get("canvas") ?? undefined, item: params.get("item") ?? undefined,
});

/** Every link inside the editor keeps the way back. */
export const pathFrom = ({ projectId, canvas, item }: Visit, params: Record<string, string> = {}) =>
  editorPath(projectId, { ...params, ...(canvas ? { canvas, ...(item ? { item } : {}) } : {}) });

export const canvasPath = ({ canvas, item }: Visit) =>
  "/canvas?" + new URLSearchParams({ project: canvas!, ...(item ? { item } : {}) });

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

const key = (ownerId: string, projectId: string) => "studio:agreed:" + JSON.stringify([ownerId, projectId]);
/** Everything the owner is shown before the first run. Newer code, or any other change to it, asks again. */
const scope = ({ repo, root, commit, install, prepare, workspaces, omitted }: Catalog) =>
  JSON.stringify([repo, root, commit, install, prepare, workspaces, omitted]);

export function hasAgreed(ownerId: string, projectId: string, catalog: Catalog) {
  try { return localStorage.getItem(key(ownerId, projectId)) === scope(catalog); } catch { return false; }
}
export function agree(ownerId: string, projectId: string, catalog: Catalog) {
  try { localStorage.setItem(key(ownerId, projectId), scope(catalog)); } catch { /* It asks next time. */ }
}
