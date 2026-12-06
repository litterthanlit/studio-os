"use client";

import * as React from "react";
import { Check, ChevronDown, Copy, KeyRound, Terminal } from "lucide-react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ANTIGRAVITY_CONFIG_PATH,
  ANTIGRAVITY_MCP_CLI_MIN_VERSION,
  ANTIGRAVITY_OAUTH_HINT,
  CLAUDE_CODE_OAUTH_HINT,
  CODEX_CONFIG_PATH,
  CURSOR_CONNECT_TOKEN_NAME,
  CURSOR_MCP_CONFIG_PATH,
  CURSOR_OAUTH_HINT,
  CURSOR_PLUGIN_LOCAL_PATH,
  CURSOR_PLUGIN_SOURCE_PATH,
  STUDIO_OS_API_TOKEN_ENV,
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
  buildCodexOAuthAddCommand,
  buildCursorMcpAddCommand,
  buildCursorMcpConfig,
  buildCursorOAuthAddCommand,
  buildCursorOAuthDeepLink,
  buildCursorOAuthMcpConfig,
  formatJsonSnippet,
} from "@/lib/agent/mcp-config-snippets";
import { AgentClientLogo, type AgentLogoId } from "@/app/canvas-v1/components/AgentClientLogos";
import { summarizeAgentConnections } from "@/lib/agent/agent-connection-summary";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { cn } from "@/lib/utils";

type ClientTab = "claude" | "cursor" | "antigravity" | "codex";

const CLIENT_TABS: ReadonlyArray<{ id: ClientTab; label: string }> = [
  { id: "claude", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "antigravity", label: "Antigravity" },
  { id: "codex", label: "Codex" },
];

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

function CopyBlock({
  label,
  hint,
  value,
  clientId,
  connected,
}: {
  label: string;
  hint: string;
  value: string;
  clientId?: AgentLogoId;
  connected?: boolean;
}) {
  const [copied, setCopied] = React.useState(false);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-text-primary">
            {clientId ? (
              <AgentClientLogo clientId={clientId} size={13} connected={connected} className="shrink-0" />
            ) : null}
            <span className="truncate">{label}</span>
          </div>
          <p className="mt-0.5 text-[11px] text-text-muted">{hint}</p>
        </div>
        <button
          type="button"
          onClick={async () => {
            try {
              await copyText(value);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            } catch {
              setCopied(false);
            }
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-border bg-bg-input px-2 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary"
        >
          {copied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="max-h-44 overflow-x-auto overflow-y-auto rounded-[4px] border border-border bg-bg-input p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre">
        {value}
      </pre>
    </div>
  );
}

function CopyProjectIdButton({ projectId }: { projectId: string }) {
  const [copied, setCopied] = React.useState(false);

  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await copyText(projectId);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        } catch {
          setCopied(false);
        }
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-border bg-bg-input px-2 py-1 text-[11px] text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary"
    >
      {copied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
      <span>{copied ? "Copied" : "Copy id"}</span>
    </button>
  );
}

function ClientTabPanel({
  tabsId,
  client,
  activeClient,
  children,
}: {
  tabsId: string;
  client: ClientTab;
  activeClient: ClientTab;
  children: React.ReactNode;
}) {
  return (
    <div
      id={`${tabsId}-panel-${client}`}
      role="tabpanel"
      aria-labelledby={`${tabsId}-tab-${client}`}
      hidden={activeClient !== client}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

export function AgentConnectionsSection() {
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const tokens = useQuery(api.agentTokens.listMine, convexReady && currentUser ? {} : "skip");
  const projects = useQuery(api.projects.listMine, convexReady && currentUser ? {} : "skip");
  const createToken = useMutation(api.agentTokens.create);
  const revokeToken = useMutation(api.agentTokens.revoke);
  const grants = useQuery(api.oauth.listMyGrants, convexReady && currentUser ? {} : "skip");
  const revokeGrant = useMutation(api.oauth.revokeGrant);

  const tabsId = React.useId();
  const [activeClient, setActiveClient] = React.useState<ClientTab>("claude");
  const [showCursorManual, setShowCursorManual] = React.useState(false);
  const [showAntigravityAlt, setShowAntigravityAlt] = React.useState(false);
  const [showTokenDisclosure, setShowTokenDisclosure] = React.useState(false);
  const [showTokenSnippets, setShowTokenSnippets] = React.useState(false);
  const [showIdeCard, setShowIdeCard] = React.useState(true);

  const [name, setName] = React.useState(CURSOR_CONNECT_TOKEN_NAME);
  const [projectId, setProjectId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [issuedToken, setIssuedToken] = React.useState<{ userId: Id<"users">; value: string } | null>(null);
  const [origin, setOrigin] = React.useState("");
  const [tokenCopied, setTokenCopied] = React.useState(false);
  const [nowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const siteOrigin = origin || "https://studio-os.io";
  const mcpUrl = `${siteOrigin}/api/mcp`;
  const plaintext = issuedToken && issuedToken.userId === currentUser?._id ? issuedToken.value : null;
  const snippetToken = plaintext;

  const claudeOAuthCommand = buildClaudeCodeOAuthAddCommand(mcpUrl);
  const codexOAuthCommand = buildCodexOAuthAddCommand(mcpUrl);
  const antigravityCliCommand = buildAntigravityCliAddCommand(mcpUrl);
  const antigravityOAuthCommand = buildAntigravityOAuthAddCommand(mcpUrl);
  const antigravityOAuthSnippet = formatJsonSnippet(buildAntigravityOAuthMcpConfig(mcpUrl));
  // Wait for hydration so the deep link targets the active deployment origin.
  const cursorDeepLink = origin ? buildCursorOAuthDeepLink(mcpUrl) : null;
  const cursorOAuthCommand = buildCursorOAuthAddCommand(mcpUrl);
  const cursorOAuthSnippet = formatJsonSnippet(buildCursorOAuthMcpConfig(mcpUrl));

  const antigravityTokenCommand = snippetToken ? buildAntigravityTokenAddCommand(mcpUrl, snippetToken) : "";
  const antigravitySnippet = snippetToken
    ? formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, snippetToken))
    : "";
  const cursorAddCommand = snippetToken ? buildCursorMcpAddCommand(mcpUrl, snippetToken) : "";
  const cursorSnippet = snippetToken ? formatJsonSnippet(buildCursorMcpConfig(mcpUrl, snippetToken)) : "";
  const claudeAddCommand = snippetToken ? buildClaudeCodeAddCommand(mcpUrl, snippetToken) : "";
  const claudeSnippet = snippetToken ? formatJsonSnippet(buildClaudeCodeMcpConfig(mcpUrl, snippetToken)) : "";
  const codexAddCommand = snippetToken ? buildCodexAddCommand(mcpUrl, snippetToken) : "";
  const codexSnippet = snippetToken ? buildCodexMcpConfig(mcpUrl, snippetToken) : "";

  // Include all active OAuth grants (account-wide and project-scoped) and only personal tokens
  // that have actually been used by a client, so generating an unused token never lights up a logo.
  const connectionSummary = React.useMemo(
    () =>
      currentUser
        ? summarizeAgentConnections({
            grants,
            tokens: (tokens ?? []).filter(
              (token: { lastUsedAt?: number }) => typeof token.lastUsedAt === "number",
            ),
            includeProjectScoped: true,
            nowMs,
          })
        : null,
    [currentUser, grants, tokens, nowMs],
  );
  const connectedNames = React.useMemo(
    () => connectionSummary?.names ?? [],
    [connectionSummary],
  );
  const isClientConnected = React.useCallback(
    (id: ClientTab): boolean => {
      switch (id) {
        case "claude":
          return connectedNames.some((n) => /claude/i.test(n));
        case "cursor":
          return connectedNames.some((n) => /cursor/i.test(n));
        case "antigravity":
          return connectedNames.some((n) => /antigravity/i.test(n));
        case "codex":
          return connectedNames.some((n) => /codex|openai/i.test(n));
      }
    },
    [connectedNames],
  );

  const ideProjectId =
    projectId || (projects?.length === 1 ? projects[0]._id : "") || "<projectId>";
  const ideConfigSnippet = formatJsonSnippet({
    projectId: ideProjectId,
    origin: siteOrigin,
  });

  function handleClientTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIndex = CLIENT_TABS.length - 1;
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft":
        nextIndex = index === 0 ? lastIndex : index - 1;
        break;
      case "ArrowRight":
        nextIndex = index === lastIndex ? 0 : index + 1;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = lastIndex;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextClient = CLIENT_TABS[nextIndex].id;
    setActiveClient(nextClient);
    document.getElementById(`${tabsId}-tab-${nextClient}`)?.focus();
  }

  async function handleCreate() {
    if (!currentUser || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await createToken({
        name,
        projectId: projectId ? (projectId as Id<"projects">) : undefined,
      });
      setIssuedToken({ userId: currentUser._id, value: result.token });
      setName(CURSOR_CONNECT_TOKEN_NAME);
      setProjectId("");
      setShowTokenSnippets(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not create token";
      if (message.includes("TOKEN_LIMIT_REACHED")) {
        setError("Token limit reached. Revoke an unused token first.");
      } else if (message.includes("UNAUTHENTICATED") || message.includes("UNAUTHORIZED")) {
        setError("Sign in to generate an agent token.");
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(tokenId: Id<"agentTokens">) {
    try {
      await revokeToken({ tokenId });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke token");
    }
  }

  async function handleRevokeGrant(grantId: Id<"oauthGrants">) {
    try {
      await revokeGrant({ grantId });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke access");
    }
  }

  if (convexReady && currentUser === undefined) {
    return (
      <div className="space-y-4">
        <div className="h-36 animate-pulse rounded-[6px] border border-border bg-card-bg" />
        <div className="h-28 animate-pulse rounded-[6px] border border-border bg-card-bg" />
      </div>
    );
  }

  const signedIn = Boolean(currentUser);

  return (
    <div className="space-y-5">
      {/* ── 1. Quick Connect (4-Client Tab Bar) ── */}
      <div className="overflow-hidden rounded-[6px] border border-border bg-card-bg">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-text-primary">Quick connect</div>
              <p className="mt-0.5 text-[12px] text-text-muted">
                One link for every agent. Sign in through your browser with OAuth — no personal access token required.
              </p>
          </div>
          <span className="shrink-0 rounded-[4px] border border-border bg-bg-input px-2 py-0.5 font-mono text-[10.5px] text-text-muted">
            {mcpUrl}
          </span>
        </div>

        {/* Underline tab strip */}
        <div
          role="tablist"
          aria-label="Agent clients"
          className="flex flex-wrap items-center gap-x-1 border-y border-border bg-bg-secondary/35 px-5"
        >
          {CLIENT_TABS.map((tab, index) => {
            const active = activeClient === tab.id;
            return (
              <button
                key={tab.id}
                id={`${tabsId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`${tabsId}-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onKeyDown={(event) => handleClientTabKeyDown(event, index)}
                onClick={() => setActiveClient(tab.id)}
                className={cn(
                  "relative -mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-[12px] transition-colors",
                  active
                    ? "border-accent font-medium text-text-primary"
                    : "border-transparent text-text-muted hover:text-text-primary"
                )}
              >
                <AgentClientLogo clientId={tab.id} size={13} connected={isClientConnected(tab.id)} className="shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Active client panel */}
        <div className="grid grid-cols-1 gap-4 px-5 py-4">
          <ClientTabPanel tabsId={tabsId} client="claude" activeClient={activeClient}>
            <CopyBlock
              clientId="claude"
              connected={isClientConnected("claude")}
              label="Claude Code — browser sign-in"
              hint={CLAUDE_CODE_OAUTH_HINT}
              value={claudeOAuthCommand}
            />
          </ClientTabPanel>

          <ClientTabPanel tabsId={tabsId} client="cursor" activeClient={activeClient}>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-text-primary">
                    <AgentClientLogo clientId="cursor" size={14} connected={isClientConnected("cursor")} className="shrink-0" />
                    <span>Cursor — 1-click install</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-text-muted">
                    Opens Cursor with Studio OS pre-filled, then click Connect in Tools &amp; MCP to sign in.
                  </p>
                </div>
                {cursorDeepLink ? (
                  <a
                    href={cursorDeepLink}
                    className="inline-flex shrink-0 items-center rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                  >
                    Open in Cursor
                  </a>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => setShowCursorManual((prev) => !prev)}
                aria-expanded={showCursorManual}
                className="inline-flex items-center gap-1.5 text-[11.5px] text-text-muted transition-colors hover:text-text-primary"
              >
                <ChevronDown
                  size={13}
                  className={cn("transition-transform duration-150", showCursorManual && "rotate-180")}
                />
                <span>Manual terminal &amp; JSON config</span>
              </button>

              {showCursorManual ? (
                <div className="space-y-4 border-t border-border pt-3">
                  <CopyBlock
                    clientId="cursor"
                    label="Cursor — terminal fallback"
                    hint={`Merges studio-os into ${CURSOR_MCP_CONFIG_PATH}. ${CURSOR_OAUTH_HINT}`}
                    value={cursorOAuthCommand}
                  />
                  <CopyBlock
                    clientId="cursor"
                    label={`Cursor — ${CURSOR_MCP_CONFIG_PATH}`}
                    hint={`Zero-token OAuth entry for ${CURSOR_MCP_CONFIG_PATH}. Studio OS contributors can also link ${CURSOR_PLUGIN_SOURCE_PATH} to ${CURSOR_PLUGIN_LOCAL_PATH} with ${STUDIO_OS_API_TOKEN_ENV}.`}
                    value={cursorOAuthSnippet}
                  />
                </div>
              ) : null}
            </div>
          </ClientTabPanel>

          <ClientTabPanel tabsId={tabsId} client="antigravity" activeClient={activeClient}>
            <div className="space-y-3">
              <CopyBlock
                clientId="antigravity"
                label="Antigravity — one-command setup (agy CLI)"
                hint={`Requires agy ${ANTIGRAVITY_MCP_CLI_MIN_VERSION} or later. ${ANTIGRAVITY_OAUTH_HINT}`}
                value={antigravityCliCommand}
              />

              <button
                type="button"
                onClick={() => setShowAntigravityAlt((prev) => !prev)}
                aria-expanded={showAntigravityAlt}
                className="inline-flex items-center gap-1.5 text-[11.5px] text-text-muted transition-colors hover:text-text-primary"
              >
                <ChevronDown
                  size={13}
                  className={cn("transition-transform duration-150", showAntigravityAlt && "rotate-180")}
                />
                <span>Config-file &amp; raw JSON fallback</span>
              </button>

              {showAntigravityAlt ? (
                <div className="space-y-4 border-t border-border pt-3">
                  <CopyBlock
                    clientId="antigravity"
                    label="Antigravity — config-file setup"
                    hint={`Use Node.js for older CLI versions or to update an existing Studio OS entry in ${ANTIGRAVITY_CONFIG_PATH}.`}
                    value={antigravityOAuthCommand}
                  />
                  <CopyBlock
                    clientId="antigravity"
                    label={`Antigravity — ${ANTIGRAVITY_CONFIG_PATH}`}
                    hint="Or merge into Manage MCP Servers → View raw config."
                    value={antigravityOAuthSnippet}
                  />
                </div>
              ) : null}
            </div>
          </ClientTabPanel>

          <ClientTabPanel tabsId={tabsId} client="codex" activeClient={activeClient}>
            <div className="space-y-4">
              <CopyBlock
                clientId="codex"
                connected={isClientConnected("codex")}
                label="Codex — browser sign-in"
                hint="Run in terminal, then press Allow when Studio OS opens in your browser."
                value={codexOAuthCommand}
              />
              {snippetToken ? (
                <CopyBlock
                  clientId="codex"
                  connected={isClientConnected("codex")}
                  label={`Codex — ${CODEX_CONFIG_PATH}`}
                  hint="Append or update [mcp_servers.studio-os] in ~/.codex/config.toml."
                  value={codexSnippet}
                />
              ) : null}
            </div>
          </ClientTabPanel>

          {snippetToken ? (
            <div className="border-t border-border pt-3">
              <button
                type="button"
                onClick={() => setShowTokenSnippets((prev) => !prev)}
                aria-expanded={showTokenSnippets}
                className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-text-secondary transition-colors hover:text-text-primary"
              >
                <ChevronDown
                  size={13}
                  className={cn("transition-transform duration-150", showTokenSnippets && "rotate-180")}
                />
                <span>Token-based setup (Codex &amp; headless fallbacks)</span>
              </button>

              {showTokenSnippets ? (
                <div className="mt-3 space-y-4">
                  <CopyBlock
                    clientId="codex"
                    label="Codex — one-command setup"
                    hint={`Updates [mcp_servers.studio-os] in ${CODEX_CONFIG_PATH}.`}
                    value={codexAddCommand}
                  />
                  <CopyBlock
                    clientId="cursor"
                    label="Cursor (token fallback) — one-command setup"
                    hint={`Merges token header into ${CURSOR_MCP_CONFIG_PATH}.`}
                    value={cursorAddCommand}
                  />
                  <CopyBlock
                    clientId="cursor"
                    label={`Cursor (token fallback) — ${CURSOR_MCP_CONFIG_PATH}`}
                    hint="Merge mcpServers.studio-os into ~/.cursor/mcp.json."
                    value={cursorSnippet}
                  />
                  <CopyBlock
                    clientId="claude"
                    label="Claude Code (token fallback)"
                    hint='Registers studio-os at user scope with Authorization header.'
                    value={claudeAddCommand}
                  />
                  <CopyBlock
                    clientId="claude"
                    label="Claude Code — .mcp.json"
                    hint='Must include "type": "http" or Claude treats it as stdio.'
                    value={claudeSnippet}
                  />
                  <CopyBlock
                    clientId="antigravity"
                    label="Antigravity (token fallback)"
                    hint={`Merges token header into ${ANTIGRAVITY_CONFIG_PATH} for headless environments.`}
                    value={antigravityTokenCommand}
                  />
                  <CopyBlock
                    clientId="antigravity"
                    label={`Antigravity (token fallback) — ${ANTIGRAVITY_CONFIG_PATH}`}
                    hint="Raw config fallback for CLI-only environments without browser sign-in."
                    value={antigravitySnippet}
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-[11.5px] text-text-muted">
              Generate a token to copy Claude and Codex snippets and headless token fallbacks. Placeholder tokens are not shown.
            </p>
          )}
        </div>
      </div>

      {/* ── 2. Signed-in Agents & Personal Access Tokens ── */}
      <div className="overflow-hidden rounded-[6px] border border-border bg-card-bg divide-y divide-border">
        {!signedIn ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-text-primary">
                Agent grants &amp; personal tokens
              </div>
              <p className="mt-0.5 text-[12px] text-text-muted">
                Sign in to generate a personal token and inspect signed-in agent sessions.
              </p>
            </div>
            <a
              href="/auth/login?next=%2Fsettings%3Ftab%3Dagents"
              className="shrink-0 rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
            >
              Sign in
            </a>
          </div>
        ) : (
          <>
            {/* Signed-in OAuth agents */}
            <div className="px-5 py-4 space-y-2.5">
              <div className="mono-kicker">Signed-in agents</div>
              {(grants ?? []).length === 0 ? (
                <p className="text-[12px] text-text-muted">
                  No agent has signed in through browser OAuth yet.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-[4px] border border-border bg-bg-input">
                  {(grants ?? []).map(
                    (grant: {
                      _id: Id<"oauthGrants">;
                      clientName: string;
                      projectId?: string;
                      createdAt: number;
                      lastUsedAt?: number;
                    }) => {
                      const bound = (projects ?? []).find(
                        (project: { _id: string }) => project._id === grant.projectId
                      );
                      const lastUsed = grant.lastUsedAt
                        ? `Last used ${new Date(grant.lastUsedAt).toLocaleDateString()}`
                        : "Not used yet";
                      return (
                        <li
                          key={grant._id}
                          className="flex items-center justify-between gap-3 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[12.5px] font-medium text-text-primary">
                              {grant.clientName}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-text-muted">
                              {bound ? bound.name : grant.projectId ? "one project" : "all projects"} ·{" "}
                              {lastUsed}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRevokeGrant(grant._id)}
                            className="shrink-0 rounded-[4px] border border-border px-2.5 py-1 text-[11.5px] text-red-500 transition-colors hover:border-red-500/40 hover:bg-red-500/5 hover:text-red-600"
                          >
                            Revoke
                          </button>
                        </li>
                      );
                    }
                  )}
                </ul>
              )}
            </div>

            {/* Personal access tokens under "Use a token instead" disclosure */}
            <div className="px-5 py-4 space-y-3">
              <button
                type="button"
                onClick={() => setShowTokenDisclosure((prev) => !prev)}
                aria-expanded={showTokenDisclosure}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
              >
                <div className="flex items-center gap-2">
                  <KeyRound size={14} strokeWidth={1.6} className="shrink-0 text-accent" />
                  <div>
                    <div className="text-[13px] font-medium text-text-primary">
                      Use a token instead
                    </div>
                    <p className="text-[11.5px] text-text-muted">
                      Personal access tokens for headless or CI environments{(tokens ?? []).length > 0 ? ` · ${(tokens ?? []).length} active` : ""}.
                    </p>
                  </div>
                </div>
                <ChevronDown
                  size={14}
                  className={cn(
                    "shrink-0 text-text-muted transition-transform duration-150",
                    showTokenDisclosure && "rotate-180",
                  )}
                />
              </button>

              {showTokenDisclosure ? (
                <div className="space-y-4 border-t border-border pt-3">
                  <p className="text-[11.5px] text-text-muted">
                    Tokens are shown once and expire after 90 days. Binding to a project skips{" "}
                    <code className="font-mono text-[10.5px]">projectId</code> on tool calls.
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="Token name"
                      aria-label="Token name"
                      className="min-w-[150px] flex-1 rounded-[4px] border border-border bg-bg-input px-3 py-1.5 text-[12.5px] text-text-primary outline-none transition-colors focus:border-border-hover focus:ring-2 focus:ring-accent-light/40"
                    />
                    <select
                      value={projectId}
                      onChange={(event) => setProjectId(event.target.value)}
                      aria-label="Project scope"
                      className="min-w-[170px] rounded-[4px] border border-border bg-bg-input px-3 py-1.5 text-[12.5px] text-text-primary outline-none transition-colors focus:border-border-hover focus:ring-2 focus:ring-accent-light/40"
                    >
                      <option value="">All projects</option>
                      {(projects ?? []).map((project: { _id: string; name: string; slug: string }) => (
                        <option key={project._id} value={project._id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleCreate()}
                      disabled={busy}
                      className="shrink-0 rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                    >
                      {busy ? "Generating…" : "Generate token"}
                    </button>
                  </div>

                  {error ? <p className="text-[12px] text-red-500">{error}</p> : null}

                  {plaintext ? (
                    <div className="space-y-2 rounded-[4px] border border-accent/40 bg-accent-subtle/40 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-text-primary">
                          New token — copy now (shown once)
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await copyText(plaintext);
                              setTokenCopied(true);
                              window.setTimeout(() => setTokenCopied(false), 1400);
                            } catch {
                              setTokenCopied(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-[4px] border border-border bg-bg-input px-2 py-1 text-[11px] font-medium text-text-primary transition-colors hover:border-border-hover"
                        >
                          {tokenCopied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
                          <span>{tokenCopied ? "Copied" : "Copy"}</span>
                        </button>
                      </div>
                      <pre className="overflow-x-auto rounded-[4px] border border-border bg-bg-input p-2.5 font-mono text-[11px] text-text-primary whitespace-pre">
                        {plaintext}
                      </pre>
                      <p className="text-[11px] text-text-muted">
                        Optional environment variable:{" "}
                        <code className="font-mono text-[10.5px]">{STUDIO_OS_API_TOKEN_ENV}</code>
                      </p>
                    </div>
                  ) : null}

                  <div className="space-y-2.5">
                    <div className="mono-kicker">Active tokens</div>
                    {(tokens ?? []).length === 0 ? (
                      <p className="text-[12px] text-text-muted">No personal tokens generated yet.</p>
                    ) : (
                      <ul className="divide-y divide-border rounded-[4px] border border-border bg-bg-input">
                        {(tokens ?? []).map(
                          (token: {
                            _id: Id<"agentTokens">;
                            name: string;
                            prefix: string;
                            projectId?: string;
                            createdAt: number;
                            lastUsedAt?: number;
                            expiresAt?: number;
                          }) => {
                            const bound = (projects ?? []).find(
                              (project: { _id: string }) => project._id === token.projectId
                            );
                            const expiryText =
                              token.expiresAt == null
                                ? " · No expiry"
                                : token.expiresAt > nowMs
                                  ? ` · Expires ${new Date(token.expiresAt).toLocaleDateString()}`
                                  : ` · Expired ${new Date(token.expiresAt).toLocaleDateString()}`;
                            return (
                              <li
                                key={token._id}
                                className="flex items-center justify-between gap-3 px-3 py-2.5"
                              >
                                <div className="min-w-0">
                                  <div className="text-[12.5px] font-medium text-text-primary">
                                    {token.name}
                                  </div>
                                  <div className="mt-0.5 font-mono text-[11px] text-text-muted">
                                    {token.prefix}…{bound ? ` · ${bound.name}` : " · all projects"}
                                    {expiryText}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void handleRevoke(token._id)}
                                  className="shrink-0 rounded-[4px] border border-border px-2.5 py-1 text-[11.5px] text-red-500 transition-colors hover:border-red-500/40 hover:bg-red-500/5 hover:text-red-600"
                                >
                                  Revoke
                                </button>
                              </li>
                            );
                          }
                        )}
                      </ul>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>

      {/* ── 3. IDE Extension & Project IDs ── */}
      <div className="overflow-hidden rounded-[6px] border border-border bg-card-bg divide-y divide-border">
        <div className="px-5 py-4 space-y-3">
          <button
            type="button"
            onClick={() => setShowIdeCard((prev) => !prev)}
            aria-expanded={showIdeCard}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-[4px] border border-border bg-bg-secondary text-accent">
                <Terminal size={14} strokeWidth={1.6} />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-text-primary">
                  Open canvas inside IDE &amp; MCP Apps
                </div>
                <p className="text-[11.5px] text-text-muted">
                  Cursor · Antigravity IDE · VS Code (<code className="font-mono text-[10.5px]">.studio-os.json</code>)
                </p>
              </div>
            </div>
            <ChevronDown
              size={14}
              className={cn(
                "shrink-0 text-text-muted transition-transform duration-150",
                showIdeCard && "rotate-180"
              )}
            />
          </button>

          {showIdeCard ? (
            <div className="space-y-4 border-t border-border pt-3">
              <p className="text-[12px] text-text-secondary">
                Open Studio OS right beside your code in Cursor, Antigravity IDE, and VS Code using
                the <span className="font-medium text-text-primary">Studio OS Canvas</span>{" "}
                extension (<code className="font-mono text-[10.5px]">studioOs.openCanvas</code> /{" "}
                <code className="font-mono text-[10.5px]">.studio-os.json</code> auto-bind).
                Compatible agent chats also render interactive canvases inline via MCP Apps (
                <code className="font-mono text-[10.5px]">open_canvas</code> and{" "}
                <code className="font-mono text-[10.5px]">present_visual_options</code>).
              </p>
              <CopyBlock
                label="Command Palette"
                hint="Run in Cursor, Antigravity IDE, or VS Code after installing the Studio OS Canvas extension."
                value="Studio OS: Open Canvas"
              />
              <CopyBlock
                label=".studio-os.json (workspace root)"
                hint="Auto-binds your repository to this Studio OS project without storing tokens or secrets."
                value={ideConfigSnippet}
              />
            </div>
          ) : null}
        </div>

        {signedIn ? (
          <div className="px-5 py-4 space-y-2.5">
            <div>
              <div className="text-[12.5px] font-medium text-text-primary">Convex project ids</div>
              <p className="mt-0.5 text-[11px] text-text-muted">
                Bound tokens skip this id. Unbound calls pass it explicitly.
              </p>
            </div>
            {(projects ?? []).length > 0 ? (
              <ul className="divide-y divide-border rounded-[4px] border border-border bg-bg-input">
                {(projects ?? []).map((project: { _id: string; name: string; slug: string }) => (
                  <li
                    key={project._id}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-text-primary">
                        {project.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-text-muted">
                        {project._id}
                      </div>
                    </div>
                    <CopyProjectIdButton projectId={project._id} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12px] text-text-muted">
                No Convex projects yet. Create a project while signed in to mint a project id.
              </p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
