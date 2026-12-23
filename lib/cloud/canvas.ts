import type { CanvasItem } from "../canvas/unified-canvas-state";
import type { CloudResponse } from "./types";

/** Never navigate to an imported URL. Only use a local, application-relative path. */
export function screenRoute(item?: CanvasItem) {
  if (!item) return;
  let route: string | undefined;
  if (item.kind === "reference" && item.referenceKind === "current-screen") {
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
  if (route && route.length <= 256 && /^\/(?!\/)[\w/.-]*$/.test(route) && !route.split("/").includes(".."))
    return route;
}

// A read-only view over the same session, never another copy of its private
// screenshots, edits or approval inside the shared canvas document.
export function screenStrip(data: CloudResponse, items: CanvasItem[]) {
  const { session, previews } = data;
  if (session.status === "cancelled" || session.dismissed || session.scope !== "screen") return;
  const cards = [null, ...session.options].flatMap((option) => {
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
  return { cards, x, y, width, height: 390 };
}
