import type { CanvasItem } from "../canvas/unified-canvas-state";
import type { CloudResponse } from "./types";
import { orderedOptions } from "./layout";

export type LiveEntry = "screen" | "html" | "scene";

/** The menu only creates a route inside the current project. Source and
 * runtime checks still run against the pinned checkout before consent. */
export function liveRoute(kind: LiveEntry, input: string) {
  const value = input.trim();
  if (kind === "scene") return /^[A-Za-z]\w{0,63}$/.test(value) ? "/_studio/scene/" + value : undefined;
  if (kind === "html") {
    if (value.length > 512 || !/\.html$/i.test(value) || /\.config\.html$/i.test(value)) return;
    if (
      value.split("/").every((p) => /^[\w@()[\] .-]+$/.test(p) && !p.startsWith(".") && p !== "node_modules")
    )
      return "/_studio/static/" + value;
    return;
  }
  if (value.length > 256 || !/^\/[\w/.-]*$/.test(value) || value.includes("//")) return;
  if (
    value.startsWith("/_studio/") ||
    value.split("/").some((p) => p.startsWith(".") || p === "node_modules")
  )
    return;
  return value;
}

/** Never navigate to an imported URL. Only use a validated local path. */
export function screenRoute(item?: CanvasItem) {
  if (!item) return;
  let route: string | undefined;
  if (item.kind === "reference" && item.referenceKind === "current-screen") {
    if (item.captureSourceRoute !== undefined) {
      return typeof item.captureSourceRoute === "string" ? liveRoute("screen", item.captureSourceRoute) : undefined;
    }
    if (item.sourceUrl) {
      try {
        const url = new URL(item.sourceUrl);
        if (url.protocol === "https:" || url.protocol === "http:") route = url.pathname;
      } catch {
        return;
      }
    } else route = item.title;
  }
  if (item.kind === "artboard") route = item.captureSourceRoute;
  if (route) return liveRoute("screen", route);
}

// A public pathname on a pre-route capture may include the server mount.
// Keep that provenance through launch without sending the URL or its query.
export function screenLaunch(item?: CanvasItem) {
  const route = screenRoute(item);
  if (!route) return;
  const legacy = item?.kind === "reference" && item.captureSourceRoute === undefined && item.sourceUrl;
  return { route, ...(legacy ? { legacyCapture: true as const } : {}) };
}

// Only layout belongs here. Keep private captures, edits and approval in the
// original session and out of the shared canvas document.
export function screenStrip(data: CloudResponse, items: CanvasItem[]) {
  const { session, previews } = data;
  if (session.status === "cancelled" || session.dismissed || session.scope !== "screen") return;
  const cards = [null, ...orderedOptions(session)].flatMap((option) => {
    const id = option?.id ?? null;
    const image = previews?.find((p) => p.optionId === id)?.image;
    return image?.startsWith("data:image/jpeg;base64,")
      ? [{ id, image, title: option?.title ?? "Original" }]
      : [];
  });
  if (!cards.length) return;
  const anchor = items.find((item) => screenRoute(item) === session.route);
  const x = anchor?.x ?? 100;
  const width = 480 * cards.length + 24 * (cards.length - 1);
  const y = items.reduce(
    (bottom, item) =>
      item.x + item.width > x - 24 && item.x < x + width + 24
        ? Math.max(bottom, item.y + item.height + 104)
        : bottom,
    100,
  );
  // Positions are private session metadata in canvas coordinates. Place new
  // previews in the next free slot without covering a hand-positioned card.
  const placed = session.layout?.positions ?? [];
  let slot = x;
  const positioned = cards.map((card, index) => {
    const saved = placed.find((p) => p.optionId === card.id);
    if (saved) return { ...card, x: saved.x, y: saved.y };
    // Dragging a card out of the row must not pull the others into its slot.
    slot = Math.max(slot, x + index * 504);
    while (placed.some((p) => Math.abs(p.x - slot) < 504 && Math.abs(p.y - (y + 48)) < 368)) slot += 504;
    const next = { ...card, x: slot, y: y + 48 };
    slot += 504;
    return next;
  });
  const left = Math.min(...positioned.map((c) => c.x));
  const top = Math.min(...positioned.map((c) => c.y)) - 48;
  return {
    cards: positioned,
    x: left,
    y: top,
    width: Math.max(...positioned.map((c) => c.x)) + 480 - left,
    height: Math.max(...positioned.map((c) => c.y)) + 344 - top,
  };
}
