"use client";

import * as React from "react";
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
  buildCursorMcpAddCommand,
  buildCursorMcpConfig,
  buildCursorOAuthAddCommand,
  buildCursorOAuthDeepLink,
  buildCursorOAuthMcpConfig,
  formatJsonSnippet,
} from "@/lib/agent/mcp-config-snippets";
import { AgentClientLogo, type AgentLogoId } from "@/app/canvas-v1/components/AgentClientLogos";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label className="mb-1.5 block text-[12px] font-medium text-text-secondary">
      {children}
    </label>
  );
}

function FieldHint({ children }: { children: React.ReactNode }) {
  return <p className="mt-1 text-[11px] text-text-muted">{children}</p>;
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

function CopyBlock({
  label,
  hint,
  value,
  clientId,
}: {
  label: string;
  hint: string;
  value: string;
  clientId?: AgentLogoId;
}) {
  const [copied, setCopied] = React.useState(false);

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-text-secondary">
          {clientId && <AgentClientLogo clientId={clientId} size={14} className="shrink-0 text-text-primary" />}
          <span>{label}</span>
        </label>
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
          className="rounded-[4px] border border-border px-2 py-1 text-[11px] text-text-secondary transition-colors hover:border-border-hover hover:text-accent"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <FieldHint>{hint}</FieldHint>
      <pre className="mt-2 max-h-48 overflow-x-auto overflow-y-auto rounded-[4px] border border-border bg-bg-input p-3 font-mono text-[11px] leading-relaxed text-text-primary whitespace-pre">
        {value}
      </pre>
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

  const [name, setName] = React.useState(CURSOR_CONNECT_TOKEN_NAME);
  const [projectId, setProjectId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [plaintext, setPlaintext] = React.useState<string | null>(null);
  const [origin, setOrigin] = React.useState("");
  const [tokenCopied, setTokenCopied] = React.useState(false);
  const [nowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const siteOrigin = origin || "https://studio-os.io";
  const mcpUrl = `${siteOrigin}/api/mcp`;
  const snippetToken = plaintext;

  const claudeOAuthCommand = buildClaudeCodeOAuthAddCommand(mcpUrl);
  const antigravityCliCommand = buildAntigravityCliAddCommand(mcpUrl);
  const antigravityOAuthCommand = buildAntigravityOAuthAddCommand(mcpUrl);
  const antigravityOAuthSnippet = formatJsonSnippet(buildAntigravityOAuthMcpConfig(mcpUrl));
  // The native link can be followed before hydration. Wait for this deployment's origin.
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

  const ideProjectId =
    projectId || (projects?.length === 1 ? projects[0]._id : "") || "<projectId>";
  const ideConfigSnippet = formatJsonSnippet({
    projectId: ideProjectId,
    origin: siteOrigin,
  });

  async function handleCreate() {
    if (!currentUser || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await createToken({
        name,
        projectId: projectId ? (projectId as Id<"projects">) : undefined,
      });
      setPlaintext(result.token);
      setName(CURSOR_CONNECT_TOKEN_NAME);
      setProjectId("");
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
    return <p className="text-[13px] text-text-muted">Loading agent connections…</p>;
  }

  const signedIn = Boolean(currentUser);

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[13px] text-text-secondary">
          Claude Code, Antigravity, and Cursor connect with one terminal command from any folder and sign in through your browser (no token needed). Codex uses a project-bound token below.
        </p>
        <FieldHint>
          Tokens are shown once. Bound tokens skip projectId on every tool call. Revoke unused tokens here.
        </FieldHint>
      </div>

      {!signedIn && (
        <div>
          <p className="text-[13px] text-text-secondary">
            Sign in to generate a personal token and see real Convex project ids.
          </p>
          <a
            href="/auth/login?next=/settings"
            className="mt-3 inline-flex rounded-[4px] bg-button-primary-bg px-3 py-2 text-[12px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover"
          >
            Sign in
          </a>
        </div>
      )}

      {signedIn && (
        <>
          <div>
            <FieldLabel>Token name</FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="w-40 rounded-[2px] border border-border bg-bg-input px-3 py-2 text-[13px] text-text-primary outline-none transition-colors focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
              />
              <select
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
                className="min-w-[180px] rounded-[2px] border border-border bg-bg-input px-3 py-2 text-[13px] text-text-primary outline-none transition-colors focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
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
                className="rounded-[4px] bg-button-primary-bg px-3 py-2 text-[12px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover disabled:opacity-50"
              >
                {busy ? "Generating…" : "Generate token"}
              </button>
            </div>
            <FieldHint>Bind to a project when possible. Connect Agent on the canvas always binds to the open project.</FieldHint>
          </div>

          {error && <p className="text-[12px] text-red-600">{error}</p>}

          {(projects ?? []).length > 0 ? (
            <div>
              <FieldLabel>Convex project ids</FieldLabel>
              <FieldHint>Bound tokens skip this id. Unbound calls pass it explicitly.</FieldHint>
              <ul className="mt-2 divide-y divide-border rounded-[4px] border border-border">
                {(projects ?? []).map((project: { _id: string; name: string; slug: string }) => (
                  <li key={project._id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-[13px] text-text-primary">{project.name}</div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-text-muted">{project._id}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyText(project._id)}
                      className="shrink-0 rounded-[4px] border border-border px-2 py-1 text-[11px] text-text-secondary hover:border-border-hover hover:text-accent"
                    >
                      Copy id
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-[12px] text-text-muted">
              No Convex projects yet. Create a project while signed in to mint a project id.
            </p>
          )}

          {plaintext && (
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <FieldLabel>New token</FieldLabel>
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
                  className="rounded-[4px] border border-border px-2 py-1 text-[11px] text-text-secondary transition-colors hover:border-border-hover hover:text-accent"
                >
                  {tokenCopied ? "Copied" : "Copy"}
                </button>
              </div>
              <FieldHint>
                Copy this now. It cannot be shown again. It expires in 90 days. Optional env var: `{STUDIO_OS_API_TOKEN_ENV}`.
              </FieldHint>
              <pre className="mt-2 overflow-x-auto rounded-[4px] border border-[#4B57DB] bg-white p-3 font-mono text-[11px] text-text-primary whitespace-pre">
                {plaintext}
              </pre>
            </div>
          )}

          <div>
            <FieldLabel>Signed-in agents</FieldLabel>
            {(grants ?? []).length === 0 ? (
              <p className="text-[12px] text-text-muted">
                No agent has signed in yet. Agents that connect through the browser are listed here.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-[4px] border border-border">
                {(grants ?? []).map((grant: {
                  _id: Id<"oauthGrants">;
                  clientName: string;
                  projectId?: string;
                  createdAt: number;
                  lastUsedAt?: number;
                }) => {
                  const bound = (projects ?? []).find((project: { _id: string }) => project._id === grant.projectId);
                  const lastUsed = grant.lastUsedAt
                    ? `Last used ${new Date(grant.lastUsedAt).toLocaleDateString()}`
                    : "Not used yet";
                  return (
                    <li key={grant._id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] text-text-primary">{grant.clientName}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-text-muted">
                          {bound ? bound.name : grant.projectId ? "one project" : "all projects"} · {lastUsed}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeGrant(grant._id)}
                        className="shrink-0 text-[12px] text-red-500 transition-colors hover:text-red-600"
                      >
                        Revoke
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div>
            <FieldLabel>Tokens</FieldLabel>
            {(tokens ?? []).length === 0 ? (
              <p className="text-[12px] text-text-muted">No tokens yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-[4px] border border-border">
                {(tokens ?? []).map((token: {
                  _id: Id<"agentTokens">;
                  name: string;
                  prefix: string;
                  projectId?: string;
                  createdAt: number;
                  lastUsedAt?: number;
                  expiresAt?: number;
                }) => {
                  const bound = (projects ?? []).find((project: { _id: string }) => project._id === token.projectId);
                  const expiryText =
                    token.expiresAt == null
                      ? " · No expiry"
                      : token.expiresAt > nowMs
                        ? ` · Expires ${new Date(token.expiresAt).toLocaleDateString()}`
                        : ` · Expired ${new Date(token.expiresAt).toLocaleDateString()}`;
                  return (
                    <li key={token._id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-[13px] text-text-primary">{token.name}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-text-muted">
                          {token.prefix}…{bound ? ` · ${bound.name}` : " · all projects"}{expiryText}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevoke(token._id)}
                        className="shrink-0 text-[12px] text-red-500 transition-colors hover:text-red-600"
                      >
                        Revoke
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}

      <div className="space-y-4 border-t border-border pt-5">
        <div>
          <FieldLabel>Browser sign-in (no token)</FieldLabel>
          <FieldHint>
            Install directly in Cursor, or run a setup command for your client from any folder.
          </FieldHint>
        </div>
        <div>
          <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-text-secondary">
            <AgentClientLogo clientId="cursor" size={14} className="shrink-0 text-text-primary" />
            <span>Cursor — one-click install</span>
          </label>
          <FieldHint>
            Opens Cursor with Studio OS pre-filled, then click Connect in Tools &amp; MCP to sign in.
          </FieldHint>
          {cursorDeepLink && (
            <a
              href={cursorDeepLink}
              className="mt-2 inline-flex rounded-[4px] bg-button-primary-bg px-3 py-2 text-[12px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover"
            >
              Open in Cursor
            </a>
          )}
        </div>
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
        <CopyBlock
          clientId="claude"
          label="Claude Code — one-command setup"
          hint={CLAUDE_CODE_OAUTH_HINT}
          value={claudeOAuthCommand}
        />
        <CopyBlock
          clientId="antigravity"
          label="Antigravity — one-command setup (agy CLI)"
          hint={`Requires agy ${ANTIGRAVITY_MCP_CLI_MIN_VERSION} or later. ${ANTIGRAVITY_OAUTH_HINT}`}
          value={antigravityCliCommand}
        />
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

      <div className="space-y-4 border-t border-border pt-5">
        <div className="rounded-[6px] border border-border bg-card-bg p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="mono-kicker">IDE &amp; MCP Apps</span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-text-muted">
              <span className="size-1.5 rounded-full bg-[#4B57DB]" aria-hidden="true" />
              <span>Cursor · Antigravity IDE · VS Code</span>
            </span>
          </div>
          <div>
            <div className="text-[13px] font-medium text-text-primary">
              Open canvas inside IDE
            </div>
            <FieldHint>
              Open Studio OS right beside your code in Cursor, Antigravity IDE, and VS Code using the{" "}
              <span className="font-medium text-text-secondary">Studio OS Canvas</span> extension (
              <code className="font-mono text-[10.5px]">studioOs.openCanvas</code> /{" "}
              <code className="font-mono text-[10.5px]">.studio-os.json</code> auto-bind). Compatible
              agent chats also render interactive canvases inline via MCP Apps (
              <code className="font-mono text-[10.5px]">open_canvas</code> and{" "}
              <code className="font-mono text-[10.5px]">present_visual_options</code>).
            </FieldHint>
          </div>
          <div className="space-y-4 pt-1">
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
        </div>
      </div>

      <div className="space-y-4 border-t border-border pt-5">
        <div>
          <FieldLabel>Token-based setup (Codex and headless environments)</FieldLabel>
          <FieldHint>
            Safe one-line mergers update your client config without clobbering existing settings or servers.
          </FieldHint>
        </div>
        {snippetToken ? (
          <>
            <CopyBlock
              clientId="codex"
              label="Codex — one-command setup"
              hint={`Updates [mcp_servers.studio-os] in ${CODEX_CONFIG_PATH} without overwriting existing TOML tables.`}
              value={codexAddCommand}
            />
            <CopyBlock
              clientId="codex"
              label={`Codex — ${CODEX_CONFIG_PATH}`}
              hint="Append or update [mcp_servers.studio-os] in ~/.codex/config.toml."
              value={codexSnippet}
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
              hint='Registers studio-os at user scope with Authorization header (or merge into .mcp.json below).'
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
          </>
        ) : (
          <p className="text-[12px] text-text-muted">
            Generate a token to copy Claude and Codex snippets and headless token fallbacks. Placeholder tokens are not shown.
          </p>
        )}
      </div>
    </div>
  );
}
