// Preferences and one-time hints kept in this browser. Storage that is full or blocked throws, and a
// throw while the canvas opens or runs an effect closes the editor along with its unsaved edits.

/** The stored value, or `whenBlocked` in a browser that does not allow storage at all. */
export function readCanvasPreference(key: string, whenBlocked: string | null = null): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return whenBlocked;
  }
}

/** Stores a value, or removes it for `null`. False when the browser did not keep it. */
export function writeCanvasPreference(key: string, value: string | null): boolean {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
