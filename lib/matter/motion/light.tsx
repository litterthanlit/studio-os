"use client";
// @matter/matte-motion 2027.03.27. What changed: https://matterui.dev/changelog.md

import { useEffect, useRef } from "react";
import { useMaterial } from "./deal";
import { useMotionDial } from "./index";

/*
 * Depth's light that follows the finger: as the pointer comes near a button or a card, the nearest rim of the glass
 * catches it, with a faint sheen under the pointer. It carries no meaning, so it is not drawn at all on touch, with
 * reduced motion or transparency, inside StillMotion, or in forced colors, and never on a control that cannot be
 * pressed or has no glass.
 *
 * <Light /> is an empty layer put inside the thing it lights (the look is tokens.css's [data-depth-light]), so layout,
 * hit testing, the name, the focus ring and the press are the control's own. However many there are, the page has one
 * pointer listener, attached with the first and removed with the last. Rects are read once a frame, only for what is on
 * or near the screen, and no frame is asked for while the pointer and the page are still.
 */

/** How far from the glass the pointer starts to light it, in px. */
const NEAR = 90;
/** The most that light at once: the nearest, never a whole bank of buttons. It also bounds what a frame costs. */
const NEAREST = 3;
/* What never lights: a control that is off or busy, anything set aside (a page under an open dialog, a preview), and
   the buttons that depth-actions.css draws flat, which have no rim to catch it. */
const UNLIT =
  ":disabled, [aria-disabled='true'], [data-loading], [inert], [inert] *, [aria-hidden='true'], [aria-hidden='true'] *, " +
  "[data-dialog-footer] *, button[data-depth-float], [data-depth-float='action-bar'] button";

type Lit = { layer: HTMLElement; host: HTMLElement; x: number; y: number; tx: number; ty: number; on: number; to: number; drawn: [string, string, string] };

const all = new Map<Element, Lit>();
const seen = new Set<Lit>();
/* The lights that are out of place: the only ones a frame has to move. */
const moving = new Set<Lit>();
/* The one light still fading out, after the last one went. */
let fading: Lit | null = null;
let watcher: IntersectionObserver | null = null;
let px = 0;
let py = 0;
let inside = false;
let moved = false;
let raf = 0;
let then = 0;
let off: MediaQueryList[] = [];

const stilled = () => off.some((q) => q.matches);

/** Writes only what a person could see change: each write costs the browser a restyle of the layer. */
function draw(l: Lit, fade = false) {
  const on = (Math.round(l.on * 20) / 20).toString();
  const next = [on, `${Math.round(l.x)}px`, `${Math.round(l.y)}px`] as const;
  if (on !== l.drawn[0]) {
    if (on !== "0") l.layer.setAttribute("data-depth-on", "");
    else if (fade) l.layer.setAttribute("data-depth-on", "out");
    else l.layer.removeAttribute("data-depth-on");
  }
  (["--matter-lit-on", "--matter-lit-x", "--matter-lit-y"] as const).forEach((name, i) => {
    if (next[i] === l.drawn[i]) return;
    l.drawn[i] = next[i]!;
    l.layer.style.setProperty(name, next[i]!);
  });
}

/** Off, for something that left the screen. */
function dark(l: Lit) {
  moving.delete(l);
  l.on = l.to = 0;
  draw(l);
}

/** Where every light is heading. All the rects are read before anything is written, so one layout answers the frame. */
function measure() {
  const lit: Lit[] = [];
  const rects: [Lit, DOMRect, number, number][] = [];
  if (inside && !stilled()) for (const l of seen) rects.push([l, l.host.getBoundingClientRect(), l.host.offsetWidth, l.host.offsetHeight]);
  for (const [l, r, width, height] of rects) {
    const d = Math.hypot(Math.max(r.left - px, 0, px - r.right), Math.max(r.top - py, 0, py - r.bottom));
    let on = Math.max(0, 1 - d / NEAR);
    if (on && l.host.matches(UNLIT)) on = 0;
    if (!on) continue;
    /* In the control's own px, so the light stays under the pointer where it is drawn scaled. */
    l.tx = (px - r.left) * (width && r.width ? width / r.width : 1);
    l.ty = (py - r.top) * (height && r.height ? height / r.height : 1);
    /* A light that was out starts under the pointer, not where it was last left. */
    if (!l.on) { l.x = l.tx; l.y = l.ty; }
    l.to = on;
    lit.push(l);
  }
  lit.sort((a, b) => b.to - a.to);
  lit.splice(NEAREST);
  /* Only the nearest thing lights: a lit button takes the light from the card it sits in. */
  const share = lit.map((l) => lit.reduce((s, o) => (o !== l && l.host.contains(o.host) ? s * (1 - o.to) : s), 1));
  for (const l of moving) if (!lit.includes(l)) moving.delete(l);
  /* Only the last light to go out fades, left to the browser: no frames of ours. While another control is lit, a light
     goes at once, so a pointer crossing a bank of buttons leaves no trail of layers to paint. */
  if (lit.length && fading) {
    if (fading.layer.getAttribute("data-depth-on") === "out") fading.layer.removeAttribute("data-depth-on");
    fading = null;
  }
  const gone = [...seen].filter((l) => l.on && !lit.includes(l)).sort((a, b) => b.on - a.on);
  gone.forEach((l, i) => {
    l.on = 0;
    const fade = !lit.length && !i;
    if (fade) fading = l;
    draw(l, fade);
  });
  lit.forEach((l, i) => {
    l.on = l.to * share[i]!;
    moving.add(l);
  });
}

function frame(now: number) {
  raf = 0;
  if (moved) {
    moved = false;
    measure();
  }
  /* The light trails the pointer a little, the same at any frame rate. */
  const k = 1 - Math.pow(0.76, Math.min(64, then ? now - then : 16.7) / 16.7);
  then = now;
  let trailing = false;
  for (const l of moving) {
    l.x += (l.tx - l.x) * k;
    l.y += (l.ty - l.y) * k;
    if (Math.abs(l.tx - l.x) + Math.abs(l.ty - l.y) <= 0.5) {
      l.x = l.tx;
      l.y = l.ty;
    } else trailing = true;
    draw(l);
    if (l.x === l.tx && l.y === l.ty) moving.delete(l);
  }
  if (trailing) raf = requestAnimationFrame(frame);
  else then = 0;
}

function kick() {
  moved = true;
  if (!raf) raf = requestAnimationFrame(frame);
}

function leave() {
  if (!inside) return;
  inside = false;
  kick();
}

function pointer(e: PointerEvent) {
  if (e.pointerType === "touch" || stilled()) return leave();
  px = e.clientX;
  py = e.clientY;
  inside = true;
  kick();
}

const out = (e: PointerEvent) => { if (!e.relatedTarget) leave(); };
/* The page moving under a still pointer moves the glass, not the pointer. */
const scrolled = () => { if (inside) kick(); };

function listen(add: boolean) {
  const on = add ? addEventListener : removeEventListener;
  on("pointermove", pointer as EventListener, { passive: true });
  on("pointerdown", pointer as EventListener, { passive: true });
  on("pointerout", out as EventListener, { passive: true });
  on("scroll", scrolled, { passive: true, capture: true });
}

function register(layer: HTMLElement) {
  const host = layer.parentElement;
  if (!host || typeof IntersectionObserver === "undefined") return;
  if (!all.size) {
    off = ["(hover: none)", "(prefers-reduced-motion: reduce)", "(prefers-reduced-transparency: reduce)", "(forced-colors: active)"].map((q) => matchMedia(q));
    watcher = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const l = all.get(entry.target);
          if (!l) continue;
          if (entry.isIntersecting) seen.add(l);
          else {
            seen.delete(l);
            dark(l);
          }
        }
      },
      { rootMargin: `${NEAR}px` },
    );
    listen(true);
  }
  all.set(host, { layer, host, x: 0, y: 0, tx: 0, ty: 0, on: 0, to: 0, drawn: ["0", "0px", "0px"] });
  watcher!.observe(host);
  return () => {
    const l = all.get(host);
    if (l) {
      seen.delete(l);
      moving.delete(l);
    }
    all.delete(host);
    watcher?.unobserve(host);
    if (all.size) return;
    listen(false);
    watcher?.disconnect();
    watcher = null;
    cancelAnimationFrame(raf);
    raf = 0;
    inside = false;
  };
}

function Layer() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => register(ref.current!), []);
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-depth-light=""
      onTransitionEnd={(e) => {
        if (e.currentTarget.getAttribute("data-depth-on") === "out") e.currentTarget.removeAttribute("data-depth-on");
      }}
    />
  );
}

/** Put it last inside a positioned button or card. Only Depth draws it: Matte, which borrows Depth's bodies, has none. */
export function Light() {
  const flat = useMaterial() === "flat";
  const { reduced } = useMotionDial();
  return flat && !reduced ? <Layer /> : null;
}
