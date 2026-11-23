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
    <div className="flex h-9 shrink-0 items-center border-b border-[var(--inspector-border)] bg-[var(--inspector-bg)] px-2">
      <div
        className="grid w-full grid-cols-3 gap-[2px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px]"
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
                "flex h-[20px] cursor-pointer items-center justify-center gap-1 rounded-[2.5px] px-1.5 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/40",
                isActive
                  ? "bg-[var(--seg-active-bg)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              )}
            >
              {tab.id === "agent" && agentActive && (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                  aria-hidden="true"
                />
              )}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
