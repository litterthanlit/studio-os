import React from "react";
import { readField, sources } from "./repeats.mjs";

export function RepeatHandles({
  target,
  board,
  scale,
  change,
  finish,
  cancel,
}) {
  const drag = React.useRef(null);
  const [active, setActive] = React.useState(null);
  const fields = sources[target.src].fields;
  function end(e, abort = false) {
    if (drag.current?.pointer !== e.pointerId) return;
    drag.current = null;
    setActive(null);
    if (abort) cancel();
    else finish();
  }
  return (
    <>
      {Object.entries(fields).map(([field, def]) => {
        const value = readField(board, target, field);
        const vertical = field === "size";
        return (
          <button
            type="button"
            className={"repeat-handle h-" + field}
            key={field}
            role="slider"
            aria-label={def.label + " handle"}
            title={def.label + " · " + value + " px"}
            aria-valuemin={def.min}
            aria-valuemax={def.max}
            aria-valuenow={value}
            aria-valuetext={value + " px"}
            aria-orientation={vertical ? "vertical" : "horizontal"}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0 || drag.current) return;
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                pointer: e.pointerId,
                x: e.clientX,
                y: e.clientY,
                value,
                scale,
              };
              setActive(field);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.pointer !== e.pointerId) return;
              const distance = vertical ? e.clientY - d.y : e.clientX - d.x;
              const next = Math.max(
                def.min,
                Math.min(def.max, d.value + Math.round(distance / d.scale)),
              );
              if (next !== value) change(field, next);
            }}
            onPointerUp={(e) => end(e)}
            onPointerCancel={(e) => end(e, true)}
            onLostPointerCapture={(e) => end(e, true)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 4 : 1;
              const next = {
                ArrowDown: value - step,
                ArrowLeft: value - step,
                ArrowUp: value + step,
                ArrowRight: value + step,
                Home: def.min,
                End: def.max,
              }[e.key];
              if (next === undefined) return;
              e.preventDefault();
              e.stopPropagation();
              change(field, Math.min(def.max, Math.max(def.min, next)), true);
            }}
          />
        );
      })}
      {active && (
        <span className="measurement">
          {fields[active].label} · {readField(board, target, active)} px
        </span>
      )}
    </>
  );
}
