// The buttons and sliders both editors are made of.
import { memo, useRef as ref, useState as state } from "react";
import { Slider as Matte } from "../../components/matter/slider";
import { labels, unit } from "./model.mjs";

export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
export function download(name, data) {
  const u = URL.createObjectURL(new Blob([data], { type: "text/plain" })),
    a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}
export const ic = (Icon, n = 17) => (
  <Icon size={n} strokeWidth={1.8} aria-hidden="true" />
);
export function B({ i: I, children, label, className = "", size = 17, ...rest }) {
  return (
    <button
      type="button"
      className={"b " + className + (!children ? " icon" : "")}
      title={label}
      aria-label={label}
      {...rest}
    >
      {I && ic(I, size)}
      {children}
    </button>
  );
}
/** "40", "40px" and "40 px" are all 40. Anything else is not a number for this control. */
const typed = (text, suffix) => {
  const [, digits, tail] = /^\s*(-?\d*\.?\d+)\s*(\D*?)\s*$/.exec(text) ?? [];
  return digits && (!tail || tail.toLowerCase() === suffix) ? Math.round(+digits) : undefined;
};
/** The number next to a slider. It can always be typed, and it stays once the field is left. */
function Typed({ name, min, max, value, suffix, change, finish, cancel, mixed }) {
  const [typing, setTyping] = state(null);
  const start = ref("");
  const undo = ref(false);
  const type = (text) => {
    setTyping(text);
    if (mixed) return;
    // Until it is a number this control can show, such as the 4 of 40, the part looks as it did.
    const next = typed(text, suffix);
    if (text !== start.current && next >= min && next <= max) change(next);
    else cancel();
  };
  const leave = () => {
    const next = typing === null || typing === start.current ? undefined : typed(typing, suffix);
    if (next !== undefined) change(clamp(next, min, max));
    finish();
    setTyping(null);
  };
  return (
    <div className="value">
      <input
        aria-label={name + " value"}
        inputMode="numeric"
        value={typing ?? (mixed ? "–" : value)}
        title={mixed ? "Mixed. Type a number to set them all." : undefined}
        onFocus={(e) => {
          // Mixed starts empty, so typing the first side's own number still sets them all.
          start.current = mixed ? "" : String(value);
          setTyping(start.current);
          e.target.select();
        }}
        onBlur={() => {
          if (undo.current) setTyping(null);
          else leave();
          undo.current = false;
        }}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.target.blur();
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const by = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 4 : 1);
            const next = clamp((typed(typing ?? "", suffix) ?? value) + by, min, max);
            start.current = String(next);
            setTyping(start.current);
            change(next);
            finish();
          }
          if (e.key === "Escape") {
            // Only the number goes back. The part stays selected.
            e.stopPropagation();
            cancel();
            undo.current = true;
            e.target.blur();
          }
        }}
      />
      <span>{suffix}</span>
    </div>
  );
}
export function Slider({ id, label, min, max, value, change, finish, cancel, mixed }) {
  const name = label || labels[id];
  return (
    <div className="slider">
      <label htmlFor={"s-" + id}>{name}</label>
      <input
        id={"s-" + id}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => change(+e.target.value)}
        onPointerUp={finish}
        onPointerCancel={finish}
        onKeyUp={finish}
        onBlur={finish}
        style={{ "--progress": ((value - min) / (max - min)) * 100 + "%" }}
      />
      <Typed name={name} suffix={unit(id)} {...{ min, max, value, change, finish, cancel, mixed }} />
    </div>
  );
}
/** Matter's own slider, at the size docs/editor-look.md gives it, with a number that can be typed.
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
      <Typed min={min} max={end} change={change} finish={on.finish} cancel={on.cancel} {...{ name, value, suffix, mixed }} />
    </div>
  );
});
