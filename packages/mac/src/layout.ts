/** Where everything goes. No Electron here, so it can be checked without a window. */
import { BAR, NOTICE, PANEL, type Shown } from "./shared";

export type Box = { x: number; y: number; width: number; height: number };

export const SMALLEST = { width: 800, height: 520 };

const under = (notice: string | null) => BAR + (notice ? NOTICE : 0);

/** The height the panel gets, which can be less than the person asked for. */
export function panelHeight(windowHeight: number, notice: string | null, wanted: number, zoom = 1): number {
  // The interface's own pixels grow with its zoom. What the app keeps is measured in the window's.
  return Math.round(Math.max(PANEL.min, Math.min(wanted, (windowHeight - PANEL.rest) / zoom - under(notice))));
}

/** The interface fills the window. The person's app or the canvas lies over the middle of it, except during setup. */
export function layout(size: { width: number; height: number }, shown: Pick<Shown, "place" | "notice" | "panel"> & { setup?: Shown["setup"]; zoom?: number; app: { step: Shown["app"]["step"] } }) {
  const zoom = shown.zoom ?? 1;
  const top = Math.round(under(shown.notice) * zoom);
  const bottom = shown.panel.open ? Math.round(panelHeight(size.height, shown.notice, shown.panel.height, zoom) * zoom) : 0;
  const middle: Box = { x: 0, y: top, width: size.width, height: Math.max(0, size.height - top - bottom) };
  return {
    ui: { x: 0, y: 0, width: size.width, height: size.height } satisfies Box,
    middle,
    app: !shown.setup && shown.place === "app" && shown.app.step === "open",
    canvas: !shown.setup && shown.place === "canvas",
  };
}

/** A window kept from a screen that is gone keeps its size and lets the system place it. */
export function onScreen(kept: Box | undefined, screens: Box[]): Partial<Box> & { width: number; height: number } {
  if (!kept) return { width: 1280, height: 820 };
  const width = Math.max(SMALLEST.width, kept.width);
  const height = Math.max(SMALLEST.height, kept.height);
  // Enough of the top bar has to be on a screen to take hold of.
  const reachable = screens.some((screen) => Math.min(kept.x + width, screen.x + screen.width) - Math.max(kept.x, screen.x) >= 120 &&
    kept.y >= screen.y - 10 && kept.y <= screen.y + screen.height - BAR);
  return reachable ? { x: kept.x, y: kept.y, width, height } : { width, height };
}
