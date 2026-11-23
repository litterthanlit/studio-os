"use client";

/**
 * Compact inspector sections: flat stacked rows with divider lines.
 * Title is 12px medium; optional header actions sit before the collapse chevron.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import { IconChevronDown } from "../EditorIcons";

export function InspectorDrawerSection({
  title,
  defaultOpen = true,
  actions,
  children,
  className,
}: {
  title: string;
  defaultOpen?: boolean;
  /** Header buttons (e.g. a `+` that reveals more fields). Clicks do not toggle the section. */
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen);

  return (
    <details
      data-inspector-section={title}
      className={cn(
        "overflow-hidden border-b border-[var(--inspector-border)] bg-[var(--inspector-bg)]",
        className
      )}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary
        className={cn(
          "group/section list-none cursor-pointer flex items-center justify-between gap-2 select-none [&::-webkit-details-marker]:hidden",
          "min-h-9 px-4 py-1.5",
        )}
      >
        <h3 className="text-[12px] font-medium tracking-normal text-[var(--text-primary)]">
          {title}
        </h3>
        <span className="flex shrink-0 items-center gap-0.5">
          {/* Action buttons call preventDefault so a click does not toggle the section. */}
          {actions != null && <span className="flex items-center gap-0.5">{actions}</span>}
          <span
            className={cn(
              "flex h-6 w-4 items-center justify-center text-[var(--text-muted)] transition-transform group-hover/section:text-[var(--text-primary)]",
              !open && "-rotate-90"
            )}
            aria-hidden
          >
            <IconChevronDown size={12} />
          </span>
        </span>
      </summary>
      <div className="bg-[var(--inspector-bg)]">
        {children}
      </div>
    </details>
  );
}
