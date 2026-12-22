import type {
  AgentDirection,
  AgentDirectionKind,
  AgentDirectionStatus,
  BrainstormOption,
  BrainstormOptionRef,
  DirectionArtifactRef,
  DirectionMessage,
  DirectionMessageRole,
} from "./unified-canvas-state";

const VALID_DIRECTION_STATUSES = new Set<AgentDirectionStatus>([
  "pending",
  "in_progress",
  "options_ready",
  "picked",
  "done",
  "dismissed",
]);

const VALID_DIRECTION_KINDS = new Set<AgentDirectionKind>([
  "direction",
  "brainstorm",
]);

const VALID_MESSAGE_ROLES = new Set<DirectionMessageRole>([
  "user",
  "agent",
  "assistant",
]);

const VALID_TARGET_OUTPUTS = new Set<NonNullable<BrainstormOption["targetOutput"]>>([
  "designnode",
  "code-preview",
  "both",
]);

const VALID_ARTIFACT_KINDS = new Set<DirectionArtifactRef["kind"]>([
  "artboard",
  "frame",
  "code",
  "sketch",
  "reference",
]);

export const MAX_AGENT_DIRECTIONS = 50;
export const MAX_AGENT_DIRECTION_PROMPT_CHARS = 4000;
export const MAX_AGENT_DIRECTION_NOTE_CHARS = 2000;
export const MAX_AGENT_DIRECTION_LABEL_CHARS = 120;
export const MAX_DIRECTION_MESSAGES = 40;
export const MAX_BRAINSTORM_OPTIONS = 4;
export const MAX_DIRECTION_QUESTIONS = 3;
export const MAX_DIRECTION_ARTIFACTS = 8;
export const MAX_DIRECTION_LINKED_IDS = 16;
export const MAX_DIRECTION_UNDERSTANDING_CHARS = 1000;
export const MAX_DIRECTION_QUESTION_CHARS = 280;
export const MAX_OPTION_TITLE_CHARS = 120;
export const MAX_OPTION_SUMMARY_CHARS = 600;

const UNKNOWN_DIRECTION_TIMESTAMP = "1970-01-01T00:00:00.000Z";

export function isOpenAgentDirection(direction: AgentDirection): boolean {
  return (
    direction.status === "pending" ||
    direction.status === "in_progress" ||
    direction.status === "options_ready" ||
    direction.status === "picked"
  );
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

export function isValidAgentDirectionKind(value: unknown): value is AgentDirectionKind {
  return typeof value === "string" && VALID_DIRECTION_KINDS.has(value as AgentDirectionKind);
}

export function isValidDirectionMessageRole(value: unknown): value is DirectionMessageRole {
  return typeof value === "string" && VALID_MESSAGE_ROLES.has(value as DirectionMessageRole);
}

export function isValidDirectionArtifactKind(value: unknown): value is DirectionArtifactRef["kind"] {
  return typeof value === "string" && VALID_ARTIFACT_KINDS.has(value as DirectionArtifactRef["kind"]);
}

function readDirectionTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : undefined;
}

function sanitizeLinkedIdList(value: unknown, maxCount = MAX_DIRECTION_LINKED_IDS): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxCount) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeBrainstormOption(raw: unknown): BrainstormOption | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const id = typeof entry.id === "string" ? entry.id.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS) : "";
  const label = typeof entry.label === "string" ? entry.label.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS) : "";
  const title = typeof entry.title === "string" ? entry.title.trim().slice(0, MAX_OPTION_TITLE_CHARS) : "";
  const summary = typeof entry.summary === "string" ? entry.summary.trim().slice(0, MAX_OPTION_SUMMARY_CHARS) : "";
  if (!id || !label || !title || !summary) return null;

  const tradeoffs =
    typeof entry.tradeoffs === "string" && entry.tradeoffs.trim()
      ? entry.tradeoffs.trim().slice(0, MAX_OPTION_SUMMARY_CHARS)
      : undefined;
  const targetOutput =
    typeof entry.targetOutput === "string" &&
    VALID_TARGET_OUTPUTS.has(entry.targetOutput as NonNullable<BrainstormOption["targetOutput"]>)
      ? (entry.targetOutput as NonNullable<BrainstormOption["targetOutput"]>)
      : undefined;
  const artifactItemId =
    typeof entry.artifactItemId === "string" && entry.artifactItemId.trim()
      ? entry.artifactItemId.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
      : entry.artifactItemId === null
        ? null
        : undefined;

  return {
    id,
    label,
    title,
    summary,
    ...(tradeoffs !== undefined ? { tradeoffs } : {}),
    ...(targetOutput !== undefined ? { targetOutput } : {}),
    ...(artifactItemId !== undefined ? { artifactItemId } : {}),
  };
}

export function sanitizeBrainstormOptionRef(raw: unknown): BrainstormOptionRef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { optionMessageId, optionId } = raw as Record<string, unknown>;
  if (typeof optionMessageId !== "string" || typeof optionId !== "string") return undefined;
  const ref = {
    optionMessageId: optionMessageId.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS),
    optionId: optionId.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS),
  };
  return ref.optionMessageId && ref.optionId ? ref : undefined;
}

export function sanitizeDirectionArtifactRef(raw: unknown): DirectionArtifactRef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const itemId =
    typeof entry.itemId === "string" ? entry.itemId.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS) : "";
  const label =
    typeof entry.label === "string" ? entry.label.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS) : "";
  if (!itemId || !label || !isValidDirectionArtifactKind(entry.kind)) return null;
  return {
    itemId,
    kind: entry.kind,
    label,
  };
}

export function sanitizeDirectionMessage(raw: unknown): DirectionMessage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const id = typeof entry.id === "string" ? entry.id.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS) : "";
  if (!id || !isValidDirectionMessageRole(entry.role)) return null;

  const text =
    typeof entry.text === "string"
      ? entry.text.trim().slice(0, MAX_AGENT_DIRECTION_PROMPT_CHARS)
      : "";
  const authorLabel =
    typeof entry.authorLabel === "string" && entry.authorLabel.trim()
      ? entry.authorLabel.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
      : entry.authorLabel === null
        ? null
        : undefined;
  const understanding =
    typeof entry.understanding === "string" && entry.understanding.trim()
      ? entry.understanding.trim().slice(0, MAX_DIRECTION_UNDERSTANDING_CHARS)
      : entry.understanding === null
        ? null
        : undefined;

  let questions: string[] | undefined;
  if (Array.isArray(entry.questions) && entry.questions.length > 0) {
    const seenQ = new Set<string>();
    const outQ: string[] = [];
    for (const q of entry.questions) {
      if (typeof q !== "string") continue;
      const trimmed = q.trim().slice(0, MAX_DIRECTION_QUESTION_CHARS);
      if (!trimmed || seenQ.has(trimmed)) continue;
      seenQ.add(trimmed);
      outQ.push(trimmed);
      if (outQ.length >= MAX_DIRECTION_QUESTIONS) break;
    }
    if (outQ.length > 0) questions = outQ;
  }

  let options: BrainstormOption[] | undefined;
  if (Array.isArray(entry.options) && entry.options.length > 0) {
    const seenOpt = new Set<string>();
    const outOpt: BrainstormOption[] = [];
    for (const rawOpt of entry.options) {
      const opt = sanitizeBrainstormOption(rawOpt);
      if (!opt || seenOpt.has(opt.id)) continue;
      seenOpt.add(opt.id);
      outOpt.push(opt);
      if (outOpt.length >= MAX_BRAINSTORM_OPTIONS) break;
    }
    if (outOpt.length > 0) options = outOpt;
  }

  let artifacts: DirectionArtifactRef[] | undefined;
  if (Array.isArray(entry.artifacts) && entry.artifacts.length > 0) {
    const seenArt = new Set<string>();
    const outArt: DirectionArtifactRef[] = [];
    for (const rawArt of entry.artifacts) {
      const art = sanitizeDirectionArtifactRef(rawArt);
      if (!art) continue;
      const key = `${art.itemId}:${art.kind}`;
      if (seenArt.has(key)) continue;
      seenArt.add(key);
      outArt.push(art);
      if (outArt.length >= MAX_DIRECTION_ARTIFACTS) break;
    }
    if (outArt.length > 0) artifacts = outArt;
  }

  // Drop completely empty messages that carry no text or structured payload.
  if (!text && !understanding && !questions && !options && !artifacts) {
    return null;
  }

  const basedOn = sanitizeBrainstormOptionRef(entry.basedOn);
  const createdAt = readDirectionTimestamp(entry.createdAt) ?? UNKNOWN_DIRECTION_TIMESTAMP;

  return {
    id,
    role: entry.role,
    text,
    createdAt,
    ...(authorLabel !== undefined ? { authorLabel } : {}),
    ...(understanding !== undefined ? { understanding } : {}),
    ...(questions ? { questions } : {}),
    ...(options ? { options } : {}),
    ...(basedOn ? { basedOn } : {}),
    ...(artifacts ? { artifacts } : {}),
  };
}

function sanitizeDirectionMessages(value: unknown, pickedOptionMessageId?: string | null): DirectionMessage[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const seen = new Set<string>();
  const sanitized: DirectionMessage[] = [];
  for (const raw of value) {
    const msg = sanitizeDirectionMessage(raw);
    if (!msg || seen.has(msg.id)) continue;
    seen.add(msg.id);
    sanitized.push(msg);
  }
  if (sanitized.length === 0) return undefined;
  return trimDirectionMessages(sanitized, pickedOptionMessageId);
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
    const kind: AgentDirectionKind | undefined = isValidAgentDirectionKind(entry.kind)
      ? entry.kind
      : undefined;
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
      ? Array.from(
          new Set(
            entry.commentIds
              .filter((cid): cid is string => typeof cid === "string" && cid.trim().length > 0)
              .map((cid) => cid.trim()),
          ),
        )
      : undefined;
    const sketchItemIds = sanitizeLinkedIdList(entry.sketchItemIds, MAX_DIRECTION_LINKED_IDS);
    const referenceItemIds = sanitizeLinkedIdList(entry.referenceItemIds, MAX_DIRECTION_LINKED_IDS);
    const pickedOptionId =
      typeof entry.pickedOptionId === "string" && entry.pickedOptionId.trim()
        ? entry.pickedOptionId.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
        : entry.pickedOptionId === null
          ? null
          : undefined;
    const pickedOptionMessageId =
      typeof entry.pickedOptionMessageId === "string" && entry.pickedOptionMessageId.trim()
        ? entry.pickedOptionMessageId.trim().slice(0, MAX_AGENT_DIRECTION_LABEL_CHARS)
        : entry.pickedOptionMessageId === null
          ? null
          : undefined;
    const messages = sanitizeDirectionMessages(entry.messages, pickedOptionMessageId);
    const nextRowY =
      typeof entry.nextRowY === "number" && Number.isFinite(entry.nextRowY) ? entry.nextRowY : undefined;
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
      ...(kind !== undefined ? { kind } : {}),
      ...(targetItemId !== undefined ? { targetItemId } : {}),
      ...(targetNodeId !== undefined ? { targetNodeId } : {}),
      ...(targetName !== undefined ? { targetName } : {}),
      ...(commentIds && commentIds.length > 0 ? { commentIds } : {}),
      ...(sketchItemIds && sketchItemIds.length > 0 ? { sketchItemIds } : {}),
      ...(referenceItemIds && referenceItemIds.length > 0 ? { referenceItemIds } : {}),
      ...(pickedOptionId !== undefined ? { pickedOptionId } : {}),
      ...(pickedOptionMessageId !== undefined ? { pickedOptionMessageId } : {}),
      ...(nextRowY !== undefined ? { nextRowY } : {}),
      ...(messages && messages.length > 0 ? { messages } : {}),
      ...(agentNote !== undefined ? { agentNote } : {}),
      ...(actorLabel !== undefined ? { actorLabel } : {}),
    });
  }

  return sanitized.length > 0 ? trimAgentDirectionHistory(sanitized) : undefined;
}

/** Return the most recent message in `direction` that carries brainstorm options. */
export function getLatestBrainstormRound(
  direction: AgentDirection,
): { messageId: string; options: BrainstormOption[] } | null {
  const messages = direction.messages;
  if (!messages || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.options && msg.options.length > 0) {
      return { messageId: msg.id, options: msg.options };
    }
  }
  return null;
}

/** Return the options from the most recent message in `direction` that carries options. */
export function getLatestBrainstormOptions(direction: AgentDirection): BrainstormOption[] {
  return getLatestBrainstormRound(direction)?.options ?? [];
}

type ResolvedBrainstormOption = { messageId: string; option: BrainstormOption; options: BrainstormOption[] };

/**
 * A round ID binds the option to that exact message. Older clients may omit
 * the round only when exactly one option matches across the entire thread.
 */
export function resolvePickedBrainstormOption(
  direction: Pick<AgentDirection, "messages" | "pickedOptionId" | "pickedOptionMessageId">,
): ResolvedBrainstormOption | null {
  const { pickedOptionId, pickedOptionMessageId } = direction;
  if (!pickedOptionId) return null;
  const round = pickedOptionMessageId?.trim();
  let match: ResolvedBrainstormOption | null = null;
  for (const msg of direction.messages ?? []) {
    if (round != null && msg.id !== round) continue;
    if (!msg.options) continue;
    for (const option of msg.options) {
      if (option.id !== pickedOptionId) continue;
      if (match) return null;
      match = { messageId: msg.id, option, options: msg.options };
    }
  }
  return match;
}

/** Find the idea a "more like this" request or a later round grows from. */
export function resolveBrainstormOptionRef(
  direction: Pick<AgentDirection, "messages">,
  ref: BrainstormOptionRef,
): ResolvedBrainstormOption | null {
  return resolvePickedBrainstormOption({
    messages: direction.messages,
    pickedOptionId: ref.optionId,
    pickedOptionMessageId: ref.optionMessageId,
  });
}

/** The idea the builder asked for more of, while the agent has not answered. A pick replaces the request. */
export function getRequestedVariation(direction: AgentDirection): ResolvedBrainstormOption | null {
  if (direction.pickedOptionId || (direction.status !== "pending" && direction.status !== "in_progress")) return null;
  const messages = direction.messages ?? [];
  const asked = messages.map((message) => Boolean(message.basedOn && !message.options)).lastIndexOf(true);
  const basedOn = messages[asked]?.basedOn;
  // A round the agent sent before it saw the request does not answer it.
  const answered = messages.slice(asked + 1).some(
    ({ options, basedOn: answers }) =>
      options && answers?.optionMessageId === basedOn?.optionMessageId && answers?.optionId === basedOn?.optionId,
  );
  return basedOn && !answered ? resolveBrainstormOptionRef(direction, basedOn) : null;
}

/**
 * The newest direction whose latest round is not in `seen` and still waits for a choice.
 * Adds every round to `seen`, picked ones included, so reopening a choice is not news.
 */
export function takeNewestIdeaArrival(
  directions: readonly AgentDirection[] | undefined,
  seen: Set<string>,
): AgentDirection | null {
  let newest: AgentDirection | null = null;
  for (const direction of directions ?? []) {
    const round = getLatestBrainstormRound(direction);
    const key = `${direction.id}:${round?.messageId}`;
    if (!round || seen.has(key)) continue;
    seen.add(key);
    if (!isOpenAgentDirection(direction) || direction.status === "picked") continue;
    if (!newest || direction.updatedAt > newest.updatedAt) newest = direction;
  }
  return newest;
}

/** Set or clear both identifiers together. A round-only patch can silently retarget a pick. */
export function resolveBrainstormPickChange(
  direction: AgentDirection,
  change: Pick<AgentDirection, "pickedOptionId" | "pickedOptionMessageId">,
) {
  if (change.pickedOptionId === undefined) {
    return change.pickedOptionMessageId === undefined ? {} : null;
  }
  if (change.pickedOptionId === null) {
    return change.pickedOptionMessageId == null ? { pickedOptionId: null, pickedOptionMessageId: null } : null;
  }
  const match = resolvePickedBrainstormOption({
    messages: direction.messages,
    pickedOptionId: change.pickedOptionId.trim(),
    pickedOptionMessageId: change.pickedOptionMessageId,
  });
  return match ? { pickedOptionId: match.option.id, pickedOptionMessageId: match.messageId } : null;
}

/** Preserve the selected option round when the oldest messages would otherwise fall off. */
export function trimDirectionMessages(
  messages: DirectionMessage[],
  pickedOptionMessageId?: string | null,
): DirectionMessage[] {
  if (messages.length <= MAX_DIRECTION_MESSAGES) return messages;
  const recent = messages.slice(-MAX_DIRECTION_MESSAGES);
  const selected = pickedOptionMessageId && messages.find((entry) => entry.id === pickedOptionMessageId);
  if (selected && !recent.includes(selected)) recent[0] = selected;
  return recent;
}

/**
 * Find the most recent open/picked brainstorm direction whose active option round
 * (latest round, or the explicitly picked round when an earlier round was picked)
 * links `artifactItemId === itemId`. Used by canvas option badges and quick actions.
 */
export function findActiveBrainstormOptionForItem(
  directions: readonly AgentDirection[] | undefined,
  itemId: string,
): {
  direction: AgentDirection;
  option: BrainstormOption;
  messageId: string;
  isPicked: boolean;
  isInPickedRound: boolean;
} | null {
  if (!directions || directions.length === 0 || !itemId) return null;

  const candidates = directions
    .map((direction, index) => ({
      direction,
      index,
      updatedAtMs: Number.isFinite(Date.parse(direction.updatedAt))
        ? Date.parse(direction.updatedAt)
        : 0,
    }))
    .filter(({ direction }) => {
      if (!isOpenAgentDirection(direction)) return false;
      if (direction.kind === "direction") return false;
      return getLatestBrainstormOptions(direction).length > 0;
    })
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.index - b.index);

  for (const { direction } of candidates) {
    const latestRound = getLatestBrainstormRound(direction);
    const picked = resolvePickedBrainstormOption(direction);

    if (latestRound) {
      const match = latestRound.options.find((option) => option.artifactItemId === itemId);
      if (match) {
        const matchesPickedRound = Boolean(picked && picked.messageId === latestRound.messageId);
        return {
          direction,
          option: match,
          messageId: latestRound.messageId,
          isPicked: Boolean(matchesPickedRound && picked?.option.id === match.id),
          isInPickedRound: Boolean(direction.status === "picked" && matchesPickedRound),
        };
      }
    }

    if (picked && picked.messageId !== latestRound?.messageId) {
      const match = picked.options.find((option) => option.artifactItemId === itemId);
      if (match) {
        return {
          direction,
          option: match,
          messageId: picked.messageId,
          isPicked: picked.option.id === match.id,
          isInPickedRound: direction.status === "picked",
        };
      }
    }
  }

  return null;
}

/** Like `findActiveBrainstormOptionForItem`, and also finds ideas from earlier rounds, so any idea can be reopened. */
export function findBrainstormOptionForItem(
  directions: readonly AgentDirection[] | undefined,
  itemId: string,
): ReturnType<typeof findActiveBrainstormOptionForItem> {
  const active = findActiveBrainstormOptionForItem(directions, itemId);
  if (active || !itemId) return active;
  for (const direction of directions ?? []) {
    if (!isOpenAgentDirection(direction) || direction.kind === "direction") continue;
    for (const message of direction.messages ?? []) {
      const option = message.options?.find((entry) => entry.artifactItemId === itemId);
      if (option) {
        return { direction, option, messageId: message.id, isPicked: false, isInPickedRound: false };
      }
    }
  }
  return null;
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
  const isBrainstorm = direction.kind === "brainstorm";
  const hasSketches = (direction.sketchItemIds?.length ?? 0) > 0;

  const lines: string[] = [
    isBrainstorm ? "### Studio OS Brainstorm" : "### Studio OS Direction",
    "",
    direction.prompt.trim(),
    "",
    `- **Direction ID:** \`${direction.id}\``,
    `- **Status:** \`${direction.status}\``,
  ];

  if (direction.kind) {
    lines.push(`- **Kind:** \`${direction.kind}\``);
  }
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
  if (direction.sketchItemIds && direction.sketchItemIds.length > 0) {
    lines.push(
      `- **Sketches:** ${direction.sketchItemIds.map((id) => `\`${id}\``).join(", ")}`,
    );
  }
  if (direction.referenceItemIds && direction.referenceItemIds.length > 0) {
    lines.push(
      `- **References:** ${direction.referenceItemIds.map((id) => `\`${id}\``).join(", ")}`,
    );
  }
  if (direction.pickedOptionId) {
    const picked = resolvePickedBrainstormOption(direction);
    lines.push(
      picked
        ? `- **Picked Option:** ${picked.option.label} — ${picked.option.title} (\`${picked.option.id}\`) in round \`${picked.messageId}\``
        : "- **Unresolved selection.** Ask the builder to select the option again before implementing.",
    );
  }

  const wanted = getRequestedVariation(direction);
  if (wanted) {
    lines.push(
      `- **Wanted next:** 2 to 4 variations of ${wanted.option.label} — ${wanted.option.title} (\`${wanted.option.id}\`) in round \`${wanted.messageId}\`${wanted.option.artifactItemId ? `, canvas item \`${wanted.option.artifactItemId}\`` : ""}. Look at it first, keep what works and change one thing in each. Pass this direction ID to \`present_visual_options\` and Studio places them under it.`,
    );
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

  if (direction.messages && direction.messages.length > 0) {
    const recent = direction.messages.slice(-6);
    lines.push("", "**Recent Thread Messages:**");
    for (const msg of recent) {
      const who = msg.authorLabel?.trim() || msg.role;
      const summaryText = msg.text.trim() || msg.understanding?.trim() || "(structured update)";
      const extras: string[] = [];
      if (msg.options && msg.options.length > 0) {
        extras.push(`${msg.options.length} option${msg.options.length === 1 ? "" : "s"}`);
      }
      if (msg.questions && msg.questions.length > 0) {
        extras.push(`${msg.questions.length} question${msg.questions.length === 1 ? "" : "s"}`);
      }
      const suffix = extras.length > 0 ? ` _(${extras.join(", ")})_` : "";
      lines.push(`- **${who}:** ${summaryText}${suffix}`);
    }
  }

  if (isBrainstorm || hasSketches) {
    lines.push(
      "",
      "_Use Studio OS MCP `get_design_brief`, `get_references`, and `get_render(sketchId)` to see full taste + sketch context, call `present_visual_options` to place 2–4 taste-calibrated visual options side-by-side on the canvas (and share/open the returned `canvasUrl`), and call `update_direction` (`in_progress` → `options_ready` / `done`) with `reply` or `agentNote`._",
    );
  } else {
    lines.push(
      "",
      "_Use Studio OS MCP `get_directions` to fetch full context, and `update_direction` (`in_progress` → `done`) with `agentNote` when complete._",
    );
  }

  return lines.join("\n");
}
