export const CURSOR_PLUGIN_SOURCE_PATH = "extensions/cursor";
export const CURSOR_PLUGIN_LOCAL_PATH = "~/.cursor/plugins/local/studio-os";
export const GEMINI_EXTENSION_SOURCE_PATH = "extensions/gemini";
export const ANTIGRAVITY_PLUGIN_SOURCE_PATH = "extensions/antigravity";
export const ANTIGRAVITY_CONFIG_PATH = "~/.gemini/config/mcp_config.json";
export const STUDIO_OS_API_TOKEN_ENV = "STUDIO_OS_API_TOKEN";
export const CURSOR_CONNECT_TOKEN_NAME = "Cursor";

export const CURSOR_PLUGIN_RESTART_HINT =
  "Restart Cursor (Developer: Reload Window), then enable Studio OS under Customize → Plugins. If the env var is unset, paste the token in Plugins → Configure.";

export const ANTIGRAVITY_OAUTH_HINT =
  "Then open Customizations → Installed in Antigravity App (or /mcp in CLI), click Authenticate next to studio-os, choose Allow in your browser, and paste the authorization code back into Antigravity.";

export const ANTIGRAVITY_PLUGIN_INSTALL =
  `agy plugin install "$(pwd)/${ANTIGRAVITY_PLUGIN_SOURCE_PATH}"`;

export const ANTIGRAVITY_PLUGIN_HINT =
  "Run from a studio-os checkout. Installs the MCP server plus /studio-canvas, /pull-canvas-changes, and /check-taste.";

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildCursorPluginSymlinkCommand(): string {
  return [
    "mkdir -p ~/.cursor/plugins/local",
    `ln -sfn "$(pwd)/${CURSOR_PLUGIN_SOURCE_PATH}" ${CURSOR_PLUGIN_LOCAL_PATH}`,
  ].join("\n");
}

export function buildCursorPluginCopyCommand(): string {
  return [
    "mkdir -p ~/.cursor/plugins/local",
    `rm -rf ${CURSOR_PLUGIN_LOCAL_PATH}`,
    `cp -R ${CURSOR_PLUGIN_SOURCE_PATH} ${CURSOR_PLUGIN_LOCAL_PATH}`,
  ].join("\n");
}

export function buildCursorPluginEnvCommand(token?: string | null): string {
  if (!token) {
    return `export ${STUDIO_OS_API_TOKEN_ENV}=`;
  }
  return `export ${STUDIO_OS_API_TOKEN_ENV}=${shellSingleQuote(token)}`;
}

export function buildCursorPluginInstallScript(token?: string | null): string {
  const lines = [buildCursorPluginSymlinkCommand()];
  if (token) {
    lines.push(buildCursorPluginEnvCommand(token));
  }
  return `${lines.join("\n")}\n`;
}

export function buildGeminiExtensionLinkCommand(): string {
  return `gemini extensions link "$(pwd)/${GEMINI_EXTENSION_SOURCE_PATH}"`;
}

export function buildGeminiCliMcpConfig(mcpUrl: string, token: string) {
  return {
    mcpServers: {
      "studio-os": {
        httpUrl: mcpUrl,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  };
}

/** Zero-token Antigravity config: Antigravity signs in through the browser via OAuth (CIMD/DCR). */
export function buildAntigravityOAuthMcpConfig(mcpUrl: string) {
  return {
    mcpServers: {
      "studio-os": {
        serverUrl: mcpUrl,
      },
    },
  };
}

/**
 * One terminal command that safely merges the token-free Studio OS server into
 * ~/.gemini/config/mcp_config.json without clobbering existing MCP servers or
 * existing per-server settings such as disabledTools / timeoutSeconds.
 */
export function buildAntigravityOAuthAddCommand(mcpUrl: string): string {
  const script =
    `const fs=require("fs"),os=require("os"),path=require("path");` +
    `const p=path.join(os.homedir(),".gemini","config","mcp_config.json");` +
    `fs.mkdirSync(path.dirname(p),{recursive:true});` +
    `const c=fs.existsSync(p)?JSON.parse(fs.readFileSync(p,"utf8")):{};` +
    `const prev=(c.mcpServers&&typeof c.mcpServers["studio-os"]==="object"&&!Array.isArray(c.mcpServers["studio-os"])&&c.mcpServers["studio-os"])||{};` +
    `const {headers:_h,url:_u,httpUrl:_hu,authProviderType:_a,oauth:_o,...rest}=prev;` +
    `c.mcpServers={...(c.mcpServers||{}),"studio-os":{...rest,serverUrl:${JSON.stringify(mcpUrl)}}};` +
    `fs.writeFileSync(p,JSON.stringify(c,null,2)+"\\n");` +
    `console.log("Added studio-os to "+p);`;
  return `node -e ${shellSingleQuote(script)}`;
}

export function buildAntigravityMcpConfig(mcpUrl: string, token: string) {
  return {
    mcpServers: {
      "studio-os": {
        serverUrl: mcpUrl,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  };
}

export function buildCursorMcpConfig(mcpUrl: string, token: string) {
  return {
    mcpServers: {
      "studio-os": {
        url: mcpUrl,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  };
}

export function buildClaudeCodeMcpConfig(mcpUrl: string, token: string) {
  return {
    mcpServers: {
      "studio-os": {
        type: "http",
        url: mcpUrl,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  };
}

/**
 * One terminal command that registers Studio OS with Claude Code for every
 * project (user scope). `--header` is variadic in the Claude CLI, so it goes
 * after the name and URL or it swallows them.
 */
export function buildClaudeCodeAddCommand(mcpUrl: string, token?: string | null): string {
  const auth = token ? `Authorization: Bearer ${token}` : `Authorization: Bearer $${STUDIO_OS_API_TOKEN_ENV}`;
  const header = token ? shellSingleQuote(auth) : `"${auth}"`;
  return `claude mcp add --transport http --scope user studio-os ${shellSingleQuote(mcpUrl)} --header ${header}`;
}

/** Registers Studio OS with no token: Claude Code signs in through the browser on first use. */
export function buildClaudeCodeOAuthAddCommand(mcpUrl: string): string {
  return `claude mcp add --transport http --scope user studio-os ${shellSingleQuote(mcpUrl)}`;
}

/** One terminal command that installs the plugin (server plus the studio-canvas skill). */
export const CLAUDE_CODE_PLUGIN_INSTALL =
  "claude plugin marketplace add litterthanlit/studio-os && claude plugin install studio-os@studio-os";

export const CLAUDE_CODE_PLUGIN_HINT = "Needs access to the studio-os GitHub repository for now.";

export const CLAUDE_CODE_OAUTH_HINT =
  "Then run /mcp in Claude Code and choose Authenticate. Your browser opens Studio OS to approve it.";

export const CLAUDE_CONNECTOR_HINT =
  "In claude.ai or Claude Desktop, open Settings → Connectors → Add custom connector and paste this URL.";

export const CLAUDE_CODE_VERIFY_HINT =
  "Paste it in any terminal, then start claude and run /mcp: studio-os should show connected. Ask Claude to “read my Studio OS selection” to try it.";

export function buildCodexMcpConfig(mcpUrl: string) {
  return `[mcp_servers.studio-os]
url = "${mcpUrl}"
bearer_token_env_var = "${STUDIO_OS_API_TOKEN_ENV}"
`;
}

export function buildConnectCliCommand(
  token?: string | null,
  url?: string,
  client?: string,
): string {
  const parts = ["npx tsx packages/connect/src/cli.ts connect"];
  if (token) {
    parts.push(`--token ${shellSingleQuote(token)}`);
  } else {
    parts.push(`--token "$${STUDIO_OS_API_TOKEN_ENV}"`);
  }
  const trimmedUrl = url?.trim().replace(/\/+$/, "");
  if (trimmedUrl && trimmedUrl !== "https://studio-os.io") {
    parts.push(`--url ${shellSingleQuote(trimmedUrl)}`);
  }
  if (client && client.trim()) {
    parts.push(`--client ${shellSingleQuote(client.trim())}`);
  }
  return parts.join(" ");
}

export function formatJsonSnippet(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
