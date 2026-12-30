"use client";
// @matter/matte-motion 2027.03.27. What changed: https://matterui.dev/changelog.md

/**
 * Rack's tiles: plain, full-strength squares that carry what you made and what is at work.
 *
 * - One idea moves them all. A tile at work comes apart into four that change places; done, the four are one square again.
 *   They move in hard steps, never a glide, and with reduced motion they stand still.
 * - A bigger tile means more. `packTiles` fills a grid with the largest squares that fit and never lets one cross from one
 *   value to the next, so area stays honest.
 * - A hue is one of eight, in three shades, so neighbours of one hue stay apart without a line. The colours are the
 *   tile tokens in tokens.css, set by Rack alone, so nothing outside Rack should draw one.
 * - Every tile is decoration to a screen reader: the words beside it say the same thing. Shapes are the agents' own, and no
 *   other tile carries one.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useMotionDial } from "./index";

export type TileHue = "blue" | "pink" | "orange" | "lilac" | "mint" | "green" | "yellow" | "red" | "ink" | "off";
/** A shade of the hue: 0 is deep, 1 the hue itself, 2 pale. */
export type TileTone = 0 | 1 | 2;

/** The order parts of a whole take their hues in. */
export const TILE_ORDER: TileHue[] = ["blue", "pink", "orange", "lilac", "mint", "green"];

/* Written out in full: an install renames every token it finds by name, and it can't find one that is put together here. */
const FILL: Record<TileHue, readonly [string, string, string]> = {
  blue: ["var(--matter-tile-blue-0)", "var(--matter-tile-blue-1)", "var(--matter-tile-blue-2)"],
  green: ["var(--matter-tile-green-0)", "var(--matter-tile-green-1)", "var(--matter-tile-green-2)"],
  pink: ["var(--matter-tile-pink-0)", "var(--matter-tile-pink-1)", "var(--matter-tile-pink-2)"],
  lilac: ["var(--matter-tile-lilac-0)", "var(--matter-tile-lilac-1)", "var(--matter-tile-lilac-2)"],
  orange: ["var(--matter-tile-orange-0)", "var(--matter-tile-orange-1)", "var(--matter-tile-orange-2)"],
  mint: ["var(--matter-tile-mint-0)", "var(--matter-tile-mint-1)", "var(--matter-tile-mint-2)"],
  yellow: ["var(--matter-tile-yellow-0)", "var(--matter-tile-yellow-1)", "var(--matter-tile-yellow-2)"],
  red: ["var(--matter-tile-red-0)", "var(--matter-tile-red-1)", "var(--matter-tile-red-2)"],
  ink: ["var(--matter-tile-ink)", "var(--matter-tile-ink)", "var(--matter-tile-ink)"],
  off: ["var(--matter-tile-off)", "var(--matter-tile-off)", "var(--matter-tile-off)"],
};

/** A tile's fill, for a style. */
export const tileFill = (hue: TileHue, tone: TileTone = 1) => FILL[hue][tone];

/** The data hue a caller names, as a tile. Eight names stay eight different fills; amber is orange, because yellow is the action. */
export const DATA_TILE: Record<"blue" | "amber" | "teal" | "violet" | "rose" | "sky" | "bubblegum" | "sun", readonly [TileHue, TileTone]> = {
  blue: ["blue", 1],
  amber: ["orange", 1],
  teal: ["green", 1],
  violet: ["lilac", 1],
  rose: ["pink", 1],
  sky: ["mint", 1],
  bubblegum: ["pink", 0],
  sun: ["orange", 2],
};

/** The shade of the nth tile in a run: mixed, and the same on every load. */
export const toneAt = (n: number) => Math.floor(tileDice(n * 7 + 3)() * 3) as TileTone;

/** A bar cut into square tiles: the classes of its track, and of a fill in each hue. 24px high, so its tiles are square. */
export const TILE_RUN = {
  track: "h-6 overflow-hidden bg-matter-slot forced-colors:border",
  mix: "block h-full bg-[image:var(--matter-tile-run-mix)] forced-colors:bg-none forced-colors:bg-[Highlight]",
  blue: "block h-full bg-[image:var(--matter-tile-run-blue)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
  pink: "block h-full bg-[image:var(--matter-tile-run-pink)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
  orange: "block h-full bg-[image:var(--matter-tile-run-orange)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
  lilac: "block h-full bg-[image:var(--matter-tile-run-lilac)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
  mint: "block h-full bg-[image:var(--matter-tile-run-mint)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
  green: "block h-full bg-[image:var(--matter-tile-run-green)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
  red: "block h-full bg-[image:var(--matter-tile-run-red)] forced-colors:bg-none forced-colors:bg-[CanvasText]",
} as const;

/** A seeded generator (mulberry32), so the same data draws the same tiles on every load and on the server. */
export function tileDice(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Counts beats while something works. It stands still when nothing does, and with reduced motion. */
export function useTileBeat(on: boolean, ms = 200) {
  const [beat, setBeat] = useState(0);
  const { reduced } = useMotionDial();
  useEffect(() => {
    if (!on || reduced) return;
    const timer = setInterval(() => setBeat((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [on, reduced, ms]);
  return beat;
}

/** One plain square. `fall` drops it in from that many of its own heights above, once, when it arrives. */
export function Tile({ hue, tone = 1, fall = 0, wait = 0, className = "", style, children }: { hue: TileHue; tone?: TileTone; fall?: number; wait?: number; className?: string; style?: CSSProperties; children?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const { reduced } = useMotionDial();
  /* What it does on arrival is read once: a later change of data never drops a tile that is already there. */
  const arrival = useRef({ fall: reduced ? 0 : fall, wait });
  useEffect(() => {
    const { fall: from, wait: delay } = arrival.current;
    if (from) ref.current?.animate([{ transform: `translateY(${-100 * from}%)` }, { transform: "none" }], { duration: 380, delay, easing: "steps(7, end)", fill: "backwards" });
  }, []);
  return (
    <span ref={ref} aria-hidden="true" className={"block overflow-hidden forced-color-adjust-none " + className} style={{ backgroundColor: tileFill(hue, tone), color: "var(--matter-tile-ink)", ...style }}>
      {children}
    </span>
  );
}

const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
/** How a tile moves: three hard steps, never a glide. Still with reduced motion. */
export const TILE_HOP = "transition-transform duration-150 ease-[steps(3,end)] motion-reduce:transition-none";
const MOVE = "absolute top-0 left-0 size-1/2 " + TILE_HOP;

/** One square that comes apart into four. Open, the four stand apart and change places on each beat; shut, they are one square. */
export function TileQuad({ hue, open, beat = 0, tones = [0, 1, 2, 1], tight = false, className = "size-full" }: { hue: TileHue; open: boolean; beat?: number; tones?: readonly [TileTone, TileTone, TileTone, TileTone]; tight?: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={"relative block overflow-hidden forced-color-adjust-none " + className} style={{ backgroundColor: open && !tight ? undefined : tileFill(hue) }}>
      {open &&
        tones.map((tone, i) => {
          const [x, y] = CORNERS[(i + beat) % 4]!;
          return <span key={i} className={MOVE + (tight ? "" : " [clip-path:inset(5%)]")} style={{ backgroundColor: tileFill(hue, tone), transform: `translate(${x * 100}%, ${y * 100}%)` }} />;
        })}
    </span>
  );
}

export type PackedTile = { x: number; y: number; size: number; value: number; tone: TileTone };

/** Fills a grid with the largest squares that fit, each inside one value. `valueAt` gives a cell's value, or null for a cell left empty. */
export function packTiles(cols: number, rows: number, valueAt: (col: number, row: number) => number | null, seed: number, max = 4): PackedTile[] {
  const used = new Set<number>();
  const out: PackedTile[] = [];
  const dice = tileDice(seed);
  const at = (x: number, y: number) => y * cols + x;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const value = valueAt(x, y);
      if (value === null || used.has(at(x, y))) continue;
      const fits = (n: number) => {
        if (x + n > cols || y + n > rows) return false;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (used.has(at(x + i, y + j)) || valueAt(x + i, y + j) !== value) return false;
        return true;
      };
      let size = 1 + Math.floor(dice() * max);
      while (size > 1 && !fits(size)) size--;
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) used.add(at(x + i, y + j));
      out.push({ x, y, size, value, tone: Math.floor(dice() * 3) as TileTone });
    }
  }
  return out;
}

/** Where a packed tile stands in its grid, as shares of the grid's box. */
export const tilePlace = (t: PackedTile, cols: number, rows: number): CSSProperties => ({
  position: "absolute",
  left: `${(t.x / cols) * 100}%`,
  top: `${(t.y / rows) * 100}%`,
  width: `${(t.size / cols) * 100}%`,
  height: `${(t.size / rows) * 100}%`,
});

/* ----------------------------------------------------------------- the agents' shapes */

/* Shapes from sound. Agents wear them and nothing else does. */
const SHAPES = {
  saw: "M3 20V4l9 9V4l9 9v7z",
  square: "M3 3h9v9h9v9h-9v-9H3z",
  stairs: "M3 21v-6h6V9h6V3h6v18z",
  bars: "M3 13h5v8H3zM9.5 3h5v18h-5zM16 8h5v13h-5z",
  quarter: "M4 4a16 16 0 0 1 16 16H4z",
  half: "M7 3a9 9 0 0 1 0 18z",
  ring: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5.6a3.4 3.4 0 1 1 0 6.8 3.4 3.4 0 0 1 0-6.8z",
  plus: "M9.5 3h5v6.500H21v5h-6.500V21h-5v-6.500H3v-5h6.500z",
  play: "M5 3l16 9-16 9z",
  slash: "M14 3h6L10 21H4z",
  colon: "M8.500 3.500h7v7h-7zM8.500 13.500h7v7h-7z",
  hour: "M4 3h16l-8 9 8 9H4l8-9z",
  next: "M3 4l9 8-9 8zM12 4l9 8-9 8z",
  pipe: "M9.500 3h5v18h-5z",
} as const;
export type TileShape = keyof typeof SHAPES;

/** Words that stand on a tile, day or night: dark ink in every step of grey. Spread it in the style of what holds them. */
export const ON_TILE = { "--matter-fg": "var(--matter-tile-ink)", "--matter-fg-muted": "var(--matter-tile-ink)", "--matter-fg-subtle": "var(--matter-tile-ink)" } as CSSProperties;
/** Words and keys on the black panel, day or night. */
export const ON_SCREEN = { "--matter-fg": "var(--matter-tile-pale)", "--matter-fg-muted": "var(--matter-tile-dim)", "--matter-fg-subtle": "var(--matter-tile-dim)", "--matter-focus": "var(--matter-tile-pale)" } as CSSProperties;

/** What makes an agent itself: its hue, two more, and four shapes. The first shape is the one it keeps when its work is done. */
export type TileSelf = { hues: readonly [TileHue, TileHue, TileHue]; shapes: readonly [TileShape, TileShape, TileShape, TileShape] };

/** An agent: four tiles, each with a shape, that change places while it works. Done, it is one tile with its own shape. */
export function TileFace({ self, state, className = "size-11" }: { self: TileSelf; state: "still" | "working" | "done" | "failed" | "off"; className?: string }) {
  const beat = useTileBeat(state === "working", 420);
  const four = useMemo(() => self.shapes.map((shape, i) => ({ shape, hue: i === 3 ? ("ink" as TileHue) : self.hues[i]! })), [self]);
  const one = state === "done" || state === "failed";
  const shape = (is: TileShape) => (
    <svg viewBox="0 0 24 24" className="size-[64%] fill-current">
      <path fillRule="evenodd" d={SHAPES[is]} />
    </svg>
  );
  return (
    <span aria-hidden="true" data-tile-face={state} className={"relative block shrink-0 overflow-hidden forced-color-adjust-none " + className}>
      {one ? (
        <span className="grid size-full place-items-center" style={{ backgroundColor: tileFill(state === "failed" ? "red" : self.hues[0]), color: "var(--matter-tile-ink)" }}>
          {shape(self.shapes[0])}
        </span>
      ) : (
        four.map((f, i) => {
          const [x, y] = CORNERS[(i + beat) % 4]!;
          const dark = state === "off" || f.hue === "ink";
          return (
            <span key={f.shape} className={"grid place-items-center " + MOVE} style={{ backgroundColor: state === "off" ? "var(--matter-tile-off)" : tileFill(f.hue), color: dark ? "var(--matter-tile-pale)" : "var(--matter-tile-ink)", transform: `translate(${x * 100}%, ${y * 100}%)` }}>
              {shape(f.shape)}
            </span>
          );
        })
      )}
    </span>
  );
}
