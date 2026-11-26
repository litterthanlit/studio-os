"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import {
  ANTIGRAVITY_CONFIG_PATH,
  ANTIGRAVITY_OAUTH_HINT,
  CLAUDE_CODE_OAUTH_HINT,
  CLAUDE_CODE_PLUGIN_HINT,
  CLAUDE_CODE_PLUGIN_INSTALL,
  CLAUDE_CODE_VERIFY_HINT,
  CLAUDE_CONNECTOR_HINT,
  CODEX_CONFIG_PATH,
  CODEX_VERIFY_HINT,
  CURSOR_CONNECT_TOKEN_NAME,
  CURSOR_MCP_CONFIG_PATH,
  CURSOR_OAUTH_HINT,
  CURSOR_PLUGIN_SOURCE_PATH,
  CURSOR_VERIFY_HINT,
  GEMINI_CLI_CONFIG_PATH,
  GEMINI_CLI_VERIFY_HINT,
  STUDIO_OS_API_TOKEN_ENV,
  buildAntigravityMcpConfig,
  buildAntigravityOAuthAddCommand,
  buildAntigravityOAuthMcpConfig,
  buildAntigravityTokenAddCommand,
  buildClaudeCodeAddCommand,
  buildClaudeCodeMcpConfig,
  buildClaudeCodeOAuthAddCommand,
  buildCodexAddCommand,
  buildCodexMcpConfig,
  buildCursorMcpAddCommand,
  buildCursorMcpConfig,
  buildCursorOAuthAddCommand,
  buildCursorOAuthMcpConfig,
  buildGeminiCliAddCommand,
  buildGeminiCliMcpConfig,
  formatJsonSnippet,
} from "@/lib/agent/mcp-config-snippets";
import { InspectorSection } from "./inspector/InspectorField";

type AgentConnectPanelProps = {
  projectId?: string;
};

type AgentClientTab = "claude" | "gemini" | "antigravity" | "cursor" | "codex";

type ClientMeta = {
  id: AgentClientTab;
  tabLabel: string;
  tabTitle?: string;
  tokenName: string;
  connectLabel: string;
  signInLabel: string;
  configPath: string;
};

const AGENT_CLIENTS: ClientMeta[] = [
  {
    id: "claude",
    tabLabel: "Claude",
    tabTitle: "Claude Code",
    tokenName: "Claude Code",
    connectLabel: "Connect Claude Code",
    signInLabel: "Sign in to connect Claude Code",
    configPath: "~/.claude.json",
  },
  {
    id: "gemini",
    tabLabel: "Gemini",
    tabTitle: "Gemini CLI",
    tokenName: "Gemini CLI",
    connectLabel: "Connect Gemini CLI",
    signInLabel: "Sign in to connect Gemini CLI",
    configPath: GEMINI_CLI_CONFIG_PATH,
  },
  {
    id: "antigravity",
    tabLabel: "Antigravity",
    tabTitle: "Antigravity",
    tokenName: "Antigravity",
    connectLabel: "Connect Antigravity",
    signInLabel: "Sign in to connect Antigravity",
    configPath: ANTIGRAVITY_CONFIG_PATH,
  },
  {
    id: "cursor",
    tabLabel: "Cursor",
    tabTitle: "Cursor",
    tokenName: CURSOR_CONNECT_TOKEN_NAME,
    connectLabel: "Connect Cursor",
    signInLabel: "Sign in to connect Cursor",
    configPath: CURSOR_MCP_CONFIG_PATH,
  },
  {
    id: "codex",
    tabLabel: "Codex",
    tabTitle: "Codex",
    tokenName: "Codex",
    connectLabel: "Connect Codex",
    signInLabel: "Sign in to connect Codex",
    configPath: CODEX_CONFIG_PATH,
  },
];

function CopyRow({
  label,
  value,
  copied,
  onCopy,
  accent,
}: {
  label: string;
  value: string;
  copied: boolean;
  onCopy: () => void;
  accent?: boolean;
}) {
  return (
    <div className="mt-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className="truncate font-mono text-[9.5px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
          {label}
        </div>
        <button
          type="button"
          className="h-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40"
          onClick={onCopy}
          disabled={!value}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre
        className={
          accent
            ? "max-h-24 overflow-x-auto overflow-y-auto rounded-[4px] border border-[#4B57DB]/60 bg-[var(--inspector-control-bg)] p-2 font-mono text-[10px] leading-[1.5] text-[var(--text-primary)] whitespace-pre"
            : "max-h-28 overflow-x-auto overflow-y-auto rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-2 font-mono text-[10px] leading-[1.5] text-[var(--text-secondary)] whitespace-pre"
        }
      >
        {value}
      </pre>
    </div>
  );
}

export function AgentConnectPanel({ projectId }: AgentConnectPanelProps) {
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const convexEnabled = convexReady && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(projectId ?? "", Boolean(projectId) && convexEnabled);
  const createToken = useMutation(api.agentTokens.create);

  const [selectedClient, setSelectedClient] = React.useState<AgentClientTab>("claude");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [plaintext, setPlaintext] = React.useState<string | null>(null);
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
  const [claudeWithToken, setClaudeWithToken] = React.useState(false);
  const [antigravityWithToken, setAntigravityWithToken] = React.useState(false);
  const [cursorWithToken, setCursorWithToken] = React.useState(false);
  const siteOrigin = React.useSyncExternalStore(
    () => () => undefined,
    () => window.location.origin,
    () => "https://studio-os.io",
  );

  const activeClient =
    AGENT_CLIENTS.find((client) => client.id === selectedClient) ?? AGENT_CLIENTS[0];
  const displayId = convexProjectId ?? "";
  const canConnect = Boolean(currentUser && displayId);
  const loginNext = projectId ? `/canvas?project=${encodeURIComponent(projectId)}` : "/canvas";
  const loginHref = `/auth/login?next=${encodeURIComponent(loginNext)}`;
  const mcpUrl = `${siteOrigin}/api/mcp`;

  const claudeOAuthCommand = buildClaudeCodeOAuthAddCommand(mcpUrl);
  const claudeSignIn = activeClient.id === "claude" && !claudeWithToken;
  const claudeAddCommand = plaintext ? buildClaudeCodeAddCommand(mcpUrl, plaintext) : "";
  const claudeMcpSnippet = plaintext
    ? formatJsonSnippet(buildClaudeCodeMcpConfig(mcpUrl, plaintext))
    : "";

  const antigravityOAuthCommand = buildAntigravityOAuthAddCommand(mcpUrl);
  const antigravityOAuthSnippet = formatJsonSnippet(buildAntigravityOAuthMcpConfig(mcpUrl));
  const antigravitySignIn = activeClient.id === "antigravity" && !antigravityWithToken;
  const antigravityTokenCommand = plaintext ? buildAntigravityTokenAddCommand(mcpUrl, plaintext) : "";
  const antigravityMcpSnippet = plaintext
    ? formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, plaintext))
    : "";

  const cursorOAuthCommand = buildCursorOAuthAddCommand(mcpUrl);
  const cursorOAuthSnippet = formatJsonSnippet(buildCursorOAuthMcpConfig(mcpUrl));
  const cursorSignIn = activeClient.id === "cursor" && !cursorWithToken;
  const cursorAddCommand = plaintext ? buildCursorMcpAddCommand(mcpUrl, plaintext) : "";
  const cursorMcpSnippet = plaintext
    ? formatJsonSnippet(buildCursorMcpConfig(mcpUrl, plaintext))
    : "";

  const geminiAddCommand = plaintext ? buildGeminiCliAddCommand(mcpUrl, plaintext) : "";
  const geminiMcpSnippet = plaintext
    ? formatJsonSnippet(buildGeminiCliMcpConfig(mcpUrl, plaintext))
    : "";

  const codexAddCommand = plaintext ? buildCodexAddCommand(mcpUrl, plaintext) : "";
  const codexMcpSnippet = plaintext ? buildCodexMcpConfig(mcpUrl, plaintext) : "";

  async function copyValue(key: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1400);
    } catch {
      setCopiedKey(null);
    }
  }

  async function handleConnect() {
    if (!canConnect || busy || !convexProjectId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await createToken({
        name: activeClient.tokenName,
        projectId: convexProjectId,
      });
      setPlaintext(result.token);
      if (activeClient.id === "claude") {
        await copyValue("claude-add", buildClaudeCodeAddCommand(mcpUrl, result.token));
      } else if (activeClient.id === "antigravity") {
        await copyValue("antigravity-add", buildAntigravityTokenAddCommand(mcpUrl, result.token));
      } else if (activeClient.id === "cursor") {
        await copyValue("cursor-add", buildCursorMcpAddCommand(mcpUrl, result.token));
      } else if (activeClient.id === "gemini") {
        await copyValue("gemini-add", buildGeminiCliAddCommand(mcpUrl, result.token));
      } else if (activeClient.id === "codex") {
        await copyValue("codex-add", buildCodexAddCommand(mcpUrl, result.token));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create token";
      if (message.includes("TOKEN_LIMIT_REACHED")) {
        setError("Token limit reached. Revoke an unused token in Settings first.");
      } else if (message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED")) {
        setError("Sign in to connect an agent.");
      } else if (message.includes("PROJECT_NOT_FOUND") || message.includes("PROJECT_FORBIDDEN")) {
        setError("This project is not synced yet. Reopen it while signed in.");
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  if (convexReady && currentUser === undefined) {
    return (
      <InspectorSection label="Connect Agent">
        <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          Checking account…
        </p>
      </InspectorSection>
    );
  }

  const supportsBrowserOAuth =
    activeClient.id === "claude" ||
    activeClient.id === "antigravity" ||
    activeClient.id === "cursor";

  return (
    <InspectorSection label="Connect Agent">
      <div
        role="tablist"
        aria-label="Agent client"
        className="mb-2 flex items-center justify-between gap-[1px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px]"
      >
        {AGENT_CLIENTS.map((client) => {
          const active = client.id === activeClient.id;
          return (
            <button
              key={client.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={client.tabTitle ?? client.tokenName}
              aria-label={client.tabTitle ?? client.tokenName}
              onClick={() => setSelectedClient(client.id)}
              className={
                active
                  ? "flex h-[22px] shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-[2px] bg-[var(--seg-active-bg,var(--inspector-surface-hover))] px-1.5 text-[9.5px] font-medium tracking-[-0.01em] text-[var(--text-primary)] shadow-[var(--shadow-xs)] transition-colors"
                  : "flex h-[22px] shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-[2px] px-1.5 text-[9.5px] font-medium tracking-[-0.01em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
              }
            >
              {client.tabLabel}
            </button>
          );
        })}
      </div>

      {claudeSignIn ? (
        <>
          <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
            Add Studio OS to Claude Code from any folder. No token to copy.
          </p>
          <CopyRow
            label="Paste in terminal"
            value={claudeOAuthCommand}
            copied={copiedKey === "claude-oauth"}
            onCopy={() => void copyValue("claude-oauth", claudeOAuthCommand)}
            accent
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {CLAUDE_CODE_OAUTH_HINT}
          </p>
          <CopyRow
            label="claude.ai / Desktop URL"
            value={mcpUrl}
            copied={copiedKey === "claude-connector"}
            onCopy={() => void copyValue("claude-connector", mcpUrl)}
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {CLAUDE_CONNECTOR_HINT}
          </p>
          <details className="mt-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5">
            <summary className="cursor-pointer font-mono text-[9.5px] uppercase tracking-[0.06em] text-[var(--text-muted)] select-none">
              Contributor / repo plugin
            </summary>
            <CopyRow
              label="Plugin (optional)"
              value={CLAUDE_CODE_PLUGIN_INSTALL}
              copied={copiedKey === "claude-plugin"}
              onCopy={() => void copyValue("claude-plugin", CLAUDE_CODE_PLUGIN_INSTALL)}
            />
            <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
              {CLAUDE_CODE_PLUGIN_HINT}
            </p>
          </details>
          <button
            type="button"
            onClick={() => setClaudeWithToken(true)}
            className="mt-2 block cursor-pointer text-[10.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            Use a token instead
          </button>
        </>
      ) : antigravitySignIn ? (
        <>
          <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
            Add Studio OS to Antigravity in one step. Preserves your existing MCP servers.
          </p>
          <CopyRow
            label="Paste in terminal"
            value={antigravityOAuthCommand}
            copied={copiedKey === "antigravity-oauth-cmd"}
            onCopy={() => void copyValue("antigravity-oauth-cmd", antigravityOAuthCommand)}
            accent
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {ANTIGRAVITY_OAUTH_HINT}
          </p>
          <CopyRow
            label="mcp_config.json"
            value={antigravityOAuthSnippet}
            copied={copiedKey === "antigravity-oauth-json"}
            onCopy={() => void copyValue("antigravity-oauth-json", antigravityOAuthSnippet)}
          />
          <button
            type="button"
            onClick={() => setAntigravityWithToken(true)}
            className="mt-2 block cursor-pointer text-[10.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            Use a token instead
          </button>
        </>
      ) : cursorSignIn ? (
        <>
          <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
            Add Studio OS to Cursor from any project. Preserves your existing MCP servers.
          </p>
          <CopyRow
            label="Paste in terminal"
            value={cursorOAuthCommand}
            copied={copiedKey === "cursor-oauth-cmd"}
            onCopy={() => void copyValue("cursor-oauth-cmd", cursorOAuthCommand)}
            accent
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {CURSOR_OAUTH_HINT}
          </p>
          <CopyRow
            label={CURSOR_MCP_CONFIG_PATH}
            value={cursorOAuthSnippet}
            copied={copiedKey === "cursor-oauth-json"}
            onCopy={() => void copyValue("cursor-oauth-json", cursorOAuthSnippet)}
          />
          <details className="mt-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5">
            <summary className="cursor-pointer font-mono text-[9.5px] uppercase tracking-[0.06em] text-[var(--text-muted)] select-none">
              Contributor / repo plugin
            </summary>
            <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
              Studio OS contributors can also link <code className="font-mono">{CURSOR_PLUGIN_SOURCE_PATH}</code> locally with <code className="font-mono">{STUDIO_OS_API_TOKEN_ENV}</code>.
            </p>
          </details>
          <button
            type="button"
            onClick={() => setCursorWithToken(true)}
            className="mt-2 block cursor-pointer text-[10.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            Use a token instead
          </button>
        </>
      ) : (
        <>
          {!currentUser ? (
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              Sign in to mint a project-bound token and copy one-line MCP setup for {activeClient.tokenName}.
            </p>
          ) : !displayId ? (
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              This project is not synced yet — create or reopen it while signed in, then connect {activeClient.tokenName}.
            </p>
          ) : (
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              One click mints a project-bound token for{" "}
              <span className="font-medium text-[var(--text-primary)]">{activeClient.tokenName}</span>{" "}
              and copies a safe command for{" "}
              <code className="font-mono text-[10px] text-[var(--text-primary)]">{activeClient.configPath}</code>.
            </p>
          )}

          {!currentUser ? (
            <a
              href={loginHref}
              className="mt-2 inline-flex h-7 w-full items-center justify-center rounded-[4px] bg-[#4B57DB] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#3D49C7]"
            >
              {activeClient.signInLabel}
            </a>
          ) : (
            <button
              type="button"
              className="mt-2 inline-flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] bg-[#4B57DB] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#3D49C7] disabled:pointer-events-none disabled:opacity-50"
              onClick={() => void handleConnect()}
              disabled={!canConnect || busy}
            >
              {busy
                ? "Connecting…"
                : plaintext
                  ? "Generate another token"
                  : activeClient.connectLabel}
            </button>
          )}

          {error && <p className="mt-2 text-[11px] text-[var(--destructive)]">{error}</p>}

          {plaintext && (
            <div className="mt-3">
              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                The command below holds your token and is on your clipboard. The token is shown once and expires in 90 days.
              </p>

              {activeClient.id === "claude" && (
                <>
                  <CopyRow
                    label="Paste in terminal"
                    value={claudeAddCommand}
                    copied={copiedKey === "claude-add"}
                    onCopy={() => void copyValue("claude-add", claudeAddCommand)}
                    accent
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {CLAUDE_CODE_VERIFY_HINT}
                  </p>
                  <CopyRow
                    label="Project .mcp.json"
                    value={claudeMcpSnippet}
                    copied={copiedKey === "claude-json"}
                    onCopy={() => void copyValue("claude-json", claudeMcpSnippet)}
                  />
                </>
              )}

              {activeClient.id === "gemini" && (
                <>
                  <CopyRow
                    label="Paste in terminal"
                    value={geminiAddCommand}
                    copied={copiedKey === "gemini-add"}
                    onCopy={() => void copyValue("gemini-add", geminiAddCommand)}
                    accent
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {GEMINI_CLI_VERIFY_HINT}
                  </p>
                  <CopyRow
                    label={GEMINI_CLI_CONFIG_PATH}
                    value={geminiMcpSnippet}
                    copied={copiedKey === "gemini-json"}
                    onCopy={() => void copyValue("gemini-json", geminiMcpSnippet)}
                  />
                </>
              )}

              {activeClient.id === "antigravity" && (
                <>
                  <CopyRow
                    label="Paste in terminal"
                    value={antigravityTokenCommand}
                    copied={copiedKey === "antigravity-add"}
                    onCopy={() => void copyValue("antigravity-add", antigravityTokenCommand)}
                    accent
                  />
                  <CopyRow
                    label="mcp_config.json"
                    value={antigravityMcpSnippet}
                    copied={copiedKey === "antigravity-json"}
                    onCopy={() => void copyValue("antigravity-json", antigravityMcpSnippet)}
                  />
                </>
              )}

              {activeClient.id === "cursor" && (
                <>
                  <CopyRow
                    label="Paste in terminal"
                    value={cursorAddCommand}
                    copied={copiedKey === "cursor-add"}
                    onCopy={() => void copyValue("cursor-add", cursorAddCommand)}
                    accent
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {CURSOR_VERIFY_HINT}
                  </p>
                  <CopyRow
                    label={CURSOR_MCP_CONFIG_PATH}
                    value={cursorMcpSnippet}
                    copied={copiedKey === "cursor-json"}
                    onCopy={() => void copyValue("cursor-json", cursorMcpSnippet)}
                  />
                </>
              )}

              {activeClient.id === "codex" && (
                <>
                  <CopyRow
                    label="Paste in terminal"
                    value={codexAddCommand}
                    copied={copiedKey === "codex-add"}
                    onCopy={() => void copyValue("codex-add", codexAddCommand)}
                    accent
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {CODEX_VERIFY_HINT}
                  </p>
                  <CopyRow
                    label={CODEX_CONFIG_PATH}
                    value={codexMcpSnippet}
                    copied={copiedKey === "codex-toml"}
                    onCopy={() => void copyValue("codex-toml", codexMcpSnippet)}
                  />
                </>
              )}

              <CopyRow
                label="Token"
                value={plaintext}
                copied={copiedKey === "token"}
                onCopy={() => void copyValue("token", plaintext)}
              />
            </div>
          )}

          {supportsBrowserOAuth && (
            <button
              type="button"
              onClick={() => {
                if (activeClient.id === "claude") setClaudeWithToken(false);
                else if (activeClient.id === "antigravity") setAntigravityWithToken(false);
                else if (activeClient.id === "cursor") setCursorWithToken(false);
              }}
              className="mt-2 block cursor-pointer text-[10.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
            >
              Sign in through the browser instead
            </button>
          )}
        </>
      )}

      <a
        href="/settings"
        className="mt-2.5 inline-flex text-[10.5px] font-medium text-[var(--accent-text,var(--accent))] hover:underline"
      >
        Manage connections in Settings
      </a>
    </InspectorSection>
  );
}
