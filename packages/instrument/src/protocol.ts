// What the controls and the app's page say to each other, over one MessagePort. See CONTRACT.md.
export const PROTOCOL = 1;

/** A value the page should show from its next frame on. */
export type Change = [slot: number, value: number | string];

export type ToPage =
  /** `seq` comes back in `frame` once a frame with these values has been drawn. */
  | { type: "set"; seq: number; changes: Change[] }
  /** Where in the picture these values matter now. Drawn and undrawn inside one frame, so nobody sees it. */
  | { type: "probe"; seq: number; group: Change[] }
  | { type: "picture"; seq: number; width: number }
  /** Send where the pointer is while Alt is down. */
  | { type: "hand"; on: boolean };

export type FromPage =
  | { type: "ready"; protocol: number; slots: number[] }
  | { type: "frame"; seq: number; at: number }
  /** `map` runs along the rows, from 0 for untouched to 1. It is null when the picture would not hold still. */
  | { type: "probed"; seq: number; width: number; map: number[] | null; ms: number }
  | { type: "picture"; seq: number; picture: ImageBitmap | null }
  | { type: "pointer"; x: number; y: number; alt: boolean; down: boolean }
  | { type: "key"; key: string; meta: boolean; shift: boolean }
  | { type: "problem"; message: string };

/** Written into the page before the app's own scripts. */
export type Setup = {
  key: string;
  /** The call that builds what a number went into, to be made again when the number changes. */
  replays: [slot: number, call: number][];
  /** Numbers in the styles, which have no script to announce them. */
  styles: [slot: number, unit: string, value: number | string][];
  /** Number cells and the shader clock each one multiplies. */
  clocks: [slot: number, uniform: string][];
  /** Records what each number does. Slower, and only while `discover` tries them. */
  discover?: boolean;
  /** Lets `discover` and `check` draw a held moment. */
  workshop?: boolean;
};
