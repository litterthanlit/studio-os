import path from "node:path";
import { checkToken, listTools, looksLikeToken, mcpUrlFor, normalizeApiUrl } from "./api";
import {
  clientPaths,
  clientVersion,
  codexBlock,
  detectClients,
  jsonServerEntry,
  readCodexBlock,
  removeCodexBlock,
  repoEntry,
  SERVER_NAME,
  TOKEN_ENV,
  writeCodexBlock,
  type TokenSource,
} from "./clients";
import {
  findGitRoot,
  mergeJsonServer,
  readTextIfExists,
  removeJsonServer,
  resolveTarget,
} from "./files";
import {
  deleteState,
  mergeState,
  readState,
  writeState,
  type ConnectedClient,
  type ConnectState,
} from "./state";
import { CLIENT_IDS, type ClientId, type ConnectEnv, type TokenMode } from "./types";

const CLIENT_NAMES: Record<ClientId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

export type ConnectOptions = {
  apiUrl?: string;
  token: string;
  clients?: ClientId[];
  repo?: boolean;
  tokenInEnv?: boolean;
};

export type ConnectResult = {
  ok: boolean;
  /** Set when nothing could be attempted: a bad address, a bad token, no tools found. */
  error?: string;
  written: ConnectedClient[];
  failed: Array<{ id: ClientId | "repo"; reason: string }>;
  projects: number;
};

export type DoctorCheck = {
  name: string;
  ok: boolean;
  detail: string;
};

export type DoctorResult = {
  ok: boolean;
  checks: DoctorCheck[];
};

export type UninstallResult = {
  ok: boolean;
  removed: string[];
  kept: string[];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return "error";
}

function tokenCheckFailureMessage(
  reason: "rejected" | "expired" | "unreachable",
  apiUrl: string,
): string {
  if (reason === "rejected") {
    return "Studio OS did not accept this token.";
  }
  if (reason === "expired") {
    return "This token has expired. Create a new one in Studio OS, Settings, Agent connections.";
  }
  return `Could not reach Studio OS at ${apiUrl}.`;
}

export async function connect(
  env: ConnectEnv,
  options: ConnectOptions,
): Promise<ConnectResult> {
  let apiUrl: string;
  try {
    apiUrl = normalizeApiUrl(options.apiUrl);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "The Studio OS address must be an https address",
      written: [],
      failed: [],
      projects: 0,
    };
  }

  if (!looksLikeToken(options.token)) {
    return {
      ok: false,
      error: "That does not look like a Studio OS token. It starts with sos_live_.",
      written: [],
      failed: [],
      projects: 0,
    };
  }

  const tokenCheck = await checkToken(env, apiUrl, options.token);
  if (!tokenCheck.ok) {
    return {
      ok: false,
      error: tokenCheckFailureMessage(tokenCheck.reason, apiUrl),
      written: [],
      failed: [],
      projects: 0,
    };
  }

  const chosenClients =
    options.clients !== undefined ? options.clients : await detectClients(env);
  const chosenSet = new Set<ClientId>(chosenClients);
  const orderedClients = CLIENT_IDS.filter((id) => chosenSet.has(id));

  if (orderedClients.length === 0) {
    return {
      ok: false,
      error:
        "No supported agent tool was found. Looked for Claude Code, Codex and Cursor.",
      written: [],
      failed: [],
      projects: 0,
    };
  }

  const mcpUrl = mcpUrlFor(apiUrl);
  const tokenMode: TokenMode = options.tokenInEnv ? "env" : "file";
  const tokenSource: TokenSource =
    tokenMode === "env" ? { mode: "env" } : { mode: "file", token: options.token };
  const paths = clientPaths(env);

  const written: ConnectedClient[] = [];
  const failed: Array<{ id: ClientId | "repo"; reason: string }> = [];

  for (const id of orderedClients) {
    let target = paths[id];
    try {
      target = await resolveTarget(paths[id]);
      const gitRoot = await findGitRoot(target);
      if (tokenMode === "file" && gitRoot !== null) {
        failed.push({
          id,
          reason: `${target} is inside a git repository (${gitRoot}). A token is never written there. Run again with --token-in-env.`,
        });
        continue;
      }

      const allowBackup = gitRoot === null;

      if (id === "claude" || id === "cursor") {
        const result = await mergeJsonServer(
          target,
          SERVER_NAME,
          jsonServerEntry(id, mcpUrl, tokenSource),
          { privateIfNew: true, allowBackup },
        );
        if (result === "invalid-json") {
          failed.push({
            id,
            reason: `${target} is not valid JSON. Left untouched.`,
          });
          continue;
        }
        written.push({
          id,
          path: target,
          mcpUrl,
          tokenMode,
          outcome: result.outcome,
          replacedExisting: result.replacedExisting,
          clientVersion: await clientVersion(env, id),
          connectedAt: env.now(),
        });
      } else {
        const result = await writeCodexBlock(
          target,
          codexBlock(mcpUrl, tokenSource),
          { privateIfNew: true, allowBackup },
        );
        if (result === "hand-written") {
          failed.push({
            id,
            reason: `${target} already has a studio-os server written by hand. Left untouched. Remove that table and run again.`,
          });
          continue;
        }
        written.push({
          id,
          path: target,
          mcpUrl,
          tokenMode,
          outcome: result,
          replacedExisting: false,
          clientVersion: await clientVersion(env, id),
          connectedAt: env.now(),
        });
      }
    } catch (error) {
      failed.push({
        id,
        reason: `${target} could not be written (${getErrorCode(error)}).`,
      });
    }
  }

  let writtenRepoFile: string | null = null;
  if (options.repo) {
    let repoTarget = path.join(env.cwd, ".mcp.json");
    try {
      repoTarget = await resolveTarget(repoTarget);
      const result = await mergeJsonServer(
        repoTarget,
        SERVER_NAME,
        repoEntry(mcpUrl),
        { privateIfNew: false, allowBackup: false },
      );
      if (result === "invalid-json") {
        failed.push({
          id: "repo",
          reason: `${repoTarget} is not valid JSON. Left untouched.`,
        });
      } else {
        writtenRepoFile = repoTarget;
      }
    } catch (error) {
      failed.push({
        id: "repo",
        reason: `${repoTarget} could not be written (${getErrorCode(error)}).`,
      });
    }
  }

  if (written.length > 0 || writtenRepoFile !== null) {
    const previous = await readState(env);
    const next: ConnectState = {
      version: 1,
      apiUrl,
      mcpUrl,
      tokenPrefix: tokenMode === "file" ? options.token.slice(0, 16) : null,
      clients: written,
      repoFiles: writtenRepoFile !== null ? [writtenRepoFile] : [],
    };
    await writeState(env, mergeState(previous, next));
  }

  for (const client of written) {
    env.log(`${CLIENT_NAMES[client.id]}: ${client.outcome} ${client.path}`);
  }
  for (const client of written) {
    if (client.replacedExisting) {
      env.log(`Replaced an existing studio-os entry in ${client.path}.`);
    }
  }
  for (const failure of failed) {
    env.log(failure.reason);
  }
  if (written.some((client) => client.id === "claude")) {
    env.log(
      "Claude Code rewrites ~/.claude.json while it runs. If it is open, restart it, then run studio-os doctor.",
    );
  }
  if (tokenMode === "env" || options.repo) {
    env.log(
      `Set the environment variable ${TOKEN_ENV} to your token in the shell you start your tools from.`,
    );
  }
  env.log("Restart the tools you connected. Then run studio-os doctor.");

  return {
    ok: failed.length === 0,
    written,
    failed,
    projects: tokenCheck.projects,
  };
}

function missingConfigDetail(client: ConnectedClient): string {
  if (client.id === "claude") {
    return `Missing from ${client.path}. Claude Code may have rewritten the file. Close it and run studio-os connect again.`;
  }
  return `Missing from ${client.path}.`;
}

function logDoctorChecks(env: ConnectEnv, checks: DoctorCheck[]): void {
  for (const check of checks) {
    const prefix = check.ok ? "ok    " : "FAIL  ";
    env.log(`${prefix}${check.name}: ${check.detail}`);
  }
}

export async function doctor(env: ConnectEnv): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const state = await readState(env);

  if (!state) {
    checks.push({
      name: "Connection",
      ok: false,
      detail: "Not connected. Run studio-os connect.",
    });
    logDoctorChecks(env, checks);
    return { ok: false, checks };
  }

  const byId = new Map<ClientId, ConnectedClient>();
  for (const client of state.clients) {
    byId.set(client.id, client);
  }
  const orderedClients: ConnectedClient[] = [];
  for (const id of CLIENT_IDS) {
    const entry = byId.get(id);
    if (entry) {
      orderedClients.push(entry);
    }
  }

  const tokenGroups: Array<{ token: string; clientNames: string[] }> = [];

  const addTokenContribution = (token: string, clientName: string) => {
    for (const group of tokenGroups) {
      if (group.token === token) {
        group.clientNames.push(clientName);
        return;
      }
    }
    tokenGroups.push({ token, clientNames: [clientName] });
  };

  for (const client of orderedClients) {
    const checkName = `${CLIENT_NAMES[client.id]} config`;

    if (client.id === "claude" || client.id === "cursor") {
      const text = await readTextIfExists(client.path);
      if (text === null) {
        checks.push({ name: checkName, ok: false, detail: missingConfigDetail(client) });
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        checks.push({ name: checkName, ok: false, detail: missingConfigDetail(client) });
        continue;
      }
      if (
        !isPlainObject(parsed) ||
        !isPlainObject(parsed.mcpServers) ||
        !isPlainObject(parsed.mcpServers[SERVER_NAME])
      ) {
        checks.push({ name: checkName, ok: false, detail: missingConfigDetail(client) });
        continue;
      }

      const entry = parsed.mcpServers[SERVER_NAME] as Record<string, unknown>;
      if (entry.url !== client.mcpUrl) {
        checks.push({
          name: checkName,
          ok: false,
          detail: "Points at a different address.",
        });
        continue;
      }

      checks.push({ name: checkName, ok: true, detail: client.path });

      if (client.mcpUrl === state.mcpUrl && isPlainObject(entry.headers)) {
        const auth = entry.headers.Authorization;
        if (typeof auth === "string" && auth.startsWith("Bearer ")) {
          const candidate = auth.slice("Bearer ".length);
          if (looksLikeToken(candidate)) {
            addTokenContribution(candidate, CLIENT_NAMES[client.id]);
          }
        }
      }
    } else {
      const block = await readCodexBlock(client.path);
      if (block === null) {
        checks.push({ name: checkName, ok: false, detail: missingConfigDetail(client) });
        continue;
      }
      if (block.url !== client.mcpUrl) {
        checks.push({
          name: checkName,
          ok: false,
          detail: "Points at a different address.",
        });
        continue;
      }

      checks.push({ name: checkName, ok: true, detail: client.path });

      if (
        client.mcpUrl === state.mcpUrl &&
        block.token !== null &&
        looksLikeToken(block.token)
      ) {
        addTokenContribution(block.token, CLIENT_NAMES[client.id]);
      }
    }
  }

  if (tokenGroups.length === 0) {
    const envToken = env.getEnv(TOKEN_ENV);
    if (envToken && looksLikeToken(envToken)) {
      tokenGroups.push({ token: envToken, clientNames: [] });
    }
  }

  if (tokenGroups.length === 0) {
    checks.push({
      name: "Token",
      ok: false,
      detail: "No token available to test.",
    });
  } else {
    let firstPassingToken: string | null = null;
    for (const group of tokenGroups) {
      const label =
        group.clientNames.length > 0
          ? group.clientNames.join(", ")
          : "environment variable";
      const result = await checkToken(env, state.apiUrl, group.token);
      if (result.ok) {
        if (firstPassingToken === null) {
          firstPassingToken = group.token;
        }
        const noun = result.projects === 1 ? "project" : "projects";
        checks.push({
          name: `Token (${label})`,
          ok: true,
          detail: `${result.projects} ${noun} reachable`,
        });
      } else {
        checks.push({
          name: `Token (${label})`,
          ok: false,
          detail: tokenCheckFailureMessage(result.reason, state.apiUrl),
        });
      }
    }

    if (firstPassingToken !== null) {
      const tools = await listTools(env, state.mcpUrl, firstPassingToken);
      if (tools !== null && tools.length > 0) {
        checks.push({
          name: "Tools",
          ok: true,
          detail: `${tools.length} tools`,
        });
      } else {
        checks.push({
          name: "Tools",
          ok: false,
          detail: "The MCP endpoint did not answer.",
        });
      }
    }
  }

  const needsEnvVar =
    state.clients.some((client) => client.tokenMode === "env") ||
    state.repoFiles.length > 0;

  if (needsEnvVar) {
    const envValue = env.getEnv(TOKEN_ENV);
    const isSet = typeof envValue === "string" && envValue.length > 0;
    checks.push({
      name: "Environment variable",
      ok: isSet,
      detail: isSet
        ? `${TOKEN_ENV} is set in this shell.`
        : `${TOKEN_ENV} is not set in this shell.`,
    });
  }

  logDoctorChecks(env, checks);
  return {
    ok: checks.every((check) => check.ok),
    checks,
  };
}

export async function uninstall(env: ConnectEnv): Promise<UninstallResult> {
  const state = await readState(env);
  if (!state) {
    env.log("Nothing to remove.");
    return { ok: true, removed: [], kept: [] };
  }

  let ok = true;
  const removed: string[] = [];
  const kept: string[] = [];
  const keptReasons: string[] = [];
  const remainingClients: ConnectedClient[] = [];

  for (const client of state.clients) {
    if (client.id === "claude" || client.id === "cursor") {
      const outcome = await removeJsonServer(
        client.path,
        SERVER_NAME,
        (server) => isPlainObject(server) && server.url === client.mcpUrl,
      );
      if (outcome === "removed") {
        removed.push(client.path);
      } else if (outcome === "kept") {
        kept.push(client.path);
        keptReasons.push(`Kept ${client.path}: studio-os points at a different address.`);
      } else if (outcome === "invalid-json") {
        kept.push(client.path);
        ok = false;
        remainingClients.push(client);
        keptReasons.push(`Kept ${client.path}: file is not valid JSON.`);
      }
    } else {
      const outcome = await removeCodexBlock(client.path);
      if (outcome === "removed") {
        removed.push(client.path);
      } else if (outcome === "kept") {
        kept.push(client.path);
        ok = false;
        remainingClients.push(client);
        keptReasons.push(
          `Kept ${client.path}: studio-os server cannot be removed automatically. Remove it by hand.`,
        );
      }
    }
  }

  for (const repoFile of state.repoFiles) {
    const outcome = await removeJsonServer(
      repoFile,
      SERVER_NAME,
      (server) => isPlainObject(server) && server.url === state.mcpUrl,
    );
    if (outcome === "removed") {
      removed.push(repoFile);
    } else if (outcome === "kept") {
      kept.push(repoFile);
      keptReasons.push(`Kept ${repoFile}: studio-os points at a different address.`);
    } else if (outcome === "invalid-json") {
      kept.push(repoFile);
      keptReasons.push(`Kept ${repoFile}: file is not valid JSON.`);
    }
  }

  if (remainingClients.length > 0) {
    await writeState(env, {
      ...state,
      clients: remainingClients,
      repoFiles: [],
    });
  } else {
    await deleteState(env);
  }

  for (const file of removed) {
    env.log(`Removed studio-os from ${file}.`);
  }
  for (const line of keptReasons) {
    env.log(line);
  }
  env.log(
    "The token itself is still valid. Revoke it in Studio OS, Settings, Agent connections.",
  );

  return { ok, removed, kept };
}
