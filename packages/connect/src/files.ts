import { promises as fs } from "node:fs";
import path from "node:path";
import type { WriteOutcome } from "./types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Resolves the real location of `file`, following symlinks even when the target
 * file does not exist yet (e.g., when a parent directory like `~/.cursor` is symlinked).
 */
export async function resolveTarget(file: string): Promise<string> {
  const absolute = path.resolve(file);
  try {
    return await fs.realpath(absolute);
  } catch {
    // Walk up until we find an existing ancestor to realpath, then join remaining segments.
    const trailing: string[] = [];
    let current = absolute;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) {
        return path.join(current, ...trailing.reverse());
      }
      trailing.push(path.basename(current));
      current = parent;
      try {
        const realAncestor = await fs.realpath(current);
        return path.join(realAncestor, ...trailing.reverse());
      } catch {
        // Keep walking up.
      }
    }
  }
}

/**
 * Walks up parent directories starting from the folder containing `file`.
 * Returns the first directory that contains a `.git` entry, or null at filesystem root.
 */
export async function findGitRoot(file: string): Promise<string | null> {
  let current = path.dirname(path.resolve(file));
  while (true) {
    if (await pathExists(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export async function writeFileAtomic(
  file: string,
  contents: string,
  options: { privateIfNew: boolean; backup: boolean },
): Promise<WriteOutcome> {
  const resolved = await resolveTarget(file);
  const existing = await readTextIfExists(resolved);
  if (existing !== null && existing === contents) {
    return "unchanged";
  }

  await fs.mkdir(path.dirname(resolved), { recursive: true });

  let mode: number;
  if (existing !== null) {
    const stat = await fs.stat(resolved);
    mode = stat.mode & 0o777;
  } else {
    mode = options.privateIfNew ? 0o600 : 0o644;
  }

  if (existing !== null && options.backup) {
    const backupPath = `${resolved}.studio-os-backup`;
    if (!(await pathExists(backupPath))) {
      await fs.copyFile(resolved, backupPath);
      try {
        await fs.chmod(backupPath, mode);
      } catch {
        // Ignore chmod errors on platforms/filesystems that do not support POSIX modes.
      }
    }
  }

  const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${resolved}.tmp-${suffix}`;
  try {
    await fs.writeFile(tmpPath, contents, { encoding: "utf8", mode });
    try {
      await fs.chmod(tmpPath, mode);
    } catch {
      // Ignore chmod errors on platforms/filesystems that do not support POSIX modes.
    }
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }

  return existing === null ? "created" : "updated";
}

export function parseJsoncObject(raw: string): Record<string, unknown> | null {
  const clean = raw
    .replace(/^\uFEFF/, "")
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//g, (_m, s: string | undefined) => s || "")
    .replace(
      /("(?:\\.|[^"\\])*")|,(\s*[}\]])/g,
      (_m, s: string | undefined, t: string | undefined) => s || t || "",
    )
    .trim();
  if (clean === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(clean);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function mergeJsonServer(
  file: string,
  serverName: string,
  server: Record<string, unknown>,
  options: { privateIfNew: boolean; allowBackup: boolean },
): Promise<{ outcome: WriteOutcome; replacedExisting: boolean } | "invalid-json"> {
  const resolved = await resolveTarget(file);
  const existingText = await readTextIfExists(resolved);
  const existed = existingText !== null;

  let root: Record<string, unknown>;
  if (existingText === null) {
    root = {};
  } else {
    const parsed = parseJsoncObject(existingText);
    if (parsed === null) {
      return "invalid-json";
    }
    root = parsed;
  }

  let servers: Record<string, unknown>;
  if (root.mcpServers === undefined) {
    servers = {};
  } else if (isPlainObject(root.mcpServers)) {
    servers = { ...root.mcpServers };
  } else {
    return "invalid-json";
  }

  const hadEntry = Object.prototype.hasOwnProperty.call(servers, serverName);
  const previousEntry = hadEntry ? servers[serverName] : undefined;
  let mergedServer = server;
  if (isPlainObject(previousEntry)) {
    const replacedKeys = new Set([
      "headers",
      "url",
      "httpUrl",
      "serverUrl",
      "type",
      "authProviderType",
      "oauth",
    ]);
    const preservedSettings = Object.fromEntries(
      Object.entries(previousEntry).filter(([key]) => !replacedKeys.has(key)),
    );
    mergedServer = {
      ...preservedSettings,
      ...server,
    };
  }
  const replacedExisting =
    hadEntry && JSON.stringify(previousEntry) !== JSON.stringify(mergedServer);

  servers[serverName] = mergedServer;
  const nextRoot: Record<string, unknown> = {
    ...root,
    mcpServers: servers,
  };
  const serialized = `${JSON.stringify(nextRoot, null, 2)}\n`;

  const outcome = await writeFileAtomic(resolved, serialized, {
    privateIfNew: options.privateIfNew,
    backup: options.allowBackup && existed && !hadEntry,
  });

  return { outcome, replacedExisting };
}

export async function removeJsonServer(
  file: string,
  serverName: string,
  matches: (server: unknown) => boolean,
): Promise<"removed" | "absent" | "kept" | "invalid-json"> {
  const resolved = await resolveTarget(file);
  const existingText = await readTextIfExists(resolved);
  if (existingText === null) {
    return "absent";
  }

  const parsed = parseJsoncObject(existingText);
  if (parsed === null) {
    return "invalid-json";
  }
  if (parsed.mcpServers === undefined) {
    return "absent";
  }
  if (!isPlainObject(parsed.mcpServers)) {
    return "invalid-json";
  }

  if (!Object.prototype.hasOwnProperty.call(parsed.mcpServers, serverName)) {
    return "absent";
  }

  const currentEntry = parsed.mcpServers[serverName];
  if (!matches(currentEntry)) {
    return "kept";
  }

  const nextServers: Record<string, unknown> = { ...parsed.mcpServers };
  delete nextServers[serverName];
  const nextRoot: Record<string, unknown> = {
    ...parsed,
    mcpServers: nextServers,
  };
  const serialized = `${JSON.stringify(nextRoot, null, 2)}\n`;
  await writeFileAtomic(resolved, serialized, {
    privateIfNew: false,
    backup: false,
  });
  return "removed";
}
