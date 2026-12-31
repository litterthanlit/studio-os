import { getVisibleCanvasRect, type VisibleCanvasRect } from "../canvas-rects";

const chrome =
  ":scope > header, :scope > .editor-left-panel, :scope > .editor-inspector, :scope > .editor-claude-panel";

// The gaps reserved beside panels are still clickable. Test the actual
// picture and panels here, and only use the padded rect for the actions.
function inSight(card: DOMRect, frame: DOMRect, panels: Element[]) {
  const left = Math.max(card.left, frame.left),
    right = Math.min(card.right, frame.right);
  const top = Math.max(card.top, frame.top),
    bottom = Math.min(card.bottom, frame.bottom);
  if (left >= right || top >= bottom) return false;
  return !panels.some((panel) => {
    const r = panel.getBoundingClientRect();
    return r.left <= left && r.right >= right && r.top <= top && r.bottom >= bottom;
  });
}

/** Native Tab can scroll an overflow-hidden ancestor. The canvas moves
 * by transforming the world instead. Use that camera only if needed. */
export function revealScreen(button: HTMLElement, item: VisibleCanvasRect, zoom: number) {
  const surface = button.closest<HTMLElement>(".editor-canvas-surface");
  if (!surface?.parentElement) return;
  surface.scrollTo(0, 0);
  const panels = [...surface.parentElement.querySelectorAll(chrome)];
  if (inSight(button.getBoundingClientRect(), surface.getBoundingClientRect(), panels)) return;
  const view = getVisibleCanvasRect(surface);
  return {
    x: view.x + Math.max(12, (view.width - item.width * zoom) / 2) - item.x * zoom,
    y: view.y + Math.max(12, (view.height - item.height * zoom) / 2) - item.y * zoom,
  };
}

/** Keep the screen actions under their picture when they fit. Moving the
 * bar inside the transformed world leaves the saved camera untouched. */
export function followScreen(panel: HTMLElement, barZoom: number, gap: number) {
  const item = panel.parentElement;
  const picture = item?.querySelector<HTMLElement>(".canvas-reference");
  const world = item?.closest<HTMLElement>("[data-canvas-zoom]");
  const surface = world?.closest<HTMLElement>(".editor-canvas-surface");
  const shell = surface?.parentElement;
  if (!item || !picture || !world || !surface || !shell) return;

  let obstacles: Element[];
  let zoomFrame = 0;
  const position = () => {
    // A zoom changes the world's transform every frame, while the style
    // attribute and layout boxes only report the new target once.
    if (!zoomFrame && world.getAnimations().some(
      (animation) => animation.playState === "running" && "transitionProperty" in animation &&
        animation.transitionProperty === "transform",
    )) {
      zoomFrame = requestAnimationFrame(() => {
        zoomFrame = 0;
        position();
      });
    }
    const frame = surface.getBoundingClientRect();
    const card = picture.getBoundingClientRect();
    if (!inSight(card, frame, obstacles)) {
      panel.style.visibility = "hidden";
      return;
    }
    const view = getVisibleCanvasRect(surface);
    const header = shell.querySelector(":scope > header")?.getBoundingClientRect();
    const left = frame.left + view.x;
    const right = left + view.width;
    const top = Math.max(frame.top + view.y, (header?.bottom ?? frame.top) + 8);
    const bottom = frame.top + view.y + view.height;
    const zoom = new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
    const scale = barZoom * zoom;
    if (bottom <= top || scale <= 0) {
      panel.style.visibility = "hidden";
      return;
    }
    panel.style.visibility = "";
    // The row may wrap after a resize or once Edit becomes Continue editing.
    panel.style.maxWidth = Math.floor((right - left) / scale) + "px";
    panel.style.maxHeight = Math.floor((bottom - top) / scale) + "px";
    const bar = panel.getBoundingClientRect();
    const x = card.left;
    const y = item.getBoundingClientRect().bottom + gap * scale;
    const dx = Math.max(left, Math.min(x, right - bar.width)) - x;
    const dy = Math.max(top, Math.min(y, bottom - bar.height)) - y;
    panel.style.translate = `${dx / zoom}px ${dy / zoom}px`;
  };

  // Only the selected screen watches its surroundings. Pan and zoom
  // transform the world without changing any element's layout size.
  const resize = new ResizeObserver(position);
  const watchPanels = () => {
    resize.disconnect();
    obstacles = [...shell.querySelectorAll(chrome)];
    for (const element of [surface, item, panel, ...obstacles]) resize.observe(element);
    position();
  };
  const panels = new MutationObserver(watchPanels);
  panels.observe(shell, { childList: true });
  const movement = new MutationObserver(position);
  for (const element of [world, item]) movement.observe(element, { attributeFilter: ["style"] });
  const settle = (event: TransitionEvent) => {
    if (event.target === world && event.propertyName === "transform") position();
  };
  // The phone layout swaps panels at the viewport breakpoint. Position Edit
  // before the first frame there. ResizeObserver covers later font and panel changes.
  window.addEventListener("resize", position);
  world.addEventListener("transitionend", settle);
  watchPanels();
  return () => {
    panels.disconnect();
    movement.disconnect();
    resize.disconnect();
    cancelAnimationFrame(zoomFrame);
    window.removeEventListener("resize", position);
    world.removeEventListener("transitionend", settle);
  };
}
