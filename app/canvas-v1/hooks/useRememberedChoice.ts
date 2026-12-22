"use client";

import * as React from "react";

const subscribe = () => () => {};

function read(key: string | null): boolean | null {
  if (!key) return null;
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? null : stored === "true";
  } catch {
    return null;
  }
}

/**
 * An on/off choice that this browser remembers. `null` until the person makes one.
 * Pass a `null` key to keep the choice for this session only.
 */
export function useRememberedChoice(key: string | null) {
  const stored = React.useSyncExternalStore(subscribe, () => read(key), () => null);
  const [session, setSession] = React.useState<boolean | null | undefined>(undefined);
  const choose = React.useCallback(
    (next: boolean | null) => {
      setSession(next);
      if (!key) return;
      try {
        if (next === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, String(next));
      } catch {
        // The choice still holds for this session when storage is unavailable.
      }
    },
    [key],
  );
  return [session === undefined ? stored : session, choose] as const;
}
