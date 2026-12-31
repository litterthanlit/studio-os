// One value of a part: Matter's own slider, and a number that can be typed.
import { memo, useRef as ref, useState as state } from "react";
import { Slider as Matte } from "../../components/matter/slider";
import { Typed } from "./controls";

/** The sizes are in docs/editor-look.md.
 *  `on` never changes, so only the slider in the hand draws again while it moves. */
export const Tune = memo(function Tune({ id, label, name = label, min = 0, max, value, suffix = "px", mixed, on }) {
  // The track keeps its length under a hand, also when the value came from past its end.
  const [end, setEnd] = state(Math.max(max, value));
  const held = ref(false);
  if (!held.current && end !== Math.max(max, value)) setEnd(Math.max(max, value));
  const change = (next) => on.set(id, next);
  const finish = () => {
    held.current = false;
    on.finish();
  };
  return (
    <div className="tune">
      <div onPointerDown={() => (held.current = true)} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onKeyUp={finish} onBlur={finish}>
        <Matte id={"s-" + id} label={label} value={value} onValueChange={change} range={{ min, max: end }} format={(n) => n + suffix} />
      </div>
      {/* A size past the end of the track can still be typed, and the track grows to reach it. */}
      <Typed min={min} max={suffix === "px" ? Math.max(end, 400) : end} change={change} finish={on.finish} cancel={on.cancel} {...{ name, value, suffix, mixed }} />
    </div>
  );
});
