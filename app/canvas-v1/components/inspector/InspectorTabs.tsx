"use client";

import { cn } from "@/lib/utils";

export type InspectorTabId = "design" | "agent" | "export";

type InspectorTabsProps = {
  activeTab: InspectorTabId;
  onTabChange: (tab: InspectorTabId) => void;
  agentActive?: boolean;
};

const tabs: Array<{ id: InspectorTabId; label: string }> = [
  { id: "design", label: "Design" },
  { id: "agent", label: "Agent" },
  { id: "export", label: "Export" },
];

export function InspectorTabs({
  activeTab,
  onTabChange,
  agentActive = false,
}: InspectorTabsProps) {
  return (
    <div
      className="flex h-9 shrink-0 items-stretch border-b border-[var(--inspector-border)] bg-[var(--inspector-bg)] px-1"
      role="tablist"
      aria-label="Inspector"
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            id={`inspector-tab-${tab.id}`}
            onClick={() => onTabChange(tab.id)}
            className={cn(
              "relative flex flex-1 cursor-pointer items-center justify-center gap-1.5 border-none bg-transparent px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/40",
              isActive
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            )}
          >
            {tab.id === "agent" && agentActive && (
              <span
                className="size-1.5 shrink-0 rounded-full bg-[#4B57DB]"
                aria-hidden="true"
              />
            )}
            <span>{tab.label}</span>
            {isActive && (
              <span
                className="pointer-events-none absolute inset-x-2 bottom-0 h-[1.5px] bg-[var(--accent)]"
                aria-hidden="true"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
