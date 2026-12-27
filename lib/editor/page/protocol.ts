// What the editor and the running component say to each other, over one MessagePort. The component's page is on
// an origin of its own, so neither side can reach into the other.
import type { PartId } from "../document";
import type { Declarations, Style } from "../style";
import type { InteractionState } from "@/lib/canvas/interaction-states";

export const PROTOCOL = 1;

export type Box = { x: number; y: number; w: number; h: number };
/** One copy of a part on screen, counted from the top of the page. */
export type Spot = { part: PartId; copy: number };
export type Shown = { part: PartId; css: Declarations; states: [InteractionState, Declarations][]; text?: string };

export type ToPage =
  /** Everything that differs from the code. `live` is true while a hand is moving, when the app's own easing would lag. */
  | { type: "show"; seq: number; shown: Shown[]; live: boolean }
  /** What is at a point. */
  | { type: "at"; seq: number; x: number; y: number }
  /** How the browser draws these properties on the first copy of each part. */
  | { type: "read"; seq: number; ask: Record<PartId, string[]> }
  | { type: "select"; spot: Spot | null; state: InteractionState | null };

export type FromPage =
  | { type: "ready"; protocol: number }
  /** A frame with these edits has been drawn. */
  | { type: "drawn"; seq: number }
  | { type: "size"; width: number; height: number }
  /** From the innermost part outwards. A component's use comes right after the element it draws. */
  | { type: "at"; seq: number; path: (Spot & { box: Box })[] }
  /** A part that isn't on screen is left out. */
  | { type: "read"; seq: number; values: Record<PartId, Record<string, string>> }
  /** Where the selected part's copies are, and how the browser draws the selected one. Comes again whenever
   *  it changes. `drives` is whether any words inside take their size and color from it. */
  | { type: "selected"; part: PartId; copy: number; boxes: Box[]; look: Style; text: string; drives: { size: boolean; ink: boolean } }
  | { type: "gone"; part: PartId }
  | { type: "problem"; message: string };
