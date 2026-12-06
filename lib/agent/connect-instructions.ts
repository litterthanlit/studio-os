import {
  buildAntigravityCliAddCommand,
  buildClaudeCodeOAuthAddCommand,
  buildCodexOAuthAddCommand,
  buildCursorOAuthAddCommand,
  buildCursorOAuthDeepLink,
  buildGeminiCliOAuthAddCommand,
} from "@/lib/agent/mcp-config-snippets";

export type AgentClientId =
  | "claude-code"
  | "claude-app"
  | "cursor"
  | "codex"
  | "other";

export type OtherAgentId = "antigravity" | "gemini" | "generic";

export type AgentConnectInstruction = {
  label: string;
  sub: string;
  step1: string;
  snippet: string;
  deepLink?: string;
};

export const AGENT_CLIENT_TABS: ReadonlyArray<{
  id: AgentClientId;
  label: string;
  sub: string;
}> = [
  { id: "claude-code", label: "Claude Code", sub: "terminal" },
  { id: "claude-app", label: "Claude app", sub: "desktop · web" },
  { id: "cursor", label: "Cursor", sub: "one-click" },
  { id: "codex", label: "Codex", sub: "terminal" },
  { id: "other", label: "Other agent", sub: "any MCP client" },
] as const;

export const OTHER_AGENT_OPTIONS: ReadonlyArray<{
  id: OtherAgentId;
  label: string;
}> = [
  { id: "antigravity", label: "Antigravity" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "generic", label: "Other MCP client" },
] as const;

export function connectInstructions(
  client: AgentClientId,
  mcpUrl: string,
  other: OtherAgentId = "antigravity",
): AgentConnectInstruction {
  switch (client) {
    case "claude-code":
      return {
        label: "Claude Code",
        sub: "terminal",
        step1: "Run this in your terminal",
        snippet: buildClaudeCodeOAuthAddCommand(mcpUrl),
      };

    case "claude-app":
      return {
        label: "Claude app",
        sub: "desktop · web",
        step1: "Settings › Connectors › Add custom connector, paste",
        snippet: mcpUrl,
      };

    case "cursor":
      return {
        label: "Cursor",
        sub: "one-click",
        step1: "Open in Cursor, or run this in your terminal",
        snippet: buildCursorOAuthAddCommand(mcpUrl),
        deepLink: buildCursorOAuthDeepLink(mcpUrl),
      };

    case "codex":
      return {
        label: "Codex",
        sub: "terminal",
        step1: "Run this in your terminal",
        snippet: buildCodexOAuthAddCommand(mcpUrl),
      };

    case "other":
      switch (other) {
        case "antigravity":
          return {
            label: "Antigravity",
            sub: "terminal",
            step1: "Run this in your terminal",
            snippet: buildAntigravityCliAddCommand(mcpUrl),
          };
        case "gemini":
          return {
            label: "Gemini CLI",
            sub: "terminal",
            step1: "Run this in your terminal",
            snippet: buildGeminiCliOAuthAddCommand(mcpUrl),
          };
        case "generic":
          return {
            label: "Other agent",
            sub: "any MCP client",
            step1: "Add a Streamable HTTP MCP server with this link",
            snippet: mcpUrl,
          };
      }
  }
}
