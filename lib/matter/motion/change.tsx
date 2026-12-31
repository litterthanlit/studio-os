"use client";
// @matter/matte-motion 2027.03.27. What changed: https://matterui.dev/changelog.md

/**
 * Change: how a word or a number becomes the next one. Matte's parts use it for the one moment each of them has.
 *
 * - `Roll` changes words in place: the old ones leave upward and the new ones come from under the line.
 * - `Swap` changes a mark or a short word where it stands: the old one goes soft as the new one sharpens.
 * - `QuietNumber` changes a number in one of two ways. One that changed by itself is written: every digit is one line, the
 *   first that differs bends into the next, and the line goes on to write the ones after it (line.ts). One that answers your
 *   hand (a press, a drag, pointing along a chart) is there at once, and its new digits only settle into place.
 * - `useChange` is the transition both take: a tier's own, or none after a key, because a key's change is drawn at once.
 *
 * Reduced motion shows the new words and digits at once. A screen reader hears only the new ones, once.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent, type Transition } from "motion/react";
import { MATTE_EASE, useMatteMotion } from "./deal";
import { AT_ONCE, lastInput, useExit, useTransition, type Tier } from "./index";
import { STEPS, bent, cut, lineOf, lineWidth, pathOf, soft, type Bend, type Line } from "./line";

/** A tier's transition, or none when the last thing the person did was press a key. */
export function useChange(tier: Tier): Transition {
  const transition = useTransition(tier);
  return lastInput() === "keyboard" ? AT_ONCE : transition;
}

/** What is on its way out is already gone for a screen reader. */
function Words({ children }: { children: ReactNode }) {
  const here = useIsPresent();
  return <span aria-hidden={here ? undefined : true}>{children}</span>;
}

/** Words that change in place. A new `id` (the words themselves, when they are text) brings the next ones. */
export function Roll({ id, children, className = "" }: { id?: string | number; children: ReactNode; className?: string }) {
  const enter = useChange("responsive");
  const exit = useExit("responsive");
  return (
    <span className={"relative inline-grid max-w-full overflow-clip align-bottom [overflow-clip-margin:2px] " + className}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={id ?? String(children)}
          className="col-start-1 row-start-1 min-w-0"
          initial={{ y: "90%", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: "-90%", opacity: 0, transition: enter === AT_ONCE ? AT_ONCE : exit }}
          transition={enter}
        >
          <Words>{children}</Words>
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const SOFT = "blur(4px)";
const SHARP = "blur(0px)";

/** What Swap takes: soft, then sharp, or at once after a key. */
function useSoft() {
  const { swapIn, swapOut } = useMatteMotion();
  const byKey = lastInput() === "keyboard";
  const enter = byKey ? AT_ONCE : swapIn;
  const exit = byKey ? AT_ONCE : swapOut;
  return {
    initial: { opacity: 0, filter: SOFT },
    animate: { opacity: 1, filter: SHARP, transition: enter },
    exit: { opacity: 0, filter: SOFT, transition: exit },
  };
}

/** A mark or a short word that becomes another where it stands. A new `id` (the word itself, when it is text) brings the next one. */
export function Swap({ id, children, className = "" }: { id?: string | number; children: ReactNode; className?: string }) {
  const soft = useSoft();
  return (
    <span className={"inline-grid " + className}>
      <AnimatePresence initial={false}>
        <motion.span key={id ?? String(children)} className="col-start-1 row-start-1" {...soft}>
          <Words>{children}</Words>
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/* In ms. A line needs longer than the 400 of what only moves, or nobody sees it bend. A number that changes again within
   BUSY_MS is one of many, so it takes less. */
const BEND_MS = 520;
const QUICK_MS = 340;
/* Several digits are written one after another, so each one more takes a little longer. */
const writeMs = (digits: number) => Math.min(820, 560 + 60 * digits);
const QUICK_WRITE_MS = 400;
const BUSY_MS = 1500;
/** When the number itself comes back over its lines, from 0 to 1. */
const BACK = 0.88;
/* The server has no layout to read. */
const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

/* In ms. A number answers a hand when it changes this soon after a press, or while the pointer moves. */
const PRESS_MS = 400;
const MOVE_MS = 60;
/* New digits come from this far off, in ems, already easy to read, and are still before the next press. */
const NUDGE = 0.2;
const NUDGE_MS = 180;
/* Closer together than this is a drag. Its digits only change: a nudge for each would shake. */
const DRAG_MS = 120;
let pressed = -Infinity;
let moved = -Infinity;
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  const press = () => void (pressed = performance.now());
  for (const type of ["pointerdown", "pointerup", "click"]) window.addEventListener(type, press, { capture: true, passive: true });
  window.addEventListener("pointermove", () => void (moved = performance.now()), { capture: true, passive: true });
}
const byHand = (now: number) => now - pressed < PRESS_MS || now - moved < MOVE_MS;

/** Whether "12 h" is more than "11 h 30": the numbers in each are compared from the first on. */
function grew(from: string, to: string): boolean {
  const [a, b] = [from, to].map((text) => (text.replace(/,/g, "").match(/\d+(\.\d+)?/g) ?? []).map(Number)) as [number[], number[]];
  const at = b.findIndex((n, i) => n !== a[i]);
  return at >= 0 && b[at]! > (a[at] ?? -1);
}

/** New digits settle into place: from below when the number grew, from above when it shrank. In a drag they only change. */
export function settle(el: HTMLElement, from: string, to: string, last: number) {
  if (performance.now() - last < DRAG_MS || lastInput() === "keyboard" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  el.animate([{ transform: `translateY(${grew(from, to) ? NUDGE : -NUDGE}em)`, opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: NUDGE_MS, easing: `cubic-bezier(${MATTE_EASE.join(", ")})` });
}

type Spot = { ch: string; x: number; y: number };
type Before = { spots: Spot[]; left: number; room: number; at: number };
/** One digit on its way: `was` is its old line where it stood, and `bend` takes it to its new one. */
type Stroke = { cell: number; was: Line | null; bend: Bend; same: boolean };

/** When the digit `j` of `many` is written, as its start and how long it takes, 0 to 1. The first one bends. */
function turnOf(j: number, many: number): [number, number] {
  return many === 2 ? [0.32, 0.64] : [0.16 + (0.44 * (j - 1)) / (many - 2), 0.4];
}
/** The lines of one digit at `t`. `j` is its place among the `many` that change, and `sized` says the number grew or shrank. */
function strokesAt({ was, bend, same }: Stroke, t: number, j: number, many: number, sized: boolean): Line[] {
  const { to } = bend;
  const taken = (from: number) => (was ? [cut(was, soft((t - from) / 0.3), 1)] : []);
  if (!to) return taken(0);
  if (same || (many === 1 && !sized)) return [bent(bend, t)];
  /* A number that grows or shrinks moves its places, so the old digits go before the new ones are written. */
  if (sized) return [...taken(0), cut(to, 0, soft((t - 0.2 - (0.36 * j) / Math.max(1, many - 1)) / 0.44))];
  if (j === 0 && bend.from) return [bent({ ...bend, late: 0 }, t / 0.62)];
  const [starts, takes] = j === 0 ? [0, 0.45] : turnOf(j, many);
  return [...taken(Math.max(0, starts - 0.2)), cut(to, 0, soft((t - starts) / takes))];
}

/**
 * A number whose digits are each one line: "$1,284", "94%". The first that differs bends into the next, and the line goes on
 * to write the ones after it. The digits that are the same hold still, or travel with their line when their place moves.
 * When your hand changes the number it is there at once, and only the new digits settle, from below when it grew and from
 * above when it shrank. A number that ticks by itself many times a second is plain text. `said` is what a screen reader hears when it is not the same.
 */
export function QuietNumber({ value, said = value }: { value: string; said?: string }) {
  const { reduced } = useMatteMotion();
  const root = useRef<HTMLSpanElement>(null);
  const pen = useRef<SVGPathElement>(null);
  const before = useRef<Before | null>(null);
  const frame = useRef(0);
  /* The line of each character as it is drawn right now, so a change that lands half way goes on from there. */
  const drawn = useRef<(Line | null)[] | null>(null);
  const chars = [...value];

  useEffect(() => (listen(), () => cancelAnimationFrame(frame.current)), []);
  useLayout(() => {
    const cells = [...(root.current?.children ?? [])] as HTMLElement[];
    const shown = cells.map((cell) => cell.lastElementChild as HTMLElement);
    const path = pen.current;
    if (!path || !cells.length) return;
    const css = getComputedStyle(cells[0]!);
    const em = parseFloat(css.fontSize) || 1;
    const spots = chars.map((ch, i): Spot => ({ ch, x: (cells[i]!.offsetLeft - cells[0]!.offsetLeft) / em, y: (cells[i]!.offsetTop - cells[0]!.offsetTop) / em }));
    const now = performance.now();
    const old = before.current;
    const left = cells[0]!.offsetLeft / em;
    const room = window.innerWidth;
    before.current = { spots, left, room, at: now };
    const rest = () => {
      cancelAnimationFrame(frame.current);
      drawn.current = null;
      path.setAttribute("d", "");
      for (const ch of shown) ch.style.opacity = "";
    };
    const half = drawn.current;
    rest();
    if (!old || reduced || lastInput() === "keyboard" || old.spots.map((s) => s.ch).join("") === value) return;

    /* A number that ends at the right moves its start when it grows. After a resize the old start says nothing. */
    const shift = old.room === room ? old.left - left : 0;
    /* A sign in front stays in front. Behind it places count from the end, so the ones stay the ones. */
    let lead = 0;
    while (lead < Math.min(spots.length, old.spots.length) && !lineOf(spots[lead]!.ch) && spots[lead]!.ch === old.spots[lead]!.ch) lead++;
    const more = spots.length - old.spots.length;
    const priorOf = (i: number) => (i < lead ? i : i - more >= lead ? i - more : -1);

    if (byHand(now)) {
      const from = old.spots.map((s) => s.ch).join("");
      spots.forEach(({ ch }, i) => void (old.spots[priorOf(i)]?.ch !== ch && settle(shown[i]!, from, value, old.at)));
      return;
    }

    const strokes: Stroke[] = [];
    const signs: [HTMLElement, number][] = [];
    /* When it shrinks, the digits it no longer has are taken back where they stood. */
    for (let k = lead; k < lead - more; k++) {
      const { ch, x, y } = old.spots[k]!;
      const from = half?.[k] ?? lineOf(ch, x + shift, y);
      if (from) strokes.push({ cell: -1, was: from, bend: { from, to: null, slide: 0, late: 0 }, same: false });
    }
    spots.forEach(({ ch, x, y }, i) => {
      const k = priorOf(i);
      const prior = old.spots[k];
      const slide = prior ? prior.x + shift - x : 0;
      const live = half?.[k];
      if (prior?.ch === ch && Math.abs(slide) < 0.01 && prior.y === y && !live) return;
      const to = lineOf(ch, x, y);
      if (!to) {
        /* A sign has no line: it only goes to its new place. */
        if (prior?.ch === ch && slide) signs.push([shown[i]!, slide]);
        return;
      }
      /* Every line starts from its new place, and `slide` puts it back where it was. */
      const from = live ? live.map((v, p) => (p % 2 ? v : v + shift - slide)) : prior ? lineOf(prior.ch, x, prior.y) : null;
      strokes.push({
        cell: i,
        was: from && from.map((v, p) => (p % 2 ? v : v + slide)),
        /* A line that is only half written has nothing to bend from. */
        bend: { from: from?.length === STEPS * 2 ? from : null, to, slide, late: 0 },
        /* A comma is too small to follow on its way to another place, so it is written again. */
        same: prior?.ch === ch && (more === 0 || ch !== ","),
      });
    });
    const written = strokes.filter((s) => !s.same && s.bend.to);
    const busy = now - old.at < BUSY_MS;
    const ms = written.length > 1 ? (busy ? QUICK_WRITE_MS : writeMs(written.length)) : busy ? QUICK_MS : BEND_MS;
    for (const [sign, slide] of signs) sign.animate([{ transform: `translateX(${slide}em)` }, { transform: "none" }], { duration: ms, easing: `cubic-bezier(${MATTE_EASE.join(", ")})` });
    if (!strokes.length) return;
    strokes.forEach(({ cell, bend }, i) => {
      if (shown[cell]) shown[cell].style.opacity = "0";
      bend.late = strokes.length > 1 ? i / (strokes.length - 1) : 0;
    });
    path.setAttribute("stroke-width", String(lineWidth(Number(css.fontWeight) || 400)));
    const draw = (time: number) => {
      const t = Math.min(1, Math.max(0, (time - now) / ms));
      if (t === 1) return rest();
      const next: (Line | null)[] = spots.map(() => null);
      const all = strokes.flatMap((stroke) => {
        const { cell } = stroke;
        const at = strokesAt(stroke, t, written.indexOf(stroke), written.length, more !== 0);
        if (shown[cell]) {
          next[cell] = at[at.length - 1]!;
          if (t > BACK) shown[cell].style.opacity = String((t - BACK) / (1 - BACK));
        }
        return at;
      });
      drawn.current = next;
      path.setAttribute("d", pathOf(all));
      frame.current = requestAnimationFrame(draw);
    };
    draw(now);
  }, [value]);

  return (
    <>
      <span className="sr-only">{said}</span>
      <span ref={root} aria-hidden="true" className="inline-flex max-w-full flex-wrap whitespace-pre tabular-nums">
        {chars.map((c, i) => (
          <span key={chars.length - i}>
            {/* The pen: nothing wide and nothing tall, so it stands on the baseline where the number starts, and one unit of
                it is one em. */}
            {i === 0 && (
              <span className="pointer-events-none relative inline-block size-0">
                <svg viewBox="0 -1 1 1" fill="none" className="absolute bottom-0 left-0 size-[1em] max-w-none overflow-visible">
                  <path ref={pen} stroke="currentColor" strokeLinejoin="round" />
                </svg>
              </span>
            )}
            <span className="inline-block">{c}</span>
          </span>
        ))}
      </span>
    </>
  );
}
