import type Anthropic from "@anthropic-ai/sdk";
import {
  formatClaudePanelSelectionLine,
  type ClaudePanelSelection,
} from "@/lib/claude-panel/run-turn";

export const MAX_RETAINED_MESSAGES = 160;
export const MAX_RETAINED_HISTORY_BYTES = 3 * 1024 * 1024;
const MAX_TRIMMED_TOOL_RESULT_CHARS = 8000;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

function isToolResultUserMessage(
  message: Anthropic.Beta.Messages.BetaMessageParam,
): boolean {
  if (message.role !== "user" || !Array.isArray(message.content)) return false;
  return message.content.some(
    (block) =>
      block &&
      typeof block === "object" &&
      "type" in block &&
      block.type === "tool_result",
  );
}

/**
 * Attaches the current canvas selection ONLY to the brand-new trailing user message
 * (never mutating `system` or any earlier message that signed thinking blocks depend on).
 */
export function appendSelectionContextToLatestUserMessage(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
  selection: ClaudePanelSelection | null,
  selectionChanged: boolean,
): Anthropic.Beta.Messages.BetaMessageParam[] {
  if (!selectionChanged || messages.length === 0) return messages;
  const lastIndex = messages.length - 1;
  const last = messages[lastIndex]!;
  if (last.role !== "user" || isToolResultUserMessage(last)) return messages;

  const selectionLine =
    formatClaudePanelSelectionLine(selection) ?? "Current selection: none.";

  const nextContent: Anthropic.Beta.Messages.BetaContentBlockParam[] =
    typeof last.content === "string"
      ? [
          { type: "text", text: selectionLine },
          { type: "text", text: last.content },
        ]
      : [{ type: "text", text: selectionLine }, ...last.content];

  return [
    ...messages.slice(0, lastIndex),
    { role: "user", content: nextContent },
  ];
}

function stripThinkingBlocks(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
): Anthropic.Beta.Messages.BetaMessageParam[] {
  return messages.map((msg) => {
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) return msg;
    const filtered = msg.content.filter(
      (block) =>
        !(
          block &&
          typeof block === "object" &&
          "type" in block &&
          (block.type === "thinking" || block.type === "redacted_thinking")
        ),
    );
    if (filtered.length === 0) {
      return { role: "assistant", content: [{ type: "text", text: "…" }] };
    }
    return { role: "assistant", content: filtered };
  });
}

function stripToolResultImages(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
): Anthropic.Beta.Messages.BetaMessageParam[] {
  return messages.map((msg) => {
    if (msg.role !== "user" || !Array.isArray(msg.content)) return msg;
    const nextContent = msg.content.map((block) => {
      if (
        !block ||
        typeof block !== "object" ||
        !("type" in block) ||
        block.type !== "tool_result" ||
        !Array.isArray(block.content)
      ) {
        return block;
      }
      return {
        ...block,
        content: block.content.map((part) => {
          if (part && typeof part === "object" && "type" in part && part.type === "image") {
            return {
              type: "text" as const,
              text: "[previous canvas image omitted after history trim]",
            };
          }
          return part;
        }),
      };
    });
    return { ...msg, content: nextContent };
  });
}

function truncateOversizedToolResults(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
): Anthropic.Beta.Messages.BetaMessageParam[] {
  return messages.map((msg) => {
    if (msg.role !== "user" || !Array.isArray(msg.content)) return msg;
    const nextContent = msg.content.map((block) => {
      if (
        !block ||
        typeof block !== "object" ||
        !("type" in block) ||
        block.type !== "tool_result"
      ) {
        return block;
      }
      if (typeof block.content === "string" && block.content.length > MAX_TRIMMED_TOOL_RESULT_CHARS) {
        return {
          ...block,
          content: `${block.content.slice(0, MAX_TRIMMED_TOOL_RESULT_CHARS)}… [truncated]`,
        };
      }
      if (Array.isArray(block.content)) {
        return {
          ...block,
          content: block.content.map((part) => {
            if (
              part &&
              typeof part === "object" &&
              "type" in part &&
              part.type === "text" &&
              typeof part.text === "string" &&
              part.text.length > MAX_TRIMMED_TOOL_RESULT_CHARS
            ) {
              return {
                ...part,
                text: `${part.text.slice(0, MAX_TRIMMED_TOOL_RESULT_CHARS)}… [truncated]`,
              };
            }
            return part;
          }),
        };
      }
      return block;
    });
    return { ...msg, content: nextContent };
  });
}

function fitsLimits(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
  maxMessages: number,
  maxBytes: number,
): boolean {
  return (
    messages.length <= maxMessages &&
    utf8ByteLength(JSON.stringify(messages)) <= maxBytes
  );
}

/**
 * Keeps retained conversation history within route caps without breaking Anthropic's
 * signed-thinking rules:
 * - Under the caps: returns `messages` verbatim (zero mutation; thinking signatures and
 *   tool images remain untouched).
 * - Over the caps: drops the oldest complete user turns at non-`tool_result` user boundaries
 *   and strips `thinking`/`redacted_thinking` blocks from remaining messages (since the prefix
 *   changed). Only if the remaining turn still exceeds the byte cap are tool-result images or
 *   oversized tool-result text payloads compacted.
 */
export function boundHistoryForNextTurn(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
  opts: { maxMessages?: number; maxBytes?: number } = {},
): Anthropic.Beta.Messages.BetaMessageParam[] {
  const maxMessages = opts.maxMessages ?? MAX_RETAINED_MESSAGES;
  const maxBytes = opts.maxBytes ?? MAX_RETAINED_HISTORY_BYTES;

  if (fitsLimits(messages, maxMessages, maxBytes)) {
    return messages;
  }

  // Locate turn starts (top-level user prompt messages, never splitting tool_use/tool_result pairs).
  const turnStarts: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    if (msg.role === "user" && !isToolResultUserMessage(msg)) {
      turnStarts.push(i);
    }
  }

  // Drop oldest complete turns until within bounds, keeping at least the latest turn.
  let trimmed = stripThinkingBlocks(messages);
  for (let t = 1; t < turnStarts.length; t += 1) {
    const candidate = trimmed.slice(turnStarts[t]!);
    if (fitsLimits(candidate, maxMessages, maxBytes)) {
      return candidate;
    }
    if (t === turnStarts.length - 1) {
      trimmed = candidate;
    }
  }

  if (fitsLimits(trimmed, maxMessages, maxBytes)) {
    return trimmed;
  }

  // Single remaining turn still exceeds the byte cap: compact tool-result images and oversized text.
  trimmed = stripToolResultImages(trimmed);
  if (fitsLimits(trimmed, maxMessages, maxBytes)) {
    return trimmed;
  }

  trimmed = truncateOversizedToolResults(trimmed);
  if (fitsLimits(trimmed, maxMessages, maxBytes)) {
    return trimmed;
  }

  // Final safety cap on message count while preserving user/assistant pairing from the tail.
  if (trimmed.length > maxMessages) {
    const startIdx = trimmed.length - maxMessages;
    let safeStart = startIdx;
    while (
      safeStart < trimmed.length &&
      (trimmed[safeStart]!.role !== "user" || isToolResultUserMessage(trimmed[safeStart]!))
    ) {
      safeStart += 1;
    }
    trimmed = safeStart < trimmed.length ? trimmed.slice(safeStart) : [];
  }

  return trimmed;
}
