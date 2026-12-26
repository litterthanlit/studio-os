// Offsets are fractions of the unscaled preview, independent of screen size.
// The center must stay over the drawing. No app state or input is replayed.
export type PreviewView = { x: number; y: number; scale: number };
export const minPreviewScale = .5;
export const maxPreviewScale = 6;

export function isPreviewView(value: unknown): value is PreviewView {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 3 || !keys.includes("x") || !keys.includes("y") || !keys.includes("scale")) return false;
  const { x, y, scale } = value as PreviewView;
  return Number.isFinite(scale) && scale >= minPreviewScale && scale <= maxPreviewScale &&
    Number.isFinite(x) && Math.abs(x) <= scale / 2 && Number.isFinite(y) && Math.abs(y) <= scale / 2;
}
