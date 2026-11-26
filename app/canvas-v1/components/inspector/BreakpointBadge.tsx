"use client";

type BreakpointBadgeProps = {
  breakpoint: string;
  width: number;
};

export function BreakpointBadge({ breakpoint, width }: BreakpointBadgeProps) {
  return (
    <div
      data-breakpoint-badge={breakpoint}
      className="px-4 py-1.5 border-b border-[var(--inspector-border)] font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--accent-text)] bg-[var(--accent-subtle)]"
      style={{
        fontFamily: "'IBM Plex Mono', monospace",
      }}
    >
      {breakpoint.toUpperCase()} &middot; {width}PX
    </div>
  );
}
