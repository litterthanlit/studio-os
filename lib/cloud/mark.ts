import type { CloudAnnotation, CloudFrame, CloudMark, CloudOption, CloudSession, CloudTarget, PlayFocus } from "./types";

export function validPlayControls(option: CloudOption | undefined, ids: string[]) {
  return !!option && new Set(ids).size === ids.length &&
    ids.every(id => option.controls.some(c => c.id === id));
}

export function validPlayFocus(focus: PlayFocus, option: CloudOption, frame?: Pick<CloudFrame, "width" | "height">) {
  const { axes, point } = focus;
  return !!frame && Array.isArray(axes) && axes.length >= 1 && axes.length <= 2 && validPlayControls(option, axes) &&
    (point === undefined || (Array.isArray(point) && point.length === 2 &&
      point.every(n => Number.isInteger(n) && n >= 0) && point[0] < frame.width && point[1] < frame.height));
}

export function markBounds({ points }: CloudMark) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

// Choose the most specific measured element that contains the entire gesture.
// An empty part of the screen and WebGL artwork can have no matching element.
export function markTarget(frame: CloudFrame, mark: CloudMark): CloudTarget | undefined {
  const { x, y, width, height } = markBounds(mark);
  return frame.targets.filter(t =>
    t.x <= x && t.y <= y && t.x + t.width >= x + width && t.y + t.height >= y + height,
  ).sort((a, b) => a.width * a.height - b.width * b.height)[0];
}

export function visiblePin(pin: CloudAnnotation, session: CloudSession, capture?: string) {
  // Two nearby settings or playheads can render identical PNGs. Only the
  // exact state chosen by the owner makes a Play pin current again.
  if (pin.values) {
    if (pin.runtime?.timeMs !== session.runtime?.timeMs || pin.runtime?.seed !== session.runtime?.seed) return false;
    const controls = session.options.find(o => o.id === pin.optionId)?.controls;
    if (controls?.length !== pin.values.length ||
        !pin.values.every(({ id, value }, i) => controls[i].id === id && controls[i].value === value)) return false;
  }
  return pin.capture === capture && pin.optionId === session.activeId &&
    pin.route === session.route && pin.theme === session.theme && pin.reducedMotion === session.reducedMotion;
}
