import { promises as fs } from "node:fs";
import path from "node:path";
import { readTextIfExists, writeFileAtomic } from "./files";
import { CLIENT_IDS, type ClientId, type ConnectEnv, type TokenMode, type WriteOutcome } from "./types";

export type ConnectedClient = {
  id: ClientId;
  /** The file that was written, after symbolic links were resolved. */
  path: string;
  mcpUrl: string;
  tokenMode: TokenMode;
  outcome: WriteOutcome;
  /** True when an entry named studio-os was already there and was replaced. */
  replacedExisting: boolean;
  clientVersion: string | null;
  connectedAt: number;
};

export type ConnectState = {
  version: 1;
  /** The address of the most recent connect. */
  apiUrl: string;
  mcpUrl: string;
  /** The token's first 16 characters, or null in env mode. Never the whole token. */
  tokenPrefix: string | null;
  clients: ConnectedClient[];
  /** Project files written with --repo. */
  repoFiles: string[];
};

export function statePath(env: ConnectEnv): string {
  return path.join(env.home, ".studio-os", "connect.json");
}

export async function readState(env: ConnectEnv): Promise<ConnectState | null> {
  const text = await readTextIfExists(statePath(env));
  if (text === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) {
    return null;
  }
  if (
    typeof record.apiUrl !== "string" ||
    typeof record.mcpUrl !== "string" ||
    (record.tokenPrefix !== null && typeof record.tokenPrefix !== "string") ||
    !Array.isArray(record.clients) ||
    !Array.isArray(record.repoFiles)
  ) {
    return null;
  }
  return {
    version: 1,
    apiUrl: record.apiUrl,
    mcpUrl: record.mcpUrl,
    tokenPrefix: record.tokenPrefix,
    clients: record.clients as ConnectedClient[],
    repoFiles: record.repoFiles.filter((item): item is string => typeof item === "string"),
  };
}

export async function writeState(env: ConnectEnv, state: ConnectState): Promise<void> {
  await writeFileAtomic(statePath(env), `${JSON.stringify(state, null, 2)}\n`, {
    privateIfNew: true,
    backup: false,
  });
}

export async function deleteState(env: ConnectEnv): Promise<void> {
  await fs.rm(statePath(env), { force: true });
}

export function mergeState(previous: ConnectState | null, next: ConnectState): ConnectState {
  const byId = new Map<ClientId, ConnectedClient>();
  if (previous) {
    for (const client of previous.clients) {
      byId.set(client.id, client);
    }
  }
  for (const client of next.clients) {
    byId.set(client.id, client);
  }

  const orderedClients: ConnectedClient[] = [];
  for (const id of CLIENT_IDS) {
    const entry = byId.get(id);
    if (entry) {
      orderedClients.push(entry);
    }
  }

  const repoSet = new Set<string>();
  if (previous) {
    for (const file of previous.repoFiles) {
      repoSet.add(file);
    }
  }
  for (const file of next.repoFiles) {
    repoSet.add(file);
  }

  return {
    version: 1,
    apiUrl: next.apiUrl,
    mcpUrl: next.mcpUrl,
    tokenPrefix: next.tokenPrefix,
    clients: orderedClients,
    repoFiles: Array.from(repoSet),
  };
}
