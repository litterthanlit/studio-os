"use client";

import * as React from "react";
import { Check, Plug } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { cn } from "@/lib/utils";
import {
  AGENT_CLIENT_TABS,
  OTHER_AGENT_OPTIONS,
  connectInstructions,
  type AgentClientId,
  type OtherAgentId,
} from "@/lib/agent/connect-instructions";
import { summarizeAgentConnections } from "@/lib/agent/agent-connection-summary";
import { AgentClientLogo, type AgentLogoId } from "./AgentClientLogos";

type AgentConnectPanelProps = {
  projectId?: string;
  agentActive?: boolean;
  onClose?: () => void;
};

const CLIENT_STORAGE_KEY = "studio-os:agent-client-v2";
const PROMPT_EXAMPLE = "Open my Studio OS canvas";
const DEFAULT_ORIGIN = "https://studio-os.io";
const subscribeNoop = () => () => {};

function isAgentClientId(value: string | null): value is AgentClientId {
  return AGENT_CLIENT_TABS.some((tab) => tab.id === value);
}

let memoryClient: AgentClientId = "claude-code";
const clientListeners = new Set<() => void>();

function readStoredClient(): AgentClientId {
  if (typeof window === "undefined") return "claude-code";
  try {
    const saved = window.localStorage.getItem(CLIENT_STORAGE_KEY);
    if (isAgentClientId(saved)) {
      memoryClient = saved;
      return saved;
    }
  } catch {
    // Fall back to in-memory selection when storage is unavailable
  }
  return memoryClient;
}

function writeStoredClient(next: AgentClientId): void {
  memoryClient = next;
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

function logoIdForTab(tab: AgentClientId, other: OtherAgentId): AgentLogoId | null {
  switch (tab) {
    case "claude-code":
    case "claude-app":
      return "claude";
    case "cursor":
      return "cursor";
    case "codex":
      return "codex";
    case "other":
      if (other === "antigravity") return "antigravity";
      if (other === "gemini") return "gemini";
      return null;
  }
}

function isTabConnected(
  tab: AgentClientId,
  other: OtherAgentId,
  connectedNames: readonly string[],
): boolean {
  if (connectedNames.length === 0) return false;
  switch (tab) {
    case "claude-code":
      return connectedNames.some((n) => /claude[\s-]*code/i.test(n));
    case "claude-app":
      return connectedNames.some((n) => /claude/i.test(n) && !/claude[\s-]*code/i.test(n));
    case "cursor":
      return connectedNames.some((n) => /cursor/i.test(n));
    case "codex":
      return connectedNames.some((n) => /codex|openai/i.test(n));
    case "other":
      if (other === "antigravity") {
        return connectedNames.some((n) => /antigravity/i.test(n));
      }
      if (other === "gemini") {
        return connectedNames.some((n) => /gemini/i.test(n));
      }
      return connectedNames.some(
        (n) => !/claude|cursor|codex|openai/i.test(n),
      );
  }
}

function StepBadge({ number }: { number: number }) {
  return (
    <span
      aria-hidden="true"
      className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] font-mono text-[10px] font-medium text-[var(--text-secondary)]"
    >
      {number}
    </span>
  );
}

export function AgentConnectPanel({
  projectId,
  agentActive = false,
  onClose,
}: AgentConnectPanelProps) {
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const signedIn = convexReady && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(
    projectId ?? "",
    Boolean(projectId) && signedIn,
  );
  const grants = useQuery(api.oauth.listMyGrants, signedIn ? {} : "skip");

  const [nowMs] = React.useState(() => Date.now());
  // Drive OAuth confirmation from active OAuth grants (never unused PATs).
  // When opened outside a specific project (e.g. during repo onboarding before projectId is ready),
  // include project-scoped grants too so a consent approval immediately flips Waiting -> Connected.
  const connectionSummary = React.useMemo(
    () =>
      signedIn
        ? summarizeAgentConnections({
            grants,
            convexProjectId,
            includeProjectScoped: !projectId,
            nowMs,
          })
        : null,
    [signedIn, grants, convexProjectId, projectId, nowMs],
  );

  const selectedClient = React.useSyncExternalStore<AgentClientId>(
    subscribeStoredClient,
    readStoredClient,
    () => "claude-code",
  );
  const [otherAgent, setOtherAgent] = React.useState<OtherAgentId>("antigravity");
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);

  const browserOrigin = React.useSyncExternalStore(
    subscribeNoop,
    () => (typeof window !== "undefined" ? window.location.origin : DEFAULT_ORIGIN),
    () => DEFAULT_ORIGIN,
  );
  const mcpUrl = `${browserOrigin}/api/mcp`;

  const instruction = React.useMemo(
    () => connectInstructions(selectedClient, mcpUrl, otherAgent),
    [selectedClient, mcpUrl, otherAgent],
  );

  const connectedNames = React.useMemo(
    () => connectionSummary?.names ?? [],
    [connectionSummary],
  );
  const isConnected = agentActive || Boolean(connectionSummary);

  const handleCopy = React.useCallback(async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1500);
    } catch {
      setCopiedKey(null);
    }
  }, []);

  const radioRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const handleRadioKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      const last = AGENT_CLIENT_TABS.length - 1;
      let nextIndex: number;
      switch (event.key) {
        case "ArrowRight":
        case "ArrowDown":
          nextIndex = index === last ? 0 : index + 1;
          break;
        case "ArrowLeft":
        case "ArrowUp":
          nextIndex = index === 0 ? last : index - 1;
          break;
        case "Home":
          nextIndex = 0;
          break;
        case "End":
          nextIndex = last;
          break;
        default:
          return;
      }
      event.preventDefault();
      writeStoredClient(AGENT_CLIENT_TABS[nextIndex]!.id);
      radioRefs.current[nextIndex]?.focus();
    },
    [],
  );

  return (
    <div className="p-3 text-[12px] text-[var(--text-primary)] space-y-3">
      {/* Header */}
      <div className="space-y-1">
        <div className="mono-kicker text-[var(--text-muted)]">Connect an agent</div>
        <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
          One link for every agent.
        </h2>
        <p className="text-[11.5px] leading-[1.45] text-[var(--text-secondary)]">
          Your agent can see and change your canvas. It opens studio-os on its own when you work in that repo.
        </p>
      </div>

      {/* Single MCP URL */}
      <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 py-1.5">
        <span className="min-w-0 truncate font-mono text-[11px] text-[var(--text-primary)] select-all">
          {mcpUrl}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy("link", mcpUrl)}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-bg)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--inspector-surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          {copiedKey === "link" ? (
            <>
              <Check size={11} className="text-[var(--success)]" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <span>Copy link</span>
          )}
        </button>
      </div>

      {/* 5-column client selector */}
      <div
        role="radiogroup"
        aria-label="Choose your coding agent"
        className="grid grid-cols-5 gap-1"
      >
        {AGENT_CLIENT_TABS.map((tab, index) => {
          const active = selectedClient === tab.id;
          const logoId = logoIdForTab(tab.id, otherAgent);
          const tabConnected = isTabConnected(tab.id, otherAgent, connectedNames);
          return (
            <button
              key={tab.id}
              ref={(el) => {
                radioRefs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              onKeyDown={(event) => handleRadioKeyDown(event, index)}
              onClick={() => writeStoredClient(tab.id)}
              className={cn(
                "flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-[4px] border px-1.5 py-2 text-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]",
                active
                  ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                  : "border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)]",
              )}
            >
              {logoId ? (
                <AgentClientLogo
                  clientId={logoId}
                  size={15}
                  connected={tabConnected}
                />
              ) : (
                <Plug
                  size={14}
                  strokeWidth={1.6}
                  aria-hidden="true"
                  className={cn(
                    "shrink-0",
                    tabConnected ? "text-[var(--accent)]" : "text-[var(--text-muted)]",
                  )}
                />
              )}
              <span className="w-full truncate text-[10.5px] font-medium leading-tight">
                {tab.label}
              </span>
              <span className="w-full truncate font-mono text-[9px] leading-tight text-[var(--text-muted)]">
                {tab.sub}
              </span>
            </button>
          );
        })}
      </div>

      {/* Other agent picker */}
      {selectedClient === "other" && (
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="agent-connect-other-select"
            className="text-[11px] font-medium text-[var(--text-secondary)]"
          >
            Client
          </label>
          <select
            id="agent-connect-other-select"
            value={otherAgent}
            onChange={(e) => setOtherAgent(e.target.value as OtherAgentId)}
            className="h-7 cursor-pointer rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[#D1E4FC] focus:outline-none focus:ring-2 focus:ring-[#D1E4FC]/40"
          >
            {OTHER_AGENT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* 3 numbered steps */}
      <ol className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
        <li className="flex items-start gap-2.5">
          <StepBadge number={1} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                {instruction.step1}
              </span>
              {instruction.deepLink && (
                <a
                  href={instruction.deepLink}
                  className="inline-flex h-6 shrink-0 items-center rounded-[4px] bg-[var(--accent)] px-2 text-[10.5px] font-medium text-white hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                >
                  Open in Cursor
                </a>
              )}
            </div>
            <div className="flex items-center gap-1.5 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] p-1.5">
              <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-[10.5px] leading-[1.45] text-[var(--text-primary)] whitespace-pre select-text">
                {instruction.snippet}
              </pre>
              <button
                type="button"
                onClick={() => void handleCopy("step1", instruction.snippet)}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-bg)] px-2 text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--inspector-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                {copiedKey === "step1" ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </li>

        <li className="flex items-start gap-2.5">
          <StepBadge number={2} />
          <p className="min-w-0 flex-1 pt-0.5 text-[11.5px] leading-[1.45] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">{instruction.authAction}</span>{" "}
            Press Allow when Studio OS opens. No token to paste.
          </p>
        </li>

        <li className="flex items-start gap-2.5">
          <StepBadge number={3} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--text-primary)]">
              Then ask
            </span>
            <div className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--inspector-control-border)] bg-[var(--inspector-control-bg)] px-2.5 py-1.5">
              <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                {PROMPT_EXAMPLE}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy("prompt", PROMPT_EXAMPLE)}
                className="shrink-0 cursor-pointer rounded-[2px] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              >
                {copiedKey === "prompt" ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </li>
      </ol>

      {/* Footer status */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
        <span className="flex items-center gap-1.5 text-[var(--text-secondary)]" role="status" aria-live="polite">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              isConnected ? "bg-[var(--success)]" : "bg-[var(--text-muted)]/70",
            )}
            aria-hidden="true"
          />
          <span>{isConnected ? "Connected" : "Waiting for your agent…"}</span>
        </span>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-[2px] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          >
            Not now
          </button>
        ) : null}
      </div>
    </div>
  );
}
