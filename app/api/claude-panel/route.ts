import Anthropic from "@anthropic-ai/sdk";
import { NextRequest, NextResponse } from "next/server";
import {
  agentConvexAuthFromResult,
  authorizeAgentProjectAccess,
  authorizeAgentRequest,
  isDevAuthBypassEnabled,
} from "@/lib/agent/agent-api-auth";
import {
  isAgentOAuthAccessToken,
  isAgentPersonalAccessToken,
} from "@/lib/agent/agent-token";
import {
  agentRateLimitSubject,
  consumeClaudePanelDailyCaps,
} from "@/lib/agent/agent-rate-limit";
import {
  agentLoadRepoSnapshot,
  type AgentRepoSnapshotRow,
} from "@/lib/agent/convex-agent-client";
import { createInProcessMcpDispatch } from "@/lib/agent/mcp-inprocess-dispatch";
import { originFromRequest } from "@/lib/agent/mcp-tool-registry";
import {
  appendSelectionContextToLatestUserMessage,
  boundHistoryForNextTurn,
} from "@/lib/claude-panel/history";
import {
  connectStudioTools,
  type StudioToolsConnection,
} from "@/lib/claude-panel/inprocess-tools";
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

/**
 * At most one Claude Panel turn streaming in flight per caller on this server instance.
 * Callers without a rate-limit subject share the "anonymous" slot.
 */
const inFlight = new Map<string, boolean>();

type ClaudePanelRequestBody = {
  projectId?: unknown;
  messages?: unknown;
  selection?: unknown;
  selectionChanged?: unknown;
};

function parseSelection(raw: unknown): ClaudePanelSelection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const itemId =
    typeof record.itemId === "string" ? record.itemId.trim().slice(0, 160) : "";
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

export async function POST(req: NextRequest) {
  // `/api/claude-panel` is strictly for signed-in Convex user sessions (never MCP PATs,
  // third-party OAuth tokens, or internal service secrets). Reject non-JWT credentials
  // before `authorizeAgentRequest` so PAT/OAuth tokens never trigger Convex resolve calls.
  if (!isDevAuthBypassEnabled()) {
    const providedSecret = req.headers.get("x-studio-os-service-secret")?.trim();
    const bearerToken =
      req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
    if (
      providedSecret ||
      !bearerToken ||
      isAgentPersonalAccessToken(bearerToken) ||
      isAgentOAuthAccessToken(bearerToken)
    ) {
      return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    }
  }

  const preAuth = await authorizeAgentRequest(req);
  if (!preAuth.ok) {
    return NextResponse.json({ error: preAuth.error }, { status: preAuth.status });
  }
  if (!preAuth.devBypass && (preAuth.serviceSecret || !preAuth.userId)) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }

  const guarded = await readGuardedJson<ClaudePanelRequestBody>(req, {
    requireAuth: false,
    maxBytes: MAX_REQUEST_BYTES,
    rateLimit: {
      namespace: "claude-panel",
      limit: 30,
      windowMs: 60 * 60 * 1000,
      subjectKey: agentRateLimitSubject(preAuth),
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

  const parsedMessages = parseMessages(guarded.body?.messages);
  if (!parsedMessages) {
    return NextResponse.json(
      { error: "messages must be a non-empty array of user/assistant messages" },
      { status: 400 },
    );
  }

  const selection = parseSelection(guarded.body?.selection);
  const selectionChanged =
    typeof guarded.body?.selectionChanged === "boolean"
      ? guarded.body.selectionChanged
      : parsedMessages.length === 1 && selection !== null;

  const projectAuth = await authorizeAgentProjectAccess(req, projectId, preAuth);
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

  const dailySubject =
    agentRateLimitSubject(projectAuth) ??
    (guarded.userId ? `user:${guarded.userId}` : null);
  const slot = dailySubject ?? "anonymous";
  if (inFlight.get(slot)) {
    return NextResponse.json(
      { error: "A Claude panel turn is already running for this caller; wait for it to finish" },
      { status: 429 },
    );
  }
  inFlight.set(slot, true);
  let released = false;
  const releaseSlot = () => {
    if (!released) {
      released = true;
      inFlight.delete(slot);
    }
  };
  let streamOwnsSlot = false;

  try {
    if (dailySubject) {
      const daily = await consumeClaudePanelDailyCaps(dailySubject);
      if (!daily.allowed) {
        return NextResponse.json(
          {
            error:
              daily.scope === "user"
                ? "Daily Claude panel limit reached for this account"
                : "Studio OS is at its daily Claude panel capacity",
          },
          { status: 429, headers: { "Retry-After": String(daily.retryAfterSeconds) } },
        );
      }
    }

    const origin = originFromRequest(req);
    const authHeader = req.headers.get("authorization");
    const dispatch = createInProcessMcpDispatch(origin, req, {
      auth: {
        ...projectAuth,
        boundProjectId: projectId,
      },
      verifiedProjectIds: new Set([projectId]),
    });

    let repoSummary: string | null = null;
    if (!projectAuth.devBypass && projectAuth.projectId) {
      const convexAuth = agentConvexAuthFromResult(projectAuth);
      const snapshot = await agentLoadRepoSnapshot(
        convexAuth,
        projectAuth.projectId,
      ).catch(() => null);
      repoSummary = formatRepoSummary(snapshot);
    }

    // Keep the system prompt completely stable across turns so replaying signed thinking blocks
    // never invalidates the prefix. Selection updates are appended to the new user message instead.
    const system = buildClaudePanelSystem({
      projectId,
      repoSummary,
      selection: null,
    });

    const messages = appendSelectionContextToLatestUserMessage(
      parsedMessages,
      selection,
      selectionChanged,
    );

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
        streamOwnsSlot = true;
        let closed = false;
        const send = (
          payload:
            | ClaudePanelEvent
            | { type: "history"; messages: Anthropic.Beta.Messages.BetaMessageParam[] },
        ) => {
          if (closed || abortController.signal.aborted) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          } catch {
            closed = true;
          }
        };

        let studio: StudioToolsConnection | null = null;
        try {
          if (!abortController.signal.aborted) {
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
              messages: boundHistoryForNextTurn(updatedMessages),
            });
          }
        } catch (error) {
          if (!abortController.signal.aborted) {
            const message =
              error instanceof Error ? error.message : "Claude panel turn failed";
            send({ type: "stopped", reason: "error", message });
          }
        } finally {
          req.signal.removeEventListener("abort", onRequestAbort);
          await studio?.close().catch(() => undefined);
          releaseSlot();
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
  } finally {
    if (!streamOwnsSlot) {
      releaseSlot();
    }
  }
}
