import path from "node:path";
import { pathExists, readTextIfExists, writeFileAtomic } from "./files";
import type { ClientId, ConnectEnv, WriteOutcome } from "./types";

export const SERVER_NAME = "studio-os";
export const TOKEN_ENV = "STUDIO_OS_API_TOKEN";

export const CODEX_BLOCK_START =
  "# >>> studio-os connect (managed: change it with `studio-os connect` or `studio-os uninstall`)";
export const CODEX_BLOCK_END = "# <<< studio-os connect";

export const CODEX_TABLE_PATTERN = /^\s*\[\s*mcp_servers\s*\.\s*"?studio-os"?\s*[\].]/m;

export type JsonClientId = Exclude<ClientId, "codex">;

export type TokenSource = { mode: "file"; token: string } | { mode: "env" } | { mode: "oauth" };

export const OAUTH_CAPABLE_CLIENTS: ReadonlySet<ClientId> = new Set(["antigravity", "claude"]);

export function clientPaths(env: ConnectEnv): Record<ClientId, string> {
  return {
    gemini: path.join(env.home, ".gemini", "settings.json"),
    antigravity: path.join(env.home, ".gemini", "config", "mcp_config.json"),
    cursor: path.join(env.home, ".cursor", "mcp.json"),
    claude: path.join(env.home, ".claude.json"),
    codex: path.join(env.home, ".codex", "config.toml"),
  };
}

export async function detectClients(env: ConnectEnv): Promise<ClientId[]> {
  const found: ClientId[] = [];
  if (await pathExists(path.join(env.home, ".gemini"))) {
    found.push("gemini");
  }
  if (
    (await pathExists(path.join(env.home, ".gemini", "config"))) ||
    (await pathExists(path.join(env.home, ".gemini", "antigravity")))
  ) {
    found.push("antigravity");
  }
  if (await pathExists(path.join(env.home, ".cursor"))) {
    found.push("cursor");
  }
  if (
    (await pathExists(path.join(env.home, ".claude"))) ||
    (await pathExists(path.join(env.home, ".claude.json")))
  ) {
    found.push("claude");
  }
  if (await pathExists(path.join(env.home, ".codex"))) {
    found.push("codex");
  }
  return found;
}

export async function clientVersion(
  env: ConnectEnv,
  id: ClientId,
): Promise<string | null> {
  const candidatesByClient: Record<ClientId, string[]> = {
    gemini: ["gemini"],
    antigravity: ["agy", "antigravity"],
    cursor: ["cursor"],
    claude: ["claude"],
    codex: ["codex"],
  };
  for (const command of candidatesByClient[id]) {
    try {
      const result = await env.run(command, ["--version"]);
      if (result.code !== 0) continue;
      const firstLine = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      if (firstLine) return firstLine.slice(0, 60);
    } catch {
      continue;
    }
  }
  return null;
}

export function urlFieldForJsonClient(
  id: JsonClientId | "repo",
): "httpUrl" | "serverUrl" | "url" {
  if (id === "gemini") return "httpUrl";
  if (id === "antigravity") return "serverUrl";
  return "url";
}

export function jsonServerEntry(
  id: JsonClientId,
  mcpUrl: string,
  source: TokenSource,
): Record<string, unknown> {
  if (id === "gemini") {
    const auth =
      source.mode === "file"
        ? `Bearer ${source.token}`
        : `Bearer \${${TOKEN_ENV}}`;
    return {
      httpUrl: mcpUrl,
      headers: {
        Authorization: auth,
      },
    };
  }

  if (id === "antigravity") {
    if (source.mode === "oauth") {
      return {
        serverUrl: mcpUrl,
      };
    }
    const auth =
      source.mode === "file"
        ? `Bearer ${source.token}`
        : `Bearer \${${TOKEN_ENV}}`;
    return {
      serverUrl: mcpUrl,
      headers: {
        Authorization: auth,
      },
    };
  }

  if (id === "cursor") {
    const auth =
      source.mode === "file"
        ? `Bearer ${source.token}`
        : `Bearer \${env:${TOKEN_ENV}}`;
    return {
      url: mcpUrl,
      headers: {
        Authorization: auth,
      },
    };
  }

  // claude
  if (source.mode === "oauth") {
    return {
      type: "http",
      url: mcpUrl,
    };
  }
  const auth =
    source.mode === "file"
      ? `Bearer ${source.token}`
      : `Bearer \${${TOKEN_ENV}}`;
  return {
    type: "http",
    url: mcpUrl,
    headers: {
      Authorization: auth,
    },
  };
}

export function repoEntry(
  mcpUrl: string,
  mode: "env" | "oauth" = "env",
): Record<string, unknown> {
  if (mode === "oauth") {
    return {
      type: "http",
      url: mcpUrl,
    };
  }
  return {
    type: "http",
    url: mcpUrl,
    headers: {
      Authorization: `Bearer \${${TOKEN_ENV}}`,
    },
  };
}

export function extractJsonServerUrl(
  id: JsonClientId | "repo",
  entry: unknown,
): string | null {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const field = urlFieldForJsonClient(id);
  return typeof record[field] === "string" ? (record[field] as string) : null;
}

export function extractJsonServerBearerToken(entry: unknown): string | null {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return null;
  }
  const headers = (entry as Record<string, unknown>).headers;
  if (typeof headers !== "object" || headers === null || Array.isArray(headers)) {
    return null;
  }
  const auth = (headers as Record<string, unknown>).Authorization;
  if (typeof auth !== "string") return null;
  if (!auth.startsWith("Bearer ")) return null;
  return auth.slice("Bearer ".length).trim();
}

export async function readJsonServerConfig(
  file: string,
  id: JsonClientId,
): Promise<{ url: string | null; token: string | null } | null> {
  const raw = await readTextIfExists(file);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const servers = (parsed as Record<string, unknown>).mcpServers;
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
      return null;
    }
    const entry = (servers as Record<string, unknown>)[SERVER_NAME];
    if (entry === undefined) return null;
    return {
      url: extractJsonServerUrl(id, entry),
      token: extractJsonServerBearerToken(entry),
    };
  } catch {
    return null;
  }
}

export function codexBlock(mcpUrl: string, source: TokenSource): string {
  const authLine =
    source.mode === "file"
      ? `http_headers = { "Authorization" = "Bearer ${source.token}" }`
      : `bearer_token_env_var = "${TOKEN_ENV}"`;
  return [
    CODEX_BLOCK_START,
    `[mcp_servers.${SERVER_NAME}]`,
    `url = "${mcpUrl}"`,
    authLine,
    CODEX_BLOCK_END,
  ].join("\n");
}

function findManagedCodexRange(lines: string[]): { start: number; end: number } | null {
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === CODEX_BLOCK_START) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === CODEX_BLOCK_END) {
      return { start, end: i };
    }
  }
  return null;
}

function hasStartMarker(lines: string[]): boolean {
  return lines.some((line) => line.trimEnd() === CODEX_BLOCK_START);
}

export async function writeCodexBlock(
  file: string,
  block: string,
  options: { privateIfNew: boolean; allowBackup: boolean },
): Promise<WriteOutcome | "hand-written"> {
  const existing = await readTextIfExists(file);
  const existed = existing !== null;
  const normalized = existing !== null ? existing.replace(/\r\n/g, "\n") : "";
  const lines = normalized === "" ? [] : normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const range = findManagedCodexRange(lines);
  const outsideLines =
    range !== null
      ? [...lines.slice(0, range.start), ...lines.slice(range.end + 1)]
      : lines;
  const outsideText = outsideLines.join("\n");

  if (CODEX_TABLE_PATTERN.test(outsideText) || hasStartMarker(outsideLines)) {
    return "hand-written";
  }

  const blockLines = block.split("\n");
  let nextLines: string[];
  if (range !== null) {
    nextLines = [
      ...lines.slice(0, range.start),
      ...blockLines,
      ...lines.slice(range.end + 1),
    ];
  } else if (lines.length === 0) {
    nextLines = blockLines;
  } else {
    const trimmedTail = [...lines];
    while (trimmedTail.length > 0 && trimmedTail[trimmedTail.length - 1] === "") {
      trimmedTail.pop();
    }
    nextLines =
      trimmedTail.length === 0
        ? blockLines
        : [...trimmedTail, "", ...blockLines];
  }

  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") {
    nextLines.pop();
  }
  const contents = `${nextLines.join("\n")}\n`;

  return writeFileAtomic(file, contents, {
    privateIfNew: options.privateIfNew,
    backup: options.allowBackup && existed && range === null,
  });
}

export async function readCodexBlock(
  file: string,
): Promise<{ url: string | null; token: string | null } | null> {
  const existing = await readTextIfExists(file);
  if (existing === null) return null;
  const normalized = existing.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const range = findManagedCodexRange(lines);
  if (range === null) return null;

  const blockText = lines.slice(range.start + 1, range.end).join("\n");
  const urlMatch = /^\s*url\s*=\s*"([^"]*)"/m.exec(blockText);
  const headerMatch = /"Authorization"\s*=\s*"Bearer ([^"]+)"/.exec(blockText);
  return {
    url: urlMatch ? urlMatch[1] : null,
    token: headerMatch ? headerMatch[1].trim() : null,
  };
}

export async function removeCodexBlock(
  file: string,
): Promise<"removed" | "absent" | "kept"> {
  const existing = await readTextIfExists(file);
  if (existing === null) return "absent";

  const normalized = existing.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const range = findManagedCodexRange(lines);
  if (range === null) {
    if (CODEX_TABLE_PATTERN.test(normalized) || hasStartMarker(lines)) {
      return "kept";
    }
    return "absent";
  }

  let cutStart = range.start;
  if (cutStart > 0 && lines[cutStart - 1].trim() === "") {
    cutStart -= 1;
  }
  const remaining = [...lines.slice(0, cutStart), ...lines.slice(range.end + 1)];
  while (remaining.length > 0 && remaining[remaining.length - 1] === "") {
    remaining.pop();
  }
  const contents = remaining.length === 0 ? "" : `${remaining.join("\n")}\n`;
  await writeFileAtomic(file, contents, {
    privateIfNew: false,
    backup: false,
  });
  return "removed";
}
