// Some host iframes deny even reading window.localStorage. Hints and viewport
// preferences must never be required to mount or edit a cloud project.
export function readCanvasPreference(key: string, unavailable: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return unavailable;
  }
}

export function writeCanvasPreference(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // The in-memory interaction still works with blocked or full storage.
  }
}
