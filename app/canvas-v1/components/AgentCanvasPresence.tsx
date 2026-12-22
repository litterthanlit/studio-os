"use client";

import * as React from "react";

const SHOWN_MS = 6_000;

type AgentCanvasPresenceProps = {
  visible: boolean;
  /** The agent write being announced. Each one shows for a moment, then clears the canvas. */
  revision: number | null;
  headline: string;
  meta: string;
};

export function AgentCanvasPresence({
  visible,
  revision,
  headline,
  meta,
}: AgentCanvasPresenceProps) {
  const [seenRevision, setSeenRevision] = React.useState<number | null | undefined>(undefined);
  React.useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => setSeenRevision(revision), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [visible, revision]);

  if (!visible || seenRevision === revision) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-agent-presence="true"
      style={{
        position: "fixed",
        top: 62,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 40,
        display: "flex",
        alignItems: "baseline",
        gap: 8,
        backgroundColor: "#FFFFFF",
        border: "0.5px solid #EFEFEC",
        borderRadius: 4,
        padding: "6px 10px",
        pointerEvents: "none",
      }}
    >
      <span
        className="mono-kicker"
        style={{
          fontFamily: "'IBM Plex Mono', monospace",
          fontSize: 10,
          letterSpacing: "1px",
          textTransform: "uppercase",
          color: "#A0A0A0",
          lineHeight: 1,
        }}
      >
        {headline}
      </span>
      {meta ? (
        <span
          style={{
            fontFamily: "'IBM Plex Mono', monospace",
            fontSize: 10,
            letterSpacing: "0.4px",
            color: "#6B6B6B",
            lineHeight: 1,
          }}
        >
          {meta}
        </span>
      ) : null}
    </div>
  );
}
