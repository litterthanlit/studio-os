/**
 * Colour strings as the fill, text fill and border rows show them: a six-digit hex and an opacity.
 *
 * The DesignNode style stores one CSS colour string per slot (`background`, `foreground`,
 * `borderColor`). Opacity lives in that string: "#RRGGBB" at 100%, `rgba(r, g, b, a)` below it,
 * the same convention InspectorColorField and the colour picker already write. A layer is hidden
 * when its alpha is 0; there is no separate visibility flag in the model.
 */

export type ParsedPaint = { hex: string; alpha: number };

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i;

const clampAlpha = (a: number) => Math.min(1, Math.max(0, a));
const toHexByte = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

/** "transparent" and "none" paint nothing: the slot reads as empty, so its row offers `+`. */
export function isEmptyPaint(value: string | undefined | null): boolean {
  if (!value) return true;
  const v = value.trim().toLowerCase();
  return v === "" || v === "transparent" || v === "none";
}

/** Parses #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(). Anything else (names, var()) is null. */
export function parsePaint(value: string | undefined | null): ParsedPaint | null {
  if (!value) return null;
  const raw = value.trim();
  const hex = HEX.exec(raw);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4) digits = digits.split("").map((c) => c + c).join("");
    const alpha = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1;
    return { hex: digits.slice(0, 6).toUpperCase(), alpha: Math.round(alpha * 100) / 100 };
  }
  const rgb = RGB.exec(raw);
  if (rgb) {
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
    return {
      hex: `${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`.toUpperCase(),
      alpha: rgb[4] === undefined ? 1 : clampAlpha(Number(rgb[4])),
    };
  }
  return null;
}

/** "#RRGGBB" at full opacity, otherwise `rgba(r, g, b, a)`. */
export function formatPaint(hex: string, alpha: number): string {
  const digits = hex.replace(/^#/, "").toUpperCase();
  const a = clampAlpha(alpha);
  if (a >= 1) return `#${digits}`;
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`;
}

/** A typed hex ("fafaf8", "#FFF") as six upper-case digits, or null while it is incomplete. */
export function normalizeTypedHex(raw: string): string | null {
  const match = HEX.exec(raw.trim());
  if (!match || match[1].length === 4 || match[1].length === 8) return null;
  const digits = match[1].length === 3 ? match[1].split("").map((c) => c + c).join("") : match[1];
  return digits.toUpperCase();
}

/** The same colour at another alpha; null when the value is not a colour this module can parse. */
export function withAlpha(value: string | undefined, alpha: number): string | null {
  const parsed = parsePaint(value);
  return parsed ? formatPaint(parsed.hex, alpha) : null;
}

/** Hidden means alpha 0. Unparseable or empty values are not hidden. */
export function isPaintHidden(value: string | undefined): boolean {
  const parsed = parsePaint(value);
  return parsed !== null && parsed.alpha === 0;
}
