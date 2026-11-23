"use client";

import * as React from "react";
import { Plus, Minus, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

type AddableSectionProps = {
  title: string;
  hasValue: boolean;
  onAdd: () => void;
  onRemove: () => void;
  children: React.ReactNode;
};

export function AddableSection({
  title,
  hasValue,
  onAdd,
  onRemove,
  children,
}: AddableSectionProps) {
  const [isOpen, setIsOpen] = React.useState(true);

  if (!hasValue) {
    return (
      <div className="border-b border-[var(--inspector-border)] mb-0.5">
        <div className="w-full flex items-center justify-between px-4 py-2.5">
          <span className="text-[10px] font-mono font-medium uppercase tracking-[1px] text-[var(--text-muted)]">
            {title}
          </span>
          <button
            type="button"
            onClick={onAdd}
            className="text-[var(--text-muted)] hover:text-[var(--accent-text)] transition-colors cursor-pointer"
          >
            <Plus size={12} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="border-b border-[var(--inspector-border)] mb-0.5">
      <button
        type="button"
        className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-[var(--inspector-surface-hover)] transition-colors cursor-pointer"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="text-[10px] font-mono font-medium uppercase tracking-[1px] text-[var(--text-muted)]">
          {title}
        </span>
        <div className="flex items-center gap-1.5">
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.stopPropagation();
                onRemove();
              }
            }}
            className="text-[var(--text-muted)] hover:text-[var(--destructive)] transition-colors cursor-pointer"
          >
            <Minus size={12} />
          </span>
          <ChevronDown
            size={12}
            className={cn(
              "text-[var(--text-muted)] transition-transform duration-150",
              !isOpen && "-rotate-90"
            )}
          />
        </div>
      </button>
      {isOpen && (
        <div className="px-4 py-2 pb-3 space-y-2">
          {children}
        </div>
      )}
    </div>
  );
}
