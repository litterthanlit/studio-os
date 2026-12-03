"use client";

import * as React from "react";
import { Check, ChevronRight } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { cn } from "@/lib/utils";
import {
  ANTIGRAVITY_CONFIG_PATH,
  ANTIGRAVITY_MCP_CLI_MIN_VERSION,
  CODEX_CONFIG_PATH,
  CURSOR_CONNECT_TOKEN_NAME,
  CURSOR_MCP_CONFIG_PATH,
  buildAntigravityCliAddCommand,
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
  buildCursorOAuthDeepLink,
  buildCursorOAuthMcpConfig,
  formatJsonSnippet,
} from "@/lib/agent/mcp-config-snippets";
import { AgentClientLogo } from "./AgentClientLogos";

type AgentConnectPanelProps = {
  projectId?: string;
  agentActive?: boolean;
};

type AgentClientTab = "claude" | "cursor" | "antigravity" | "codex";

type ClientMeta = {
  id: AgentClientTab;
  label: string;
  tokenName: string;
  connectLabel: string;
  signInLabel: string;
  configPath: string;
  configLabel: string;
  supportsOAuth: boolean;
};

const CLIENT_STORAGE_KEY = "studio-os:agent-client";
const subscribeNoop = () => () => {};

const AGENT_CLIENTS: ClientMeta[] = [
  {
    id: "claude",
    label: "Claude Code",
    tokenName: "Claude Code",
    connectLabel: "Connect Claude Code",
    signInLabel: "Sign in to connect Claude Code",
    configPath: "~/.claude.json",
    configLabel: ".mcp.json",
    supportsOAuth: true,
  },
  {
    id: "cursor",
    label: "Cursor",
    tokenName: CURSOR_CONNECT_TOKEN_NAME,
    connectLabel: "Connect Cursor",
    signInLabel: "Sign in to connect Cursor",
    configPath: CURSOR_MCP_CONFIG_PATH,
    configLabel: CURSOR_MCP_CONFIG_PATH,
    supportsOAuth: true,
  },
  {
    id: "antigravity",
    label: "Antigravity",
    tokenName: "Antigravity",
    connectLabel: "Connect Antigravity",
    signInLabel: "Sign in to connect Antigravity",
    configPath: ANTIGRAVITY_CONFIG_PATH,
    configLabel: ANTIGRAVITY_CONFIG_PATH,
    supportsOAuth: true,
  },
  {
    id: "codex",
    label: "Codex",
    tokenName: "Codex",
    connectLabel: "Connect Codex",
    signInLabel: "Sign in to connect Codex",
    configPath: CODEX_CONFIG_PATH,
    configLabel: CODEX_CONFIG_PATH,
    supportsOAuth: false,
  },
];

const primaryBtnCls =
  "flex h-7 w-full cursor-pointer items-center justify-center rounded-[4px] bg-[var(--button-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--button-primary-text)] hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-50";

const inlineLinkBtnCls =
  "cursor-pointer rounded-[2px] text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-50";

function isAgentClientTab(value: string | null): value is AgentClientTab {
  return AGENT_CLIENTS.some((client) => client.id === value);
}

let memorySelectedClient: AgentClientTab = "claude";
const clientListeners = new Set<() => void>();

function readStoredClient(): AgentClientTab {
  if (typeof window === "undefined") return "claude";
  try {
    const saved = window.localStorage.getItem(CLIENT_STORAGE_KEY);
    if (isAgentClientTab(saved)) {
      memorySelectedClient = saved;
      return saved;
    }
  } catch {
    // Fall back to in-memory selection when storage is unavailable
  }
  return memorySelectedClient;
}

function writeStoredClient(next: AgentClientTab): void {
  memorySelectedClient = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(CLIENT_STORAGE_KEY, next);
    } catch {
      // Ignore storage access failures in restricted environments
    }
  }
  for (const listener of clientListeners) {
    listener();
  }
}

function subscribeStoredClient(listener: () => void): () => void {
  clientListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CLIENT_STORAGE_KEY) {
      listener();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    clientListeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function normalizeConnectionName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "Google Antigravity") return "Antigravity";
  return trimmed || "Agent";
}

function buildClientTokenCommand(
  clientId: AgentClientTab,
  mcpUrl: string,
  token: string,
): string {
  switch (clientId) {
    case "claude":
      return buildClaudeCodeAddCommand(mcpUrl, token);
    case "cursor":
      return buildCursorMcpAddCommand(mcpUrl, token);
    case "antigravity":
      return buildAntigravityTokenAddCommand(mcpUrl, token);
    case "codex":
      return buildCodexAddCommand(mcpUrl, token);
  }
}

function buildClientTokenSnippet(
  clientId: AgentClientTab,
  mcpUrl: string,
  token: string,
): string {
  switch (clientId) {
    case "claude":
      return formatJsonSnippet(buildClaudeCodeMcpConfig(mcpUrl, token));
    case "cursor":
      return formatJsonSnippet(buildCursorMcpConfig(mcpUrl, token));
    case "antigravity":
      return formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, token));
    case "codex":
      return buildCodexMcpConfig(mcpUrl, token);
  }
}

function getOAuthStepText(clientId: AgentClientTab): string {
  switch (clientId) {
    case "claude":
      return "Run in terminal, then type /mcp in Claude Code to sign in.";
    case "cursor":
      return "Confirm the install in Cursor, then click Connect in Tools & MCP. For terminal setup, open Manual config.";
    default:
      return `Run in a terminal with agy ${ANTIGRAVITY_MCP_CLI_MIN_VERSION} or later, then click Authenticate in Antigravity. For older versions or an existing Studio OS entry, use Config-file setup in Manual config.`;
  }
}

function getTokenStepText(clientId: AgentClientTab, clipboardFailed: boolean): string {
  if (clipboardFailed) {
    return "Clipboard unavailable. Select the setup command in Manual config.";
  }
  switch (clientId) {
    case "claude":
      return "Run in terminal, then type /mcp in Claude Code.";
    case "cursor":
      return "Run in terminal, then reload Cursor.";
    case "antigravity":
      return "Run in terminal, then reopen Antigravity.";
    case "codex":
      return "Run in terminal, then restart Codex.";
  }
}

function CopyRow({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span
          title={label}
          className="min-w-0 truncate font-mono text-[10px] text-[var(--text-muted)]"
        >
          {label}
        </span>
        <button
          type="button"
          className="h-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none disabled:opacity-40"
          onClick={onCopy}
          disabled={!value}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="max-h-40 overflow-x-auto overflow-y-auto rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-2 font-mono text-[10px] leading-[1.5] text-[var(--text-secondary)] whitespace-pre select-text">
        {value}
      </pre>
    </div>
  );
}

export function AgentConnectPanel({
  projectId,
  agentActive = false,
}: AgentConnectPanelProps) {
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const convexEnabled = convexReady && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(
    projectId ?? "",
    Boolean(projectId) && convexEnabled,
  );
  const grants = useQuery(api.oauth.listMyGrants, convexEnabled ? {} : "skip");
  const tokens = useQuery(api.agentTokens.listMine, convexEnabled ? {} : "skip");
  const createToken = useMutation(api.agentTokens.create);

  const [nowMs] = React.useState(() => Date.now());
  const selectedClient = React.useSyncExternalStore(
    subscribeStoredClient,
    readStoredClient,
    () => "claude" as const,
  );
  const [tokenModeByClient, setTokenModeByClient] = React.useState<
    Partial<Record<AgentClientTab, boolean>>
  >({});
  const [tokensByClient, setTokensByClient] = React.useState<
    Record<string, string | undefined>
  >({});
  const [clipboardFailedForClient, setClipboardFailedForClient] = React.useState<
    Record<string, boolean | undefined>
  >({});
  const [manualOpen, setManualOpen] = React.useState(false);
  const [ideOpen, setIdeOpen] = React.useState(false);
  const [busyClient, setBusyClient] = React.useState<AgentClientTab | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
  const [liveMessage, setLiveMessage] = React.useState("");

  const copyTimerRef = React.useRef<number | null>(null);
  const radioRefs = React.useRef<Partial<Record<AgentClientTab, HTMLButtonElement | null>>>({});

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const siteOrigin = React.useSyncExternalStore(
    subscribeNoop,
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

  const projectClientKey = `${convexProjectId ?? "local"}:${activeClient.id}`;
  const useOAuth = activeClient.supportsOAuth && !tokenModeByClient[activeClient.id];
  const activeToken = tokensByClient[projectClientKey] ?? null;
  const isBusy = busyClient === activeClient.id;
  const anyBusy = busyClient !== null;

  const oauthCommand =
    activeClient.id === "cursor"
      ? buildCursorOAuthAddCommand(mcpUrl)
      : activeClient.id === "antigravity"
        ? buildAntigravityCliAddCommand(mcpUrl)
        : buildClaudeCodeOAuthAddCommand(mcpUrl);

  const cursorDeepLink = React.useMemo(
    () => buildCursorOAuthDeepLink(mcpUrl),
    [mcpUrl],
  );
  const antigravityMergerCommand = React.useMemo(
    () => buildAntigravityOAuthAddCommand(mcpUrl),
    [mcpUrl],
  );
  const cursorOAuthSnippet = React.useMemo(
    () => formatJsonSnippet(buildCursorOAuthMcpConfig(mcpUrl)),
    [mcpUrl],
  );
  const antigravityOAuthSnippet = React.useMemo(
    () => formatJsonSnippet(buildAntigravityOAuthMcpConfig(mcpUrl)),
    [mcpUrl],
  );

  const tokenCommand = activeToken
    ? buildClientTokenCommand(activeClient.id, mcpUrl, activeToken)
    : "";
  const tokenSnippet = activeToken
    ? buildClientTokenSnippet(activeClient.id, mcpUrl, activeToken)
    : "";
  const ideProjectId = displayId || "<projectId>";
  const ideConfigSnippet = React.useMemo(
    () => formatJsonSnippet({ projectId: ideProjectId, origin: siteOrigin }),
    [ideProjectId, siteOrigin],
  );

  const connectedLabel = React.useMemo(() => {
    const matchingGrants = (grants ?? []).filter(
      (g) => !g.projectId || (Boolean(convexProjectId) && g.projectId === convexProjectId),
    );
    const matchingTokens = (tokens ?? []).filter(
      (t) =>
        (!t.projectId || (Boolean(convexProjectId) && t.projectId === convexProjectId)) &&
        (t.expiresAt == null || t.expiresAt > nowMs),
    );
    const total = matchingGrants.length + matchingTokens.length;
    if (total === 0) return null;

    const seen = new Set<string>();
    const names: string[] = [];
    for (const grant of matchingGrants) {
      const label = normalizeConnectionName(grant.clientName);
      if (!seen.has(label)) {
        seen.add(label);
        names.push(label);
      }
    }
    for (const token of matchingTokens) {
      const label = normalizeConnectionName(token.name);
      if (!seen.has(label)) {
        seen.add(label);
        names.push(label);
      }
    }

    if (names.length === 1) {
      return `Connected · ${names[0]}`;
    }
    return `${names.length} agents connected`;
  }, [grants, tokens, convexProjectId, nowMs]);

  const statusText = agentActive ? "Agent active on canvas" : connectedLabel;

  function clearCopyFeedback() {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedKey(null);
    setLiveMessage("");
  }

  function selectClient(clientId: AgentClientTab) {
    setError(null);
    clearCopyFeedback();
    writeStoredClient(clientId);
  }

  function handleRadioKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (index + 1) % AGENT_CLIENTS.length;
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = (index - 1 + AGENT_CLIENTS.length) % AGENT_CLIENTS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = AGENT_CLIENTS.length - 1;
    }
    if (nextIndex === null) return;

    event.preventDefault();
    const target = AGENT_CLIENTS[nextIndex];
    selectClient(target.id);
    radioRefs.current[target.id]?.focus();
  }

  async function copyValue(
    key: string,
    value: string,
    expectedClientId?: AgentClientTab,
  ): Promise<boolean> {
    if (!value) return false;
    try {
      await navigator.clipboard.writeText(value);
      if (expectedClientId && readStoredClient() !== expectedClientId) {
        return true;
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopiedKey(key);
      setLiveMessage("Copied to clipboard");
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
        setLiveMessage("");
        copyTimerRef.current = null;
      }, 1600);
      return true;
    } catch {
      if (!expectedClientId || readStoredClient() === expectedClientId) {
        clearCopyFeedback();
      }
      return false;
    }
  }

  async function handleConnect() {
    if (!canConnect || anyBusy || !convexProjectId) return;
    const targetClient = activeClient;
    const targetScopeKey = `${convexProjectId}:${targetClient.id}`;
    setBusyClient(targetClient.id);
    setError(null);
    try {
      const result = await createToken({
        name: targetClient.tokenName,
        projectId: convexProjectId,
      });
      setTokensByClient((prev) => ({ ...prev, [targetScopeKey]: result.token }));
      const cmd = buildClientTokenCommand(targetClient.id, mcpUrl, result.token);
      const ok = await copyValue(
        `${targetClient.id}:primary-token`,
        cmd,
        targetClient.id,
      );
      setClipboardFailedForClient((prev) => ({ ...prev, [targetScopeKey]: !ok }));
      if (!ok && readStoredClient() === targetClient.id) {
        setManualOpen(true);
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
      setBusyClient(null);
    }
  }

  const primaryOAuthCopyKey = `${activeClient.id}:primary-oauth`;
  const primaryTokenCopyKey = `${activeClient.id}:primary-token`;
  const hasReadyProjectToken = canConnect && Boolean(activeToken);
  const setupCommand = useOAuth ? oauthCommand : hasReadyProjectToken ? tokenCommand : "";
  const setupCopyKey = useOAuth ? primaryOAuthCopyKey : primaryTokenCopyKey;
  const showSecondaryTokenLinks =
    !useOAuth && (hasReadyProjectToken || activeClient.supportsOAuth);

  return (
    <div className="flex flex-col gap-3 p-3">
      {statusText && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2.5 py-1.5"
        >
          <span
            className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
            aria-hidden="true"
          />
          <span
            title={statusText}
            className="min-w-0 truncate text-[11px] font-medium text-[var(--text-primary)]"
          >
            {statusText}
          </span>
        </div>
      )}

      <div
        role="radiogroup"
        aria-label="Coding agent"
        className="flex flex-col gap-[2px] rounded-[6px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-[2px]"
      >
        {AGENT_CLIENTS.map((client, index) => {
          const active = client.id === activeClient.id;
          return (
            <button
              key={client.id}
              ref={(el) => {
                radioRefs.current[client.id] = el;
              }}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              onClick={() => selectClient(client.id)}
              onKeyDown={(e) => handleRadioKeyDown(e, index)}
              className={cn(
                "flex h-7 w-full cursor-pointer items-center justify-between rounded-[4px] px-2 text-[11px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
                active
                  ? "bg-[var(--seg-active-bg)] font-medium text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <AgentClientLogo
                  clientId={client.id}
                  size={15}
                  className={cn(
                    "shrink-0",
                    active ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]",
                  )}
                />
                <span className="truncate">{client.label}</span>
              </span>
              {active && (
                <Check
                  size={11}
                  strokeWidth={2}
                  className="shrink-0 text-[var(--accent-text)]"
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="space-y-2">
        {useOAuth ? (
          <>
            {activeClient.id === "cursor" ? (
              <a href={cursorDeepLink} className={primaryBtnCls}>
                Open in Cursor
              </a>
            ) : (
              <button
                type="button"
                className={primaryBtnCls}
                onClick={() => {
                  const clientId = activeClient.id;
                  void copyValue(primaryOAuthCopyKey, oauthCommand, clientId).then((ok) => {
                    if (!ok && readStoredClient() === clientId) {
                      setManualOpen(true);
                    }
                  });
                }}
              >
                {copiedKey === primaryOAuthCopyKey
                  ? "Copied — paste in terminal"
                  : "Copy setup command"}
              </button>
            )}
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              {getOAuthStepText(activeClient.id)}
            </p>
          </>
        ) : convexReady && currentUser === undefined ? (
          <button type="button" className={primaryBtnCls} disabled>
            Checking account…
          </button>
        ) : !currentUser ? (
          <>
            <a
              href={loginHref}
              className="flex h-7 w-full items-center justify-center rounded-[4px] bg-[var(--button-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--button-primary-text)] hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            >
              {activeClient.signInLabel}
            </a>
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              Sign in to create a project token and copy the setup command.
            </p>
          </>
        ) : !displayId ? (
          <>
            <button type="button" className={primaryBtnCls} disabled>
              {activeClient.connectLabel}
            </button>
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              Reopen this project while signed in to sync it first.
            </p>
          </>
        ) : !activeToken ? (
          <>
            <button
              type="button"
              className={primaryBtnCls}
              onClick={() => void handleConnect()}
              disabled={anyBusy}
            >
              {isBusy ? "Connecting…" : activeClient.connectLabel}
            </button>
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              Creates a project token and copies the terminal setup command.
            </p>
          </>
        ) : (
          <>
            <button
              type="button"
              className={primaryBtnCls}
              onClick={() => {
                const clientId = activeClient.id;
                const scopeKey = projectClientKey;
                setClipboardFailedForClient((prev) => ({ ...prev, [scopeKey]: false }));
                void copyValue(primaryTokenCopyKey, tokenCommand, clientId).then((ok) => {
                  if (!ok) {
                    setClipboardFailedForClient((prev) => ({ ...prev, [scopeKey]: true }));
                    if (readStoredClient() === clientId) {
                      setManualOpen(true);
                    }
                  }
                });
              }}
            >
              {copiedKey === primaryTokenCopyKey
                ? "Copied — paste in terminal"
                : "Copy setup command"}
            </button>
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              {getTokenStepText(
                activeClient.id,
                Boolean(clipboardFailedForClient[projectClientKey]),
              )}
            </p>
          </>
        )}

        {showSecondaryTokenLinks && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {hasReadyProjectToken && (
              <button
                type="button"
                className={inlineLinkBtnCls}
                disabled={anyBusy}
                onClick={() => void handleConnect()}
              >
                New token
              </button>
            )}
            {activeClient.supportsOAuth && (
              <button
                type="button"
                className={inlineLinkBtnCls}
                onClick={() => {
                  setError(null);
                  clearCopyFeedback();
                  setTokenModeByClient((prev) => ({ ...prev, [activeClient.id]: false }));
                }}
              >
                Use browser sign-in
              </button>
            )}
          </div>
        )}

        {!useOAuth && error && (
          <p role="alert" className="text-[11px] text-[var(--destructive)]">
            {error}
          </p>
        )}
      </div>

      <div className="border-t border-[var(--inspector-border)] pt-2.5">
        <div className="space-y-2 rounded-[6px] border border-[var(--dock-border)] bg-[var(--inspector-bg)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="mono-kicker text-[9.5px] tracking-[0.12em]">
              IDE &amp; MCP Apps
            </span>
            <button
              type="button"
              aria-expanded={ideOpen}
              aria-controls="agent-ide-canvas"
              onClick={() => setIdeOpen((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            >
              <span>{ideOpen ? "Hide" : "Setup"}</span>
              <ChevronRight
                size={11}
                strokeWidth={1.5}
                className={cn("transition-transform duration-150", ideOpen && "rotate-90")}
                aria-hidden="true"
              />
            </button>
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-primary)]">
              <span
                className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                aria-hidden="true"
              />
              <span>Open canvas inside IDE</span>
            </div>
            <p className="mt-1 text-[10.5px] leading-[1.45] text-[var(--text-secondary)]">
              Open side-by-side in Cursor, Antigravity IDE, and VS Code with the{" "}
              <span className="font-medium text-[var(--text-primary)]">Studio OS Canvas</span>{" "}
              extension (<code className="font-mono text-[10px]">studioOs.openCanvas</code> /{" "}
              <code className="font-mono text-[10px]">.studio-os.json</code> auto-bind), or inline
              in chat via MCP Apps (<code className="font-mono text-[10px]">open_canvas</code> /{" "}
              <code className="font-mono text-[10px]">present_visual_options</code>).
            </p>
          </div>
          {ideOpen && (
            <div
              id="agent-ide-canvas"
              className="space-y-2 border-t border-[var(--inspector-border)] pt-2"
            >
              <CopyRow
                label="Command Palette"
                value="Studio OS: Open Canvas"
                copied={copiedKey === "ide:command"}
                onCopy={() => void copyValue("ide:command", "Studio OS: Open Canvas")}
              />
              <CopyRow
                label=".studio-os.json"
                value={ideConfigSnippet}
                copied={copiedKey === "ide:config"}
                onCopy={() => void copyValue("ide:config", ideConfigSnippet)}
              />
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-[var(--inspector-border)] pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-expanded={manualOpen}
            aria-controls="agent-manual-config"
            onClick={() => setManualOpen((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          >
            <ChevronRight
              size={11}
              strokeWidth={1.5}
              className={cn("transition-transform duration-150", manualOpen && "rotate-90")}
              aria-hidden="true"
            />
            <span>Manual config</span>
          </button>
          <a
            href="/settings"
            className="rounded-[2px] text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          >
            Settings
          </a>
        </div>

        {manualOpen && (
          <div id="agent-manual-config" className="mt-2.5 space-y-2.5">
            {setupCommand && (
              <CopyRow
                label={useOAuth && activeClient.id === "cursor" ? "Terminal setup" : "Setup command"}
                value={setupCommand}
                copied={copiedKey === setupCopyKey}
                onCopy={() => void copyValue(setupCopyKey, setupCommand, activeClient.id)}
              />
            )}
            {useOAuth ? (
              <>
                {activeClient.id === "claude" && (
                  <div>
                    <CopyRow
                      label="claude.ai / Desktop URL"
                      value={mcpUrl}
                      copied={copiedKey === `${activeClient.id}:manual-url`}
                      onCopy={() =>
                        void copyValue(
                          `${activeClient.id}:manual-url`,
                          mcpUrl,
                          activeClient.id,
                        )
                      }
                    />
                    <p className="mt-1 text-[10.5px] leading-[1.4] text-[var(--text-muted)]">
                      Settings → Connectors → Add custom connector.
                    </p>
                  </div>
                )}
                {activeClient.id === "cursor" && (
                  <CopyRow
                    label={CURSOR_MCP_CONFIG_PATH}
                    value={cursorOAuthSnippet}
                    copied={copiedKey === `${activeClient.id}:manual-oauth-config`}
                    onCopy={() =>
                      void copyValue(
                        `${activeClient.id}:manual-oauth-config`,
                        cursorOAuthSnippet,
                        activeClient.id,
                      )
                    }
                  />
                )}
                {activeClient.id === "antigravity" && (
                  <>
                    <CopyRow
                      label="Config-file setup"
                      value={antigravityMergerCommand}
                      copied={copiedKey === `${activeClient.id}:manual-merger`}
                      onCopy={() =>
                        void copyValue(
                          `${activeClient.id}:manual-merger`,
                          antigravityMergerCommand,
                          activeClient.id,
                        )
                      }
                    />
                    <CopyRow
                      label={ANTIGRAVITY_CONFIG_PATH}
                      value={antigravityOAuthSnippet}
                      copied={copiedKey === `${activeClient.id}:manual-oauth-config`}
                      onCopy={() =>
                        void copyValue(
                          `${activeClient.id}:manual-oauth-config`,
                          antigravityOAuthSnippet,
                          activeClient.id,
                        )
                      }
                    />
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    clearCopyFeedback();
                    setTokenModeByClient((prev) => ({ ...prev, [activeClient.id]: true }));
                    setManualOpen(false);
                  }}
                  className={cn("block", inlineLinkBtnCls)}
                >
                  Use a token instead
                </button>
              </>
            ) : hasReadyProjectToken && activeToken ? (
              <>
                <CopyRow
                  label={activeClient.configLabel}
                  value={tokenSnippet}
                  copied={copiedKey === `${activeClient.id}:manual-config`}
                  onCopy={() =>
                    void copyValue(
                      `${activeClient.id}:manual-config`,
                      tokenSnippet,
                      activeClient.id,
                    )
                  }
                />
                <CopyRow
                  label="Token"
                  value={activeToken}
                  copied={copiedKey === `${activeClient.id}:manual-token`}
                  onCopy={() =>
                    void copyValue(
                      `${activeClient.id}:manual-token`,
                      activeToken,
                      activeClient.id,
                    )
                  }
                />
              </>
            ) : (
              <p className="text-[10.5px] leading-[1.45] text-[var(--text-muted)]">
                {!currentUser
                  ? "Sign in above to configure "
                  : !displayId
                    ? "Sync this project to configure "
                    : "Connect above to configure "}
                <code className="font-mono text-[10px]">{activeClient.configPath}</code>.
              </p>
            )}
          </div>
        )}
      </div>

      <span className="sr-only" role="status" aria-live="polite">
        {liveMessage}
      </span>
    </div>
  );
}
