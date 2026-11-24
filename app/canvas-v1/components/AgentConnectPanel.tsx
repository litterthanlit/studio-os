"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import {
  ANTIGRAVITY_CONFIG_PATH,
  ANTIGRAVITY_OAUTH_HINT,
  ANTIGRAVITY_PLUGIN_HINT,
  ANTIGRAVITY_PLUGIN_INSTALL,
  CURSOR_CONNECT_TOKEN_NAME,
  CURSOR_PLUGIN_LOCAL_PATH,
  CURSOR_PLUGIN_RESTART_HINT,
  CURSOR_PLUGIN_SOURCE_PATH,
  GEMINI_EXTENSION_SOURCE_PATH,
  STUDIO_OS_API_TOKEN_ENV,
  buildAntigravityMcpConfig,
  buildAntigravityOAuthAddCommand,
  buildAntigravityOAuthMcpConfig,
  CLAUDE_CODE_OAUTH_HINT,
  CLAUDE_CODE_PLUGIN_HINT,
  CLAUDE_CODE_PLUGIN_INSTALL,
  CLAUDE_CODE_VERIFY_HINT,
  CLAUDE_CONNECTOR_HINT,
  buildClaudeCodeAddCommand,
  buildClaudeCodeOAuthAddCommand,
  buildClaudeCodeMcpConfig,
  buildCodexMcpConfig,
  buildConnectCliCommand,
  buildCursorPluginCopyCommand,
  buildCursorPluginEnvCommand,
  buildCursorPluginInstallScript,
  buildCursorPluginSymlinkCommand,
  buildGeminiCliMcpConfig,
  buildGeminiExtensionLinkCommand,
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
    configPath: "~/.gemini/settings.json",
  },
  {
    id: "antigravity",
    tabLabel: "AG",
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
    configPath: "~/.cursor/mcp.json",
  },
  {
    id: "codex",
    tabLabel: "Codex",
    tabTitle: "Codex",
    tokenName: "Codex",
    connectLabel: "Connect Codex",
    signInLabel: "Sign in to connect Codex",
    configPath: "~/.codex/config.toml",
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
          className="h-5 shrink-0 cursor-pointer rounded-[3px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40"
          onClick={onCopy}
          disabled={!value}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre
        className={
          accent
            ? "max-h-24 overflow-auto rounded-[4px] border border-[#4B57DB]/60 bg-[var(--inspector-control-bg)] p-2 font-mono text-[10px] leading-[1.5] text-[var(--text-primary)] whitespace-pre-wrap break-all"
            : "max-h-28 overflow-auto rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-2 font-mono text-[10px] leading-[1.5] text-[var(--text-secondary)] whitespace-pre-wrap break-all"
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

  const connectCliCommand = buildConnectCliCommand(plaintext, siteOrigin, activeClient.id);
  const envCommand = buildCursorPluginEnvCommand(plaintext);
  const geminiExtensionLink = buildGeminiExtensionLinkCommand();
  const geminiMcpSnippet = plaintext
    ? formatJsonSnippet(buildGeminiCliMcpConfig(mcpUrl, plaintext))
    : "";
  const antigravityOAuthCommand = buildAntigravityOAuthAddCommand(mcpUrl);
  const antigravityOAuthSnippet = formatJsonSnippet(buildAntigravityOAuthMcpConfig(mcpUrl));
  const antigravitySignIn = activeClient.id === "antigravity" && !antigravityWithToken;
  const antigravityMcpSnippet = plaintext
    ? formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, plaintext))
    : "";
  const cursorSymlink = buildCursorPluginSymlinkCommand();
  const cursorCopy = buildCursorPluginCopyCommand();
  const cursorInstall = buildCursorPluginInstallScript(plaintext);
  const claudeAddCommand = plaintext ? buildClaudeCodeAddCommand(mcpUrl, plaintext) : "";
  const claudeOAuthCommand = buildClaudeCodeOAuthAddCommand(mcpUrl);
  const claudeSignIn = activeClient.id === "claude" && !claudeWithToken;
  const claudeMcpSnippet = plaintext
    ? formatJsonSnippet(buildClaudeCodeMcpConfig(mcpUrl, plaintext))
    : "";
  const codexMcpSnippet = buildCodexMcpConfig(mcpUrl);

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
        // Claude Code connects with one pasted command; put it on the clipboard now.
        await copyValue("claude-add", buildClaudeCodeAddCommand(mcpUrl, result.token));
      } else if (activeClient.id === "antigravity") {
        await copyValue("antigravity-json", formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, result.token)));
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

  return (
    <InspectorSection label="Connect Agent">
      <div
        role="tablist"
        aria-label="Agent client"
        className="mb-2 grid grid-cols-5 gap-[2px] rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px]"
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
                  ? "flex h-[22px] min-w-0 cursor-pointer items-center justify-center truncate whitespace-nowrap rounded-[3px] bg-[var(--seg-active-bg,var(--inspector-surface-hover))] px-0.5 text-[9.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-xs)] transition-colors"
                  : "flex h-[22px] min-w-0 cursor-pointer items-center justify-center truncate whitespace-nowrap rounded-[3px] px-0.5 text-[9.5px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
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
            Add Studio OS to Claude Code with one command. There is no token to copy.
          </p>
          <CopyRow
            label="Paste in your terminal"
            value={claudeOAuthCommand}
            copied={copiedKey === "claude-oauth"}
            onCopy={() => void copyValue("claude-oauth", claudeOAuthCommand)}
            accent
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">{CLAUDE_CODE_OAUTH_HINT}</p>
          <CopyRow
            label="Or install the plugin in your terminal (adds the canvas skill)"
            value={CLAUDE_CODE_PLUGIN_INSTALL}
            copied={copiedKey === "claude-plugin"}
            onCopy={() => void copyValue("claude-plugin", CLAUDE_CODE_PLUGIN_INSTALL)}
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">{CLAUDE_CODE_PLUGIN_HINT}</p>
          <CopyRow
            label="claude.ai or Claude Desktop"
            value={mcpUrl}
            copied={copiedKey === "claude-connector"}
            onCopy={() => void copyValue("claude-connector", mcpUrl)}
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">{CLAUDE_CONNECTOR_HINT}</p>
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
            Add Studio OS to Antigravity in one step. There is no token to copy.
          </p>
          <CopyRow
            label="Paste in your terminal"
            value={antigravityOAuthCommand}
            copied={copiedKey === "antigravity-oauth-cmd"}
            onCopy={() => void copyValue("antigravity-oauth-cmd", antigravityOAuthCommand)}
            accent
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {ANTIGRAVITY_OAUTH_HINT}
          </p>
          <CopyRow
            label={`Or ${ANTIGRAVITY_CONFIG_PATH}`}
            value={antigravityOAuthSnippet}
            copied={copiedKey === "antigravity-oauth-json"}
            onCopy={() => void copyValue("antigravity-oauth-json", antigravityOAuthSnippet)}
          />
          <CopyRow
            label="Or install the plugin (adds canvas skills)"
            value={ANTIGRAVITY_PLUGIN_INSTALL}
            copied={copiedKey === "antigravity-plugin"}
            onCopy={() => void copyValue("antigravity-plugin", ANTIGRAVITY_PLUGIN_INSTALL)}
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {ANTIGRAVITY_PLUGIN_HINT}
          </p>
          <button
            type="button"
            onClick={() => setAntigravityWithToken(true)}
            className="mt-2 block cursor-pointer text-[10.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            Use a token instead
          </button>
        </>
      ) : (
        <>
          {!currentUser ? (
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              Sign in to mint a project-bound token and copy ready-to-paste MCP setup for {activeClient.tokenName}.
            </p>
          ) : !displayId ? (
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              This project is not synced yet — create or reopen it while signed in, then connect {activeClient.tokenName}.
            </p>
          ) : (
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              One click mints a project-bound token for{" "}
              <span className="font-medium text-[var(--text-primary)]">{activeClient.tokenName}</span>{" "}
              {activeClient.id === "claude" ? (
                <>and copies one command that adds Studio OS to Claude Code.</>
              ) : (
                <>
                  and generates config for{" "}
                  <code className="font-mono text-[10px] text-[var(--text-primary)]">{activeClient.configPath}</code>.
                </>
              )}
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
                {activeClient.id === "claude"
                  ? "The command below holds your token and is on your clipboard. The token cannot be shown again and expires in 90 days."
                  : "Copy this token now. It cannot be shown again. It expires in 90 days."}
              </p>
              {activeClient.id === "claude" && (
                <>
                  <CopyRow
                    label="Paste in your terminal"
                    value={claudeAddCommand}
                    copied={copiedKey === "claude-add"}
                    onCopy={() => void copyValue("claude-add", claudeAddCommand)}
                    accent
                  />
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {CLAUDE_CODE_VERIFY_HINT}
                  </p>
                </>
              )}

              <CopyRow
                label="Token"
                value={plaintext}
                copied={copiedKey === "token"}
                onCopy={() => void copyValue("token", plaintext)}
                accent={activeClient.id !== "claude"}
              />

              {activeClient.id !== "claude" && (
                <CopyRow
                  label="One-command connect CLI"
                  value={connectCliCommand}
                  copied={copiedKey === "cli"}
                  onCopy={() => void copyValue("cli", connectCliCommand)}
                />
              )}

              {activeClient.id === "gemini" && (
                <>
                  <CopyRow
                    label={`1. Link ${GEMINI_EXTENSION_SOURCE_PATH}`}
                    value={geminiExtensionLink}
                    copied={copiedKey === "gemini-link"}
                    onCopy={() => void copyValue("gemini-link", geminiExtensionLink)}
                  />
                  <CopyRow
                    label={`2. Set ${STUDIO_OS_API_TOKEN_ENV}`}
                    value={envCommand}
                    copied={copiedKey === "gemini-env"}
                    onCopy={() => void copyValue("gemini-env", envCommand)}
                  />
                  <CopyRow
                    label="Or ~/.gemini/settings.json"
                    value={geminiMcpSnippet}
                    copied={copiedKey === "gemini-json"}
                    onCopy={() => void copyValue("gemini-json", geminiMcpSnippet)}
                  />
                </>
              )}

              {activeClient.id === "antigravity" && (
                <CopyRow
                  label={ANTIGRAVITY_CONFIG_PATH}
                  value={antigravityMcpSnippet}
                  copied={copiedKey === "antigravity-json"}
                  onCopy={() => void copyValue("antigravity-json", antigravityMcpSnippet)}
                />
              )}

              {activeClient.id === "cursor" && (
                <>
                  <CopyRow
                    label={`1. Symlink ${CURSOR_PLUGIN_SOURCE_PATH} → ${CURSOR_PLUGIN_LOCAL_PATH}`}
                    value={cursorSymlink}
                    copied={copiedKey === "cursor-symlink"}
                    onCopy={() => void copyValue("cursor-symlink", cursorSymlink)}
                  />
                  <CopyRow
                    label="Or copy instead of symlink"
                    value={cursorCopy}
                    copied={copiedKey === "cursor-copy"}
                    onCopy={() => void copyValue("cursor-copy", cursorCopy)}
                  />
                  <CopyRow
                    label={`2. Set ${STUDIO_OS_API_TOKEN_ENV}`}
                    value={envCommand}
                    copied={copiedKey === "cursor-env"}
                    onCopy={() => void copyValue("cursor-env", envCommand)}
                  />
                  <CopyRow
                    label="Copy install commands"
                    value={cursorInstall}
                    copied={copiedKey === "cursor-all"}
                    onCopy={() => void copyValue("cursor-all", cursorInstall)}
                  />
                  <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    3. {CURSOR_PLUGIN_RESTART_HINT} Run symlink/copy from a studio-os repo checkout.
                  </p>
                </>
              )}

              {activeClient.id === "claude" && (
                <CopyRow
                  label="Or a project .mcp.json"
                  value={claudeMcpSnippet}
                  copied={copiedKey === "claude-json"}
                  onCopy={() => void copyValue("claude-json", claudeMcpSnippet)}
                />
              )}

              {activeClient.id === "codex" && (
                <>
                  <CopyRow
                    label="1. ~/.codex/config.toml"
                    value={codexMcpSnippet}
                    copied={copiedKey === "codex-toml"}
                    onCopy={() => void copyValue("codex-toml", codexMcpSnippet)}
                  />
                  <CopyRow
                    label={`2. Set ${STUDIO_OS_API_TOKEN_ENV}`}
                    value={envCommand}
                    copied={copiedKey === "codex-env"}
                    onCopy={() => void copyValue("codex-env", envCommand)}
                  />
                </>
              )}
            </div>
          )}

          {(activeClient.id === "claude" || activeClient.id === "antigravity") && (
            <button
              type="button"
              onClick={() => {
                if (activeClient.id === "claude") setClaudeWithToken(false);
                else setAntigravityWithToken(false);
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
