import { promises as fs } from "node:fs";
import path from "node:path";
import { readTextIfExists, writeFileAtomic } from "./files";
import type { ClientId, ConnectEnv, WriteOutcome } from "./types";

export const SERVER_NAME = "studio-os";
export const TOKEN_ENV = "STUDIO_OS_API_TOKEN";

export const CODEX_BLOCK_START =
  "# >>> studio-os connect (managed: change it with `studio-os connect` or `studio-os uninstall`)";
export const CODEX_BLOCK_END = "# <<< studio-os connect";

export const CODEX_TABLE_PATTERN = /^\s*\[\s*mcp_servers\s*\.\s*"?studio-os"?\s*[\].]/m;

export type TokenSource = { mode: "file"; token: string } | { mode: "env" };

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

export function clientPaths(env: ConnectEnv): Record<ClientId, string> {
  return {
    claude: path.join(env.home, ".claude.json"),
    codex: path.join(env.home, ".codex", "config.toml"),
    cursor: path.join(env.home, ".cursor", "mcp.json"),
  };
}

export async function detectClients(env: ConnectEnv): Promise<ClientId[]> {
  const found: ClientId[] = [];
  if (
    (await pathExists(path.join(env.home, ".claude"))) ||
    (await pathExists(path.join(env.home, ".claude.json")))
  ) {
    found.push("claude");
  }
  if (await pathExists(path.join(env.home, ".codex"))) {
    found.push("codex");
  }
  if (await pathExists(path.join(env.home, ".cursor"))) {
    found.push("cursor");
  }
  return found;
}

export async function clientVersion(env: ConnectEnv, id: ClientId): Promise<string | null> {
  try {
    const result = await env.run(id, ["--version"]);
    if (result.code !== 0) {
      return null;
    }
    const firstLine = (result.stdout.split(/\r?\n/)[0] ?? "").trim();
    if (!firstLine) {
      return null;
    }
    return firstLine.slice(0, 60);
  } catch {
    return null;
  }
}

export function jsonServerEntry(
  id: "claude" | "cursor",
  mcpUrl: string,
  source: TokenSource,
): Record<string, unknown> {
  if (id === "claude") {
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

export function codexBlock(mcpUrl: string, source: TokenSource): string {
  const authLine =
    source.mode === "file"
      ? `http_headers = { "Authorization" = "Bearer ${source.token}" }`
      : `bearer_token_env_var = "${TOKEN_ENV}"`;
  return [
    CODEX_BLOCK_START,
    "[mcp_servers.studio-os]",
    `url = "${mcpUrl}"`,
    authLine,
    CODEX_BLOCK_END,
  ].join("\n");
}

function findManagedBlock(lines: string[]): { start: number; end: number } | null {
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === CODEX_BLOCK_START) {
      start = i;
      break;
    }
  }
  if (start === -1) {
    return null;
  }
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === CODEX_BLOCK_END) {
      return { start, end: i };
    }
  }
  return null;
}

export async function writeCodexBlock(
  file: string,
  block: string,
  options: { privateIfNew: boolean; allowBackup: boolean },
): Promise<WriteOutcome | "hand-written"> {
  const existing = await readTextIfExists(file);
  const fileExisted = existing !== null;
  const lines = existing === null ? [] : existing.split("\n");
  const blockRange = findManagedBlock(lines);

  const outsideLines =
    blockRange !== null
      ? [...lines.slice(0, blockRange.start), ...lines.slice(blockRange.end + 1)]
      : lines;
  const outsideText = outsideLines.join("\n");

  if (
    CODEX_TABLE_PATTERN.test(outsideText) ||
    outsideLines.some((line) => line.trimEnd() === CODEX_BLOCK_START)
  ) {
    return "hand-written";
  }

  const normalizedBlock = block.replace(/\r\n/g, "\n").trimEnd();
  const blockLines = normalizedBlock.split("\n");

  let nextContents: string;
  if (blockRange !== null) {
    const mergedLines = [
      ...lines.slice(0, blockRange.start),
      ...blockLines,
      ...lines.slice(blockRange.end + 1),
    ];
    nextContents = `${mergedLines.join("\n").replace(/(?:\r?\n)+$/, "")}\n`;
  } else if (existing === null || existing === "") {
    nextContents = `${normalizedBlock}\n`;
  } else {
    const prefix = existing.endsWith("\n") ? existing : `${existing}\n`;
    nextContents = `${prefix}\n${normalizedBlock}\n`.replace(/(?:\r?\n)+$/, "\n");
  }

  const backup = options.allowBackup && fileExisted && blockRange === null;
  return writeFileAtomic(file, nextContents, {
    privateIfNew: options.privateIfNew,
    backup,
  });
}

export async function readCodexBlock(
  file: string,
): Promise<{ url: string | null; token: string | null } | null> {
  const existing = await readTextIfExists(file);
  if (existing === null) {
    return null;
  }
  const lines = existing.split("\n");
  const blockRange = findManagedBlock(lines);
  if (blockRange === null) {
    return null;
  }

  let url: string | null = null;
  let token: string | null = null;

  for (let i = blockRange.start + 1; i < blockRange.end; i += 1) {
    const line = lines[i].trimEnd();
    if (url === null) {
      const urlMatch = /^\s*url\s*=\s*"([^"]*)"/.exec(line);
      if (urlMatch) {
        url = urlMatch[1];
      }
    }
    if (token === null) {
      const tokenMatch = /^\s*http_headers\s*=.*Bearer ([^"]+)"/.exec(line);
      if (tokenMatch) {
        token = tokenMatch[1];
      }
    }
  }

  return { url, token };
}

export async function removeCodexBlock(
  file: string,
): Promise<"removed" | "absent" | "kept"> {
  const existing = await readTextIfExists(file);
  if (existing === null) {
    return "absent";
  }
  const lines = existing.split("\n");
  const blockRange = findManagedBlock(lines);
  if (blockRange === null) {
    if (
      CODEX_TABLE_PATTERN.test(existing) ||
      lines.some((line) => line.trimEnd() === CODEX_BLOCK_START)
    ) {
      return "kept";
    }
    return "absent";
  }

  let removeStart = blockRange.start;
  if (removeStart > 0 && lines[removeStart - 1].trimEnd() === "") {
    removeStart -= 1;
  }

  const remainingLines = [
    ...lines.slice(0, removeStart),
    ...lines.slice(blockRange.end + 1),
  ];
  const joined = remainingLines.join("\n").replace(/(?:\r?\n)+$/, "");
  const nextContents = joined === "" ? "" : `${joined}\n`;

  await writeFileAtomic(file, nextContents, {
    privateIfNew: false,
    backup: false,
  });
  return "removed";
}

export function repoEntry(mcpUrl: string): Record<string, unknown> {
  return {
    type: "http",
    url: mcpUrl,
    headers: {
      Authorization: `Bearer \${${TOKEN_ENV}}`,
    },
  };
}
