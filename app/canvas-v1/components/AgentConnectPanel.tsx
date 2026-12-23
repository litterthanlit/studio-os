"use client";

import * as React from "react";
import { Check, ChevronDown, Plug } from "lucide-react";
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
const PROMPTS = [
  { id: "canvas", text: "Open my Studio OS canvas", hint: "See this canvas and put ideas on it." },
  { id: "app", text: "Let me try ideas in my running app", hint: "Ask in your app’s folder, on this computer." },
] as const;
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

/** What the panel says once at least one agent is allowed in. */
function connectedTitle(names: readonly string[]): string {
  if (names.length === 0) return "Your agent is connected";
  if (names.length === 1) return `${names[0]} is connected`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are connected`;
  return `${names.length} agents are connected`;
}

const QUIET_BUTTON =
  "cursor-pointer rounded-[4px] px-1.5 py-1 text-[12px] text-[var(--ed-text-muted)] hover:text-[var(--ed-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]";

function CopyButton({ copied, label, onCopy }: { copied: boolean; label: string; onCopy: () => void }) {
  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={copied ? "Copied" : label}
      className="inline-flex h-7 w-[72px] shrink-0 cursor-pointer items-center justify-center gap-1 rounded-[4px] text-[12px] font-medium text-[var(--ed-text)] hover:bg-[var(--ed-group)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]"
    >
      {copied ? <Check size={12} className="text-[var(--success)]" aria-hidden="true" /> : null}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
  return (
    <li className="flex items-baseline gap-2.5">
      <span aria-hidden="true" className="w-2 shrink-0 text-[12px] tabular-nums text-[var(--ed-text-muted)]">
        {number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">{children}</div>
    </li>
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
  // How many agents were connected when the person asked to add one. The next one closes the steps.
  const [addingAfter, setAddingAfter] = React.useState<number | null>(null);
  const adding = addingAfter !== null && connectedNames.length <= addingAfter;
  const setupId = React.useId();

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

  const setup = (
    <div id={setupId} className="space-y-4">
      <div role="radiogroup" aria-label="Choose your coding agent" className="editor-group grid grid-cols-5 gap-1 p-1">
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
                "flex min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-[6px] px-1 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]",
                active
                  ? "bg-[var(--ed-field)] font-medium text-[var(--ed-text)] shadow-[var(--ed-shadow-row)]"
                  : "text-[var(--ed-text-muted)] hover:text-[var(--ed-text)]",
              )}
            >
              {logoId ? (
                <AgentClientLogo clientId={logoId} size={16} connected={tabConnected} />
              ) : (
                <Plug size={16} strokeWidth={1.6} aria-hidden="true" className="shrink-0" />
              )}
              <span className="text-balance text-center text-[12px] leading-tight">{tab.label}</span>
              {tabConnected ? <span className="sr-only">, connected</span> : null}
            </button>
          );
        })}
      </div>

      {selectedClient === "other" && (
        <div className="flex items-center justify-between gap-2 px-1">
          <label htmlFor="agent-connect-other-select" className="text-[13px] text-[var(--ed-text-secondary)]">
            Which one?
          </label>
          <select
            id="agent-connect-other-select"
            value={otherAgent}
            onChange={(e) => setOtherAgent(e.target.value as OtherAgentId)}
            className="h-8 cursor-pointer rounded-[4px] border-0 bg-[var(--ed-group)] px-2 text-[13px] text-[var(--ed-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]"
          >
            {OTHER_AGENT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <ol className="space-y-4 px-1">
        <Step number={1}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium">{instruction.step1}</span>
            {instruction.deepLink && (
              <a
                href={instruction.deepLink}
                className="editor-ink-button inline-flex h-7 shrink-0 items-center px-2.5 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]"
              >
                Open in Cursor
              </a>
            )}
          </div>
          <div className="editor-group flex items-center gap-1 p-1 pl-3">
            <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre py-1.5 font-['IBM_Plex_Mono',monospace] text-[12px] leading-[1.45] select-text">
              {instruction.snippet}
            </pre>
            <CopyButton
              copied={copiedKey === instruction.snippet}
              label={`Copy for ${instruction.label}`}
              onCopy={() => void handleCopy(instruction.snippet, instruction.snippet)}
            />
          </div>
        </Step>
        <Step number={2}>
          <p className="text-[13px] leading-[1.45] text-[var(--ed-text-muted)]">
            <span className="block font-medium text-[var(--ed-text)]">{instruction.authAction}</span>
            Press Allow when Studio OS opens. No token to paste.
          </p>
        </Step>
      </ol>

      {instruction.note ? (
        <p className="px-1 text-[12px] leading-[1.45] text-[var(--ed-text-muted)]">{instruction.note}</p>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-4 p-3 text-[13px] text-[var(--ed-text)]">
      <span className="sr-only" role="status">
        {isConnected ? connectedTitle(connectedNames) : "Waiting for your agent…"}
      </span>

      <div className="space-y-1 px-1 pt-1">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em]">
          {isConnected ? <Check size={15} className="shrink-0 text-[var(--success)]" aria-hidden="true" /> : null}
          {isConnected ? connectedTitle(connectedNames) : "Connect your agent"}
        </h2>
        <p className="leading-[1.45] text-[var(--ed-text-muted)]">
          {connectedNames.length > 2
            ? connectedNames.join(", ")
            : isConnected
              ? "Say one of these to it."
              : "It can then see this canvas and put ideas on it."}
        </p>
      </div>

      {isConnected ? (
        <>
          <ul className="editor-group space-y-1 p-1">
            {PROMPTS.map((prompt) => (
              <li key={prompt.id} className="editor-field flex items-center gap-2 py-2 pl-3 pr-1">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{prompt.text}</p>
                  <p className="text-[12px] text-[var(--ed-text-muted)]">{prompt.hint}</p>
                </div>
                <CopyButton
                  copied={copiedKey === prompt.id}
                  label={`Copy “${prompt.text}”`}
                  onCopy={() => void handleCopy(prompt.id, prompt.text)}
                />
              </li>
            ))}
          </ul>
          <button
            type="button"
            aria-expanded={adding}
            aria-controls={adding ? setupId : undefined}
            onClick={() => setAddingAfter(adding ? null : connectedNames.length)}
            className={cn(QUIET_BUTTON, "inline-flex items-center gap-1")}
          >
            Connect another agent
            <ChevronDown size={13} aria-hidden="true" className={adding ? "rotate-180" : undefined} />
          </button>
          {adding ? setup : null}
        </>
      ) : (
        <>
          {setup}
          <div className="flex items-center justify-between gap-2 pl-1">
            <span className="flex items-center gap-2 text-[12px] text-[var(--ed-text-muted)]">
              <span className="size-1.5 shrink-0 rounded-full bg-[var(--ed-text-muted)]" aria-hidden="true" />
              Waiting for your agent…
            </span>
            {onClose ? (
              <button type="button" onClick={onClose} className={QUIET_BUTTON}>
                Not now
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
