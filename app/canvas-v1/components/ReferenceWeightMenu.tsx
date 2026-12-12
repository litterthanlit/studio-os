"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, EyeOff, Star } from "lucide-react";
import type { ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { cn } from "@/lib/utils";

type Weight = NonNullable<ReferenceItem["weight"]>;

const LABELS = { default: "Default", primary: "Primary", muted: "Muted" } satisfies Record<Weight, string>;
const OPTIONS = Object.keys(LABELS) as Weight[];

type ReferenceWeightMenuProps = {
  name: string;
  weight: Weight;
  invZoom: number;
  compact: boolean;
  onChange: (weight: Weight) => void;
};

export function ReferenceWeightMenu({ name, weight, invZoom, compact, onChange }: ReferenceWeightMenuProps) {
  const [trigger, setTrigger] = React.useState<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const menuId = React.useId();
  const iconSize = compact ? 11 : 14;
  const inset = compact ? 1 : 6;

  // The card clips its contents and scales with the canvas. Anchor the menu in
  // screen coordinates in the editor shell so it keeps the editor theme, too.
  React.useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const top = rect.bottom + 5;
    menu.style.left = `${Math.max(8, Math.min(rect.right, window.innerWidth - 8) - menu.offsetWidth)}px`;
    const fitsBelow = top + menu.offsetHeight <= window.innerHeight - 8;
    menu.style.top = `${fitsBelow ? top : Math.max(8, rect.top - menu.offsetHeight - 5)}px`;
    menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });

    const close = () => setTrigger(null);
    const closeOutside = (event: Event) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !trigger.contains(target)) close();
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("focusin", closeOutside, true);
    window.addEventListener("wheel", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("focusin", closeOutside, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("resize", close);
    };
  }, [trigger]);

  function dismiss() {
    setTrigger(null);
    trigger?.focus({ preventScroll: true });
  }

  function handleMenuKey(event: React.KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      dismiss();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = items.findIndex((item) => item === document.activeElement);
    const next = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next].focus({ preventScroll: true });
  }

  return (
    <>
      <button
        type="button"
        data-reference-weight=""
        aria-label={`Reference weight for ${name}: ${LABELS[weight]}`}
        aria-haspopup="menu"
        aria-expanded={!!trigger}
        aria-controls={trigger ? menuId : undefined}
        title={`Reference weight: ${LABELS[weight]}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          setTrigger(trigger ? null : event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.key === " " || event.key === "Enter") event.stopPropagation();
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setTrigger(event.currentTarget);
          }
        }}
        className={cn(
          "absolute flex h-[26px] cursor-pointer items-center justify-center rounded-[6px] text-white transition-opacity",
          compact ? "w-[26px]" : "w-10",
          weight === "default" && !trigger && "opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100 focus:opacity-100",
        )}
        style={{
          top: inset * invZoom,
          right: inset * invZoom,
          transform: `scale(${invZoom})`,
          transformOrigin: "top right",
        }}
      >
        {/* Keep a 26px target even when the thumbnail only has room for a small icon. */}
        <span className={cn(
          "flex items-center justify-center gap-0.5 border border-white/15",
          compact ? "size-4 rounded-[4px]" : "size-full rounded-[6px]",
          weight === "primary" ? "bg-accent" : "bg-black/65",
        )}>
          {weight === "muted" ? (
            <EyeOff size={iconSize} aria-hidden />
          ) : (
            <Star size={iconSize} fill={weight === "primary" ? "currentColor" : "none"} aria-hidden />
          )}
          {!compact && <ChevronDown size={12} strokeWidth={2.5} aria-hidden />}
        </span>
      </button>
      {trigger && createPortal(
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label="Reference weight"
          data-reference-weight=""
          data-studio-context-menu-open="true"
          className="editor-menu fixed z-[9999] w-40 p-1.5 text-[13px]"
          onKeyDown={handleMenuKey}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="px-2 py-1 text-[12px] text-[var(--ed-text-muted)]">Reference weight</div>
          {OPTIONS.map((value) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={value === weight}
              className={cn(
                "flex h-7 w-full cursor-pointer items-center justify-between rounded-md px-2",
                value === weight
                  ? "bg-[var(--ed-accent-tint)] font-medium text-[var(--accent-text)]"
                  : "hover:bg-[var(--ed-group)]",
              )}
              onClick={() => {
                if (value !== weight) onChange(value);
                dismiss();
              }}
            >
              {LABELS[value]}
              {value === weight && <Check size={15} strokeWidth={2.5} aria-hidden />}
            </button>
          ))}
        </div>,
        trigger.closest(".editor-shell") ?? document.body,
      )}
    </>
  );
}
