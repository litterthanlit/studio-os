import Anthropic from "@anthropic-ai/sdk";
import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
} from "@/lib/agent/agent-api-auth";
import {
  agentLoadRepoSnapshot,
  type AgentRepoSnapshotRow,
} from "@/lib/agent/convex-agent-client";
import { createInProcessMcpDispatch } from "@/lib/agent/mcp-inprocess-dispatch";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import { connectStudioTools, type StudioToolsConnection } from "@/lib/claude-panel/inprocess-tools";
import {
  buildClaudePanelSystem,
  runClaudePanelTurn,
  type ClaudePanelEvent,
  type ClaudePanelSelection,
} from "@/lib/claude-panel/run-turn";
import { readGuardedJson } from "@/lib/security/api-guard";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGES = 200;
const HISTORY_IMAGE_TRIM_BYTES = 512 * 1024;

type ClaudePanelRequestBody = {
  projectId?: unknown;
  messages?: unknown;
  selection?: unknown;
};

function parseSelection(raw: unknown): ClaudePanelSelection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const itemId = typeof record.itemId === "string" ? record.itemId.trim().slice(0, 160) : "";
  if (!itemId) return null;
  const nodeIds = Array.isArray(record.nodeIds)
    ? record.nodeIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim().slice(0, 160))
        .slice(0, 24)
    : [];
  return { itemId, nodeIds };
}

function parseMessages(
  raw: unknown,
): Anthropic.Beta.Messages.BetaMessageParam[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) {
    return null;
  }
  const out: Anthropic.Beta.Messages.BetaMessageParam[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (record.role !== "user" && record.role !== "assistant") return null;
    const { content } = record;
    if (typeof content !== "string" && !Array.isArray(content)) return null;
    if (typeof content === "string" && content.trim().length === 0) return null;
    if (Array.isArray(content) && content.length === 0) return null;
    out.push({
      role: record.role,
      content: content as Anthropic.Beta.Messages.BetaMessageParam["content"],
    });
  }
  return out;
}

function formatRepoSummary(snapshot: AgentRepoSnapshotRow): string | null {
  if (!snapshot) return null;
  const lines: string[] = [];
  const headerParts = [
    snapshot.fullName ? `Repo: ${snapshot.fullName}` : null,
    snapshot.framework ? `Framework: ${snapshot.framework}` : null,
    snapshot.tailwindVersion ? `Tailwind: ${snapshot.tailwindVersion}` : null,
  ].filter(Boolean);
  if (headerParts.length > 0) {
    lines.push(headerParts.join(" · "));
  }

  const routes = Array.isArray(snapshot.routes)
    ? snapshot.routes
        .map((r) => (r && typeof r === "object" && "path" in r ? String(r.path) : ""))
        .filter(Boolean)
    : [];
  if (routes.length > 0) {
    lines.push(
      `Routes (${routes.length}): ${routes.slice(0, 12).join(", ")}${routes.length > 12 ? ", …" : ""}`,
    );
  }

  const components = Array.isArray(snapshot.components)
    ? snapshot.components
        .map((c) => (c && typeof c === "object" && "name" in c ? String(c.name) : ""))
        .filter(Boolean)
    : [];
  if (components.length > 0) {
    lines.push(
      `Components (${components.length}): ${components.slice(0, 16).join(", ")}${components.length > 16 ? ", …" : ""}`,
    );
  }

  return lines.length > 0 ? lines.join("\n") : null;
}

/**
 * Strips heavy base64 images from older tool_result entries if serialized history grows large,
 * keeping assistant messages (including thinking signatures) completely untouched.
 */
function compactHistoryForClient(
  messages: Anthropic.Beta.Messages.BetaMessageParam[],
): Anthropic.Beta.Messages.BetaMessageParam[] {
  const serialized = JSON.stringify(messages);
  if (serialized.length <= HISTORY_IMAGE_TRIM_BYTES) return messages;

  return messages.map((msg) => {
    if (msg.role !== "user" || !Array.isArray(msg.content)) return msg;
    const nextContent = msg.content.map((block) => {
      if (
        !block ||
        typeof block !== "object" ||
        block.type !== "tool_result" ||
        !Array.isArray(block.content)
      ) {
        return block;
      }
      return {
        ...block,
        content: block.content.map((part) => {
          if (part && typeof part === "object" && part.type === "image") {
            return {
              type: "text" as const,
              text: "[previous canvas image omitted from history]",
            };
          }
          return part;
        }),
      };
    });
    return { ...msg, content: nextContent };
  });
}

export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<ClaudePanelRequestBody>(req, {
    requireAuth: true,
    maxBytes: MAX_REQUEST_BYTES,
    rateLimit: {
      namespace: "claude-panel",
      limit: 30,
      windowMs: 60 * 60 * 1000,
    },
  });
  if (!guarded.ok) return guarded.response;

  const projectId =
    typeof guarded.body?.projectId === "string"
      ? guarded.body.projectId.trim().slice(0, 160)
      : "";
  if (!projectId) {
    return NextResponse.json({ error: "projectId is required" }, { status: 400 });
  }

  const messages = parseMessages(guarded.body?.messages);
  if (!messages) {
    return NextResponse.json(
      { error: "messages must be a non-empty array of user/assistant messages" },
      { status: 400 },
    );
  }

  const selection = parseSelection(guarded.body?.selection);

  const projectAuth = await authorizeAgentProjectAccess(req, projectId);
  if (!projectAuth.ok) {
    return NextResponse.json(
      { error: projectAuth.error },
      { status: projectAuth.status },
    );
  }

  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { error: "claude_unconfigured" },
      { status: 503 },
    );
  }

  const origin = originFromRequest(req);
  const authHeader = req.headers.get("authorization");
  const dispatch = createInProcessMcpDispatch(origin, req);

  let repoSummary: string | null = null;
  if (!projectAuth.devBypass && projectAuth.projectId) {
    const convexAuth = agentConvexAuthFromResult(projectAuth);
    const snapshot = await agentLoadRepoSnapshot(
      convexAuth,
      projectAuth.projectId,
    ).catch(() => null);
    repoSummary = formatRepoSummary(snapshot);
  }

  const system = buildClaudePanelSystem({
    projectId,
    repoSummary,
    selection,
  });

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const onRequestAbort = () => abortController.abort();
  if (req.signal.aborted) {
    abortController.abort();
  } else {
    req.signal.addEventListener("abort", onRequestAbort, { once: true });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (payload: ClaudePanelEvent | { type: "history"; messages: Anthropic.Beta.Messages.BetaMessageParam[] }) => {
        if (closed || abortController.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          closed = true;
        }
      };

      let studio: StudioToolsConnection | null = null;
      try {
        studio = await connectStudioTools({
          apiBase: origin,
          headers: authHeader ? { authorization: authHeader } : {},
          defaultProjectId: projectId,
          dispatch,
        });

        const client = new Anthropic({ apiKey });
        const updatedMessages = await runClaudePanelTurn({
          client,
          messages,
          system,
          studio,
          onEvent: send,
          signal: abortController.signal,
        });

        send({
          type: "history",
          messages: compactHistoryForClient(updatedMessages),
        });
      } catch (error) {
        if (!abortController.signal.aborted) {
          const message =
            error instanceof Error ? error.message : "Claude panel turn failed";
          send({ type: "stopped", reason: "error", message });
        }
      } finally {
        req.signal.removeEventListener("abort", onRequestAbort);
        await studio?.close().catch(() => undefined);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Stream already closed by client disconnect
          }
        }
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
