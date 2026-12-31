import React from "react";

// One choice out of a few. The thumb slides, so the eye can follow the change.
export function Segmented({ label, value, options, onChange, className = "" }) {
  const index = options.findIndex((o) => o.value === value);
  return (
    <div
      role="group"
      aria-label={label}
      className={"segmented " + className}
      style={{ "--count": options.length, "--index": index }}
    >
      {index >= 0 && <span className="thumb" aria-hidden="true" />}
      {options.map(({ value: v, text, icon: Icon, title }) => (
        <button
          type="button"
          key={String(v)}
          aria-pressed={v === value}
          aria-label={title}
          title={title}
          className={"b" + (v === value ? " current" : "")}
          onClick={() => onChange(v)}
        >
          {Icon && <Icon size={16} strokeWidth={1.8} aria-hidden="true" />}
          {text}
        </button>
      ))}
    </div>
  );
}
