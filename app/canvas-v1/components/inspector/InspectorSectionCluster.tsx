"use client";

/**
 * Visual grouping for inspector — tightly stacked editor sections.
 * Screen readers get a cluster label; the rail stays uncluttered.
 */

import * as React from "react";
import { cn } from "@/lib/utils";

export function InspectorSectionCluster({
  ariaLabel,
  children,
}: {
  isFirst?: boolean;
  /** Accessible name for the group (not shown). */
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "space-y-0",
      )}
    >
      {children}
    </div>
  );
}
