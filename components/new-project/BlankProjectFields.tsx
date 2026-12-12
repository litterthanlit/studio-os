"use client";

import { ColorPicker } from "@/components/color-picker";
import { cn } from "@/lib/utils";

const FOCUS = "shell-focus";
const INPUT = "shell-field w-full px-3.5 py-3 text-[14px] outline-none placeholder:text-shell-secondary";
const LABEL = "text-[13px] font-medium text-shell-text";

/** Name, brief and accent fields of the blank-project form. The modal owns state and creation. */
export function BlankProjectFields({
  name,
  brief,
  color,
  colors,
  onName,
  onBrief,
  onColor,
}: {
  name: string;
  brief: string;
  color: string;
  colors: readonly string[];
  onName: (value: string) => void;
  onBrief: (value: string) => void;
  onColor: (value: string) => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-project-name" className={LABEL}>
          Project name
        </label>
        <input
          id="new-project-name"
          autoFocus
          type="text"
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder="Project name"
          className={INPUT}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-project-brief" className={LABEL}>
          Brief
        </label>
        <textarea
          id="new-project-brief"
          value={brief}
          onChange={(e) => onBrief(e.target.value)}
          placeholder="What's this project about? A few words is fine."
          rows={3}
          className={cn(INPUT, "resize-none leading-relaxed")}
        />
      </div>
      <div className="flex flex-col gap-2">
        <span className={LABEL}>Accent color</span>
        <div className="flex items-center gap-2.5">
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onColor(c)}
              aria-label={`Select color ${c}`}
              aria-pressed={color.toUpperCase() === c.toUpperCase()}
              className={cn(
                "h-8 w-8 rounded-panel transition-[box-shadow,opacity] duration-150",
                FOCUS,
                color.toUpperCase() === c.toUpperCase()
                  ? "ring-2 ring-accent ring-offset-2"
                  : "opacity-60 hover:opacity-100",
              )}
              style={{ backgroundColor: c }}
            />
          ))}
          <div className="h-4 w-px bg-border" />
          <ColorPicker value={color} onChange={onColor} />
        </div>
      </div>
    </>
  );
}
