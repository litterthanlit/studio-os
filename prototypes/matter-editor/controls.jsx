// The buttons and sliders both editors are made of.
import { useRef as ref, useState as state } from "react";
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
export function Typed({ name, min, max, value, suffix, change, finish, cancel, mixed, otherSide, describedBy }) {
  const [entry, setEntry] = state(null);
  // Two unequal sides both display a dash. Track the pair so a change to
  // either one invalidates text that hasn't made a valid preview yet.
  const pair = otherSide !== undefined;
  const shown = !mixed ? String(value) : pair ? value + "/" + otherSide : "";
  // Keep the text (including partial numbers and units) while its preview
  // is current. Another tab can replace that value without moving focus.
  // Blur and the next arrow key must then use the new number.
  if (entry && entry.preview !== shown) setEntry(null);
  const start = entry?.start ?? shown;
  const typing = entry?.text ?? null;
  const undo = ref(false);
  const type = (text) => {
    // Until it is a number this control can show, such as the 4 of 40, the part looks as it did.
    const next = typed(text, suffix);
    // Paired padding has a reversible preview. Include both sides in the
    // draft before blur so a competing hand edit can be reviewed.
    const preview = (!mixed || pair) && text !== start && next >= min && next <= max;
    setEntry({ start, text, preview: preview ? String(next) : start });
    if (mixed && !pair) return;
    if (preview) change(next);
    else cancel();
  };
  const leave = () => {
    const next = typing === null || typing === start ? undefined : typed(typing, suffix);
    if (next !== undefined) change(clamp(next, min, max));
    finish();
    setEntry(null);
  };
  return (
    <div className="value">
      <input
        aria-label={name + " value"}
        aria-describedby={describedBy}
        inputMode="numeric"
        value={typing ?? (mixed ? "–" : value)}
        title={mixed ? "Mixed. Type a number to set them all." : undefined}
        onFocus={(e) => {
          // Mixed starts empty, so typing the first side's own number still sets them all.
          setEntry({ start: shown, text: mixed ? "" : shown, preview: shown });
          e.target.select();
        }}
        onBlur={() => {
          if (undo.current) setEntry(null);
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
            setEntry(null);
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
