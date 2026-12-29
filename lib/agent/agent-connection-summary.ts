export type AgentConnectionGrant = {
  clientName: string;
  projectId?: string | null;
};

export type AgentConnectionToken = {
  name: string;
  projectId?: string | null;
  expiresAt?: number | null;
};

export type AgentConnectionSummary = {
  count: number;
  names: string[];
  label: string;
};

/** Normalizes OAuth client and token names into concise pill display labels. */
export function normalizeConnectionName(raw: string): string {
  // Claude Code signs in as "Claude Code (studio-os)", with the name it gave this server.
  const trimmed = raw.replace(/\(studio-os\)\s*$/, "").trim();
  if (trimmed === "Google Antigravity") return "Antigravity";
  return trimmed || "Agent";
}

function matchesProjectScope(
  itemProjectId: string | null | undefined,
  convexProjectId: string | null | undefined,
  includeProjectScoped?: boolean,
): boolean {
  if (includeProjectScoped) return true;
  return !itemProjectId || (Boolean(convexProjectId) && itemProjectId === convexProjectId);
}

/**
 * Summarizes active OAuth grants and unexpired personal access tokens scoped to
 * the given project (or account-wide grants/tokens without a `projectId`).
 * Pass `includeProjectScoped: true` when summarizing across all projects (e.g. Settings
 * or onboarding before a project id exists).
 */
export function summarizeAgentConnections(args: {
  grants?: ReadonlyArray<AgentConnectionGrant> | null;
  tokens?: ReadonlyArray<AgentConnectionToken> | null;
  convexProjectId?: string | null;
  includeProjectScoped?: boolean;
  nowMs?: number;
}): AgentConnectionSummary | null {
  const nowMs = args.nowMs ?? Date.now();
  const seen = new Set<string>();
  const names: string[] = [];

  const addName = (raw: string) => {
    const label = normalizeConnectionName(raw);
    if (!seen.has(label)) {
      seen.add(label);
      names.push(label);
    }
  };

  for (const grant of args.grants ?? []) {
    if (matchesProjectScope(grant.projectId, args.convexProjectId, args.includeProjectScoped)) {
      addName(grant.clientName);
    }
  }

  for (const token of args.tokens ?? []) {
    if (
      matchesProjectScope(token.projectId, args.convexProjectId, args.includeProjectScoped) &&
      (token.expiresAt == null || token.expiresAt > nowMs)
    ) {
      addName(token.name);
    }
  }

  if (names.length === 0) return null;
  if (names.length === 1) {
    return {
      count: 1,
      names,
      label: `Connected · ${names[0]}`,
    };
  }
  return {
    count: names.length,
    names,
    label: `${names.length} agents connected`,
  };
}
