"use client";

import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";

/** Hears when a notice stands where the canvas would be. Whatever covers the canvas on its way in has to go then. */
export const CanvasClosed = createContext<((closed: boolean) => void) | undefined>(undefined);

/** Why the canvas can't open, and what to do instead. */
export function CanvasNotice({ title, children }: { title: string; children: ReactNode }) {
  const report = useContext(CanvasClosed);
  useLayoutEffect(() => {
    report?.(true);
    return () => report?.(false);
  }, [report]);
  return <main role="alert" className="mx-auto max-w-md p-6">
    <h1 className="text-lg font-medium">{title}</h1>
    {children}
  </main>;
}
