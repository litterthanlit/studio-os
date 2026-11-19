import { promises as fs } from "node:fs";
import path from "node:path";
import type { WriteOutcome } from "./types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function resolveTarget(file: string): Promise<string> {
  const resolved = path.resolve(file);
  try {
    return await fs.realpath(resolved);
  } catch (error) {
    const code = getErrnoCode(error);
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      throw error;
    }
  }

  const segments: string[] = [];
  let current = resolved;
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    segments.unshift(path.basename(current));
    current = parent;
    try {
      const realParent = await fs.realpath(current);
      return path.join(realParent, ...segments);
    } catch (error) {
      const code = getErrnoCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
  }
}

export async function findGitRoot(file: string): Promise<string | null> {
  let dir = path.dirname(path.resolve(file));
  while (true) {
    const gitEntry = path.join(dir, ".git");
    try {
      await fs.lstat(gitEntry);
      return dir;
    } catch (error) {
      const code = getErrnoCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

export async function writeFileAtomic(
  file: string,
  contents: string,
  options: { privateIfNew: boolean; backup: boolean },
): Promise<WriteOutcome> {
  const target = await resolveTarget(file);

  let existingContent: string | null = null;
  let existingMode: number | null = null;
  try {
    const stat = await fs.stat(target);
    existingMode = stat.mode & 0o777;
    existingContent = await fs.readFile(target, "utf8");
  } catch (error) {
    if (getErrnoCode(error) !== "ENOENT") {
      throw error;
    }
  }

  if (existingContent !== null && existingContent === contents) {
    return "unchanged";
  }

  await fs.mkdir(path.dirname(target), { recursive: true });

  const mode =
    existingMode !== null
      ? existingMode
      : options.privateIfNew
        ? 0o600
        : 0o644;

  if (existingContent !== null && options.backup) {
    const backupPath = `${target}.studio-os-backup`;
    let backupExists = true;
    try {
      await fs.lstat(backupPath);
    } catch (error) {
      if (getErrnoCode(error) === "ENOENT") {
        backupExists = false;
      } else {
        throw error;
      }
    }
    if (!backupExists) {
      await fs.copyFile(target, backupPath);
      await fs.chmod(backupPath, mode);
    }
  }

  const tmpPath = `${target}.tmp-${process.pid}`;
  try {
    await fs.writeFile(tmpPath, contents, { encoding: "utf8", mode });
    await fs.chmod(tmpPath, mode);
    await fs.rename(tmpPath, target);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }

  return existingContent === null ? "created" : "updated";
}

export async function mergeJsonServer(
  file: string,
  serverName: string,
  server: Record<string, unknown>,
  options: { privateIfNew: boolean; allowBackup: boolean },
): Promise<{ outcome: WriteOutcome; replacedExisting: boolean } | "invalid-json"> {
  const existingText = await readTextIfExists(file);
  const fileExisted = existingText !== null;

  let root: Record<string, unknown>;
  if (existingText === null || existingText.trim() === "") {
    root = {};
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingText);
    } catch {
      return "invalid-json";
    }
    if (!isPlainObject(parsed)) {
      return "invalid-json";
    }
    if ("mcpServers" in parsed && parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
      return "invalid-json";
    }
    root = { ...parsed };
  }

  const existingServers = isPlainObject(root.mcpServers) ? root.mcpServers : {};
  const hadEntry = Object.prototype.hasOwnProperty.call(existingServers, serverName);
  const previousEntry = hadEntry ? existingServers[serverName] : undefined;
  const replacedExisting =
    hadEntry && JSON.stringify(previousEntry) !== JSON.stringify(server);

  root.mcpServers = {
    ...existingServers,
    [serverName]: server,
  };

  const serialized = `${JSON.stringify(root, null, 2)}\n`;
  const backup = options.allowBackup && fileExisted && !hadEntry;
  const outcome = await writeFileAtomic(file, serialized, {
    privateIfNew: options.privateIfNew,
    backup,
  });

  return { outcome, replacedExisting };
}

export async function removeJsonServer(
  file: string,
  serverName: string,
  matches: (server: unknown) => boolean,
): Promise<"removed" | "absent" | "kept" | "invalid-json"> {
  const existingText = await readTextIfExists(file);
  if (existingText === null || existingText.trim() === "") {
    return "absent";
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(existingText);
  } catch {
    return "invalid-json";
  }

  if (!isPlainObject(parsed)) {
    return "invalid-json";
  }
  if (!("mcpServers" in parsed) || parsed.mcpServers === undefined) {
    return "absent";
  }
  if (!isPlainObject(parsed.mcpServers)) {
    return "invalid-json";
  }
  if (!Object.prototype.hasOwnProperty.call(parsed.mcpServers, serverName)) {
    return "absent";
  }
  if (!matches(parsed.mcpServers[serverName])) {
    return "kept";
  }

  const updatedServers: Record<string, unknown> = { ...parsed.mcpServers };
  delete updatedServers[serverName];
  const updatedRoot: Record<string, unknown> = {
    ...parsed,
    mcpServers: updatedServers,
  };

  const serialized = `${JSON.stringify(updatedRoot, null, 2)}\n`;
  await writeFileAtomic(file, serialized, {
    privateIfNew: false,
    backup: false,
  });

  return "removed";
}
