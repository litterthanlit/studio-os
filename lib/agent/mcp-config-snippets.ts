export const CURSOR_PLUGIN_SOURCE_PATH = "extensions/cursor";
export const CURSOR_PLUGIN_LOCAL_PATH = "~/.cursor/plugins/local/studio-os";
export const GEMINI_EXTENSION_SOURCE_PATH = "extensions/gemini";
export const ANTIGRAVITY_PLUGIN_SOURCE_PATH = "extensions/antigravity";
export const ANTIGRAVITY_CONFIG_PATH = "~/.gemini/config/mcp_config.json";
export const ANTIGRAVITY_MCP_CLI_MIN_VERSION = "1.1.16";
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

export const CURSOR_MCP_CONFIG_PATH = "~/.cursor/mcp.json";
export const GEMINI_CLI_CONFIG_PATH = "~/.gemini/settings.json";
export const CODEX_CONFIG_PATH = "~/.codex/config.toml";

export const CURSOR_OAUTH_HINT =
  "Reload Cursor, open Cursor Settings → Tools & MCP, and click Connect next to studio-os to approve in your browser.";

export const CURSOR_VERIFY_HINT =
  "Reload Cursor, then open Cursor Settings → Tools & MCP to confirm studio-os is enabled.";

export const GEMINI_CLI_VERIFY_HINT =
  "Restart Gemini CLI and run /mcp — studio-os should list its tools.";

export const CODEX_VERIFY_HINT =
  "Restart Codex and run codex mcp list — studio-os should appear enabled.";

const PARSE_JSONC_JS =
  String.raw`const parseJsonc=(raw)=>{const clean=raw.replace(/^\uFEFF/,"").replace(/("(?:\\.|[^"\\])*")|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//g,(m,s)=>s||"").replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g,(m,s,t)=>s||t).trim();return clean===""?{}:JSON.parse(clean);};`;

function buildSafeJsonServerMergeScript(args: {
  relPathSegments: string[];
  serverPatchExpr: string;
  cleanupLegacyAntigravity?: boolean;
}): string {
  const pathExpr = `path.join(os.homedir(),${args.relPathSegments.map((s) => JSON.stringify(s)).join(",")})`;
  const legacyCleanup = args.cleanupLegacyAntigravity
    ? `const lp=path.join(os.homedir(),".gemini","antigravity","mcp_config.json");` +
      `if(fs.existsSync(lp)){try{const lc=parseJsonc(fs.readFileSync(lp,"utf8"));if(lc&&lc.mcpServers&&typeof lc.mcpServers==="object"&&!Array.isArray(lc.mcpServers)&&"studio-os" in lc.mcpServers){delete lc.mcpServers["studio-os"];fs.writeFileSync(lp,JSON.stringify(lc,null,2)+"\\n");}}catch{}}`
    : "";
  return (
    `const fs=require("fs"),os=require("os"),path=require("path");` +
    PARSE_JSONC_JS +
    `const p=${pathExpr};` +
    `const existed=fs.existsSync(p);` +
    `fs.mkdirSync(path.dirname(p),{recursive:true});` +
    `const c=existed?parseJsonc(fs.readFileSync(p,"utf8")):{};` +
    `if(!c||typeof c!=="object"||Array.isArray(c))throw new Error(p+" is not a JSON object");` +
    `const servers=c.mcpServers===undefined?{}:(c.mcpServers&&typeof c.mcpServers==="object"&&!Array.isArray(c.mcpServers)?c.mcpServers:null);` +
    `if(!servers)throw new Error(p+" mcpServers is not an object");` +
    `const prev=(servers["studio-os"]&&typeof servers["studio-os"]==="object"&&!Array.isArray(servers["studio-os"])&&servers["studio-os"])||{};` +
    `const {command:_c,args:_args,env:_e,cwd:_cwd,headers:_h,url:_u,httpUrl:_hu,serverUrl:_su,type:_t,authProviderType:_a,oauth:_o,...rest}=prev;` +
    `c.mcpServers={...servers,"studio-os":{...rest,${args.serverPatchExpr}}};` +
    `fs.writeFileSync(p,JSON.stringify(c,null,2)+"\\n",existed?undefined:{mode:0o600});` +
    legacyCleanup +
    `console.log("Added studio-os to "+p);`
  );
}

function toBase64Utf8(value: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(value, "utf8").toString("base64");
  }
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Clean native Antigravity CLI command that registers Studio OS in
 * ~/.gemini/config/mcp_config.json (shared by Antigravity App, IDE, and CLI).
 */
export function buildAntigravityCliAddCommand(mcpUrl: string): string {
  // Studio OS origins need no shell escaping beyond quoting. Double quotes also work in cmd.exe.
  const urlArgument = /^[\w:/.[\]-]+$/.test(mcpUrl) ? `"${mcpUrl}"` : shellSingleQuote(mcpUrl);
  return `agy mcp add --type http studio-os ${urlArgument}`;
}

/**
 * One terminal command that safely merges the token-free Studio OS server into
 * ~/.gemini/config/mcp_config.json without clobbering existing MCP servers or
 * per-server settings (tools, disabledTools, timeoutSeconds), and removes any
 * stale studio-os entry from legacy ~/.gemini/antigravity/mcp_config.json.
 */
export function buildAntigravityOAuthAddCommand(mcpUrl: string): string {
  const script = buildSafeJsonServerMergeScript({
    relPathSegments: [".gemini", "config", "mcp_config.json"],
    serverPatchExpr: `serverUrl:${JSON.stringify(mcpUrl)}`,
    cleanupLegacyAntigravity: true,
  });
  return `node -e ${shellSingleQuote(script)}`;
}

/**
 * Safe one-line token merger for Antigravity (~/.gemini/config/mcp_config.json)
 * for headless/CLI environments where browser OAuth is unavailable.
 */
export function buildAntigravityTokenAddCommand(mcpUrl: string, token?: string | null): string {
  const authValue = token ? `Bearer ${token}` : `Bearer \${${STUDIO_OS_API_TOKEN_ENV}}`;
  const script = buildSafeJsonServerMergeScript({
    relPathSegments: [".gemini", "config", "mcp_config.json"],
    serverPatchExpr: `serverUrl:${JSON.stringify(mcpUrl)},headers:{Authorization:${JSON.stringify(authValue)}}`,
    cleanupLegacyAntigravity: true,
  });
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

/** Zero-token Cursor config: Cursor signs in through the browser via Streamable HTTP OAuth (DCR). */
export function buildCursorOAuthMcpConfig(mcpUrl: string) {
  return {
    mcpServers: {
      "studio-os": {
        url: mcpUrl,
      },
    },
  };
}

/**
 * Official 1-click Cursor MCP install deep link (zero-token Streamable HTTP OAuth).
 * Opens Cursor directly with a confirmation dialog pre-filled with Studio OS.
 */
export function buildCursorOAuthDeepLink(mcpUrl: string): string {
  const config = toBase64Utf8(JSON.stringify({ url: mcpUrl }));
  const params = new URLSearchParams({
    name: "studio-os",
    config,
  });
  return `cursor://anysphere.cursor-deeplink/mcp/install?${params.toString()}`;
}

/**
 * One terminal command that safely merges token-free Studio OS into ~/.cursor/mcp.json
 * while preserving all other MCP servers and per-server keys.
 */
export function buildCursorOAuthAddCommand(mcpUrl: string): string {
  const script = buildSafeJsonServerMergeScript({
    relPathSegments: [".cursor", "mcp.json"],
    serverPatchExpr: `url:${JSON.stringify(mcpUrl)}`,
  });
  return `node -e ${shellSingleQuote(script)}`;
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

/**
 * One terminal command that safely merges token-authenticated Studio OS into ~/.cursor/mcp.json
 * while preserving all other MCP servers and per-server keys.
 */
export function buildCursorMcpAddCommand(mcpUrl: string, token?: string | null): string {
  const authValue = token ? `Bearer ${token}` : `Bearer \${env:${STUDIO_OS_API_TOKEN_ENV}}`;
  const script = buildSafeJsonServerMergeScript({
    relPathSegments: [".cursor", "mcp.json"],
    serverPatchExpr: `url:${JSON.stringify(mcpUrl)},headers:{Authorization:${JSON.stringify(authValue)}}`,
  });
  return `node -e ${shellSingleQuote(script)}`;
}

/** Registers Studio OS with Gemini CLI via Streamable HTTP OAuth (zero token, user scope). */
export function buildGeminiCliOAuthAddCommand(mcpUrl: string): string {
  return `gemini mcp add --transport http --scope user studio-os ${shellSingleQuote(mcpUrl)}`;
}

/**
 * One terminal command that safely merges Studio OS into ~/.gemini/settings.json
 * without clobbering theme, selectedAuthType, or other mcpServers.
 */
export function buildGeminiCliAddCommand(mcpUrl: string, token?: string | null): string {
  const authValue = token ? `Bearer ${token}` : `Bearer \${${STUDIO_OS_API_TOKEN_ENV}}`;
  const script = buildSafeJsonServerMergeScript({
    relPathSegments: [".gemini", "settings.json"],
    serverPatchExpr: `httpUrl:${JSON.stringify(mcpUrl)},headers:{Authorization:${JSON.stringify(authValue)}}`,
  });
  return `node -e ${shellSingleQuote(script)}`;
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

/** Registers Studio OS with Codex via Streamable HTTP OAuth (zero token). */
export function buildCodexOAuthAddCommand(mcpUrl: string): string {
  return `codex mcp add studio-os --url ${shellSingleQuote(mcpUrl)}`;
}

export function buildCodexMcpConfig(mcpUrl: string, token?: string | null) {
  if (token) {
    return `[mcp_servers.studio-os]
url = ${JSON.stringify(mcpUrl)}
http_headers = { "Authorization" = ${JSON.stringify(`Bearer ${token}`)} }
`;
  }
  return `[mcp_servers.studio-os]
url = ${JSON.stringify(mcpUrl)}
bearer_token_env_var = "${STUDIO_OS_API_TOKEN_ENV}"
`;
}

/**
 * One terminal command that safely updates or appends [mcp_servers.studio-os] in
 * ~/.codex/config.toml without clobbering existing top-level keys, other TOML tables,
 * or [[array_of_tables]] sections, even if an unclosed managed marker exists.
 */
export function buildCodexAddCommand(mcpUrl: string, token?: string | null): string {
  const authLine = token
    ? `http_headers = { "Authorization" = ${JSON.stringify(`Bearer ${token}`)} }`
    : `bearer_token_env_var = "${STUDIO_OS_API_TOKEN_ENV}"`;
  const blockLines = [`[mcp_servers.studio-os]`, `url = ${JSON.stringify(mcpUrl)}`, authLine];
  const script =
    String.raw`const fs=require("fs"),os=require("os"),path=require("path");` +
    String.raw`const p=path.join(os.homedir(),".codex","config.toml");` +
    String.raw`const existed=fs.existsSync(p);` +
    String.raw`fs.mkdirSync(path.dirname(p),{recursive:true});` +
    String.raw`const raw=existed?fs.readFileSync(p,"utf8").replace(/\r\n/g,"\n"):"";` +
    String.raw`const lines=raw===""?[]:raw.split("\n");` +
    String.raw`const hasClose=(idx)=>{for(let j=idx+1;j<lines.length;j++){const t=lines[j].trimEnd();if(t==="# <<< studio-os connect")return true;if(t.startsWith("# >>> studio-os connect"))return false;}return false;};` +
    String.raw`const isStudio=(name)=>/^\s*mcp_servers\s*\.\s*(?:"studio-os"|'studio-os'|studio-os)(?:\s*\..*|\s*)$/.test(name);` +
    String.raw`const kept=[];let inManaged=false,inTable=false;` +
    String.raw`for(let i=0;i<lines.length;i++){const line=lines[i];const trimmed=line.trimEnd();` +
    String.raw`if(trimmed.startsWith("# >>> studio-os connect")){if(hasClose(i)){inManaged=true;}continue;}` +
    String.raw`if(inManaged){if(trimmed==="# <<< studio-os connect")inManaged=false;continue;}` +
    String.raw`if(trimmed==="# <<< studio-os connect")continue;` +
    String.raw`const aot=/^\s*\[\[([^\]]+)\]\]\s*(?:#.*)?$/.exec(line);` +
    String.raw`const hdr=!aot&&/^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(line);` +
    String.raw`if(aot){inTable=isStudio(aot[1]);}else if(hdr){inTable=isStudio(hdr[1]);}` +
    String.raw`if(!inTable)kept.push(line);` +
    String.raw`}` +
    String.raw`while(kept.length>0&&kept[kept.length-1].trim()==="")kept.pop();` +
    `const block=${JSON.stringify(blockLines)};` +
    String.raw`const next=kept.length===0?block:[...kept,"",...block];` +
    String.raw`fs.writeFileSync(p,next.join("\n")+"\n",existed?undefined:{mode:0o600});` +
    String.raw`console.log("Added studio-os to "+p);`;
  return `node -e ${shellSingleQuote(script)}`;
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
