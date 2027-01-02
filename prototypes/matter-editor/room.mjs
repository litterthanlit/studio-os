const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

/** How wide the controls can be. The app's other pages stand in their place, with Studio's cover and then with the editor. */
export const RAIL = { storageKey: "studio-panel-width", defaultWidth: 296, minWidth: 272, maxWidth: 392 };
/** The window an app's pages are laid out for, and the one its pictures are taken in. */
const LAPTOP = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 };
/** A page is drawn larger than life up to this, to fill a large screen. Past it, the page gets more room instead. */
const MOST = 4 / 3;

/** Where a part stands: on a bench between its controls, with room around it.
 *  `panels` and `list` are how much the controls on the right and the layers take. */
export function onBench({ W, H, top, sheet, mobile, snug, whole, fit, pageWidth, zoom, panels, list }) {
  const room = mobile ? H - 154 - sheet : H - (H <= 750 ? 146 : 172);
  const middle = mobile ? (H - sheet) / 2 + 60 : top + room / 2;
  const factor = clamp(
    Math.min(
      // A whole page is as wide as its window and scrolls, as it does in a browser.
      whole ? 1 : room / fit,
      (W - (mobile ? 34 : (panels ? panels + (snug ? 56 : 112) : 160) + list)) / pageWidth,
    ),
    // A long page stays readable and is scrolled instead.
    mobile ? 0.3 : whole ? 0.25 : 0.5,
    1,
  ) * zoom;
  const tall = fit * factor;
  const spare = Math.max(0, pageWidth * factor - W * 0.6) / 2;
  return {
    shown: factor / zoom, factor, room, middle, tall, least: 0,
    place: ([x, y]) => ({
      factor,
      X: (W - (panels ? panels + (snug ? 10 : -16) : 0) + list) / 2 + x,
      top: middle + y - Math.min(tall, room) / 2,
      left: 0, right: W,
    }),
    hold: ([x, y]) => [
      clamp(x, -W * 0.28 - spare, W * 0.28 + spare),
      clamp(y, -Math.max(H * 0.32, tall - room * 0.6), H * 0.32),
    ],
  };
}

/** How wide a whole page is laid out to fill a window this wide. */
export const laidOut = (across) => Math.max(LAPTOP.width, Math.round(across / MOST));

/** Where a whole page stands: it fills `view` from edge to edge and scrolls inside it, as it does in a browser.
 *  `covered` is how much of its right side the controls lie over. It can be pulled out from under them. */
export function inWindow({ view, fit, pageWidth, zoom, covered }) {
  const across = view.right - view.left, room = view.bottom - view.top;
  const phone = pageWidth <= PHONE.width;
  const shown = Math.min(phone ? 1 : MOST, across / pageWidth);
  // A page that is shorter than its window still fills it.
  const least = Math.max((phone ? PHONE : LAPTOP).height, Math.ceil(room / shown));
  const factor = shown * zoom;
  const tall = Math.max(fit, least) * factor;
  const hold = ([x, y], to = zoom) => {
    const spare = Math.max(0, pageWidth * shown * to - across) / 2;
    return [clamp(x, -spare - covered, spare), clamp(y, Math.min(0, room - Math.max(fit, least) * shown * to), 0)];
  };
  return {
    shown, factor, room, middle: view.top + room / 2, tall, least, hold,
    place: (offset) => {
      const [x, y] = hold(offset);
      return { factor, X: (view.left + view.right) / 2 + x, top: view.top + y, left: view.left, right: view.right };
    },
  };
}
