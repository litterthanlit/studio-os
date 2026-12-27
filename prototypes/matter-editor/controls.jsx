// The buttons and sliders both editors are made of.
import { useState as state } from "react";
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
export function Slider({ id, label, min, max, value, change, finish, mixed }) {
  const [typing, setTyping] = state(null);
  const commit = (str) => {
    if (str !== "" && Number.isFinite(+str)) {
      change(clamp(Math.round(+str), min, max));
      finish();
    }
    setTyping(null);
  };
  return (
    <div className="slider">
      <label htmlFor={"s-" + id}>{label || labels[id]}</label>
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
      <div className="value">
        <input
          aria-label={(label || labels[id]) + " value"}
          inputMode="numeric"
          value={typing ?? (mixed ? "–" : value)}
          title={mixed ? "Mixed. Type a number to set every side." : undefined}
          onFocus={(e) => {
            setTyping(String(value));
            e.target.select();
          }}
          onBlur={(e) => commit(e.target.value)}
          onChange={(e) => setTyping(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const by = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 4 : 1);
              const next = clamp((Number(typing) || value) + by, min, max);
              setTyping(String(next));
              change(next);
              finish();
            }
            if (e.key === "Escape") {
              e.target.value = value;
              e.target.blur();
            }
          }}
        />
        <span>{unit(id)}</span>
      </div>
    </div>
  );
}
