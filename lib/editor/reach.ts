// Where else a change shows, in words every side of the editor shares. Only types and plain rules, so a page can use them.
import type { PartId } from "./document";

/** One screen, or a component on its own, that draws the code being changed. */
export type Place = {
  id: string;
  /** What a person would call it. */
  title: string;
  /** Its address in the app, when it has one. */
  route?: string;
  /** The file of the screen itself. */
  file: string;
  /** Where the changed code is used on the way here. */
  uses: { part: PartId; name: string; file: string; line: number }[];
  /** What to draw for it. It can be a smaller piece than the screen, and `because` then says why. */
  draw?: { file: string; name: string; title: string; because?: string };
  /** Why Studio can't draw it. Set when `draw` is missing. */
  why?: string;
};
export type Reach = {
  /** What the change belongs to, such as Button. */
  of: string[];
  /** The elements it draws. */
  parts: PartId[];
  places: Place[];
  /** Screens whose code never leads to it. Read from the code, not drawn. */
  clear: { title: string; route?: string }[];
};
export type Entry = { file: string; name: string };
export const keyOf = ({ file, name }: Entry) => `${file}#${name}`;
/** What Keep and undo answer about one place. */
export type Drawing = { ok: true; html: string } | { ok: false; why: string };
