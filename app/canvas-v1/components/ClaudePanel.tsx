"use client";

import * as React from "react";
import { useQuery } from "convex/react";
import { ArrowUp, RotateCcw, Square, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";
import type { ClaudePanelEvent, ClaudePanelSelection } from "@/lib/claude-panel/run-turn";
import {
  buildWelcome,
  formatToolEventLabel,
  type WelcomeRepoSnapshot,
} from "@/lib/claude-panel/welcome";
import { getProjectById } from "@/lib/project-store";
import { cn } from "@/lib/utils";
import { STUDIO_INSPECTOR_ROOT_PROPS } from "../hooks/canvas-keyboard-scope";

type HistoryMessage = {
  role: "user" | "assistant";
  content: unknown;
};

type ToolRow = {
  id: string;
  name: string;
  status: "start" | "done" | "error";
};

type PanelTurn =
  | { id: string; role: "user"; text: string }
  | {
      id: string;
      role: "assistant";
      text: string;
      progress: string;
      tools: ToolRow[];
      streaming: boolean;
      notice: string | null;
    };

type StreamPacket =
  | ClaudePanelEvent
  | { type: "history"; messages: HistoryMessage[] };

function stoppedNotice(
  reason: Extract<ClaudePanelEvent, { type: "stopped" }>["reason"],
  message?: string,
): string | null {
  switch (reason) {
    case "end_turn":
      return null;
    case "refusal":
      return "Claude declined that request.";
    case "max_tokens":
      return "Stopped early at the output limit. Ask to continue if needed.";
    case "turn_cap":
      return "Reached the 25-step limit for one turn. Send a follow-up to continue.";
    case "error":
      return message || "Something went wrong while talking to Claude.";
  }
}

function summarizeProgress(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  const latest = sentences[sentences.length - 1] ?? cleaned;
  return latest.length > 96 ? `${latest.slice(0, 93)}…` : latest;
}

export function ClaudePanel({
  projectId,
  onClose,
}: {
  projectId: string;
  onClose: () => void;
}) {
  const { state } = useCanvas();
  const convexReady = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const signedIn = convexReady && Boolean(currentUser);
  const convexProjectId = useConvexProjectId(projectId, signedIn && Boolean(projectId));
  const remoteSnapshot = useQuery(
    api.githubRepos.getProjectRepoSnapshot,
    signedIn && convexProjectId ? { projectId: convexProjectId } : "skip",
  );

  const welcomeSnapshot = React.useMemo<WelcomeRepoSnapshot | null>(() => {
    if (remoteSnapshot) {
      const routes = Array.isArray(remoteSnapshot.routes)
        ? remoteSnapshot.routes
            .map((r) => (r && typeof r === "object" && "path" in r ? String(r.path) : ""))
            .filter(Boolean)
        : [];
      const components = Array.isArray(remoteSnapshot.components)
        ? remoteSnapshot.components.length
        : 0;
      const variableCount = state.variables?.variables?.length ?? 0;
      const extractedVars =
        remoteSnapshot.extractedCssVars && typeof remoteSnapshot.extractedCssVars === "object"
          ? Object.keys(remoteSnapshot.extractedCssVars).length
          : 0;
      const artboardRoutes = state.items
        .filter((item) => item.kind === "artboard")
        .map((item) => item.captureSourceRoute || item.name)
        .filter((route) => route.startsWith("/"));
      const mergedRoutes = routes.length > 0 ? routes : artboardRoutes;
      return {
        repoName: remoteSnapshot.fullName || projectId,
        components,
        tokens: variableCount || extractedVars,
        pages: mergedRoutes.length || state.items.filter((i) => i.kind === "artboard").length,
        routes: mergedRoutes,
      };
    }

    const localProject = getProjectById(projectId);
    if (localProject?.linkedRepo?.fullName) {
      const artboards = state.items.filter((item) => item.kind === "artboard");
      const routes = artboards
        .map((item) => item.captureSourceRoute || item.name)
        .filter((route) => route.startsWith("/"));
      return {
        repoName: localProject.linkedRepo.fullName,
        components: state.components.length,
        tokens: state.variables?.variables?.length ?? 0,
        pages: routes.length || artboards.length,
        routes,
      };
    }

    return null;
  }, [projectId, remoteSnapshot, state.components.length, state.items, state.variables?.variables?.length]);

  const welcome = React.useMemo(() => buildWelcome(welcomeSnapshot), [welcomeSnapshot]);

  const selection = React.useMemo<ClaudePanelSelection | null>(() => {
    const itemId = state.selection.activeItemId ?? state.selection.selectedItemIds[0] ?? null;
    if (!itemId) return null;
    const nodeIds =
      state.selection.selectedNodeIds.length > 0
        ? state.selection.selectedNodeIds
        : state.selection.selectedNodeId
          ? [state.selection.selectedNodeId]
          : [];
    return { itemId, nodeIds };
  }, [
    state.selection.activeItemId,
    state.selection.selectedItemIds,
    state.selection.selectedNodeId,
    state.selection.selectedNodeIds,
  ]);

  const activeItemLabel = React.useMemo(() => {
    if (!selection) return null;
    const item = state.items.find((entry) => entry.id === selection.itemId);
    if (!item) return null;
    if (item.kind === "artboard") return item.captureSourceRoute || item.name;
    if (item.kind === "frame" || item.kind === "text" || item.kind === "code") return item.name;
    if (item.kind === "reference") return item.title;
    return null;
  }, [selection, state.items]);

  const [turns, setTurns] = React.useState<PanelTurn[]>([]);
  const [draft, setDraft] = React.useState("");
  const [isStreaming, setIsStreaming] = React.useState(false);
  const [unconfigured, setUnconfigured] = React.useState(false);
  const [threadOversized, setThreadOversized] = React.useState(false);

  const historyRef = React.useRef<HistoryMessage[]>([]);
  const lastSelectionKeyRef = React.useRef<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  const handleResetThread = React.useCallback(() => {
    if (isStreaming) return;
    historyRef.current = [];
    lastSelectionKeyRef.current = null;
    setTurns([]);
    setThreadOversized(false);
  }, [isStreaming]);

  React.useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [turns]);

  const updateAssistantTurn = React.useCallback(
    (
      assistantId: string,
      updater: (turn: Extract<PanelTurn, { role: "assistant" }>) => Extract<PanelTurn, { role: "assistant" }>,
    ) => {
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === assistantId && turn.role === "assistant" ? updater(turn) : turn,
        ),
      );
    },
    [],
  );

  const handleStop = React.useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const sendMessage = React.useCallback(
    async (rawText: string) => {
      const prompt = rawText.trim();
      if (!prompt || isStreaming || unconfigured) return;

      const userTurnId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const assistantTurnId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      setDraft("");
      setTurns((prev) => [
        ...prev,
        { id: userTurnId, role: "user", text: prompt },
        {
          id: assistantTurnId,
          role: "assistant",
          text: "",
          progress: "",
          tools: [],
          streaming: true,
          notice: null,
        },
      ]);

      const nextHistory: HistoryMessage[] = [
        ...historyRef.current,
        { role: "user", content: prompt },
      ];

      const selectionKey = selection
        ? `${selection.itemId}:${selection.nodeIds.join(",")}`
        : "";
      const selectionChanged =
        lastSelectionKeyRef.current === null
          ? selection !== null
          : selectionKey !== lastSelectionKeyRef.current;

      const controller = new AbortController();
      abortRef.current = controller;
      setIsStreaming(true);
      setThreadOversized(false);

      const effectiveProjectId = convexProjectId ?? projectId;

      try {
        const response = await fetch("/api/claude-panel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: effectiveProjectId,
            messages: nextHistory,
            selection,
            selectionChanged,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let errorPayload: { error?: string } | null = null;
          try {
            errorPayload = (await response.json()) as { error?: string };
          } catch {
            errorPayload = null;
          }

          if (response.status === 503 && errorPayload?.error === "claude_unconfigured") {
            setUnconfigured(true);
            updateAssistantTurn(assistantTurnId, (t) => ({
              ...t,
              streaming: false,
              notice: "Claude isn't set up on this server.",
            }));
            return;
          }

          if (response.status === 413) {
            setThreadOversized(true);
          }

          const notice =
            response.status === 401
              ? "Sign in to use Claude in this canvas."
              : response.status === 413
                ? "This thread grew too large to continue. Start a fresh thread to keep designing."
                : response.status === 429
                  ? "You've reached the hourly turn limit for Claude. Try again soon."
                  : errorPayload?.error || `Request failed (${response.status}).`;

          updateAssistantTurn(assistantTurnId, (t) => ({
            ...t,
            streaming: false,
            notice,
          }));
          return;
        }

        if (!response.body) {
          updateAssistantTurn(assistantTurnId, (t) => ({
            ...t,
            streaming: false,
            notice: "No response stream received.",
          }));
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const handlePacket = (packet: StreamPacket) => {
          if (packet.type === "history") {
            if (Array.isArray(packet.messages)) {
              historyRef.current = packet.messages;
              lastSelectionKeyRef.current = selectionKey;
            }
            return;
          }

          if (packet.type === "text") {
            updateAssistantTurn(assistantTurnId, (t) => ({
              ...t,
              text: t.text + packet.text,
            }));
            return;
          }

          if (packet.type === "progress") {
            updateAssistantTurn(assistantTurnId, (t) => ({
              ...t,
              progress: t.progress + packet.text,
            }));
            return;
          }

          if (packet.type === "tool") {
            updateAssistantTurn(assistantTurnId, (t) => {
              if (packet.status === "start") {
                return {
                  ...t,
                  tools: [
                    ...t.tools,
                    {
                      id: `${packet.name}-${t.tools.length}`,
                      name: packet.name,
                      status: "start",
                    },
                  ],
                };
              }
              const idx = [...t.tools]
                .reverse()
                .findIndex((row) => row.name === packet.name && row.status === "start");
              if (idx === -1) {
                return {
                  ...t,
                  tools: [
                    ...t.tools,
                    {
                      id: `${packet.name}-${t.tools.length}`,
                      name: packet.name,
                      status: packet.status,
                    },
                  ],
                };
              }
              const realIdx = t.tools.length - 1 - idx;
              return {
                ...t,
                tools: t.tools.map((row, i) =>
                  i === realIdx ? { ...row, status: packet.status } : row,
                ),
              };
            });
            return;
          }

          if (packet.type === "stopped") {
            updateAssistantTurn(assistantTurnId, (t) => ({
              ...t,
              streaming: false,
              notice: stoppedNotice(packet.reason, packet.message),
            }));
          }
        };

        const flushFrame = (frame: string) => {
          for (const rawLine of frame.split(/\r?\n/)) {
            if (!rawLine.startsWith("data:")) continue;
            const data = rawLine.slice(5).trim();
            if (!data) continue;
            try {
              handlePacket(JSON.parse(data) as StreamPacket);
            } catch {
              // Ignore malformed SSE chunks
            }
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sepIdx = buffer.indexOf("\n\n");
          while (sepIdx !== -1) {
            flushFrame(buffer.slice(0, sepIdx));
            buffer = buffer.slice(sepIdx + 2);
            sepIdx = buffer.indexOf("\n\n");
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          flushFrame(buffer);
        }

        updateAssistantTurn(assistantTurnId, (t) =>
          t.streaming ? { ...t, streaming: false } : t,
        );
      } catch (error) {
        if (controller.signal.aborted) {
          updateAssistantTurn(assistantTurnId, (t) => ({
            ...t,
            streaming: false,
            notice: t.text ? null : "Stopped.",
          }));
        } else {
          updateAssistantTurn(assistantTurnId, (t) => ({
            ...t,
            streaming: false,
            notice: error instanceof Error ? error.message : "Could not reach Claude.",
          }));
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setIsStreaming(false);
      }
    },
    [convexProjectId, isStreaming, projectId, selection, unconfigured, updateAssistantTurn],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage(draft);
    }
  };

  return (
    <aside
      aria-label="Claude"
      {...STUDIO_INSPECTOR_ROOT_PROPS}
      className="editor-claude-panel absolute top-[68px] right-3 bottom-3 z-20 flex w-[364px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-panel border border-[var(--dock-border)] bg-[var(--inspector-bg)]"
      style={{ boxShadow: "var(--island-shadow)" }}
    >
      {/* Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--dock-border)] px-3.5">
        <span className="mono-kicker truncate text-[var(--text-primary)]">
          Claude · in this canvas
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="flex items-center gap-1.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
            title={activeItemLabel ? `Selected: ${activeItemLabel}` : "Sees your current selection"}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                selection ? "bg-[var(--accent)]" : "bg-[var(--text-muted)]/60",
              )}
              aria-hidden="true"
            />
            <span>Sees selection</span>
          </span>
          {turns.length > 0 && (
            <button
              type="button"
              disabled={isStreaming}
              onClick={handleResetThread}
              aria-label="Start new thread"
              title="New thread"
              className="flex size-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw size={12} strokeWidth={1.6} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Claude panel"
            title="Close Claude panel"
            className="flex size-6 cursor-pointer items-center justify-center rounded-[4px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
          >
            <X size={13} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3.5 py-4"
      >
        {turns.length === 0 ? (
          <div className="space-y-4">
            <p className="whitespace-pre-line text-[13px] leading-[1.55] text-[var(--text-primary)]">
              {welcome.text}
            </p>
            <div className="flex flex-col gap-1.5">
              {welcome.asks.map((ask) => (
                <button
                  key={ask}
                  type="button"
                  disabled={isStreaming || unconfigured}
                  onClick={() => void sendMessage(ask)}
                  className="cursor-pointer rounded-[4px] border border-[var(--dock-border)] bg-[var(--card-bg)] px-3 py-2 text-left text-[12.5px] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D1E4FC]/40 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {ask}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn) => {
            if (turn.role === "user") {
              return (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[88%] whitespace-pre-wrap rounded-[6px] bg-[var(--accent)] px-3 py-2 text-[12.5px] leading-[1.45] text-white">
                    {turn.text}
                  </div>
                </div>
              );
            }

            const progressSummary = summarizeProgress(turn.progress);

            return (
              <div key={turn.id} className="space-y-2">
                {progressSummary && (
                  <div className="flex items-start gap-2 text-[11.5px] leading-[1.4] text-[var(--text-secondary)]">
                    <span
                      className={cn(
                        "mt-[5px] size-1.5 shrink-0 rounded-full bg-[var(--accent)]",
                        turn.streaming && "animate-pulse motion-reduce:animate-none",
                      )}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">{progressSummary}</span>
                  </div>
                )}

                {turn.tools.length > 0 && (
                  <div className="space-y-1">
                    {turn.tools.map((tool) => (
                      <div
                        key={tool.id}
                        className="flex items-center gap-2 font-mono text-[11px] text-[var(--text-secondary)]"
                      >
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            tool.status === "start"
                              ? "bg-[var(--accent)]"
                              : tool.status === "error"
                                ? "bg-[var(--error)]"
                                : "bg-[var(--text-muted)]/60",
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {formatToolEventLabel(tool.name, tool.status, activeItemLabel)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {turn.text && (
                  <div className="whitespace-pre-wrap text-[13px] leading-[1.55] text-[var(--text-primary)]">
                    {turn.text}
                  </div>
                )}

                {turn.streaming && !turn.text && !progressSummary && turn.tools.length === 0 && (
                  <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-[var(--accent)] animate-pulse motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    <span>Thinking…</span>
                  </div>
                )}

                {turn.notice && (
                  <div
                    role="status"
                    className="rounded-[4px] border border-[var(--dock-border)] bg-[var(--card-bg)] px-2.5 py-2 text-[12px] text-[var(--text-secondary)]"
                  >
                    {turn.notice}
                  </div>
                )}
              </div>
            );
          })
        )}

        {unconfigured && turns.length === 0 && (
          <div
            role="status"
            className="rounded-[4px] border border-[var(--dock-border)] bg-[var(--card-bg)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)]"
          >
            Claude isn&apos;t set up on this server.
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-[var(--dock-border)] p-3">
        {unconfigured && (
          <p className="mb-2 text-[11.5px] text-[var(--text-secondary)]">
            Claude isn&apos;t set up on this server.
          </p>
        )}
        {threadOversized && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-[4px] border border-[var(--dock-border)] bg-[var(--card-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
            <span>Thread reached the size limit.</span>
            <button
              type="button"
              onClick={handleResetThread}
              className="shrink-0 cursor-pointer font-medium text-[var(--accent)] hover:underline"
            >
              Start fresh thread
            </button>
          </div>
        )}
        <div className="flex items-end gap-2 rounded-[6px] border border-[var(--dock-border)] bg-[var(--card-bg)] px-2.5 py-2 transition-colors focus-within:border-[#D1E4FC] focus-within:ring-2 focus-within:ring-[#D1E4FC]/40">
          <textarea
            ref={textareaRef}
            rows={2}
            value={draft}
            disabled={unconfigured}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Claude to design…"
            aria-label="Ask Claude to design"
            className="min-h-[36px] max-h-[120px] flex-1 resize-none bg-transparent text-[12.5px] leading-[1.45] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={handleStop}
              aria-label="Stop Claude"
              title="Stop"
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-[var(--dock-well-bg)] text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60"
            >
              <Square size={11} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              disabled={unconfigured || draft.trim().length === 0}
              onClick={() => void sendMessage(draft)}
              aria-label="Send to Claude"
              title="Send"
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-[var(--accent)] text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowUp size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="mt-1.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
          @ a frame · / a command
        </p>
      </div>
    </aside>
  );
}
