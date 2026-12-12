// lib/ai/anthropic-chat.ts
// Claude models called directly through the Anthropic SDK, behind the same
// chat-completions shape every call site already uses. The router (model-router)
// sends "anthropic/…" models here when ANTHROPIC_API_KEY is set.

import Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";

type ChatParams = OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming;
type ChatStreamParams = OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming;
type ChatCompletion = OpenAI.Chat.Completions.ChatCompletion;
type ChatChunk = OpenAI.Chat.Completions.ChatCompletionChunk;
type FinishReason = OpenAI.Chat.Completions.ChatCompletion.Choice["finish_reason"];

export type ChatRequestOptions = { timeout?: number };

/** The slice of the OpenAI client the app uses. OpenRouter's client and the Anthropic adapter both fit it. */
export interface ChatClient {
  chat: {
    completions: {
      create(body: ChatParams, options?: ChatRequestOptions): Promise<ChatCompletion>;
      create(body: ChatStreamParams, options?: ChatRequestOptions): Promise<AsyncIterable<ChatChunk>>;
    };
  };
}

/** Models that still accept temperature; newer Claude models reject non-default sampling with a 400. */
const SAMPLING_MODELS = new Set(["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"]);
/** Thinking is on by default for every newer model and counts toward max_tokens. */
const THINKING_MIN_MAX_TOKENS = 4096;
const DEFAULT_MAX_TOKENS = 16000;

/** "anthropic/claude-haiku-5-5" → "claude-haiku-5-5". */
export function anthropicModelId(model: string): string {
  return model.startsWith("anthropic/") ? model.slice("anthropic/".length) : model;
}

export function toAnthropicRequest(params: ChatParams | ChatStreamParams): Anthropic.MessageCreateParamsNonStreaming {
  const model = anthropicModelId(params.model);
  const legacy = SAMPLING_MODELS.has(model);
  const system: Anthropic.TextBlockParam[] = [];
  const messages: Anthropic.MessageParam[] = [];

  for (const message of params.messages) {
    if (message.role === "system" || message.role === "developer") {
      system.push(...toTextBlocks(message.content));
    } else if (message.role === "user" || message.role === "assistant") {
      messages.push({ role: message.role, content: toContent(message.content ?? "") });
    } else {
      throw new Error(`Unsupported message role for Claude: ${message.role}`);
    }
  }

  const requested = params.max_completion_tokens ?? params.max_tokens ?? DEFAULT_MAX_TOKENS;
  const stop = typeof params.stop === "string" ? [params.stop] : params.stop ?? undefined;

  // Map OpenAI-style `response_format: { type: "json_schema", json_schema: { schema } }` to
  // Anthropic native constrained-decoding `output_config.format`. Schema-free `json_object`
  // has no Anthropic equivalent and is dropped (callers ask for JSON and parse tolerantly).
  const jsonSchemaFormat: Anthropic.JSONOutputFormat | undefined =
    params.response_format &&
    typeof params.response_format === "object" &&
    params.response_format.type === "json_schema" &&
    params.response_format.json_schema &&
    typeof params.response_format.json_schema.schema === "object" &&
    params.response_format.json_schema.schema !== null
      ? {
          type: "json_schema",
          schema: params.response_format.json_schema.schema as Record<string, unknown>,
        }
      : undefined;

  const outputConfig: Anthropic.OutputConfig | undefined =
    model.startsWith("claude-haiku-5") || jsonSchemaFormat
      ? {
          // Haiku runs the high-volume jobs (measure, classify, scoring): keep its thinking short.
          ...(model.startsWith("claude-haiku-5") ? { effort: "low" as const } : {}),
          ...(jsonSchemaFormat ? { format: jsonSchemaFormat } : {}),
        }
      : undefined;

  return {
    model,
    max_tokens: legacy ? requested : Math.max(requested, THINKING_MIN_MAX_TOKENS),
    messages,
    ...(system.length ? { system } : {}),
    ...(legacy && typeof params.temperature === "number" ? { temperature: params.temperature } : {}),
    ...(stop?.length ? { stop_sequences: stop } : {}),
    ...(outputConfig ? { output_config: outputConfig } : {}),
  };
}

type OpenAIContent = string | ReadonlyArray<{ type: string; text?: string; image_url?: { url: string }; cache_control?: unknown }> | null | undefined;

function toTextBlocks(content: OpenAIContent): Anthropic.TextBlockParam[] {
  if (!content) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.filter((part) => part.type === "text").map((part) => textBlock(part));
}

function toContent(content: OpenAIContent): string | Anthropic.ContentBlockParam[] {
  if (!content || typeof content === "string") return content ?? "";
  return content.map((part): Anthropic.ContentBlockParam => {
    if (part.type === "text") return textBlock(part);
    if (part.type === "image_url" && part.image_url) return imageBlock(part.image_url.url);
    throw new Error(`Unsupported content part for Claude: ${part.type}`);
  });
}

function textBlock(part: { text?: string; cache_control?: unknown }): Anthropic.TextBlockParam {
  return {
    type: "text",
    text: part.text ?? "",
    ...(part.cache_control ? { cache_control: { type: "ephemeral" as const } } : {}),
  };
}

const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/;

function imageBlock(url: string): Anthropic.ImageBlockParam {
  const data = DATA_URL.exec(url);
  if (data) {
    return { type: "image", source: { type: "base64", media_type: data[1] as Anthropic.Base64ImageSource["media_type"], data: data[2] } };
  }
  return { type: "image", source: { type: "url", url } };
}

function finishReason(stop: Anthropic.StopReason | null): FinishReason {
  switch (stop) {
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return "stop";
  }
}

/** Anthropic counts cached input separately; the telemetry expects OpenAI's totals. */
function toUsage(usage: Anthropic.Usage): OpenAI.Completions.CompletionUsage {
  const cached = usage.cache_read_input_tokens ?? 0;
  const prompt = usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0);
  return {
    prompt_tokens: prompt,
    completion_tokens: usage.output_tokens,
    total_tokens: prompt + usage.output_tokens,
    prompt_tokens_details: { cached_tokens: cached },
  };
}

export function toChatCompletion(message: Anthropic.Message): ChatCompletion {
  const content = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  return {
    id: message.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: `anthropic/${message.model}`,
    usage: toUsage(message.usage),
    choices: [{ index: 0, logprobs: null, finish_reason: finishReason(message.stop_reason), message: { role: "assistant", content, refusal: null } }],
  };
}

function chunk(id: string, model: string, delta: { content?: string }, finish: FinishReason | null, usage?: OpenAI.Completions.CompletionUsage): ChatChunk {
  return {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish, logprobs: null }],
    ...(usage ? { usage } : {}),
  };
}

async function* streamChunks(
  client: Anthropic,
  request: Anthropic.MessageCreateParamsNonStreaming,
  options?: ChatRequestOptions,
): AsyncGenerator<ChatChunk> {
  const stream = client.messages.stream(request, options);
  const model = `anthropic/${request.model}`;
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      yield chunk("stream", model, { content: event.delta.text }, null);
    }
  }
  const final = await stream.finalMessage();
  yield chunk(final.id, `anthropic/${final.model}`, {}, finishReason(final.stop_reason), toUsage(final.usage));
}

export function anthropicChatClient(client: Anthropic): ChatClient {
  function create(body: ChatParams, options?: ChatRequestOptions): Promise<ChatCompletion>;
  function create(body: ChatStreamParams, options?: ChatRequestOptions): Promise<AsyncIterable<ChatChunk>>;
  async function create(body: ChatParams | ChatStreamParams, options?: ChatRequestOptions): Promise<ChatCompletion | AsyncIterable<ChatChunk>> {
    const request = toAnthropicRequest(body);
    if (body.stream) return streamChunks(client, request, options);
    return toChatCompletion(await client.messages.create(request, options));
  }
  return { chat: { completions: { create } } };
}
