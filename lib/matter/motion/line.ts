export type Line = Float32Array;
/**
 * One line on its way to another. Without a `from` it is written from its start, and without a `to` it is taken back.
 * `slide` is how far to the right of its place it begins, and `late`, 0 to 1, how long it waits for the ones before it.
 */
export type Bend = { from: Line | null; to: Line | null; slide: number; late: number };

/* In thousandths of an em, y up. M, L and C, all absolute. */
const PATHS: Record<string, string> = {
  "0": "M83 355C83 570 165 684 300 684C435 684 517 570 517 355C517 140 435 28 300 28C165 28 83 140 83 355",
  "1": "M105 563L170 563C265 563 306 600 306 710L306 43L105 43L495 43",
  "2": "M97 497C110 620 190 684 312 684C440 684 507 615 507 520C507 440 450 390 340 330C200 255 100 190 98 43L550 43",
  "3": "M105 545C118 630 190 684 300 684C415 684 488 630 488 535C488 440 420 378 320 378L240 378L320 378C440 378 512 305 512 200C512 95 430 28 298 28C170 28 95 90 88 187",
  "4": "M568 197L78 197L436 675L436 0",
  "5": "M505 668L143 668L105 334C150 400 220 432 305 432C425 432 508 350 508 230C508 105 425 28 300 28C180 28 100 90 92 187",
  "6": "M508 555C485 640 420 684 325 684C170 684 92 540 92 315C92 130 170 28 303 28C425 28 508 110 508 235C508 355 430 437 317 437C215 437 135 385 100 300",
  "7": "M47 668L520 668C350 480 252 260 252 0",
  "8": "M300 378C180 378 118 440 118 532C118 625 185 684 300 684C415 684 482 625 482 532C482 440 420 378 300 378C430 378 518 305 518 200C518 95 430 28 300 28C170 28 82 95 82 200C82 305 170 378 300 378",
  "9": "M500 400C465 325 385 270 290 270C170 270 93 355 93 475C93 600 175 684 295 684C435 684 508 570 508 395C508 160 420 28 275 28C185 28 120 70 98 143",
  ",": "M102 112L102 10L80 -156",
  ".": "M100 112L100 0",
};
/* The letters of Copied, for CopyWord. A y and an i are two lines each. */
const LETTERS: Record<string, string[]> = {
  C: ["M612 478C590 610 500 680 366 680C195 680 95 555 95 354C95 155 195 30 366 30C505 30 595 110 617 248"],
  o: ["M290 497C165 497 92 405 92 265C92 125 165 34 290 34C415 34 488 125 488 265C488 405 415 497 290 497"],
  p: ["M122 531L122 -150L122 265C122 400 195 500 316 500C445 500 509 400 509 265C509 130 445 31 316 31C195 31 122 130 122 265"],
  y: ["M72 531L255 62", "M476 531L300 40C270 -50 240 -110 150 -110L105 -110"],
  i: ["M125 712L125 612", "M125 531L125 0"],
  e: ["M145 277L480 277C478 415 405 500 287 500C160 500 92 400 92 265C92 125 165 31 287 31C385 31 445 80 468 156"],
  d: ["M478 265C478 415 400 500 285 500C160 500 92 400 92 265C92 130 160 31 285 31C400 31 478 115 478 265L478 712L478 0"],
};
/** Steps in a line. */
export const STEPS = 96;
const known = new Map<string, Line>();

function walk(path: string): Line {
  const words = path.match(/[MLC]|-?[\d.]+/g)!;
  const raw: number[] = [];
  let i = 0;
  let x = 0;
  let y = 0;
  let kind = "M";
  const next = () => Number(words[i++]) / 1000;
  while (i < words.length) {
    if (/[MLC]/.test(words[i]!)) kind = words[i++]!;
    if (kind === "C") {
      const [ax, ay, bx, by, ex, ey] = [next(), next(), next(), next(), next(), next()] as [number, number, number, number, number, number];
      for (let k = 1; k <= 24; k++) {
        const t = k / 24;
        const u = 1 - t;
        raw.push(u * u * u * x + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * ex, u * u * u * y + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * ey);
      }
      [x, y] = [ex, ey];
    } else {
      [x, y] = [next(), next()];
      raw.push(x, y);
    }
  }
  const far = [0];
  for (let k = 2; k < raw.length; k += 2) far.push(far[far.length - 1]! + Math.hypot(raw[k]! - raw[k - 2]!, raw[k + 1]! - raw[k - 1]!));
  const line = new Float32Array(STEPS * 2);
  for (let k = 0, s = 0; k < STEPS; k++) {
    const at = (k / (STEPS - 1)) * far[far.length - 1]!;
    while (s < far.length - 2 && far[s + 1]! < at) s++;
    const u = (at - far[s]!) / (far[s + 1]! - far[s]! || 1);
    line[k * 2] = raw[s * 2]! + (raw[s * 2 + 2]! - raw[s * 2]!) * u;
    line[k * 2 + 1] = -(raw[s * 2 + 1]! + (raw[s * 2 + 3]! - raw[s * 2 + 1]!) * u);
  }
  return line;
}

/** The line of a character moved to `x`, `y`, or null when it has none: a letter, a currency sign. */
export function lineOf(ch: string, x = 0, y = 0): Line | null {
  const path = PATHS[ch];
  if (!path) return null;
  if (!known.has(ch)) known.set(ch, walk(path));
  return known.get(ch)!.map((v, i) => v + (i % 2 ? y : x));
}

/** The lines of one of the letters in Copied or of the y in Copy, moved to `x`. */
export const letterOf = (ch: string, x = 0): Line[] => (LETTERS[ch] ?? []).map((path) => walk(path).map((v, i) => (i % 2 ? v : v + x)));

/** Slow, quick, slow. A line needs time in the middle, where it is between two digits. */
export const soft = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
};
/** Where a line is at `t`, 0 to 1. It travels as a whole, and only its shape follows from start to end. */
export function bent({ from, to, slide, late }: Bend, t: number): Line {
  const begun = t - 0.18 * late;
  const left = slide * (1 - soft(begun / 0.7));
  const line = (to ?? from)!;
  if (!from || !to) {
    const whole = soft(begun / 0.7);
    const upto = Math.round((to ? whole : 1 - whole) * STEPS);
    return line.slice(0, upto * 2).map((v, i) => (i % 2 ? v : v + left));
  }
  return to.map((v, i) => from[i]! + (v - from[i]!) * soft((begun - 0.22 * (Math.floor(i / 2) / STEPS)) / 0.6) + (i % 2 ? 0 : left));
}
/** The part of a line from `a` to `b`, both 0 to 1: a line half written, or half taken back. */
export const cut = (line: Line, a: number, b: number): Line => {
  const steps = line.length / 2;
  return line.slice(Math.round(a * steps) * 2, Math.round(b * steps) * 2);
};
/** Lines as one SVG path. */
export function pathOf(lines: Line[]): string {
  return lines
    .map((line) => {
      let d = "";
      for (let i = 0; i < line.length; i += 2) d += `${i ? "L" : "M"}${line[i]!.toFixed(4)} ${line[i + 1]!.toFixed(4)}`;
      return d;
    })
    .join("");
}
/** How thick a line is, in ems, for a font weight: what Geist's own strokes are. */
export const lineWidth = (weight: number) => 0.087 + (weight - 400) * 0.0002;
