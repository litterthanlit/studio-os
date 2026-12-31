"use client";
// @matter/matte-slider 2027.03.25. What changed: https://matterui.dev/changelog.md

/**
 * Slider, Matte's body: a slab in a tray. The white slab is the handle and the reading in one: it runs from the start
 * of the tray to the value, with a thin grip near its leading edge, and there is no bead, line or colour. A range is a
 * slab between two grips. The tray and the slab are tokens.css's .matter-tray and .matter-slab, shared with slide to
 * confirm. The contract (the props, the hand, the keys, the label row) is slider.tsx's.
 */
import * as RadixSlider from "@radix-ui/react-slider";
import type { SliderBodyProps } from "../slider";

/* --slab is the slab at the lowest value: 28px, still enough to take, or as wide as its own two corners when they are
   rounder than that, so its curve stays 3px inside the tray's. --sl-pad is where the contract's hand puts a cap's center
   at the start, half that slab and the 3px. */
const tray =
  "matter-tray relative block h-matter-control-md w-full cursor-grab touch-pan-y select-none rounded-matter-control pl-(--sl-pad) " +
  "[--slab:max(28px,min(2*(var(--matter-radius-control)-2px),var(--matter-control-md)-6px))] [--sl-pad:calc(var(--slab)/2+3px)] " +
  "data-held:cursor-grabbing data-disabled:cursor-not-allowed forced-colors:border";
const trayRing = " has-[:focus-visible]:outline-(length:--matter-focus-width) has-[:focus-visible]:outline-offset-(--matter-focus-gap) has-[:focus-visible]:outline-matter-focus";

/* Where each end of a range rings for focus: from just inside its grip outwards, to the slab's end. The two rings never
   share ground, so when the ends meet the ring still says which grip the keys move. */
const gripRing =
  "pointer-events-none absolute inset-y-2.5 w-3 -translate-x-1/2 rounded-matter-pill outline-(length:--matter-focus-width) -outline-offset-2 outline-solid outline-matter-focus";

/** Matte: the slab grows from the start of the tray to the value, or spans the two values of a range. */
export function SliderMatte({ range, caps, held, disabled, plateRef, root, thumbs }: SliderBodyProps) {
  /* The slab is one surface with its own edge, so it grows rather than slides, and only transforms and fades may
     animate. Every change is at once, a press on the tray as much as a drag or a key. */
  const from = range ? caps[0]!.p : 0;
  const to = caps[caps.length - 1]!.p;
  const at = (p: number, shift: string) => `calc(${shift} + ${p} * (100% - var(--slab) - 6px))`;
  return (
    <RadixSlider.Root
      ref={plateRef}
      {...root}
      data-body="matte"
      data-no-drag=""
      data-held={held ? "" : undefined}
      className={tray + " rtl:-scale-x-100" + (range ? "" : trayRing)}
    >
      <span
        aria-hidden="true"
        data-slab=""
        data-two={range ? "" : undefined}
        data-disabled={disabled || undefined}
        className="matter-slab pointer-events-none absolute inset-y-[3px]"
        style={{ left: at(from, "3px"), width: `calc(var(--slab) + ${to - from} * (100% - var(--slab) - 6px))` }}
      />
      {caps.map(
        (cap, i) =>
          cap.ring && <span key={i} aria-hidden="true" className={gripRing} style={{ left: at(cap.p, i === 0 ? "10px" : "var(--slab) - 4px") }} />,
      )}
      <RadixSlider.Track className="absolute inset-y-0" style={{ left: "calc(var(--sl-pad) - 4px)", right: "calc(var(--sl-pad) - 4px)" }}>
        {thumbs.map(({ key, ...thumb }) => (
          <RadixSlider.Thumb key={key} {...thumb} className="block h-full w-2 opacity-0 focus-visible:outline-none" />
        ))}
      </RadixSlider.Track>
    </RadixSlider.Root>
  );
}
