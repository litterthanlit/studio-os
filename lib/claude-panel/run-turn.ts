import Anthropic from "@anthropic-ai/sdk";
import { STUDIO_OS_MCP_INSTRUCTIONS } from "@/lib/agent/mcp-tool-registry";
import type { StudioToolsConnection } from "@/lib/claude-panel/inprocess-tools";

export const CLAUDE_PANEL_MODEL = "claude-opus-5-5" as const;
export const CLAUDE_PANEL_TURN_CAP = 25;
export const CLAUDE_PANEL_MAX_TOKENS = 64000;
export const CLAUDE_PANEL_BETAS = [
  "server-side-fallback-2026-07-01",
  "thinking-display-updates-2026-08-18",
] as const;

export type ClaudePanelSelection = {
  itemId: string;
  nodeIds: string[];
};

export type ClaudePanelEvent =
  | { type: "text"; text: string }
  | { type: "progress"; text: string }
  | { type: "tool"; name: string; status: "start" | "done" | "error" }
  | {
      type: "stopped";
      reason: "end_turn" | "refusal" | "max_tokens" | "turn_cap" | "error";
      message?: string;
    };

export function formatClaudePanelSelectionLine(
  selection: ClaudePanelSelection | null,
): string | null {
  if (!selection || !selection.itemId.trim()) return null;
  const nodes =
    selection.nodeIds.length > 0
      ? ` (nodes: ${selection.nodeIds.slice(0, 12).join(", ")})`
      : "";
  return `Current selection: item ${selection.itemId.trim()}${nodes}.`;
}

/**
 * Builds the Claude panel system prompt.
 * Callers running multi-turn conversations with signed thinking blocks should pass
 * `selection: null` so the system prompt stays byte-for-byte stable across turns,
 * and append selection changes as message context instead.
 */
export function buildClaudePanelSystem(input: {
  projectId: string;
  repoSummary: string | null;
  selection: ClaudePanelSelection | null;
}): string {
  const parts: string[] = [
    STUDIO_OS_MCP_INSTRUCTIONS,
    `You are working inside the designer's open canvas for project ${input.projectId}; do not ask which project.`,
  ];

  const repoSummary = input.repoSummary?.trim();
  if (repoSummary) {
    parts.push(`Linked repository summary:\n${repoSummary}`);
  }

  const selectionLine = formatClaudePanelSelectionLine(input.selection);
  if (selectionLine) {
    parts.push(selectionLine);
  }

  return parts.join("\n\n");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseToolUseInput(
  raw: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: {} };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: true, value: {} };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        return { ok: true, value: parsed };
      }
      return { ok: false, error: "Tool input JSON must decode to an object." };
    } catch {
      return { ok: false, error: "Tool input JSON was incomplete or invalid." };
    }
  }
  if (isPlainObject(raw)) {
    return { ok: true, value: raw };
  }
  return { ok: false, error: "Tool input must be a JSON object." };
}

type ClaudePanelStreamRequest = Omit<
  Anthropic.Beta.Messages.MessageCreateParamsStreaming,
  "thinking" | "betas" | "model"
> & {
  model: string;
  thinking: { type: "adaptive"; display: "updates" };
  output_config: { effort: "medium" };
  fallbacks: "default";
  betas: string[];
};

function friendlyApiErrorMessage(
  error: InstanceType<typeof Anthropic.APIError>,
): string {
  if (error instanceof Anthropic.RateLimitError) {
    return "Claude is rate-limited right now. Try again in a moment.";
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return "Claude API authentication failed on this server.";
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return "Claude timed out before finishing.";
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return "Could not reach Claude right now.";
  }
  return error.message || "Claude request failed.";
}

function hasToolUseBlock(
  content: ReadonlyArray<{ type?: string }>,
): boolean {
  return content.some((block) => block.type === "tool_use");
}

export async function runClaudePanelTurn(input: {
  client: Anthropic;
  messages: Anthropic.Beta.Messages.BetaMessageParam[];
  system: string;
  studio: StudioToolsConnection;
  onEvent: (e: ClaudePanelEvent) => void;
  signal?: AbortSignal;
}): Promise<Anthropic.Beta.Messages.BetaMessageParam[]> {
  const history: Anthropic.Beta.Messages.BetaMessageParam[] = [...input.messages];
  const systemBlocks: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
    { type: "text", text: input.system, cache_control: { type: "ephemeral" } },
  ];

  for (let turn = 0; turn < CLAUDE_PANEL_TURN_CAP; turn += 1) {
    if (input.signal?.aborted) {
      return history;
    }

    const requestParams: ClaudePanelStreamRequest = {
      model: CLAUDE_PANEL_MODEL,
      max_tokens: CLAUDE_PANEL_MAX_TOKENS,
      system: systemBlocks,
      messages: history,
      tools: input.studio.tools,
      thinking: { type: "adaptive", display: "updates" },
      output_config: { effort: "medium" },
      fallbacks: "default",
      betas: [...CLAUDE_PANEL_BETAS],
      cache_control: { type: "ephemeral" },
      stream: true,
    };

    let finalMessage: Anthropic.Beta.Messages.BetaMessage;
    try {
      const stream = input.client.beta.messages.stream(
        requestParams as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming,
        input.signal ? { signal: input.signal } : undefined,
      );

      stream.on("text", (textDelta: string) => {
        if (textDelta) {
          input.onEvent({ type: "text", text: textDelta });
        }
      });

      stream.on("thinking", (thinkingDelta: string) => {
        if (thinkingDelta) {
          input.onEvent({ type: "progress", text: thinkingDelta });
        }
      });

      finalMessage = await stream.finalMessage();
    } catch (error) {
      if (input.signal?.aborted && error instanceof Anthropic.APIUserAbortError) {
        return history;
      }
      if (error instanceof Anthropic.APIError) {
        input.onEvent({
          type: "stopped",
          reason: "error",
          message: friendlyApiErrorMessage(error),
        });
        return history;
      }
      throw error;
    }

    if (input.signal?.aborted) {
      return history;
    }

    const assistantContent = finalMessage.content;
    const stopReason = finalMessage.stop_reason;

    // Never persist an assistant message containing unmatched tool_use blocks when no tool_result will follow
    // (e.g. max_tokens truncating mid-tool-call or refusal carrying a tool_use block), because the Messages API
    // rejects any subsequent turn with HTTP 400.
    if (stopReason === "refusal") {
      if (!hasToolUseBlock(assistantContent)) {
        history.push({
          role: "assistant",
          content: assistantContent as unknown as Anthropic.Beta.Messages.BetaContentBlockParam[],
        });
      }
      input.onEvent({ type: "stopped", reason: "refusal" });
      return history;
    }

    if (stopReason === "max_tokens") {
      if (!hasToolUseBlock(assistantContent)) {
        history.push({
          role: "assistant",
          content: assistantContent as unknown as Anthropic.Beta.Messages.BetaContentBlockParam[],
        });
      }
      input.onEvent({ type: "stopped", reason: "max_tokens" });
      return history;
    }

    if (stopReason !== "tool_use") {
      if (!hasToolUseBlock(assistantContent)) {
        history.push({
          role: "assistant",
          content: assistantContent as unknown as Anthropic.Beta.Messages.BetaContentBlockParam[],
        });
      }
      input.onEvent({ type: "stopped", reason: "end_turn" });
      return history;
    }

    const toolUseBlocks = assistantContent.filter(
      (block): block is Anthropic.Beta.Messages.BetaToolUseBlock =>
        block.type === "tool_use",
    );

    if (toolUseBlocks.length === 0) {
      history.push({
        role: "assistant",
        content: assistantContent as unknown as Anthropic.Beta.Messages.BetaContentBlockParam[],
      });
      input.onEvent({ type: "stopped", reason: "end_turn" });
      return history;
    }

    const toolResults: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];

    for (const block of toolUseBlocks) {
      if (input.signal?.aborted) {
        // Return the last valid history before this unfinished tool_use turn.
        return history;
      }

      input.onEvent({ type: "tool", name: block.name, status: "start" });

      const parsedInput = parseToolUseInput(block.input);
      if (!parsedInput.ok) {
        input.onEvent({ type: "tool", name: block.name, status: "error" });
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          is_error: true,
          content: JSON.stringify({ error: parsedInput.error }),
        });
        continue;
      }

      const result = await input.studio.call(
        block.name,
        parsedInput.value,
        input.signal,
      );
      if (input.signal?.aborted) {
        return history;
      }

      input.onEvent({
        type: "tool",
        name: block.name,
        status: result.isError ? "error" : "done",
      });

      const content: Anthropic.Beta.Messages.BetaToolResultBlockParam["content"] =
        result.images && result.images.length > 0
          ? [
              { type: "text", text: result.content },
              ...result.images.map((image) => ({
                type: "image" as const,
                source: {
                  type: "base64" as const,
                  media_type: image.mediaType,
                  data: image.data,
                },
              })),
            ]
          : result.content;

      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content,
        ...(result.isError ? { is_error: true } : {}),
      });
    }

    // Commit both assistant(tool_use) and user(tool_result) atomically so history never holds an unmatched tool_use.
    history.push({
      role: "assistant",
      content: assistantContent as unknown as Anthropic.Beta.Messages.BetaContentBlockParam[],
    });
    history.push({
      role: "user",
      content: toolResults,
    });
  }

  input.onEvent({ type: "stopped", reason: "turn_cap" });
  return history;
}
