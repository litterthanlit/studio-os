// Can the words be read on what is behind them? WCAG 2.2: 4.5 to 1, or 3 to 1 for large words.
type Rgb = [number, number, number];
const rgb = (hex: string | undefined): Rgb | undefined => {
  const m = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:ff)?$/i.exec(hex ?? "");
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : undefined;
};
const light = (color: Rgb) => {
  const [r, g, b] = color.map((n) => (n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const between = (a: Rgb, b: Rgb) => {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

export type Unreadable = { ratio: number; need: number; fix: string };
/** Undefined when it reads well, or when what is behind isn't one color, so nobody can say. */
export function unreadable({ ink, on: behind, size, weight }: { ink?: string; on?: string; size: number; weight: number }): Unreadable | undefined {
  const [on, under] = [rgb(ink), rgb(behind)];
  if (!on || !under) return;
  const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
  const ratio = between(on, under);
  if (ratio >= need) return;
  // The nearest shade of the same color that reads. Black or white always does on one side.
  const toward: Rgb = between([0, 0, 0], under) > between([255, 255, 255], under) ? [0, 0, 0] : [255, 255, 255];
  let fix = toward;
  for (let step = 1; step <= 100; step++) {
    const next = on.map((n, i) => Math.round(n + ((toward[i] - n) * step) / 100)) as Rgb;
    if (between(next, under) < need) continue;
    fix = next;
    break;
  }
  return { ratio: Math.floor(ratio * 10) / 10, need, fix: `#${fix.map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase()}` };
}
