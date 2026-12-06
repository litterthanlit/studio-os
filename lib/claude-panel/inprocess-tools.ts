import type Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  registerStudioOsMcpTools,
  type StudioOsMcpContext,
} from "@/lib/agent/mcp-tool-registry";

export const CLAUDE_PANEL_EXCLUDED_TOOLS: readonly string[] = [
  "list_projects",
  "app_pick_brainstorm_option",
  "app_add_canvas_annotation",
] as const;

export type StudioToolImage = {
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
};

export type StudioToolCallResult = {
  content: string;
  isError: boolean;
  images?: StudioToolImage[];
};

export type StudioToolsConnection = {
  tools: Anthropic.Beta.Messages.BetaTool[];
  call(name: string, input: unknown): Promise<StudioToolCallResult>;
  close(): Promise<void>;
};

const SUPPORTED_IMAGE_MIME_TYPES = new Set<StudioToolImage["mediaType"]>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

function isExcludedTool(name: string): boolean {
  return name.startsWith("app_") || CLAUDE_PANEL_EXCLUDED_TOOLS.includes(name);
}

function normalizeInputSchema(
  schema: Record<string, unknown> | undefined,
): Anthropic.Beta.Messages.BetaTool.InputSchema {
  if (!schema || typeof schema !== "object") {
    return { type: "object", properties: {} };
  }
  return {
    ...schema,
    type: "object",
    properties:
      schema.properties && typeof schema.properties === "object"
        ? schema.properties
        : {},
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function connectStudioTools(
  context: StudioOsMcpContext,
): Promise<StudioToolsConnection> {
  const server = new McpServer(
    { name: "studio-os-claude-panel-server", version: "0.4.0" },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true },
      },
    },
  );
  registerStudioOsMcpTools(server, () => context);

  const client = new Client({
    name: "studio-os-claude-panel-client",
    version: "0.4.0",
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  let connected = false;
  try {
    await client.connect(clientTransport);
    connected = true;
    const listed = await client.listTools();

    const allowedNames = new Set<string>();
    const tools: Anthropic.Beta.Messages.BetaTool[] = [];

    for (const tool of listed.tools) {
      if (isExcludedTool(tool.name)) continue;
      allowedNames.add(tool.name);
      tools.push({
        name: tool.name,
        description: tool.description ?? "",
        input_schema: normalizeInputSchema(
          tool.inputSchema as Record<string, unknown> | undefined,
        ),
        eager_input_streaming: true,
      });
    }

    async function call(name: string, input: unknown): Promise<StudioToolCallResult> {
      if (isExcludedTool(name) || !allowedNames.has(name)) {
        return {
          content: JSON.stringify({
            error: `Tool "${name}" is not available in the Claude panel`,
          }),
          isError: true,
        };
      }

      if (input !== undefined && input !== null && !isPlainObject(input)) {
        return {
          content: JSON.stringify({ error: "Tool input must be a JSON object" }),
          isError: true,
        };
      }

      try {
        const result = await client.callTool({
          name,
          arguments: isPlainObject(input) ? input : {},
        });

        const rawContent = Array.isArray(result.content) ? result.content : [];
        const textParts: string[] = [];
        const images: StudioToolImage[] = [];

        for (const part of rawContent) {
          if (!part || typeof part !== "object") continue;
          const typed = part as Record<string, unknown>;
          if (typed.type === "text" && typeof typed.text === "string") {
            textParts.push(typed.text);
          } else if (
            typed.type === "image" &&
            typeof typed.data === "string" &&
            typeof typed.mimeType === "string" &&
            SUPPORTED_IMAGE_MIME_TYPES.has(
              typed.mimeType as StudioToolImage["mediaType"],
            )
          ) {
            images.push({
              mediaType: typed.mimeType as StudioToolImage["mediaType"],
              data: typed.data,
            });
          }
        }

        const isError = Boolean(result.isError);
        const content =
          textParts.join("\n") ||
          (isError ? JSON.stringify({ error: `Tool "${name}" failed` }) : "{}");

        return {
          content,
          isError,
          ...(images.length > 0 ? { images } : {}),
        };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : `Tool "${name}" failed`;
        return {
          content: JSON.stringify({ error: message }),
          isError: true,
        };
      }
    }

    async function close(): Promise<void> {
      await Promise.allSettled([client.close(), server.close()]);
    }

    return { tools, call, close };
  } catch (error) {
    await Promise.allSettled([
      connected ? client.close() : Promise.resolve(),
      server.close(),
    ]);
    throw error;
  }
}
