"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import {
  CURSOR_CONNECT_TOKEN_NAME,
  CURSOR_PLUGIN_LOCAL_PATH,
  CURSOR_PLUGIN_RESTART_HINT,
  CURSOR_PLUGIN_SOURCE_PATH,
  GEMINI_EXTENSION_SOURCE_PATH,
  STUDIO_OS_API_TOKEN_ENV,
  buildAntigravityMcpConfig,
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
import { StudioButton } from "@/components/ui/studio-button";

type AgentConnectPanelProps = {
  projectId?: string;
};

type AgentClientTab = "gemini" | "antigravity" | "cursor" | "claude" | "codex";

type ClientMeta = {
  id: AgentClientTab;
  tabLabel: string;
  tokenName: string;
  connectLabel: string;
  signInLabel: string;
  configPath: string;
};

const AGENT_CLIENTS: ClientMeta[] = [
  {
    id: "gemini",
    tabLabel: "Gemini",
    tokenName: "Gemini CLI",
    connectLabel: "Connect Gemini CLI",
    signInLabel: "Sign in to connect Gemini CLI",
    configPath: "~/.gemini/settings.json",
  },
  {
    id: "antigravity",
    tabLabel: "Antigravity",
    tokenName: "Antigravity",
    connectLabel: "Connect Antigravity",
    signInLabel: "Sign in to connect Antigravity",
    configPath: "~/.gemini/antigravity/mcp_config.json",
  },
  {
    id: "cursor",
    tabLabel: "Cursor",
    tokenName: CURSOR_CONNECT_TOKEN_NAME,
    connectLabel: "Connect Cursor",
    signInLabel: "Sign in to connect Cursor",
    configPath: "~/.cursor/mcp.json",
  },
  {
    id: "claude",
    tabLabel: "Claude",
    tokenName: "Claude Code",
    connectLabel: "Connect Claude Code",
    signInLabel: "Sign in to connect Claude Code",
    configPath: "~/.claude.json",
  },
  {
    id: "codex",
    tabLabel: "Codex",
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
        <div className="text-[10px] uppercase tracking-[1px] text-[var(--text-secondary)]">
          {label}
        </div>
        <StudioButton
          type="button"
          variant="secondary"
          className="h-6 shrink-0 px-2 text-[10px]"
          onClick={onCopy}
          disabled={!value}
        >
          {copied ? "Copied" : "Copy"}
        </StudioButton>
      </div>
      <pre
        className={
          accent
            ? "max-h-24 overflow-auto rounded-[2px] border border-[#4B57DB] bg-[var(--inspector-control-bg)] px-2 py-1.5 font-mono text-[10px] leading-relaxed text-[var(--inspector-control-text)] whitespace-pre-wrap break-all"
            : "max-h-28 overflow-auto rounded-[2px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 py-1.5 font-mono text-[10px] leading-relaxed text-[var(--inspector-control-text)] whitespace-pre-wrap"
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

  const [selectedClient, setSelectedClient] = React.useState<AgentClientTab>("gemini");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [plaintext, setPlaintext] = React.useState<string | null>(null);
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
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
  const antigravityMcpSnippet = plaintext
    ? formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, plaintext))
    : "";
  const cursorSymlink = buildCursorPluginSymlinkCommand();
  const cursorCopy = buildCursorPluginCopyCommand();
  const cursorInstall = buildCursorPluginInstallScript(plaintext);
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
        className="mb-2 flex flex-wrap gap-1 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-surface)] p-1"
      >
        {AGENT_CLIENTS.map((client) => {
          const active = client.id === activeClient.id;
          return (
            <button
              key={client.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedClient(client.id)}
              className={
                active
                  ? "flex-1 rounded-[2px] bg-[#4B57DB] px-1.5 py-1 text-[10px] font-medium text-white transition-colors"
                  : "flex-1 rounded-[2px] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--inspector-control-bg)] hover:text-[var(--text-primary)]"
              }
            >
              {client.tabLabel}
            </button>
          );
        })}
      </div>

      {!currentUser ? (
        <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          Sign in to mint a project-bound token and copy ready-to-paste MCP setup for {activeClient.tokenName}.
        </p>
      ) : !displayId ? (
        <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          This project is not synced yet — create or reopen it while signed in, then connect {activeClient.tokenName}.
        </p>
      ) : (
        <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          One click mints a project-bound token for{" "}
          <span className="font-medium text-[var(--text-primary)]">{activeClient.tokenName}</span>{" "}
          and generates config for{" "}
          <code className="font-mono text-[10px]">{activeClient.configPath}</code>.
        </p>
      )}

      {!currentUser ? (
        <a
          href={loginHref}
          className="mt-2 inline-flex rounded-[4px] bg-[#4B57DB] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#3D49C7]"
        >
          {activeClient.signInLabel}
        </a>
      ) : (
        <StudioButton
          type="button"
          variant="primary"
          className="mt-2 h-8 w-full px-3 text-[12px]"
          onClick={() => void handleConnect()}
          disabled={!canConnect || busy}
        >
          {busy
            ? "Connecting…"
            : plaintext
              ? "Generate another token"
              : activeClient.connectLabel}
        </StudioButton>
      )}

      {error && <p className="mt-2 text-[11px] text-red-500">{error}</p>}

      {plaintext && (
        <div className="mt-3">
          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            Copy this token now. It cannot be shown again. It expires in 90 days.
          </p>
          <CopyRow
            label="Token"
            value={plaintext}
            copied={copiedKey === "token"}
            onCopy={() => void copyValue("token", plaintext)}
            accent
          />

          <CopyRow
            label="One-command connect CLI"
            value={connectCliCommand}
            copied={copiedKey === "cli"}
            onCopy={() => void copyValue("cli", connectCliCommand)}
          />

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
              label="~/.gemini/antigravity/mcp_config.json"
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
              label="~/.claude.json (or .mcp.json)"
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

      <a
        href="/settings"
        className="mt-2 inline-flex text-[11px] text-[#4B57DB] hover:underline"
      >
        Manage tokens in Settings
      </a>
    </InspectorSection>
  );
}
