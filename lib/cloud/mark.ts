import type { CloudAnnotation, CloudFrame, CloudMark, CloudSession, CloudTarget } from "./types";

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
  return pin.capture === capture && pin.optionId === session.activeId &&
    pin.route === session.route && pin.theme === session.theme && pin.reducedMotion === session.reducedMotion;
}
