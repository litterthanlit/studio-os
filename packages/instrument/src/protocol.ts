// What the controls and the app's page say to each other, over one MessagePort. See CONTRACT.md.
export const PROTOCOL = 1;

/** A value the page should show from its next frame on. */
export type Change = [slot: number, value: number | string];

export type ToPage =
  /** `seq` comes back in `frame` once a frame with these values has been drawn.
   * During a gesture only, an overloaded live shader may use fewer backing pixels. */
  | { type: "set"; seq: number; changes: Change[]; interactive?: boolean }
  | { type: "picture"; seq: number; width: number }
  /** The code says this now, and the page goes on without loading it again. */
  | { type: "kept"; code: Change[] }
  /** Send where the pointer is while Alt is down. */
  | { type: "hand"; on: boolean };

export type FromPage =
  /** `code` is what the source says for each number. It comes again when the source changed. */
  | { type: "ready"; protocol: number; code: Change[] }
  | { type: "frame"; seq: number; at: number }
  | { type: "picture"; seq: number; picture: ImageBitmap | null }
  | { type: "pointer"; x: number; y: number; alt: boolean; down: boolean }
  | { type: "key"; key: string; meta: boolean; shift: boolean }
  | { type: "problem"; message: string };

/** Written into the page before the app's own scripts. */
export type Setup = {
  key: string;
  /** How many numbers there can be. */
  room: number;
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
