/** One number or color in the app's own source, and the exact characters it was written with. */
export type Cell = {
  /** Survives edits elsewhere in the file: file, function, nearest name, and which one of those it is. */
  id: string;
  /** Where the page keeps its value. */
  slot: number;
  file: string;
  start: number;
  end: number;
  text: string;
  value: number | string;
  kind: "number" | "color";
  lang: "js" | "glsl" | "css";
  /** The CSS unit that follows the number. */
  unit?: string;
  /** What stands beside it would run into a new sign, or into any number at all. Then it needs brackets. */
  tight?: "minus" | "any";
  line: number;
  name: string;
  inside: string;
  /** The source line, for whoever names the control. */
  code: string;
  /** The clock this number multiplies. Changing it must not make the motion jump. */
  clock?: string;
};

/** A function the page can call again with its last arguments. `uses` names the constants in it, as `file#NAME`. */
export type Call = { id: string; slot: number; name: string; file: string; calls: string[]; uses: string[] };

/** A constant at the top of a file, and the ones it is made from. */
export type Constant = { key: string; uses: string[] };

/** How a change reaches the running app. */
export type Binding =
  | { how: "live" }
  | { how: "owner" }
  | { how: "replay"; call: string }
  | { how: "none"; why: string };

/** Moves a color. `turn` is degrees of hue, `chroma` and `light` are factors. */
export type ColorMove = { turn?: number; chroma?: number; light?: number };

/** Values at the two ends of a control. Its middle is always what the code says. */
export type Part =
  | { cell: string; low: number; high: number }
  /** One color cell, or three number cells that hold red, green and blue from 0 to 1. */
  | { color: string | [string, string, string]; low: ColorMove; high: ColorMove };

export type Control = { id: string; label: string; hint?: string; parts: Part[] };

/** Everything an artwork needs to be played. An agent or `draft` writes it, and `check` proves it. */
export type Sheet = {
  version: 1;
  title: string;
  controls: Control[];
  /** Filled in by `discover`. */
  bindings: Record<string, Binding>;
  /** The farthest values that still drew a picture. */
  limits: Record<string, [number, number]>;
};

/** Where each control stands. 0 is the code as written, -1 and 1 are the ends. */
export type Take = Record<string, number>;

export type Edit = { file: string; start: number; end: number; was: string; text: string };
