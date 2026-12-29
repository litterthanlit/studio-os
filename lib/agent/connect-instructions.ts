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
  authAction: string;
  snippet: string;
  deepLink?: string;
  note?: string;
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
        authAction: "Your browser opens by itself.",
        // A semicolon, so signing in still runs when studio-os was added before.
        snippet: `${buildClaudeCodeOAuthAddCommand(mcpUrl)}; claude mcp login studio-os`,
        note: "Browser didn’t open? Run /mcp in Claude Code and choose Authenticate.",
      };

    case "claude-app":
      return {
        label: "Claude app",
        sub: "desktop · web",
        step1: "Settings › Connectors › Add custom connector, paste",
        authAction: "Click Connect next to studio-os.",
        snippet: mcpUrl,
        note: "Claude Code gets it too when you sign in there with the same Claude account.",
      };

    case "cursor":
      return {
        label: "Cursor",
        sub: "one-click",
        step1: "Open in Cursor, or run this in your terminal",
        authAction: "Confirm the install, then click Connect next to studio-os in Cursor Settings → Tools & MCP.",
        snippet: buildCursorOAuthAddCommand(mcpUrl),
        deepLink: buildCursorOAuthDeepLink(mcpUrl),
      };

    case "codex":
      return {
        label: "Codex",
        sub: "terminal",
        step1: "Run this in your terminal",
        authAction: "Run codex mcp login studio-os (or start Codex and sign in when prompted).",
        snippet: buildCodexOAuthAddCommand(mcpUrl),
      };

    case "other":
      switch (other) {
        case "antigravity":
          return {
            label: "Antigravity",
            sub: "terminal",
            step1: "Run this in your terminal",
            authAction: "Open Customizations → Installed (or /mcp in CLI) and click Authenticate next to studio-os.",
            snippet: buildAntigravityCliAddCommand(mcpUrl),
          };
        case "gemini":
          return {
            label: "Gemini CLI",
            sub: "terminal",
            step1: "Run this in your terminal",
            authAction: "Start Gemini CLI and run /mcp auth studio-os.",
            snippet: buildGeminiCliOAuthAddCommand(mcpUrl),
          };
        case "generic":
          return {
            label: "Other agent",
            sub: "any MCP client",
            step1: "Add a Streamable HTTP MCP server with this link",
            authAction: "Start OAuth sign-in for studio-os in your MCP client.",
            snippet: mcpUrl,
          };
      }
  }
}
