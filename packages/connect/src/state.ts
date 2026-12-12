import { promises as fs } from "node:fs";
import path from "node:path";
import { readTextIfExists, writeFileAtomic } from "./files";
import {
  CLIENT_IDS,
  type ClientId,
  type ConnectEnv,
  type TokenMode,
  type WriteOutcome,
} from "./types";

export type ConnectedClient = {
  id: ClientId;
  /** The resolved file path that was written. */
  path: string;
  mcpUrl: string;
  tokenMode: TokenMode;
  outcome: WriteOutcome;
  /** True when a pre-existing studio-os entry was replaced with new content. */
  replacedExisting: boolean;
  clientVersion: string | null;
  connectedAt: number;
};

export type ConnectState = {
  version: 1;
  /** Base API origin of the most recent connect run. */
  apiUrl: string;
  mcpUrl: string;
  /** First 16 characters of the token in file mode, or null in env mode. Never the whole token. */
  tokenPrefix: string | null;
  clients: ConnectedClient[];
  /** Project .mcp.json files written with --project / --repo. */
  repoFiles: string[];
};

export function statePath(env: ConnectEnv): string {
  return path.join(env.home, ".studio-os", "connect-state.json");
}

export async function readState(env: ConnectEnv): Promise<ConnectState | null> {
  const raw = await readTextIfExists(statePath(env));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ConnectState>;
    if (!parsed || parsed.version !== 1) return null;
    if (typeof parsed.apiUrl !== "string" || typeof parsed.mcpUrl !== "string") {
      return null;
    }
    const clients = Array.isArray(parsed.clients) ? parsed.clients : [];
    const repoFiles = Array.isArray(parsed.repoFiles)
      ? parsed.repoFiles.filter((item): item is string => typeof item === "string")
      : [];
    return {
      version: 1,
      apiUrl: parsed.apiUrl,
      mcpUrl: parsed.mcpUrl,
      tokenPrefix: typeof parsed.tokenPrefix === "string" ? parsed.tokenPrefix : null,
      clients,
      repoFiles,
    };
  } catch {
    return null;
  }
}

export async function writeState(env: ConnectEnv, state: ConnectState): Promise<void> {
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  await writeFileAtomic(statePath(env), serialized, {
    privateIfNew: true,
    backup: false,
  });
}

export async function deleteState(env: ConnectEnv): Promise<void> {
  await fs.rm(statePath(env), { force: true });
}

export function mergeState(
  previous: ConnectState | null,
  next: ConnectState,
): ConnectState {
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
    if (entry) orderedClients.push(entry);
  }

  const repoSet = new Set<string>([
    ...(previous?.repoFiles ?? []),
    ...next.repoFiles,
  ]);

  return {
    version: 1,
    apiUrl: next.apiUrl,
    mcpUrl: next.mcpUrl,
    tokenPrefix: next.tokenPrefix,
    clients: orderedClients,
    repoFiles: Array.from(repoSet),
  };
}
