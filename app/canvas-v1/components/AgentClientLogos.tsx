import * as React from "react";

export type AgentLogoId = "claude" | "cursor" | "antigravity" | "codex";

type AgentClientLogoProps = {
  clientId: AgentLogoId;
  size?: number;
  className?: string;
};

/**
 * Monochrome crisp vector brand marks (`currentColor`) for the 4 supported coding agents:
 * Claude Code, Cursor, Antigravity, and Codex.
 */
export function AgentClientLogo({
  clientId,
  size = 15,
  className,
}: AgentClientLogoProps) {
  switch (clientId) {
    case "claude":
      // Anthropic / Claude radial 12-spoke starburst mark (30° symmetry)
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <path
            d="M12 2.8V8.2M12 15.8V21.2M2.8 12H8.2M15.8 12H21.2M16.6 4.03L13.9 8.71M10.1 15.29L7.4 19.97M19.97 7.4L15.29 10.1M8.71 13.9L4.03 16.6M19.97 16.6L15.29 13.9M8.71 10.1L4.03 7.4M16.6 19.97L13.9 15.29M10.1 8.71L7.4 4.03"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );

    case "cursor":
      // Cursor 3D isometric faceted cube mark
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <path
            d="M12 2.2 20.5 7.1V16.9L12 21.8 3.5 16.9V7.1L12 2.2Z"
            fill="currentColor"
            fillOpacity="0.18"
          />
          <path
            d="M12 2.2 20.5 7.1 12 12 3.5 7.1 12 2.2Z"
            fill="currentColor"
            fillOpacity="0.48"
          />
          <path
            d="M12 12 20.5 7.1V16.9L12 21.8V12Z"
            fill="currentColor"
            fillOpacity="0.92"
          />
          <path
            d="M3.5 7.1 12 12V21.8L3.5 16.9V7.1Z"
            fill="currentColor"
            fillOpacity="0.28"
          />
        </svg>
      );

    case "antigravity":
      // Google Antigravity sculpted arch mark
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <path
            d="M12 3.4c-1.55 0-2.65 1.35-3.65 3.7L4.4 16.85c-.62 1.52.28 2.9 1.62 2.65 1.18-.22 2.24-1.26 3.35-2.62 1.4-1.72 3.86-1.72 5.26 0 1.11 1.36 2.17 2.4 3.35 2.62 1.34.25 2.24-1.13 1.62-2.65L15.65 7.1C14.65 4.75 13.55 3.4 12 3.4Z"
            fill="currentColor"
          />
        </svg>
      );

    case "codex":
      // OpenAI / Codex 6-petal interlocking geometric blossom mark
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={className}
        >
          <path
            d="M12 2.5a4.6 4.6 0 0 1 4.1 2.52 4.6 4.6 0 0 1 4.46 5.5 4.6 4.6 0 0 1-1.95 6.42 4.6 4.6 0 0 1-6.61 4.4 4.6 4.6 0 0 1-6.61-4.4 4.6 4.6 0 0 1-1.95-6.42 4.6 4.6 0 0 1 4.46-5.5A4.6 4.6 0 0 1 12 2.5Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M12 8.2 15.3 10.1V13.9L12 15.8 8.7 13.9V10.1L12 8.2ZM12 8.2V2.6M15.3 10.1l4.85-2.8M15.3 13.9l4.85 2.8M12 15.8v5.6M8.7 13.9 3.85 16.7M8.7 10.1 3.85 7.3"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}
