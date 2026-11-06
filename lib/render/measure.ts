import type { RenderedNode } from "./types";

/** What the checks need from a render: per-node metrics plus the viewport and document size. */
export type RenderMetrics = {
  viewport: { width: number };
  document: { width: number; height: number };
  nodes: Record<string, RenderedNode>;
};

/**
 * Measures every `[data-node-id]` element under `root`, in the root's own CSS pixels:
 * boxes are relative to the root's top-left and divided by `scale` (the canvas zoom), so the
 * editor's zoomed canvas and the server renderer produce the same numbers.
 *
 * Runs in a browser. The server renderer serializes it into the page, so it must not call
 * anything outside its own body.
 */
export function measureRenderedNodes(root: Element, scale: number): Omit<RenderMetrics, "viewport"> {
  const isTransparent = (color: string) => color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color);
  const origin = root.getBoundingClientRect();
  const nodes: Record<string, RenderedNode> = {};
  const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-node-id]"));
  if (root instanceof HTMLElement && root.dataset.nodeId) elements.unshift(root);
  for (const element of elements) {
    const id = element.dataset.nodeId!;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    let backgroundColor = "rgba(250, 250, 248, 1)";
    let overImage = false;
    for (let current: HTMLElement | null = element; current; current = current.parentElement) {
      const currentStyle = getComputedStyle(current);
      if (current !== element && current.querySelector(":scope > img[alt='']")) overImage = true;
      if (currentStyle.backgroundImage !== "none") overImage = true;
      if (!isTransparent(currentStyle.backgroundColor)) {
        backgroundColor = currentStyle.backgroundColor;
        break;
      }
    }
    const declared = element.dataset.nodeType as RenderedNode["type"] | undefined;
    const type: RenderedNode["type"] =
      declared ??
      (element.tagName === "IMG"
        ? "image"
        : element.tagName === "HR"
          ? "divider"
          : element.tagName === "BUTTON" || element.getAttribute("role") === "button"
            ? "button"
            : element.tagName === "P" || element.tagName === "A"
              ? "text"
              : "frame");
    nodes[id] = {
      id,
      type,
      box: {
        x: (rect.left - origin.left) / scale,
        y: (rect.top - origin.top) / scale,
        width: rect.width / scale,
        height: rect.height / scale,
      },
      overflowX: Math.max(0, element.scrollWidth - element.clientWidth),
      overflowY: Math.max(0, element.scrollHeight - element.clientHeight),
      color: style.color,
      backgroundColor,
      overImage,
      fontSize: parseFloat(style.fontSize) || 0,
      fontWeight: Number(style.fontWeight) || 400,
      textLength: type === "frame" ? 0 : (element.innerText || "").trim().length,
    };
  }
  return {
    nodes,
    document: { width: root.scrollWidth, height: root.scrollHeight },
  };
}
