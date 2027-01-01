// One value of a part: Matter's own slider, and a number that can be typed.
import { memo, useRef as ref, useState as state } from "react";
import { Slider as Matte } from "../../components/matter/slider";
import { Typed } from "./controls";

/** The sizes are in docs/editor-look.md.
 *  `on` never changes, so only the slider in the hand draws again while it moves. */
export const Tune = memo(function Tune({ id, label, name = label, min = 0, max, value, suffix = "px", mixed, otherSide, on, describedBy }) {
  // The track keeps its length under a hand, also when the value came from past its end.
  const [end, setEnd] = state(Math.max(max, value));
  const held = ref(false);
  const touch = ref(null);
  if (!held.current && end !== Math.max(max, value)) setEnd(Math.max(max, value));
  const change = (next) => on.set(id, next);
  const press = (e) => {
    held.current = true;
    touch.current = e.pointerType === "touch" ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  };
  // Matter treats a lift as a tap until the finger moves sideways. A short
  // vertical swipe can also end in pointerup before native scrolling starts.
  // Decide in capture, before the slider can record an edit or an undo step.
  const decide = (e) => {
    const finger = touch.current;
    if (!finger || finger.id !== e.pointerId || finger.intent) return;
    const dx = Math.abs(e.clientX - finger.x);
    const dy = Math.abs(e.clientY - finger.y);
    if (dx >= 6 && dx >= dy + 3) finger.intent = "slide";
    else if (dy >= 6) finger.intent = "scroll";
    else if (e.type === "pointerup") finger.intent = "tap";
  };
  const slide = (next) => {
    const finger = touch.current;
    if (!finger || finger.intent === "slide" || finger.intent === "tap") change(next);
  };
  const finish = () => {
    held.current = false;
    touch.current = null;
    on.finish();
  };
  return (
    <div className="tune">
      <div onPointerDown={press} onPointerMoveCapture={decide} onPointerUpCapture={decide}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onKeyUp={finish} onBlur={finish}>
        <Matte id={"s-" + id} label={label} aria-describedby={describedBy} value={value} onValueChange={slide} range={{ min, max: end }} format={(n) => n + suffix} />
      </div>
      {/* A size past the end of the track can still be typed, and the track grows to reach it. */}
      <Typed min={min} max={suffix === "px" ? Math.max(end, 400) : end} change={change} finish={on.finish} cancel={on.cancel} {...{ name, value, suffix, mixed, otherSide, describedBy }} />
    </div>
  );
});
