import { CLIENT_IDS, type ClientId } from "./types";

export type CommandName = "connect" | "doctor" | "uninstall" | "help";

export type ParsedArgs = {
  command: CommandName;
  apiUrl?: string;
  token?: string;
  clients?: ClientId[];
  projectDir?: string;
  repo: boolean;
  homeDir?: string;
  tokenInEnv: boolean;
  oauth: boolean;
  skipVerify: boolean;
};

const VALID_COMMANDS = new Set<CommandName>([
  "connect",
  "doctor",
  "uninstall",
  "help",
]);

const VALID_CLIENTS = new Set<string>(CLIENT_IDS);

const VALUE_FLAGS = new Set<string>([
  "--url",
  "--token",
  "--client",
  "--project",
  "--home",
]);

const BOOLEAN_FLAGS = new Set<string>([
  "--repo",
  "--token-in-env",
  "--oauth",
  "--skip-verify",
  "--help",
  "-h",
]);

/**
 * Parses CLI arguments. Never includes user-typed values in thrown error messages
 * so a misplaced token cannot be printed to stdout/stderr.
 */
export function parseArgs(argv: string[]): ParsedArgs {
  let command: CommandName | null = null;
  let apiUrl: string | undefined;
  let token: string | undefined;
  let clients: ClientId[] | undefined;
  let projectDir: string | undefined;
  let repo = false;
  let homeDir: string | undefined;
  let tokenInEnv = false;
  let oauth = false;
  let skipVerify = false;
  let helpRequested = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg.startsWith("-")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const flagName = arg.slice(0, eqIdx);
        throw new Error(`Write ${flagName} <value> with a space.`);
      }

      if (BOOLEAN_FLAGS.has(arg)) {
        if (arg === "--help" || arg === "-h") helpRequested = true;
        else if (arg === "--repo") repo = true;
        else if (arg === "--token-in-env") tokenInEnv = true;
        else if (arg === "--oauth") oauth = true;
        else if (arg === "--skip-verify") skipVerify = true;
        continue;
      }

      if (VALUE_FLAGS.has(arg)) {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("-")) {
          throw new Error(`Missing value for ${arg}`);
        }
        i += 1;
        if (arg === "--url") {
          apiUrl = value;
        } else if (arg === "--token") {
          token = value;
        } else if (arg === "--project") {
          projectDir = value;
        } else if (arg === "--home") {
          homeDir = value;
        } else if (arg === "--client") {
          const parsed = parseClientList(value);
          const merged = new Set<ClientId>([...(clients ?? []), ...parsed]);
          clients = CLIENT_IDS.filter((id) => merged.has(id));
        }
        continue;
      }

      throw new Error(`Unknown option: ${arg}`);
    }

    if (command === null) {
      if (!VALID_COMMANDS.has(arg as CommandName)) {
        throw new Error("Unknown command. Run studio-os --help.");
      }
      command = arg as CommandName;
    } else {
      throw new Error("Unexpected argument. Run studio-os --help.");
    }
  }

  if (helpRequested || command === null) {
    return {
      command: "help",
      apiUrl,
      token,
      clients,
      projectDir,
      repo,
      homeDir,
      tokenInEnv,
      oauth,
      skipVerify,
    };
  }

  return {
    command,
    apiUrl,
    token,
    clients,
    projectDir,
    repo,
    homeDir,
    tokenInEnv,
    oauth,
    skipVerify,
  };
}

function parseClientList(raw: string): ClientId[] {
  const parts = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    throw new Error(
      "Unknown client. Use gemini, antigravity, cursor, claude, codex or all.",
    );
  }

  const chosen = new Set<ClientId>();
  for (const part of parts) {
    if (part === "all") {
      for (const id of CLIENT_IDS) chosen.add(id);
      continue;
    }
    if (!VALID_CLIENTS.has(part)) {
      throw new Error(
        "Unknown client. Use gemini, antigravity, cursor, claude, codex or all.",
      );
    }
    chosen.add(part as ClientId);
  }

  return CLIENT_IDS.filter((id) => chosen.has(id));
}
