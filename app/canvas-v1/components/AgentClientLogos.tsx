import * as React from "react";
import { cn } from "@/lib/utils";

export type AgentLogoId = "claude" | "cursor" | "antigravity" | "codex" | "gemini";

type AgentClientLogoProps = {
  clientId: AgentLogoId;
  size?: number;
  connected?: boolean;
  className?: string;
};

const AGENT_SVG_PATHS: Record<AgentLogoId, string> = {
  claude: "/agents/claude.svg",
  cursor: "/agents/cursor.svg",
  antigravity: "/agents/antigravity.svg",
  codex: "/agents/codex.svg",
  gemini: "/agents/gemini.svg",
};

/**
 * Monochrome brand marks render via CSS mask so their connected color stays crisp in both
 * light and dark editor themes; multi-color / terracotta brand marks cross-fade to the raw SVG.
 */
const MONOCHROME_CONNECTED_COLORS: Partial<Record<AgentLogoId, string>> = {
  cursor: "var(--text-primary)",
  codex: "#10A37F",
};

/**
 * Official agent brand marks backed by SVG files in `public/agents/`.
 * Disconnected clients render in single-color `var(--text-muted)`; connected clients
 * transition to their official brand colors over 150ms (disabled under `prefers-reduced-motion`).
 */
export function AgentClientLogo({
  clientId,
  size = 15,
  connected = false,
  className,
}: AgentClientLogoProps) {
  const src = AGENT_SVG_PATHS[clientId];
  const maskStyle: React.CSSProperties = {
    WebkitMaskImage: `url(${src})`,
    maskImage: `url(${src})`,
    WebkitMaskRepeat: "no-repeat",
    maskRepeat: "no-repeat",
    WebkitMaskPosition: "center",
    maskPosition: "center",
    WebkitMaskSize: "contain",
    maskSize: "contain",
  };

  const monochromeColor = MONOCHROME_CONNECTED_COLORS[clientId];
  if (monochromeColor) {
    return (
      <span
        aria-hidden="true"
        data-agent-logo={clientId}
        data-connected={connected ? "true" : "false"}
        className={cn(
          "relative inline-block shrink-0 transition-[background-color] duration-150 motion-reduce:transition-none",
          className,
        )}
        style={{
          width: size,
          height: size,
          backgroundColor: connected ? monochromeColor : "var(--text-muted)",
          ...maskStyle,
        }}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      data-agent-logo={clientId}
      data-connected={connected ? "true" : "false"}
      className={cn("relative inline-block shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <span
        className={cn(
          "absolute inset-0 transition-opacity duration-150 motion-reduce:transition-none",
          connected ? "opacity-0" : "opacity-100",
        )}
        style={{
          backgroundColor: "var(--text-muted)",
          ...maskStyle,
        }}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        decoding="async"
        className={cn(
          "absolute inset-0 size-full object-contain transition-opacity duration-150 motion-reduce:transition-none",
          connected ? "opacity-100" : "opacity-0",
        )}
      />
    </span>
  );
}
