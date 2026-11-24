"use client";

import * as React from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ANTIGRAVITY_CONFIG_PATH,
  ANTIGRAVITY_OAUTH_HINT,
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
  buildClaudeCodeMcpConfig,
  buildCodexMcpConfig,
  buildConnectCliCommand,
  buildCursorMcpConfig,
  buildCursorPluginCopyCommand,
  buildCursorPluginEnvCommand,
  buildCursorPluginInstallScript,
  buildCursorPluginSymlinkCommand,
  buildGeminiCliMcpConfig,
  buildGeminiExtensionLinkCommand,
  formatJsonSnippet,
} from "@/lib/agent/mcp-config-snippets";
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
}: {
  label: string;
  hint: string;
  value: string;
}) {
  const [copied, setCopied] = React.useState(false);

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <FieldLabel>{label}</FieldLabel>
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
      <pre className="mt-2 max-h-48 overflow-auto rounded-[4px] border border-border bg-bg-input p-3 text-[11px] leading-relaxed text-text-primary font-mono whitespace-pre-wrap">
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
  const connectCliCommand = snippetToken ? buildConnectCliCommand(snippetToken, siteOrigin) : "";
  const geminiExtensionLink = buildGeminiExtensionLinkCommand();
  const geminiSnippet = snippetToken ? formatJsonSnippet(buildGeminiCliMcpConfig(mcpUrl, snippetToken)) : "";
  const antigravityOAuthCommand = buildAntigravityOAuthAddCommand(mcpUrl);
  const antigravityOAuthSnippet = formatJsonSnippet(buildAntigravityOAuthMcpConfig(mcpUrl));
  const antigravitySnippet = snippetToken
    ? formatJsonSnippet(buildAntigravityMcpConfig(mcpUrl, snippetToken))
    : "";
  const cursorSnippet = snippetToken ? formatJsonSnippet(buildCursorMcpConfig(mcpUrl, snippetToken)) : "";
  const claudeSnippet = snippetToken ? formatJsonSnippet(buildClaudeCodeMcpConfig(mcpUrl, snippetToken)) : "";
  const codexSnippet = buildCodexMcpConfig(mcpUrl);
  const cursorSymlink = buildCursorPluginSymlinkCommand();
  const cursorCopy = buildCursorPluginCopyCommand();
  const cursorEnv = buildCursorPluginEnvCommand(snippetToken);
  const cursorInstall = buildCursorPluginInstallScript(snippetToken);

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
          Claude Code and Antigravity connect from Connect Agent on the canvas by signing in through the browser, with no token. Cursor installs from `{CURSOR_PLUGIN_SOURCE_PATH}` with `{STUDIO_OS_API_TOKEN_ENV}` (prefer Connect Cursor on the canvas for a project-bound token). Codex still uses the snippet below.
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
                className="w-40 border border-border rounded-[2px] bg-bg-input px-3 py-2 text-[13px] text-text-primary outline-none transition-colors focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
              />
              <select
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
                className="min-w-[180px] border border-border rounded-[2px] bg-bg-input px-3 py-2 text-[13px] text-text-primary outline-none transition-colors focus:border-[#D1E4FC] focus:ring-2 focus:ring-[#D1E4FC]/40"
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
            <FieldHint>Bind to a project when possible. Canvas Connect Cursor always binds to the open project.</FieldHint>
          </div>

          {error && <p className="text-[12px] text-red-600">{error}</p>}

          {(projects ?? []).length > 0 ? (
            <div>
              <FieldLabel>Convex project ids</FieldLabel>
              <FieldHint>Bound tokens skip this id. Unbound Claude/Codex calls still need it.</FieldHint>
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
              <FieldHint>Copy this now. It cannot be shown again. It expires in 90 days. Set it as `{STUDIO_OS_API_TOKEN_ENV}`.</FieldHint>
              <pre className="mt-2 overflow-auto rounded-[4px] border border-[#4B57DB] bg-white p-3 text-[11px] font-mono text-text-primary">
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
          <FieldLabel>Antigravity & Gemini CLI</FieldLabel>
          <FieldHint>
            Antigravity connects via browser sign-in (no token needed) using `{ANTIGRAVITY_CONFIG_PATH}` or the native plugin. Gemini CLI links `{GEMINI_EXTENSION_SOURCE_PATH}` with `{STUDIO_OS_API_TOKEN_ENV}`.
          </FieldHint>
        </div>
        <CopyBlock
          label="Antigravity — one-command setup (no token)"
          hint={`Adds studio-os to ${ANTIGRAVITY_CONFIG_PATH} without overwriting existing servers. ${ANTIGRAVITY_OAUTH_HINT}`}
          value={antigravityOAuthCommand}
        />
        <CopyBlock
          label={`Antigravity — ${ANTIGRAVITY_CONFIG_PATH} (no token)`}
          hint="Paste via Manage MCP Servers → View raw config, then click Authenticate in Customizations → Installed."
          value={antigravityOAuthSnippet}
        />
        <CopyBlock
          label="Antigravity plugin (adds canvas skills)"
          hint="Run from a studio-os checkout. Bundles MCP + /studio-canvas, /pull-canvas-changes, and /check-taste."
          value={ANTIGRAVITY_PLUGIN_INSTALL}
        />
        <CopyBlock
          label="Link Gemini CLI extension"
          hint={`Run from the studio-os repo root. Links ${GEMINI_EXTENSION_SOURCE_PATH} with GEMINI.md context and remote MCP.`}
          value={geminiExtensionLink}
        />
        {snippetToken ? (
          <>
            <CopyBlock
              label="Universal connect CLI"
              hint="Configures all detected agent tools (Gemini CLI, Antigravity, Cursor, Claude Code, Codex) in one step."
              value={connectCliCommand}
            />
            <CopyBlock
              label="Gemini CLI"
              hint="~/.gemini/settings.json — uses httpUrl for remote streamable HTTP MCP."
              value={geminiSnippet}
            />
            <CopyBlock
              label="Antigravity (token fallback)"
              hint={`${ANTIGRAVITY_CONFIG_PATH} — for headless or CLI-only environments without browser sign-in.`}
              value={antigravitySnippet}
            />
          </>
        ) : (
          <p className="text-[12px] text-text-muted">
            Generate a token to copy Gemini CLI, headless Antigravity, and one-command CLI snippets.
          </p>
        )}
      </div>

      <div className="space-y-4 border-t border-border pt-5">
        <div>
          <FieldLabel>Cursor</FieldLabel>
          <FieldHint>
            Local plugin only — not Marketplace. From a studio-os checkout, symlink or copy `{CURSOR_PLUGIN_SOURCE_PATH}` to `{CURSOR_PLUGIN_LOCAL_PATH}`, then set `{STUDIO_OS_API_TOKEN_ENV}`. {CURSOR_PLUGIN_RESTART_HINT}
          </FieldHint>
        </div>
        <CopyBlock
          label="Symlink plugin"
          hint={`Run from the studio-os repo root. Links ${CURSOR_PLUGIN_SOURCE_PATH} → ${CURSOR_PLUGIN_LOCAL_PATH}.`}
          value={cursorSymlink}
        />
        <CopyBlock
          label="Copy plugin"
          hint="Use this if you cannot symlink. Run from the studio-os repo root."
          value={cursorCopy}
        />
        {snippetToken ? (
          <>
            <CopyBlock
              label={`Set ${STUDIO_OS_API_TOKEN_ENV}`}
              hint="Export in your environment, or paste the token in Cursor Plugins → Configure. Never commit this value."
              value={cursorEnv}
            />
            <CopyBlock
              label="Install commands"
              hint="Symlink plus env export. Restart Cursor after running."
              value={cursorInstall}
            />
            <CopyBlock
              label="Advanced: mcp.json"
              hint="Only if you already manage ~/.cursor/mcp.json yourself. The plugin path above is the happy path."
              value={cursorSnippet}
            />
          </>
        ) : (
          <p className="text-[12px] text-text-muted">
            Generate a token (prefer project-bound) to copy the `{STUDIO_OS_API_TOKEN_ENV}` export. Or use Connect Cursor on the canvas.
          </p>
        )}
      </div>

      {snippetToken ? (
        <>
          <CopyBlock
            label="Claude Code"
            hint='Must include "type": "http" or Claude treats it as stdio.'
            value={claudeSnippet}
          />
          <CopyBlock
            label="Codex"
            hint={`~/.codex/config.toml — then export ${STUDIO_OS_API_TOKEN_ENV} with the token value.`}
            value={codexSnippet}
          />
        </>
      ) : (
        <p className="text-[12px] text-text-muted">
          Generate a token to copy Claude and Codex snippets. Placeholder tokens are not shown.
        </p>
      )}
    </div>
  );
}
