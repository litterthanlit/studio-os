export const EMBED_TICKET_PREFIX = "sos_et_";
export const EMBED_TICKET_TTL_MS = 60_000;

export const EMBED_HOST_KINDS = [
  "vscode",
  "cursor",
  "antigravity",
  "mcp-app",
] as const;

export type EmbedHostKind = (typeof EMBED_HOST_KINDS)[number];

const EMBED_HOST_KIND_SET = new Set<string>(EMBED_HOST_KINDS);
const CANVAS_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,120}$/;

export function isValidEmbedHostKind(value: unknown): value is EmbedHostKind {
  return typeof value === "string" && EMBED_HOST_KIND_SET.has(value);
}

/** Generate a single-use 256-bit CSPRNG embed ticket (`sos_et_` + base64url). */
export function generateEmbedTicket(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64url = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${EMBED_TICKET_PREFIX}${base64url}`;
}

/** SHA-256 hex digest of an embed ticket using Web Crypto. */
export async function hashEmbedTicket(ticket: string): Promise<string> {
  const bytes = new TextEncoder().encode(ticket);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function isValidCanvasId(value: string | null | undefined): value is string {
  return typeof value === "string" && CANVAS_ID_PATTERN.test(value);
}

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

/**
 * Build the `/embed/canvas` URL for IDE / MCP App hosts.
 * Never places any ticket or secret in the URL or query parameters.
 */
export function buildEmbedCanvasUrl(
  origin: string,
  params: {
    projectId: string;
    hostKind: EmbedHostKind;
    itemId?: string | null;
    nodeId?: string | null;
    directionId?: string | null;
    decisionId?: string | null;
  },
): string {
  const base = normalizeOrigin(origin);
  const search = new URLSearchParams();
  search.set("project", params.projectId);
  search.set("host", params.hostKind);
  if (isValidCanvasId(params.itemId)) {
    search.set("item", params.itemId);
    if (isValidCanvasId(params.nodeId)) {
      search.set("node", params.nodeId);
    }
  }
  if (isValidCanvasId(params.directionId)) {
    search.set("direction", params.directionId);
  }
  if (isValidCanvasId(params.decisionId)) {
    search.set("decision", params.decisionId);
  }
  return `${base}/embed/canvas?${search.toString()}`;
}
