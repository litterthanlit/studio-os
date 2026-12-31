import { createContext, createElement, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { Transition } from "motion/react";
import { useMotionDial } from "./index";
import { toCss } from "./spring";

export type Box = { left: number; top: number; width: number; height: number };

/** A Web Animations timing: milliseconds and a CSS easing. */
export type Timing = { duration: number; easing: string };

/** The tiers a deal and a gather use, read from the locked tokens (or the Playground's dial). */
export type DealMotion = {
  /** Each piece's way to its place: the expressive spring. */
  spring: Timing;
  /** The responsive spring, for what comes with the pieces (a title bar, a scrim). */
  settle: Timing;
  /** Appearing: the instant tier. */
  appear: Timing;
  /** The way back: the expressive exit. */
  exit: Timing;
  /** Rack's way out: the instant tier shortened by --matter-exit, everything at once. */
  stop: Timing;
  /** Milliseconds between pieces. */
  stagger: number;
  /** The nudge of the light form, in px. */
  travel: number;
  reduced: boolean;
  /** Which motion language: the material's. */
  material: Material;
};

/** Matter UI's materials, each with its own motion language. */
export type Material = "press" | "flat" | "device" | "plain" | "rack" | "heat" | "matte";

/** Flat and Matte share Flat's motion language: deal from the touch, grow from the opener, land on the expressive spring. */
export const flatLike = (m: Material): boolean => m === "flat" || m === "matte";

const readMaterial = (): Material => {
  const m = typeof document === "undefined" ? null : document.documentElement.dataset.material;
  return m === "flat" || m === "device" || m === "plain" || m === "rack" || m === "heat" || m === "matte" ? m : "press";
};
const watchMaterial = (change: () => void) => {
  const mo = new MutationObserver(change);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-material"] });
  return () => mo.disconnect();
};

const MaterialContext = createContext<Material | null>(null);

/**
 * A material for what is inside, over the one on <html>: a frame that shows a part in another world (a study's Under
 * each material strip, a Three bodies stage) wraps it in this beside its data-material attribute, so the part picks
 * that world's body and motion language. An app never needs it; its material is on <html>.
 */
export function MaterialProvider({ material, children }: { material: Material; children: ReactNode }) {
  return createElement(MaterialContext.Provider, { value: material }, children);
}

/* OverlayRoot is defined in device.ts, whose useVisibleScreen reads it (device.ts cannot import this file). */
export { OverlayRoot, useOverlayRoot } from "./device";

/** The material: the nearest MaterialProvider's, else the one on <html>, kept current when it changes (the gallery's Customize panel). Press on the server. */
export function useMaterial(): Material {
  const framed = useContext(MaterialContext);
  const page = useSyncExternalStore(watchMaterial, readMaterial, (): Material => "press");
  return framed ?? page;
}

/** Device's two finishes: Screen, the white face (the default), and Silver, the player's metal body. */
export type Finish = "screen" | "silver";
const readFinish = (): Finish =>
  typeof document !== "undefined" && document.documentElement.dataset.finish === "silver" ? "silver" : "screen";
const watchFinish = (change: () => void) => {
  const mo = new MutationObserver(change);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-finish"] });
  return () => mo.disconnect();
};

/**
 * Device's finish, from data-finish on <html>: "silver" sets the parts in the player's metal body, anything else is the
 * Screen finish. The tokens follow the attribute by CSS alone; a body reads this only where the two finishes draw a
 * different object (the code input's seven segments on Silver, white cells on Screen). Screen on the server.
 */
export function useFinish(): Finish {
  return useSyncExternalStore(watchFinish, readFinish, (): Finish => "screen");
}

/**
 * One contract, three bodies: a part a hand touches keeps one contract and has a body per
 * material, picked here. Press is the default body and lives in the part's own file; another world's is a file the part imports.
 * A world without a body of its own falls back to Press, so a part gains bodies one at a time (Plain has none yet: it
 * draws Press's bodies in its own tokens).
 */
export function byWorld<T>(material: Material, bodies: { press: T; flat?: T; device?: T; plain?: T; rack?: T; heat?: T; matte?: T }): T {
  /* Matte inherits Flat's bodies: most of what differs is tokens, and a part that needs more has a body of its own. */
  return bodies[material] ?? (material === "matte" ? bodies.flat : undefined) ?? bodies.press;
}

/**
 * Whether something let go of settles into place on its tier, or stops where it lands on the frame it is let go. Rack's
 * language stops (things cut in and stop at once, and nothing eases); every other material settles. A part that settles after a release (a ruler, a thumb that snaps to a step) reads
 * this rather than naming a world, and when it is false it puts the value where it lands with no transition and skips
 * any throw or rubber band.
 */
export function useSettles(): boolean {
  return useMaterial() !== "rack";
}

/* Device's step: three even steps, as a display's segments light, never a fade. */
const STEPS = "steps(3, end)";
const stepEase = (p: number) => (p >= 1 ? 1 : Math.floor(p * 3) / 3);

/** Where pieces come from. */
export type DealSource = { deck: Box } | { each: (Box | null)[] } | { toward: Box | null };

export function useDealMotion(): DealMotion {
  const { dial, locked, slow, reduced, tuning } = useMotionDial();
  const material = useMaterial();
  const k = tuning ? slow : 1;
  const out = `cubic-bezier(${locked.easeOut.join(", ")})`;
  const spring = (s: typeof dial.expressive): Timing => {
    const css = toCss(s);
    return { duration: reduced ? 0 : css.duration * k, easing: css.easing };
  };
  return {
    spring: spring(dial.expressive),
    settle: spring(dial.responsive),
    appear: { duration: reduced ? 0 : dial.instant * k, easing: out },
    exit: { duration: reduced ? 0 : dial.expressive.time * 1000 * dial.exit * k, easing: out },
    stop: { duration: reduced ? 0 : dial.instant * dial.exit * k, easing: out },
    stagger: reduced ? 0 : dial.stagger * k,
    travel: reduced ? 0 : dial.travel,
    reduced,
    material,
  };
}

const box = (el: Element): Box => el.getBoundingClientRect();
const center = (r: Box) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const dist = (a: Box, b: Box) => Math.hypot(center(a).x - center(b).x, center(a).y - center(b).y);

/* The animations a deal or a gather runs, named so a gather can stop a deal's without touching anyone else's. */
const ID = "matter-deal";
const ours = (el: Element) => el.getAnimations().filter((a) => a.id === ID);
const done = (anims: Animation[]) =>
  Promise.all(anims.map((a) => a.finished)).then(
    () => undefined,
    () => undefined,
  );

type Offset = { x: number; y: number; scale: number };
const transform = (o: Offset) => `translate(${o.x}px, ${o.y}px) scale(${o.scale})`;

/* Two pieces whose left edges sit closer than this are in the same column. */
const COLUMN_SLACK = 12;
/** Each box's column, counted from the left: the beat it launches on. `boxes` are in reading order. */
function columns(boxes: Box[]): number[] {
  const lefts = [...boxes.map((b) => b.left)].sort((a, b) => a - b);
  const starts: number[] = [];
  for (const x of lefts) if (!starts.length || x - starts[starts.length - 1]! > COLUMN_SLACK) starts.push(x);
  return boxes.map((b) => starts.filter((x) => x <= b.left + COLUMN_SLACK).length - 1);
}

/** The k-th card of a small deck on `on`, scaled to about half of it, as an offset from `place`. */
export function deckOffset(place: Box, on: Box, k: number, n: number): Offset {
  const scale = Math.min((on.width * 0.56) / place.width, (on.height * 0.56) / place.height, 1);
  const fan = (k - (n - 1) / 2) * 3;
  const from = center(place);
  const to = center(on);
  return { x: to.x + fan - from.x, y: to.y + fan * 0.6 - from.y, scale };
}

/** `place` drawn over `over`: the same centre, as wide. */
function fitOffset(place: Box, over: Box): Offset {
  const from = center(place);
  const to = center(over);
  return { x: to.x - from.x, y: to.y - from.y, scale: over.width / place.width };
}

/** A nudge of `travel` from the side `toward` is on, or from below. */
function driftOffset(place: Box, toward: Box | null, travel: number): Offset {
  if (!toward) return { x: 0, y: travel, scale: 1 };
  const from = center(place);
  const to = center(toward);
  const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: ((to.x - from.x) / len) * travel, y: ((to.y - from.y) / len) * travel, scale: 1 };
}

/* The layer hint lives only while a piece moves, so a page at rest holds no extra layers. */
function moving(pieces: HTMLElement[], anims: Animation[]) {
  for (const piece of pieces) piece.style.willChange = "transform, opacity";
  const finished = done(anims);
  void finished.then(() => {
    for (const piece of pieces) if (!ours(piece).length) piece.style.willChange = "";
  });
  return finished;
}

/**
 * Springs each piece from its source to its place. Returns the order it dealt them in (gather() wants it) and when
 * the last one has settled. Each piece is drawn at its source from the first frame, delay included.
 */
export function deal(pieces: HTMLElement[], from: DealSource, motion: DealMotion, { places = pieces.map(box) }: { places?: Box[] } = {}) {
  const index = pieces.map((_, i) => i);
  /* Flat deals from the touch outward; Press and Device go in reading order, top to bottom. */
  if (flatLike(motion.material) && "deck" in from) index.sort((a, b) => dist(places[a]!, from.deck) - dist(places[b]!, from.deck));
  else if (!flatLike(motion.material)) index.sort((a, b) => places[a]!.top - places[b]!.top || places[a]!.left - places[b]!.left);
  const order = index.map((i) => pieces[i]!);
  if (motion.reduced || !pieces.length) return { order, finished: Promise.resolve() };

  const anims: Animation[] = [];
  if (motion.material === "rack") {
    /* Quantized: a column is the pieces whose left edges sit within a column's slack, and each column launches on its
       own beat, every piece in it at once. Opacity alone: nothing travels or grows. */
    const beats = columns(index.map((i) => places[i]!));
    index.forEach((i, k) => {
      const piece = pieces[i]!;
      for (const a of ours(piece)) a.cancel();
      anims.push(piece.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.appear, delay: beats[k]! * motion.stagger, fill: "backwards", id: ID }));
    });
    return { order, finished: moving(pieces, anims) };
  }
  if (motion.material === "heat") {
    /* Off the line: each piece whips in from the left over --matter-travel on the responsive spring, the next a --matter-stagger
       behind, so the set reads as a run of cars rather than one block. */
    index.forEach((i, k) => {
      const piece = pieces[i]!;
      const delay = k * motion.stagger;
      for (const a of ours(piece)) a.cancel();
      anims.push(
        piece.animate([{ transform: `translateX(${-motion.travel}px)` }, { transform: "none" }], { ...motion.settle, delay, fill: "backwards", id: ID }),
        piece.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.appear, delay, fill: "backwards", id: ID }),
      );
    });
    return { order, finished: moving(pieces, anims) };
  }
  if (!flatLike(motion.material)) {
    index.forEach((i, k) => {
      const piece = pieces[i]!;
      const delay = k * motion.stagger;
      for (const a of ours(piece)) a.cancel();
      if (motion.material === "device") {
        anims.push(piece.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motion.appear.duration, easing: STEPS, delay, fill: "backwards", id: ID }));
      } else {
        anims.push(
          piece.animate([{ transform: `translateY(${-motion.travel / 2}px)` }, { transform: "none" }], { ...motion.spring, delay, fill: "backwards", id: ID }),
          piece.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.appear, delay, fill: "backwards", id: ID }),
        );
      }
    });
    return { order, finished: moving(pieces, anims) };
  }
  index.forEach((i, k) => {
    const piece = pieces[i]!;
    const place = places[i]!;
    const own = "each" in from ? from.each[i] : null;
    const start =
      "deck" in from
        ? deckOffset(place, from.deck, k, pieces.length)
        : own
          ? fitOffset(place, own)
          : driftOffset(place, "toward" in from ? from.toward : null, motion.travel);
    const delay = k * motion.stagger;
    for (const a of ours(piece)) a.cancel();
    anims.push(
      piece.animate([{ transform: transform(start) }, { transform: "none" }], { ...motion.spring, delay, fill: "backwards", id: ID }),
      piece.animate([{ opacity: 0 }, { opacity: 1 }], { ...motion.appear, delay, fill: "backwards", id: ID }),
    );
  });
  return { order, finished: moving(pieces, anims) };
}

/**
 * Gathers the pieces back into a deck on `to`, the last dealt first, from wherever each is drawn now. `places` are
 * their layout boxes as they will be when the gather ends; `shift` is how far the whole set is moved right now by
 * something that goes back to rest with it (a drag).
 */
export function gather(
  order: HTMLElement[],
  to: Box,
  motion: DealMotion,
  { places = order.map(box), shift = { x: 0, y: 0 } }: { places?: Box[]; shift?: { x: number; y: number } } = {},
) {
  if (motion.reduced || !order.length) return Promise.resolve();
  const half = motion.exit.duration / 2;
  const anims: Animation[] = [];
  if (motion.material === "rack") {
    /* Stop all: every piece goes at once, from wherever it is drawn, quicker than it came. */
    for (const piece of order) {
      const opacity = getComputedStyle(piece).opacity;
      for (const a of ours(piece)) a.cancel();
      anims.push(piece.animate([{ opacity }, { opacity: 0 }], { ...motion.stop, fill: "both", id: ID }));
    }
    return moving(order, anims);
  }
  if (motion.material === "heat") {
    /* Gone: every piece leaves to the right at once, from wherever it is drawn, on the instant tier shortened by --matter-exit. */
    for (const piece of order) {
      const opacity = getComputedStyle(piece).opacity;
      const drawn = getComputedStyle(piece).transform;
      for (const a of ours(piece)) a.cancel();
      anims.push(
        piece.animate([{ transform: drawn === "none" ? "none" : drawn }, { transform: `translateX(${motion.travel / 2}px)` }], { ...motion.stop, fill: "both", id: ID }),
        piece.animate([{ opacity }, { opacity: 0 }], { ...motion.stop, fill: "both", id: ID }),
      );
    }
    return moving(order, anims);
  }
  if (!flatLike(motion.material)) {
    for (let j = 0; j < order.length; j++) {
      const piece = order[order.length - 1 - j]!;
      const opacity = getComputedStyle(piece).opacity;
      const lifted = motion.material === "device" ? null : getComputedStyle(piece).transform;
      for (const a of ours(piece)) a.cancel();
      const delay = (j * motion.stagger) / 2;
      if (motion.material === "device") {
        anims.push(piece.animate([{ opacity }, { opacity: 0 }], { duration: motion.appear.duration, easing: STEPS, delay, fill: "both", id: ID }));
      } else {
        /* Press lifts a little off its place as it goes, the way it came, and never gathers anywhere. */
        anims.push(
          piece.animate([{ transform: lifted === "none" ? "none" : lifted! }, { transform: `translateY(${-motion.travel / 4}px)` }], { ...motion.exit, delay, fill: "both", id: ID }),
          piece.animate([{ opacity }, { opacity: 0 }], { ...motion.exit, delay, fill: "both", id: ID }),
        );
      }
    }
    return moving(order, anims);
  }
  for (let j = 0; j < order.length; j++) {
    const k = order.length - 1 - j;
    const piece = order[k]!;
    const place = places[k]!;
    /* Where it is drawn now, against where its box is now, before its running deal lets go of it. */
    const seen = box(piece);
    const opacity = getComputedStyle(piece).opacity;
    const now = { left: place.left + shift.x, top: place.top + shift.y, width: place.width, height: place.height };
    const from = fitOffset(now, seen);
    for (const a of ours(piece)) a.cancel();
    const delay = (j * motion.stagger) / 2;
    anims.push(
      piece.animate([{ transform: transform(from) }, { transform: transform(deckOffset(place, to, k, order.length)) }], {
        ...motion.exit,
        delay,
        fill: "both",
        id: ID,
      }),
      piece.animate([{ opacity }, { opacity: 0 }], { duration: half, easing: motion.exit.easing, delay: delay + half, fill: "both", id: ID }),
    );
  }
  return moving(order, anims);
}

/** The scale an overlay grows from when it comes out of its trigger, under Flat. */
export const GROW = 0.9;
/* Press grows from --matter-press-scale, as Matter UI's overlays always have. */
const PRESS_GROW = 0.98;

/** How an overlay (a menu, a popover, a dialog) enters and leaves under the current material. */
export type OverlayMotion = {
  material: Material;
  /** The scale it grows from: 0.9 under Flat, 0.98 under Press, 1 under Device, Plain, Rack and Heat (it does not grow). */
  grow: number;
  /** Whether it slides its quarter of --matter-travel from the side it opens on: not under Device, Plain or Rack. */
  slides: boolean;
  /** Under Device it switches on and off in steps, under Rack it cuts in and out (opacity alone, on the instant tier's
      ease-out, out quicker than in): use these as its transitions. */
  switches: boolean;
  switchIn: Transition;
  switchOut: Transition;
};

export function useOverlayMotion(): OverlayMotion {
  const material = useMaterial();
  const { dial, locked, reduced, tuning, slow } = useMotionDial();
  const instant = reduced ? 0 : (dial.instant / 1000) * (tuning ? slow : 1);
  const step: Transition = { duration: instant, ease: stepEase };
  const cut = (duration: number): Transition => ({ duration, ease: locked.easeOut });
  const still = material === "device" || material === "rack";
  return {
    material,
    grow: flatLike(material) ? GROW : material === "press" ? PRESS_GROW : 1, // Heat slides and never grows
    slides: !still && material !== "plain",
    switches: still,
    switchIn: material === "rack" ? cut(instant) : step,
    switchOut: material === "rack" ? cut(instant * dial.exit) : step,
  };
}

/**
 * Matte's motion: one curve, MATTE_EASE over 400ms (Nick, 2026-12-27), with no bounce. It is away at once and most of the
 * way there in the first tenth of a second, and the rest is a long soft landing. A menu, a popover or a tooltip scales from
 * MATTE_GROW and fades from the side of its trigger; a dialog or a command menu does it from its opener. What changes place
 * takes `move` (useTransition gives a switch's, a tab's or a segment's the same), and a digit or a word that changes where it stands takes `swapIn` and `swapOut`. Exits take 0.75 of the time.
 * Reduced motion shows every state at once. The durations are the menu and panel tokens in tokens.css, whose tiers are
 * the same curve.
 */
export const MATTE_EASE = [0.2, 0.8, 0, 1] as const;
export const MATTE_MS = 400;
export const MATTE_GROW = 0.97;
export type CalmMotion = {
  grow: number;
  reduced: boolean;
  /** Menus, popovers and tooltips. */
  menuIn: Transition;
  menuOut: Transition;
  /** Dialogs and the command menu. */
  panelIn: Transition;
  panelOut: Transition;
  /** The scrim: it fades with the panel. */
  scrim: Transition;
  /** A thing that changes place, such as a block that walks to another stack. */
  move: Transition;
  /** A digit or a word that changes where it stands. */
  swapIn: Transition;
  swapOut: Transition;
  /** The same, but later by this many ms. With reduced motion nothing waits. */
  after: (transition: Transition, ms: number) => Transition;
};
export function useMatteMotion(): CalmMotion {
  const { reduced } = useMotionDial();
  const tween = (ms: number): Transition => (reduced ? { duration: 0 } : { type: "tween", duration: ms / 1000, ease: [...MATTE_EASE] });
  const come = tween(MATTE_MS);
  const go = tween(MATTE_MS * 0.75);
  return { grow: MATTE_GROW, reduced, menuIn: come, menuOut: go, panelIn: come, panelOut: go, scrim: come, move: come, swapIn: come, swapOut: go, after: (transition, ms) => (reduced ? transition : { ...transition, delay: ms / 1000 }) };
}

/* The last press on something that opens things: where it was and when. */
let pressed: { box: Box; at: number } | null = null;
let listening = false;
/* A press opens its overlay in the same task or the next few frames; one older than this opened something else. */
const PRESS_MS = 1000;
const OPENERS = "button, a[href], [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab]";

function listen() {
  if (listening || typeof document === "undefined") return;
  listening = true;
  const note = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.(OPENERS);
    if (el) pressed = { box: el.getBoundingClientRect(), at: performance.now() };
  };
  document.addEventListener("pointerdown", note, true);
  document.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && note(e), true);
}

/* From the moment the engine loads, so the press that mounts an overlay is already noted when the overlay asks. */
listen();

/* The hand behind the last action on the page: the last key or press anywhere, heard first, in the capture phase. A
   shortcut, Enter or Backspace is a key; a click or a tap is a press. Read it while rendering the change a hand made,
   so a keyboard action appears at once and only a press moves (never animate keyboard actions). */
let hand: "keyboard" | "pointer" = "keyboard";
if (typeof window !== "undefined") {
  /* The same, for the stylesheet, as data-hand on <html>. A click into a text field matches :focus-visible, and so does
     focus a script moves after a click, so a world can keep its ring for the keyboard (Matte does, tokens.css). Writing in
     a field is not finding your way by keys: there Tab counts, an arrow through a list of choices, and any key that takes
     focus somewhere else. */
  const mark = (by: "keyboard" | "pointer") => {
    if (document.documentElement.dataset.hand !== by) document.documentElement.dataset.hand = by;
  };
  window.addEventListener(
    "keydown",
    (e) => {
      hand = "keyboard";
      const el = e.target as HTMLElement | null;
      const choosing = e.key.startsWith("Arrow") && el?.matches?.("[role=combobox], [aria-activedescendant]");
      const writing = !choosing && (el?.isContentEditable || el?.matches?.("textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit])"));
      if (e.key === "Tab" || !(writing || e.metaKey || e.ctrlKey || e.altKey || e.key === "Shift")) mark("keyboard");
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    () => {
      hand = "pointer";
      away = false;
      mark("pointer");
    },
    true,
  );
  /* Coming back to the window gives focus back to where it was, which is no news. Anywhere else, with no press here, is
     Tab from the browser's own bar or from a frame. */
  let away = false;
  let left: Element | null = null;
  window.addEventListener("blur", () => {
    away = true;
    left = document.activeElement;
  });
  window.addEventListener(
    "focusin",
    (e) => {
      if (away ? e.target !== left : hand === "keyboard") mark("keyboard");
      away = false;
    },
    true,
  );
}

/** Which hand made the last action on the page: "keyboard" or "pointer". Keyboard actions never animate. */
export function lastInput(): "keyboard" | "pointer" {
  return hand;
}

/** Starts noting presses (once per page), so openerBox() can answer. Call it in any overlay that grows from its opener. */
export function useOpeners() {
  useEffect(listen, []);
}

/** The box of whatever was just pressed to open an overlay, or null when nothing was (it opened by itself, or by code). */
export function openerBox(): Box | null {
  const p = pressed;
  return p && performance.now() - p.at < PRESS_MS ? p.box : null;
}

/**
 * The transform-origin, in px of `panel`'s own box, that puts the origin on `opener`'s centre. `panel` may already be
 * drawn at `scale` about its centre (its first frame); its untransformed box is worked out from that.
 */
export function originOn(panel: Element, opener: Box, scale = 1) {
  const r = panel.getBoundingClientRect();
  const w = r.width / scale;
  const h = r.height / scale;
  const c = center(r);
  const o = center(opener);
  return `${o.x - (c.x - w / 2)}px ${o.y - (c.y - h / 2)}px`;
}

/**
 * For an overlay that grows out of the press that opened it (a Dialog, the Command menu, a Lightbox): whether it does,
 * and a ref for the panel that puts its transform-origin on the opener before the first frame, while the panel is drawn
 * at GROW (or at `scale`, for a body that grows from another scale, as Matte's does). Read on the render where
 * `open` turns true; `enabled` false (a sheet) never grows.
 */
export function useGrowFrom<T extends HTMLElement>(open: boolean, enabled = true, scale = GROW): { grows: boolean; ref: (el: T | null) => void } {
  useOpeners();
  /* Only Flat grows out of its opener; Press rises and Device switches on where it is. */
  const material = useMaterial();
  enabled = enabled && flatLike(material);
  const opener = useRef<Box | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) opener.current = enabled ? openerBox() : null;
  wasOpen.current = open;
  const ref = useCallback((el: T | null) => {
    if (el && opener.current && !el.style.transformOrigin) el.style.transformOrigin = originOn(el, opener.current, scale);
  }, [scale]);
  return { grows: opener.current !== null, ref };
}
