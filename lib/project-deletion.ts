/** Only the authenticated deletion action writes this marker. It grants no
 * access. The two immutable IDs keep a reused slug or a new account separate.
 * Store no names, repo details, paths, or edits in it. */
const marker = (ownerId: string, projectId: string) => "studio:removed:" + JSON.stringify([ownerId, projectId]);

export function projectRemoved(ownerId: string, projectId: string) {
  try { return localStorage.getItem(marker(ownerId, projectId)) === "1"; }
  catch { return false; }
}

function clearBackups(storage: Storage, ownerId: string, projectId: string) {
  const pair = JSON.stringify([ownerId, projectId]);
  // Match a complete pair followed by the design ID, never a project prefix.
  const design = pair.slice(0, -1) + ",";
  for (const key of Object.keys(storage)) {
    if (key === "studio:agreed:" + pair || key.startsWith("studio:pending:" + design) ||
        key.startsWith("studio:unsaved:" + design) || key.startsWith("studio-play:" + projectId + ":")) {
      storage.removeItem(key);
    }
  }
}

/** Call only after the server confirms the project is gone. Session storage
 * is per tab. The marker also guards a last pagehide save from a sleeping tab. */
export function removeProjectBackups(ownerId: string, projectId: string) {
  const key = marker(ownerId, projectId);
  try { localStorage.setItem(key, "1"); }
  catch {
    // On a full device the journals themselves can make room for the marker.
    clearBackups(localStorage, ownerId, projectId);
    localStorage.setItem(key, "1");
  }
  clearBackups(localStorage, ownerId, projectId);
  clearBackups(sessionStorage, ownerId, projectId);
}

export function watchProjectRemoval(ownerId: string, projectId: string, removed: () => void) {
  const key = marker(ownerId, projectId);
  const check = () => {
    if (!projectRemoved(ownerId, projectId)) return;
    try { clearBackups(sessionStorage, ownerId, projectId); } catch { /* Storage is disabled. */ }
    removed();
  };
  const changed = (event: StorageEvent) => { if (event.key === key) check(); };
  window.addEventListener("storage", changed);
  window.addEventListener("pageshow", check);
  check();
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener("pageshow", check);
  };
}
