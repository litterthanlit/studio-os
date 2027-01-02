// What the editor and the running component say to each other, over one MessagePort. The component's page is on
// an origin of its own, so neither side can reach into the other.
import type { PartId } from "../document";
import type { Declarations, Style } from "../style";
import type { InteractionState } from "@/lib/canvas/interaction-states";

export const PROTOCOL = 1;
/** On the page's <html>, the address its app starts at. */
export const AT = "data-studio-at";
/** The same page, with its app at another address. */
export const startingAt = (html: string, at?: string) => at === undefined ? html
  // The first of two attributes with the same name counts.
  : html.replace("<html", () => `<html ${AT}="${at.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`);
/** At a time. */
export const MOST_PIECES = 1_000;
/** Said to the page itself, from before its line is open: how tall the window around it is. */
export type Room = { studio: "window"; height: number };

export type Box = { x: number; y: number; w: number; h: number };
/** One copy of a part on screen, counted from the top of the page. */
export type Spot = { part: PartId; copy: number };
/** One copy of a part as the browser draws it. Older saved pages don't report visibility. */
export type Mark = Spot & { box: Box; css: Declarations; text: string; visible?: boolean };
export type Shown = { part: PartId; css: Declarations; states: [InteractionState, Declarations][]; text?: string };
/** Where a link leads inside the app. One in its navigation says more about its pages than one in a text. */
export type PageLink = { to: string; in: "nav" | "main" | "footer" };

export type ToPage =
  /** Everything that differs from the code. `live` is true while a hand is moving, when the app's own easing would lag. */
  | { type: "show"; seq: number; shown: Shown[]; live: boolean }
  /** What is at a point. */
  | { type: "at"; seq: number; x: number; y: number }
  /** How the browser draws these properties on the first copy of each part. */
  | { type: "read"; seq: number; ask: Record<PartId, string[]> }
  | { type: "select"; spot: Spot | null; state: InteractionState | null }
  /** Everything on the page as it would be with these edits. What is on screen stays as it is. */
  | { type: "scan"; seq: number; shown: Shown[] }
  /** Say where these parts are, now and whenever they move. Only for a page that said it can. */
  | { type: "watch"; parts: PartId[] }
  /** Light or dark, without starting the component again. */
  | { type: "theme"; theme: "light" | "dark" }
  /** The pieces of its code the app asked for. One of the names with no script isn't coming. */
  | { type: "later"; names: string[]; scripts: string[] };

export type FromPage =
  /** `watches` is missing on a page saved before it could. */
  | { type: "ready"; protocol: number; watches?: true }
  /** A frame with these edits has been drawn. */
  | { type: "drawn"; seq: number }
  /** `waiting` while more of the app is about to show, because it just asked for some of its code. */
  | { type: "size"; width: number; height: number; waiting?: true }
  /** From the innermost part outwards. A component's use comes right after the element it draws. One is `lent` when the
   *  component drops what it is given where it is used, so only Studio knows the two belong together. `says` marks one
   *  with words of its own. */
  | { type: "at"; seq: number; path: (Spot & { box: Box; lent?: true; says?: true })[] }
  /** Someone scrolls or swipes inside an app that is taller than the screen. Its frame shows all of it, so Studio has to move it. */
  | { type: "pan"; x: number; y: number }
  /** A part that isn't on screen is left out. */
  | { type: "read"; seq: number; values: Record<PartId, Record<string, string>> }
  /** Where the selected part's copies are, and how the browser draws the selected one. Comes again whenever
   *  it changes. `drives` is whether any words inside take their size and color from it. `reads` is the
   *  color of its words and the one behind them, when that is one color. */
  | { type: "selected"; part: PartId; copy: number; boxes: Box[]; look: Style; text: string; drives: { size: boolean; ink: boolean }; reads?: { ink: string; on: string } }
  | { type: "gone"; part: PartId }
  /** `more` when the page holds more than Studio looks at. */
  | { type: "scan"; seq: number; marks: Mark[]; more: boolean }
  /** Every copy of each watched part. One that isn't on screen is left out. */
  | { type: "watched"; boxes: Record<PartId, Box[]> }
  /** Where the app is and its own links, before it first says how large it is, and again when they change. Missing from a page saved before it could. */
  | { type: "links"; at: string; links: PageLink[] }
  /** The app wants pieces of its own code that the page came without. Only a page too large to send whole asks. */
  | { type: "later"; names: string[] }
  /** `blank` says whether nothing but the reason is on the page. Pages built before it was sent leave it out. */
  | { type: "problem"; message: string; blank?: boolean };

/* The component is someone's running code, and everything it loads runs with it. What comes back is read as strictly as
   anything from outside: the shapes above, finite numbers, and no more than a real page would send. */
const LONG = 2_000, MANY = 5_000, NEVER = new Set(["__proto__", "constructor", "prototype"]);
type Plain = Record<string, unknown>;
const plain = (it: unknown): it is Plain => typeof it === "object" && it !== null && !Array.isArray(it) && Object.keys(it).every((k) => !NEVER.has(k));
const short = (it: unknown, most = LONG): it is string => typeof it === "string" && it.length <= most;
const count = (it: unknown): it is number => Number.isInteger(it) && (it as number) >= 0;
const list = <T>(it: unknown, is: (one: unknown) => one is T): it is T[] => Array.isArray(it) && it.length <= MANY && it.every(is);
const table = (it: unknown, is: (one: unknown) => boolean): it is Plain => plain(it) && Object.keys(it).length <= MANY && Object.entries(it).every(([k, v]) => k.length <= LONG && is(v));
const isPiece = (it: unknown): it is string => typeof it === "string" && /^[\w-]{1,64}\.js$/.test(it);
const isHex = (it: unknown): it is string => typeof it === "string" && /^#[\dA-F]{6}$/.test(it);
const isBox = (it: unknown): it is Box => plain(it) && [it.x, it.y, it.w, it.h].every(Number.isFinite);
const isSpot = (it: unknown): it is Plain & Spot & { box: Box } => plain(it) && short(it.part) && Number.isInteger(it.copy) && isBox(it.box);
const isLink = (it: unknown): it is PageLink => plain(it) && short(it.to) && (it.in === "nav" || it.in === "main" || it.in === "footer");
const isMark = (it: unknown): it is Mark => isSpot(it) && short(it.text) && table(it.css, (v) => short(v))
  && (it.visible === undefined || typeof it.visible === "boolean");
const isLook = (it: unknown): boolean => table(it, (v) => short(v) || Number.isFinite(v) || table(v, (inner) => Number.isFinite(inner)));

export function fromPage(it: unknown): FromPage | undefined {
  if (!plain(it)) return;
  const fine = {
    ready: () => count(it.protocol) && (it.watches === undefined || it.watches === true),
    drawn: () => count(it.seq),
    size: () => Number.isFinite(it.width) && Number.isFinite(it.height) && (it.waiting === undefined || it.waiting === true),
    at: () => count(it.seq) && list(it.path, isSpot),
    read: () => count(it.seq) && table(it.values, (v) => table(v, (value) => short(value))),
    selected: () => short(it.part) && list(it.boxes, isBox) && count(it.copy) && it.copy < it.boxes.length && isLook(it.look) && plain((it.look as Plain).padding)
      && short(it.text, 100_000) && plain(it.drives) && typeof it.drives.size === "boolean" && typeof it.drives.ink === "boolean"
      && (it.reads === undefined || (plain(it.reads) && isHex(it.reads.ink) && isHex(it.reads.on))),
    gone: () => short(it.part),
    pan: () => Number.isFinite(it.x) && Number.isFinite(it.y),
    scan: () => count(it.seq) && list(it.marks, isMark) && typeof it.more === "boolean",
    watched: () => table(it.boxes, (v) => list(v, isBox)),
    links: () => short(it.at) && list(it.links, isLink),
    later: () => list(it.names, isPiece) && it.names.length <= MOST_PIECES,
    problem: () => short(it.message, 10_000),
  } satisfies Record<FromPage["type"], () => boolean>;
  const known: unknown[] = Object.keys(fine);
  if (!known.includes(it.type) || !fine[it.type as FromPage["type"]]()) return;
  return it as FromPage;
}
