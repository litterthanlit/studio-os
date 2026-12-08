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
    <div className="editor-group mx-1.5 mb-1.5">
      <button
        type="button"
        className="w-full flex items-center justify-between px-3 py-2.5 hover:bg-[var(--ed-field)] rounded-[10px] transition-colors cursor-pointer"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="text-[13px] font-medium text-[var(--ed-text-secondary)]">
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
        <div className="px-3 py-2 pb-3 space-y-2">
          {children}
        </div>
      )}
    </div>
  );
}
