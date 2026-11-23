"use client";

import React from "react";
import type { ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { OnboardingHint, markHintSeen } from "./OnboardingHint";

interface ReferenceRailProps {
  references: ReferenceItem[];
}

const MAX_THUMBNAILS = 8;

export function ReferenceRail({ references }: ReferenceRailProps) {
  // Dismiss hint when references are added
  React.useEffect(() => {
    if (references.length > 0) {
      markHintSeen("references-seen");
    }
  }, [references.length]);

  // Empty state
  if (references.length === 0) {
    return (
      <div className="px-3 py-2">
        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
          Drop 3-4 references to build a Taste Brief before generation
        </p>
        <OnboardingHint
          hintKey="references-seen"
          text="Use references to teach Studio OS your taste"
          className="mt-2"
        />
      </div>
    );
  }

  const primaryCount = references.filter((r) => r.weight === "primary").length;
  const mutedCount = references.filter((r) => r.weight === "muted").length;
  const activeCount = references.length - mutedCount;

  const countLabel =
    primaryCount > 0
      ? `${activeCount} ${activeCount === 1 ? "Reference" : "References"} (${primaryCount} starred)`
      : mutedCount > 0
        ? `${activeCount} active, ${mutedCount} muted`
        : `${references.length} ${references.length === 1 ? "Reference" : "References"}`;

  const visible = references.slice(0, MAX_THUMBNAILS);
  const overflowCount = Math.max(0, references.length - MAX_THUMBNAILS);

  return (
    <div className="px-3 py-2">
      {/* Mono-kicker header */}
      <span className="mono-kicker mb-1.5 block">
        {countLabel}
      </span>

      {/* Scrollable thumbnail row */}
      <div className="flex items-start gap-2 overflow-x-auto">
        {visible.map((ref) => {
          const colors = ref.extracted?.colors ?? [];

          return (
            <div key={ref.id} className="flex shrink-0 flex-col items-center gap-0.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={ref.imageUrl}
                alt={ref.title ?? ""}
                className="h-10 w-10 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] object-cover"
                draggable={false}
              />

              {/* Assigned roles (role chips, 1.8) */}
              {ref.roles && ref.roles.length > 0 && (
                <span
                  className="max-w-10 truncate font-mono text-[8.5px] uppercase leading-[11px] text-[var(--accent-text)]"
                  title={ref.roles.join(", ")}
                >
                  {ref.roles[0] === "typography" ? "type" : ref.roles[0]}
                  {ref.roles.length > 1 ? `+${ref.roles.length - 1}` : ""}
                </span>
              )}

              {/* Color dots (up to 3) */}
              {colors.length > 0 && (
                <div className="flex gap-0.5">
                  {colors.slice(0, 3).map((color, i) => (
                    <div
                      key={i}
                      className="h-1.5 w-1.5 rounded-full ring-1 ring-black/15"
                      style={{ backgroundColor: color, opacity: 0.75 }}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* Overflow badge */}
        {overflowCount > 0 && (
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)]">
            <span className="font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
              +{overflowCount}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
