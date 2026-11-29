import type { AgentDirection, AgentDirectionStatus } from "./unified-canvas-state";

const VALID_DIRECTION_STATUSES = new Set<AgentDirectionStatus>([
  "pending",
  "in_progress",
  "done",
  "dismissed",
]);

export const MAX_AGENT_DIRECTIONS = 50;
export const MAX_AGENT_DIRECTION_PROMPT_CHARS = 4000;
export const MAX_AGENT_DIRECTION_NOTE_CHARS = 2000;
export const MAX_AGENT_DIRECTION_LABEL_CHARS = 120;

const UNKNOWN_DIRECTION_TIMESTAMP = "1970-01-01T00:00:00.000Z";

export function isOpenAgentDirection(direction: AgentDirection): boolean {
  return direction.status === "pending" || direction.status === "in_progress";
}

export function canQueueAgentDirection(directions?: readonly AgentDirection[]): boolean {
  return (directions?.filter(isOpenAgentDirection).length ?? 0) < MAX_AGENT_DIRECTIONS;
}

/** Keep open work, including overflow from concurrent queue additions. */
export function trimAgentDirectionHistory(directions: AgentDirection[]): AgentDirection[] {
  if (directions.length <= MAX_AGENT_DIRECTIONS) return directions;
  let resolvedSlots = Math.max(0, MAX_AGENT_DIRECTIONS - directions.filter(isOpenAgentDirection).length);
  return directions.filter((direction) => {
    if (isOpenAgentDirection(direction)) return true;
    if (resolvedSlots === 0) return false;
    resolvedSlots -= 1;
    return true;
  });
}

export function isValidAgentDirectionStatus(value: unknown): value is AgentDirectionStatus {
  return typeof value === "string" && VALID_DIRECTION_STATUSES.has(value as AgentDirectionStatus);
}

function readDirectionTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : undefined;
}

/**
 * Validate and sanitize remote/persisted `agentDirections` entries.
 * Returns undefined when the input is absent or yields zero valid entries.
 */
export function sanitizeAgentDirections(value: unknown): AgentDirection[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;

  const seen = new Set<string>();
  const sanitized: AgentDirection[] = [];

  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const prompt = typeof entry.prompt === "string"
      ? entry.prompt.trim().slice(0, MAX_AGENT_DIRECTION_PROMPT_CHARS)
      : "";
    if (!id || !prompt || seen.has(id)) continue;
    seen.add(id);

    const status: AgentDirectionStatus = isValidAgentDirectionStatus(entry.status)
      ? entry.status
      : "pending";
    const savedUpdatedAt = readDirectionTimestamp(entry.updatedAt);
    const createdAt = readDirectionTimestamp(entry.createdAt) ?? savedUpdatedAt ?? UNKNOWN_DIRECTION_TIMESTAMP;
    const updatedAt = savedUpdatedAt ?? createdAt;

    const targetItemId =
      typeof entry.targetItemId === "string" && entry.targetItemId.trim()
        ? entry.targetItemId.trim()
        : entry.targetItemId === null
          ? null
          : undefined;
    const targetNodeId =
      typeof entry.targetNodeId === "string" && entry.targetNodeId.trim()
        ? entry.targetNodeId.trim()
        : entry.targetNodeId === null
          ? null
          : undefined;
    const targetName =
      typeof entry.targetName === "string" && entry.targetName.trim()
        ? entry.targetName.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
        : entry.targetName === null
          ? null
          : undefined;
    const commentIds = Array.isArray(entry.commentIds)
      ? entry.commentIds
          .filter((cid): cid is string => typeof cid === "string" && cid.trim().length > 0)
          .map((cid) => cid.trim())
      : undefined;
    const agentNote =
      typeof entry.agentNote === "string" && entry.agentNote.trim()
        ? entry.agentNote.trim().slice(0, MAX_AGENT_DIRECTION_NOTE_CHARS)
        : entry.agentNote === null
          ? null
          : undefined;
    const actorLabel =
      typeof entry.actorLabel === "string" && entry.actorLabel.trim()
        ? entry.actorLabel.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
        : entry.actorLabel === null
          ? null
          : undefined;

    sanitized.push({
      id,
      prompt,
      status,
      createdAt,
      updatedAt,
      ...(targetItemId !== undefined ? { targetItemId } : {}),
      ...(targetNodeId !== undefined ? { targetNodeId } : {}),
      ...(targetName !== undefined ? { targetName } : {}),
      ...(commentIds && commentIds.length > 0 ? { commentIds } : {}),
      ...(agentNote !== undefined ? { agentNote } : {}),
      ...(actorLabel !== undefined ? { actorLabel } : {}),
    });
  }

  return sanitized.length > 0 ? trimAgentDirectionHistory(sanitized) : undefined;
}

/**
 * Format a queued AgentDirection into a copy-paste-ready Markdown handoff brief
 * so designers can either let MCP read `get_directions` or paste the brief directly into agent chat.
 */
export function formatAgentDirectionBrief(args: {
  direction: AgentDirection;
  projectId?: string;
  comments?: Array<{
    id: string;
    text: string;
    author?: string;
    resolved?: boolean;
    replies?: Array<{ author: string; text: string }>;
  }>;
}): string {
  const { direction, projectId, comments = [] } = args;
  const lines: string[] = [
    "### Studio OS Direction",
    "",
    direction.prompt.trim(),
    "",
    `- **Direction ID:** \`${direction.id}\``,
    `- **Status:** \`${direction.status}\``,
  ];

  if (projectId) {
    lines.push(`- **Project ID:** \`${projectId}\``);
  }
  if (direction.targetName || direction.targetItemId || direction.targetNodeId) {
    const targetParts = [
      direction.targetName ?? null,
      direction.targetItemId ? `item:\`${direction.targetItemId}\`` : null,
      direction.targetNodeId ? `node:\`${direction.targetNodeId}\`` : null,
    ].filter(Boolean);
    if (targetParts.length > 0) {
      lines.push(`- **Target:** ${targetParts.join(" · ")}`);
    }
  }

  if (comments.length > 0) {
    lines.push("", "**Pinned Canvas Comments:**");
    for (const comment of comments) {
      const author = comment.author ? `${comment.author}: ` : "";
      const status = comment.resolved ? " (resolved)" : "";
      lines.push(`- [${comment.id}]${status} ${author}${comment.text.trim()}`);
      for (const reply of comment.replies ?? []) {
        lines.push(`  - ${reply.author}: ${reply.text.trim()}`);
      }
    }
  }

  lines.push(
    "",
    "_Use Studio OS MCP `get_directions` to fetch full context, and `update_direction` (`in_progress` → `done`) with `agentNote` when complete._",
  );

  return lines.join("\n");
}
