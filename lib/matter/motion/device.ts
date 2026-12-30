import { createContext, createElement, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";

export type Device = { compact: boolean; coarse: boolean };
export type DeviceMode = "auto" | "phone" | "desktop";

const COMPACT = "(max-width: 39.999rem)";
const COARSE = "(pointer: coarse)";

const lists = new Map<string, MediaQueryList>();
function list(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  let mql = lists.get(query);
  if (!mql) {
    mql = window.matchMedia(query);
    lists.set(query, mql);
  }
  return mql;
}

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = list(query);
      if (!mql) return () => {};
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => list(query)?.matches ?? false,
    () => false,
  );
}

const ModeContext = createContext<DeviceMode>("auto");

/** Forces the device for everything inside it. Only the Playground uses it; "auto" follows the real screen. */
export function DeviceProvider({ mode, children }: { mode: DeviceMode; children: ReactNode }) {
  return createElement(ModeContext.Provider, { value: mode }, children);
}

/** `{ compact, coarse }` for this screen, or what the nearest DeviceProvider forces. */
export function useDevice(): Device {
  const mode = useContext(ModeContext);
  const compact = useMedia(COMPACT);
  const coarse = useMedia(COARSE);
  if (mode === "phone") return { compact: true, coarse: true };
  if (mode === "desktop") return { compact: false, coarse: false };
  return { compact, coarse };
}

/** The part of the screen a person can see: its top edge and height, in layout pixels. */
export type VisibleScreen = { top: number; height: number };

const OverlayContext = createContext<HTMLElement | null>(null);

/**
 * Where overlays portal to, for what is inside: a frame that shows an app (a phone, a window) passes its own element,
 * and its sheets, menus and toasts open in it. Without one they go to document.body, as they always have. The element
 * must be a containing block for fixed boxes (contain: layout, or a transform), or they still fill the window. Inside
 * one, useVisibleScreen is the element's box, so a bottom sheet or a phone command menu sizes itself to the frame.
 */
export function OverlayRoot({ container, children }: { container: HTMLElement | null; children: ReactNode }): ReactElement {
  return createElement(OverlayContext.Provider, { value: container }, children);
}

/** The nearest OverlayRoot's element, or undefined (Radix reads it as document.body) when there is none or it is not mounted yet. */
export function useOverlayRoot(): HTMLElement | undefined {
  return useContext(OverlayContext) ?? undefined;
}

/**
 * The visible screen, from window.visualViewport. It shrinks when the on-screen keyboard opens and moves when the
 * page is panned to keep a field in view; the layout viewport, `fixed inset-0` and 100dvh do not always follow it.
 * Inside an OverlayRoot it is the root's element instead, `{ top: 0, height }` of its box, kept current as it
 * resizes: what opens there is drawn in the frame, not the window (a frame's height does not follow a keyboard).
 * Null while disabled, on the server, before the first read, or with no visual viewport: fall back to 100dvh then.
 *
 * @param enabled - Read and follow it only while this is true, such as while a sheet is on a compact screen.
 */
export function useVisibleScreen(enabled: boolean): VisibleScreen | null {
  const [screen, setScreen] = useState<VisibleScreen | null>(null);
  const root = useContext(OverlayContext);
  useLayoutEffect(() => {
    if (!enabled) return;
    const keep = (next: VisibleScreen) => setScreen((prev) => (prev && prev.top === next.top && prev.height === next.height ? prev : next));
    if (root) {
      const read = () => keep({ top: 0, height: Math.round(root.clientHeight) });
      read();
      const ro = new ResizeObserver(read);
      ro.observe(root);
      return () => {
        ro.disconnect();
        setScreen(null);
      };
    }
    const vv = typeof window === "undefined" ? null : window.visualViewport;
    if (!vv) return;
    const read = () => keep({ top: Math.round(vv.offsetTop), height: Math.round(vv.height) });
    read();
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
      setScreen(null);
    };
  }, [enabled, root]);
  return enabled ? screen : null;
}

/* How many sheets are open on the page. One page shares it, like the media queries. */
let sheets = 0;
const sheetListeners = new Set<() => void>();
const sheetChanged = (by: number) => {
  sheets += by;
  sheetListeners.forEach((listener) => listener());
};

/**
 * Counts a sheet (a bottom sheet, or the right-hand one) as open while `open` is true. The sheet calls it with its open state (not its exit), so a
 * toast fired as the sheet closes goes to the usual edge.
 *
 * @param open - Whether the sheet is open.
 */
export function useSheetPresence(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    sheetChanged(1);
    return () => sheetChanged(-1);
  }, [open]);
}

/** Whether a sheet is open anywhere on the page. False on the server and while hydrating. */
export function useSheetOpen(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      sheetListeners.add(onChange);
      return () => sheetListeners.delete(onChange);
    },
    () => sheets > 0,
    () => false,
  );
}

/**
 * The dismissal thresholds from tokens.css: a released drag leaves when it has travelled `distance` of the
 * surface's size, or moves faster than `velocity` px per ms. Read at gesture time, in the browser.
 */
export function readDismiss(): { distance: number; velocity: number } {
  const style = getComputedStyle(document.documentElement);
  const num = (name: string) => {
    const raw = style.getPropertyValue(name).trim();
    const v = Number(raw);
    if (!raw || !Number.isFinite(v) || v <= 0) throw new Error(`tokens.css: ${name} should be a positive number, found "${raw}"`);
    return v;
  };
  return { distance: num("--matter-dismiss-distance"), velocity: num("--matter-dismiss-velocity") };
}
