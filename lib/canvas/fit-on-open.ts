// lib/canvas/fit-on-open.ts
// One-shot "fit the view when this canvas first opens", for starter canvases made by onboarding,
// so captured references are framed instead of sitting under the Layers panel. A localStorage
// flag, not canvas state: it never syncs and is cleared on first use.

const key = (projectId: string) => `studio-os:fit-on-open:${projectId}`;

export function markFitOnOpen(projectId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key(projectId), "1");
  } catch {
    // Best effort: the canvas still opens, unfitted.
  }
}

/** True once for a marked project; clears the mark. */
export function takeFitOnOpen(projectId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.localStorage.getItem(key(projectId)) !== "1") return false;
    window.localStorage.removeItem(key(projectId));
    return true;
  } catch {
    return false;
  }
}
