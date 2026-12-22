"use client";

import * as React from "react";
import { readCanvasPreference, writeCanvasPreference } from "../lib/optional-storage";

const subscribe = () => () => {};

function read(key: string | null): boolean | null {
  const stored = key ? readCanvasPreference(key) : null;
  return stored === null ? null : stored === "true";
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
      if (key) writeCanvasPreference(key, next === null ? null : String(next));
    },
    [key],
  );
  return [session === undefined ? stored : session, choose] as const;
}
