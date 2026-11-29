"use client";

/**
 * Compact inspector sections: flat stacked rows with divider lines.
 *
 * Header row: a disclosure button (12px medium title + chevron, aria-expanded) and, beside it,
 * optional action buttons. The actions are siblings of the disclosure button, not nested in it,
 * so each is its own tab stop with its own accessible name.
 *
 * An `empty` section is a single row: the title and its actions (usually a `+`), with no
 * disclosure and no body. Shadow, Effects and the fill sections use it until they hold a value.
 */

import * as React from "react";
import { cn } from "@/lib/utils";
import { IconChevronDown } from "../EditorIcons";

export function InspectorDrawerSection({
  title,
  defaultOpen = true,
  empty = false,
  onEmptyClick,
  emptyDisabled = false,
  actions,
  children,
  className,
}: {
  title: string;
  defaultOpen?: boolean;
  /** Collapsed to its header row: nothing to disclose yet. */
  empty?: boolean;
  /** Click handler when clicking the title of an empty section (matches the + button action). */
  onEmptyClick?: () => void;
  /** Disables clicking the empty section header title when controlled/forbidden. */
  emptyDisabled?: boolean;
  /** Header buttons (e.g. a `+` that reveals more fields). */
  actions?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  const bodyId = React.useId();

  if (empty) {
    return (
      <div
        data-inspector-section={title}
        data-section-empty="true"
        className={cn("border-b border-[var(--inspector-divider,var(--inspector-border))] bg-[var(--inspector-bg)]", className)}
      >
        <div
          className={cn(
            "flex min-h-9 items-center gap-0.5 pl-4 pr-3 transition-colors",
            onEmptyClick && !emptyDisabled && "hover:bg-[var(--inspector-surface)]"
          )}
        >
          {onEmptyClick ? (
            <h3 className="flex min-w-0 flex-1">
              <button
                type="button"
                disabled={emptyDisabled}
                onClick={onEmptyClick}
                className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center rounded-[2px] text-left text-[12px] font-medium tracking-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-light)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {title}
              </button>
            </h3>
          ) : (
            <h3 className="min-w-0 flex-1 text-[12px] font-medium tracking-normal text-[var(--text-secondary)]">{title}</h3>
          )}
          {actions != null && <div className="flex items-center gap-0.5">{actions}</div>}
        </div>
      </div>
    );
  }

  return (
    <div
      data-inspector-section={title}
      className={cn(
        "border-b border-[var(--inspector-divider,var(--inspector-border))] bg-[var(--inspector-bg)]",
        className
      )}
    >
      <div className="flex min-h-9 items-center gap-0.5 pl-4 pr-3">
        <h3 className="flex min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((v) => !v)}
            className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center rounded-[2px] text-left text-[12px] font-medium tracking-normal text-[var(--text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-light)]"
          >
            {title}
          </button>
        </h3>
        {actions != null && <div className="flex items-center gap-0.5">{actions}</div>}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => setOpen((v) => !v)}
          className="flex h-6 w-4 cursor-pointer items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          <IconChevronDown size={12} className={cn("transition-transform", !open && "-rotate-90")} />
        </button>
      </div>
      <div id={bodyId} hidden={!open} className="bg-[var(--inspector-bg)]">
        {children}
      </div>
    </div>
  );
}
