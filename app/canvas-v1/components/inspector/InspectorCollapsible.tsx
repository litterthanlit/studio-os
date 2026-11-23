"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

type InspectorCollapsibleProps = {
  label: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
};

export function InspectorCollapsible({
  label,
  defaultOpen = true,
  children,
}: InspectorCollapsibleProps) {
  const [isOpen, setIsOpen] = React.useState(defaultOpen);

  return (
    <div className="border-b border-[var(--inspector-border)] mb-0.5">
      <button
        type="button"
        className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-[var(--inspector-surface-hover)] transition-colors cursor-pointer"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="text-[10px] font-mono font-medium uppercase tracking-[1px] text-[var(--text-muted)]">
          {label}
        </span>
        <ChevronDown
          size={12}
          className={cn(
            "text-[var(--text-muted)] transition-transform duration-150",
            !isOpen && "-rotate-90"
          )}
        />
      </button>
      {isOpen && (
        <div className="px-4 py-2 pb-3 space-y-2">
          {children}
        </div>
      )}
    </div>
  );
}
