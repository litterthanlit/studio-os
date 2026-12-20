import path from "node:path";
import {
  CODEX_BLOCK_START,
  OAUTH_CAPABLE_CLIENTS,
  SERVER_NAME,
  TOKEN_ENV,
  clientPaths,
  clientVersion,
  codexBlock,
  detectClients,
  extractJsonServerUrl,
  jsonServerEntry,
  readCodexBlock,
  readJsonServerConfig,
  removeCodexBlock,
  repoEntry,
  writeCodexBlock,
  type JsonClientId,
  type TokenSource,
} from "./clients";
import {
  findGitRoot,
  mergeJsonServer,
  removeJsonServer,
  resolveTarget,
} from "./files";
import {
  deleteState,
  mergeState,
  readState,
  writeState,
  type ConnectState,
  type ConnectedClient,
} from "./state";
import {
  CLIENT_IDS,
  CLIENT_LABELS,
  type ClientId,
  type ConnectEnv,
} from "./types";
import {
  checkOAuthDiscovery,
  checkToken,
  listTools,
  looksLikeToken,
  mcpUrlFor,
  normalizeApiUrl,
} from "./verify-server";

export type ConnectOptions = {
  apiUrl?: string;
  token?: string;
  clients?: ClientId[];
  projectDir?: string;
  repo?: boolean;
  tokenInEnv?: boolean;
  oauth?: boolean;
  skipVerify?: boolean;
};

export type ConnectResult = {
  ok: boolean;
  error?: string;
  written: ConnectedClient[];
  failed: Array<{ id: ClientId | "repo"; reason: string }>;
  projects: number;
  tools: number;
};

export type DoctorOptions = {
  apiUrl?: string;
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

export type UninstallOptions = {
  clients?: ClientId[];
};

export type UninstallResult = {
  ok: boolean;
  removed: string[];
  kept: string[];
};

function tokenFailureMessage(
  reason: "rejected" | "expired" | "unreachable",
  apiUrl: string,
): string {
  if (reason === "expired") {
    return "This token has expired. Create a new one in Studio OS, Settings, Agent connections.";
  }
  if (reason === "rejected") {
    return "Studio OS did not accept this token.";
  }
  return `Could not reach Studio OS at ${apiUrl}.`;
}

function errorCodeOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && code.length > 0 ? code : "error";
}

export async function connect(
  env: ConnectEnv,
  options: ConnectOptions,
): Promise<ConnectResult> {
  let apiUrl: string;
  try {
    apiUrl = normalizeApiUrl(options.apiUrl);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "The Studio OS address must be an https address";
    return {
      ok: false,
      error: message,
      written: [],
      failed: [],
      projects: 0,
      tools: 0,
    };
  }

  const useOAuth = Boolean(options.oauth);
  const token = options.token ?? "";

  if (!useOAuth && !looksLikeToken(token)) {
    return {
      ok: false,
      error: "That does not look like a Studio OS token. It starts with sos_live_.",
      written: [],
      failed: [],
      projects: 0,
      tools: 0,
    };
  }

  const mcpUrl = mcpUrlFor(apiUrl);
  let projectsCount = 0;
  let toolsCount = 0;

  if (!options.skipVerify) {
    if (useOAuth) {
      const oauthCheck = await checkOAuthDiscovery(env, apiUrl);
      if (!oauthCheck.ok) {
        return {
          ok: false,
          error: oauthCheck.detail,
          written: [],
          failed: [],
          projects: 0,
          tools: 0,
        };
      }
    } else {
      const tokenCheck = await checkToken(env, apiUrl, token);
      if (!tokenCheck.ok) {
        return {
          ok: false,
          error: tokenFailureMessage(tokenCheck.reason, apiUrl),
          written: [],
          failed: [],
          projects: 0,
          tools: 0,
        };
      }
      projectsCount = tokenCheck.projects;

      const tools = await listTools(env, mcpUrl, token);
      if (!tools || tools.length === 0) {
        return {
          ok: false,
          error: `Could not verify Studio OS MCP tools at ${mcpUrl}.`,
          written: [],
          failed: [],
          projects: projectsCount,
          tools: 0,
        };
      }
      toolsCount = tools.length;
    }
  }

  const detectedOrRequested = options.clients
    ? CLIENT_IDS.filter((id) => options.clients?.includes(id))
    : await detectClients(env);
  const requestedClients = useOAuth
    ? detectedOrRequested.filter((id) => OAUTH_CAPABLE_CLIENTS.has(id))
    : detectedOrRequested;

  const shouldWriteProjectFile = Boolean(options.projectDir || options.repo);
  if (requestedClients.length === 0 && !shouldWriteProjectFile) {
    return {
      ok: false,
      error: useOAuth
        ? "No OAuth-capable agent tool selected or found. Use --client antigravity or --client claude with --oauth."
        : "No supported agent tool was found. Looked for Gemini CLI, Antigravity, Cursor, Claude Code and Codex.",
      written: [],
      failed: [],
      projects: projectsCount,
      tools: toolsCount,
    };
  }

  const source: TokenSource = useOAuth
    ? { mode: "oauth" }
    : options.tokenInEnv
      ? { mode: "env" }
      : { mode: "file", token };
  const paths = clientPaths(env);

  const written: ConnectedClient[] = [];
  const failed: Array<{ id: ClientId | "repo"; reason: string }> = [];

  for (const id of requestedClients) {
    const target = await resolveTarget(paths[id]);
    const gitRoot = await findGitRoot(target);
    if (source.mode === "file" && gitRoot !== null) {
      failed.push({
        id,
        reason: `${target} is inside a git repository (${gitRoot}). A token is never written there. Run again with --token-in-env.`,
      });
      continue;
    }

    const allowBackup = gitRoot === null;

    try {
      if (id === "codex") {
        const result = await writeCodexBlock(target, codexBlock(mcpUrl, source), {
          privateIfNew: true,
          allowBackup,
        });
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
          tokenMode: source.mode,
          outcome: result,
          replacedExisting: false,
          clientVersion: await clientVersion(env, id),
          connectedAt: env.now(),
        });
      } else {
        const result = await mergeJsonServer(
          target,
          SERVER_NAME,
          jsonServerEntry(id, mcpUrl, source),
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
          tokenMode: source.mode,
          outcome: result.outcome,
          replacedExisting: result.replacedExisting,
          clientVersion: await clientVersion(env, id),
          connectedAt: env.now(),
        });
      }
    } catch (err) {
      failed.push({
        id,
        reason: `${target} could not be written (${errorCodeOf(err)}).`,
      });
    }
  }

  const repoFilesWritten: string[] = [];
  if (shouldWriteProjectFile) {
    const baseDir = options.projectDir
      ? path.resolve(env.cwd, options.projectDir)
      : env.cwd;
    const repoFile = await resolveTarget(path.join(baseDir, ".mcp.json"));
    try {
      const repoResult = await mergeJsonServer(
        repoFile,
        SERVER_NAME,
        repoEntry(mcpUrl, useOAuth ? "oauth" : "env"),
        { privateIfNew: false, allowBackup: false },
      );
      if (repoResult === "invalid-json") {
        failed.push({
          id: "repo",
          reason: `${repoFile} is not valid JSON. Left untouched.`,
        });
      } else {
        repoFilesWritten.push(repoFile);
      }
    } catch (err) {
      failed.push({
        id: "repo",
        reason: `${repoFile} could not be written (${errorCodeOf(err)}).`,
      });
    }
  }

  const migratedLegacyFiles: string[] = [];
  if (written.length > 0 || repoFilesWritten.length > 0) {
    const previous = await readState(env);
    if (previous) {
      for (const nextClient of written) {
        if (nextClient.id === "codex") continue;
        const prevClient = previous.clients.find((entry) => entry.id === nextClient.id);
        if (!prevClient || prevClient.path === nextClient.path) continue;
        const jsonClientId = nextClient.id as JsonClientId;
        const outcome = await removeJsonServer(
          prevClient.path,
          SERVER_NAME,
          (entry) => extractJsonServerUrl(jsonClientId, entry) === prevClient.mcpUrl,
        );
        if (outcome === "removed") {
          migratedLegacyFiles.push(prevClient.path);
        } else if (outcome === "invalid-json") {
          failed.push({
            id: nextClient.id,
            reason: `Could not clean up legacy config at ${prevClient.path}: file is not valid JSON.`,
          });
        }
      }
    }

    const nextState: ConnectState = {
      version: 1,
      apiUrl,
      mcpUrl,
      tokenPrefix: source.mode === "file" ? token.slice(0, 16) : null,
      clients: written,
      repoFiles: repoFilesWritten,
    };
    await writeState(env, mergeState(previous, nextState));
  }

  for (const client of written) {
    env.log(`${CLIENT_LABELS[client.id]}: ${client.outcome} ${client.path}`);
  }
  for (const legacyFile of migratedLegacyFiles) {
    env.log(`Removed legacy studio-os entry from ${legacyFile}.`);
  }
  for (const repoFile of repoFilesWritten) {
    env.log(`Project config: wrote ${repoFile}`);
  }
  for (const client of written) {
    if (client.replacedExisting) {
      env.log(`Replaced an existing studio-os entry in ${client.path}.`);
    }
  }
  for (const item of failed) {
    env.log(item.reason);
  }
  if (written.some((client) => client.id === "claude")) {
    env.log(
      "Claude Code rewrites ~/.claude.json while it runs. If it is open, restart it, then run studio-os doctor.",
    );
  }
  if (source.mode === "oauth") {
    if (written.some((client) => client.id === "antigravity")) {
      env.log(
        "In Antigravity App, open Customizations -> Installed (or /mcp in CLI), click Authenticate next to studio-os, choose Allow in your browser, then paste the authorization code back into Antigravity and click Submit.",
      );
    }
    if (written.some((client) => client.id === "claude")) {
      env.log(
        "In Claude Code, run /mcp, choose studio-os, and click Authenticate.",
      );
    }
  } else if (source.mode === "env" || repoFilesWritten.length > 0) {
    env.log(
      `Set the environment variable ${TOKEN_ENV} to your token in the shell you start your tools from.`,
    );
  }
  env.log("Restart the tools you connected. Then run studio-os doctor.");

  return {
    ok: failed.length === 0,
    written,
    failed,
    projects: projectsCount,
    tools: toolsCount,
  };
}

export async function doctor(
  env: ConnectEnv,
  options: DoctorOptions = {},
): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];

  const logChecks = (): DoctorResult => {
    for (const check of checks) {
      env.log(`${check.ok ? "ok   " : "FAIL "} ${check.name}: ${check.detail}`);
    }
    return {
      ok: checks.every((check) => check.ok),
      checks,
    };
  };

  const state = await readState(env);
  if (!state) {
    checks.push({
      name: "Connection",
      ok: false,
      detail: "Not connected. Run studio-os connect.",
    });
    return logChecks();
  }

  let targetApiUrl = state.apiUrl;
  if (options.apiUrl) {
    try {
      targetApiUrl = normalizeApiUrl(options.apiUrl);
    } catch (err) {
      checks.push({
        name: "Address",
        ok: false,
        detail:
          err instanceof Error
            ? err.message
            : "The Studio OS address must be an https address",
      });
      return logChecks();
    }
  }
  const targetMcpUrl = mcpUrlFor(targetApiUrl);

  const tokenGroups = new Map<string, ClientId[]>();

  for (const client of state.clients) {
    const checkName = `${CLIENT_LABELS[client.id]} config`;
    const config =
      client.id === "codex"
        ? await readCodexBlock(client.path)
        : await readJsonServerConfig(client.path, client.id as JsonClientId);

    if (!config) {
      const extra =
        client.id === "claude"
          ? " Claude Code may have rewritten the file. Close it and run studio-os connect again."
          : "";
      checks.push({
        name: checkName,
        ok: false,
        detail: `Missing from ${client.path}.${extra}`,
      });
      continue;
    }

    if (config.url !== client.mcpUrl || config.url !== targetMcpUrl) {
      checks.push({
        name: checkName,
        ok: false,
        detail: "Points at a different address.",
      });
      continue;
    }

    checks.push({
      name: checkName,
      ok: true,
      detail: client.path,
    });

    if (
      client.mcpUrl === targetMcpUrl &&
      config.token &&
      looksLikeToken(config.token)
    ) {
      const list = tokenGroups.get(config.token) ?? [];
      list.push(client.id);
      tokenGroups.set(config.token, list);
    }
  }

  let repoNeedsEnvVar = false;
  let hasOAuthRepoFile = false;
  for (const repoFile of state.repoFiles) {
    const repoConfig = await readJsonServerConfig(repoFile, "claude");
    if (!repoConfig) {
      checks.push({
        name: "Project config",
        ok: false,
        detail: `Missing from ${repoFile}.`,
      });
      continue;
    }
    if (repoConfig.url !== targetMcpUrl) {
      checks.push({
        name: "Project config",
        ok: false,
        detail: `${repoFile} points at a different address.`,
      });
      continue;
    }
    if (repoConfig.token === `\${${TOKEN_ENV}}`) {
      repoNeedsEnvVar = true;
    } else if (!repoConfig.token) {
      hasOAuthRepoFile = true;
    }
  }

  const hasOAuthClients =
    state.clients.some((client) => client.tokenMode === "oauth") || hasOAuthRepoFile;
  const allOAuthClients =
    hasOAuthClients &&
    state.clients.every((client) => client.tokenMode === "oauth") &&
    !repoNeedsEnvVar;

  if (hasOAuthClients) {
    const oauthCheck = await checkOAuthDiscovery(env, targetApiUrl);
    checks.push({
      name: "OAuth discovery",
      ok: oauthCheck.ok,
      detail: oauthCheck.ok
        ? oauthCheck.cimdSupported
          ? "OAuth + Antigravity CIMD ready"
          : "OAuth metadata ready"
        : oauthCheck.detail,
    });
    if (oauthCheck.ok) {
      env.log(
        "OAuth metadata is available. Sign in inside each host and ask Studio OS to list saved component decisions. Only the host can verify its signed-in tools.",
      );
    }
  }

  let envTokenGroup: string | null = null;
  if (tokenGroups.size === 0 && !allOAuthClients) {
    const envToken = env.getEnv(TOKEN_ENV);
    if (envToken && looksLikeToken(envToken)) {
      envTokenGroup = envToken;
    }
  }

  let firstPassingToken: string | null = null;

  if (!allOAuthClients) {
    if (tokenGroups.size === 0 && !envTokenGroup) {
      checks.push({
        name: "Token",
        ok: false,
        detail: "No token available to test.",
      });
    } else {
      const entries: Array<{ token: string; label: string }> = [];
      for (const [tokenValue, clientIds] of tokenGroups.entries()) {
        const ordered = CLIENT_IDS.filter((id) => clientIds.includes(id));
        const names = ordered.map((id) => CLIENT_LABELS[id]).join(", ");
        entries.push({ token: tokenValue, label: `Token (${names})` });
      }
      if (envTokenGroup) {
        entries.push({
          token: envTokenGroup,
          label: "Token (environment variable)",
        });
      }

      for (const entry of entries) {
        const res = await checkToken(env, targetApiUrl, entry.token);
        if (res.ok) {
          if (!firstPassingToken) firstPassingToken = entry.token;
          checks.push({
            name: entry.label,
            ok: true,
            detail: `${res.projects} project(s) reachable`,
          });
        } else {
          checks.push({
            name: entry.label,
            ok: false,
            detail: tokenFailureMessage(res.reason, targetApiUrl),
          });
        }
      }
    }
  }

  if (firstPassingToken) {
    const tools = await listTools(env, targetMcpUrl, firstPassingToken);
    if (tools && tools.length > 0) {
      const componentTools = ["get_repo_index", "list_component_decisions", "open_component", "save_experiment"];
      const missing = componentTools.filter((tool) => !tools.includes(tool));
      env.log(
        missing.length
          ? `Component tools missing from this token's tool list — ${missing.join(", ")}. Check the deployment and refresh tool discovery.`
          : "Component tools discovered. No component was opened or changed.",
      );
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

  const needsEnvVar =
    state.clients.some((client) => client.tokenMode === "env") ||
    repoNeedsEnvVar;
  if (needsEnvVar) {
    const envVal = env.getEnv(TOKEN_ENV);
    const hasEnv = Boolean(envVal && envVal.trim().length > 0);
    checks.push({
      name: "Environment variable",
      ok: hasEnv,
      detail: hasEnv
        ? `${TOKEN_ENV} is set in this shell.`
        : `${TOKEN_ENV} is not set in this shell.`,
    });
  }

  return logChecks();
}

export async function uninstall(
  env: ConnectEnv,
  options: UninstallOptions = {},
): Promise<UninstallResult> {
  const state = await readState(env);
  if (!state) {
    env.log("Nothing to remove.");
    return { ok: true, removed: [], kept: [] };
  }

  const filterClients = options.clients ? new Set<ClientId>(options.clients) : null;
  let ok = true;
  const removed: string[] = [];
  const kept: string[] = [];
  const keptReasons: string[] = [];
  const remainingClients: ConnectedClient[] = [];

  for (const client of state.clients) {
    if (filterClients && !filterClients.has(client.id)) {
      remainingClients.push(client);
      continue;
    }

    if (client.id === "codex") {
      const outcome = await removeCodexBlock(client.path);
      if (outcome === "removed") {
        removed.push(client.path);
      } else if (outcome === "kept") {
        kept.push(client.path);
        keptReasons.push(
          `Kept ${client.path}: contains a studio-os table outside the managed block (${CODEX_BLOCK_START}). Remove it by hand.`,
        );
        ok = false;
        remainingClients.push(client);
      }
      continue;
    }

    const jsonClientId = client.id as JsonClientId;
    const outcome = await removeJsonServer(
      client.path,
      SERVER_NAME,
      (entry) => extractJsonServerUrl(jsonClientId, entry) === client.mcpUrl,
    );
    if (outcome === "removed") {
      removed.push(client.path);
    } else if (outcome === "kept") {
      kept.push(client.path);
      keptReasons.push(
        `Kept ${client.path}: studio-os entry points at a different address.`,
      );
    } else if (outcome === "invalid-json") {
      kept.push(client.path);
      keptReasons.push(`Kept ${client.path}: file is not valid JSON.`);
      ok = false;
      remainingClients.push(client);
    }
  }

  const remainingRepoFiles: string[] = [];
  if (!filterClients) {
    for (const repoFile of state.repoFiles) {
      const outcome = await removeJsonServer(
        repoFile,
        SERVER_NAME,
        (entry) => extractJsonServerUrl("repo", entry) === state.mcpUrl,
      );
      if (outcome === "removed") {
        removed.push(repoFile);
      } else if (outcome === "kept" || outcome === "invalid-json") {
        kept.push(repoFile);
        keptReasons.push(
          `Kept ${repoFile}: ${outcome === "invalid-json" ? "file is not valid JSON" : "studio-os entry points at a different address"}.`,
        );
      }
    }
  } else {
    remainingRepoFiles.push(...state.repoFiles);
  }

  if (remainingClients.length > 0 || remainingRepoFiles.length > 0) {
    await writeState(env, {
      ...state,
      clients: remainingClients,
      repoFiles: remainingRepoFiles,
    });
  } else {
    await deleteState(env);
  }

  for (const file of removed) {
    env.log(`Removed studio-os from ${file}`);
  }
  for (const reason of keptReasons) {
    env.log(reason);
  }
  env.log(
    "The token itself is still valid. Revoke it in Studio OS, Settings, Agent connections.",
  );

  return { ok, removed, kept };
}

export { capture } from "./capture";
