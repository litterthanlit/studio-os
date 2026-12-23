import { CLIENT_IDS, type CaptureOptions, type ClientId, type IdeasOptions, type LookOptions } from "./types";
import { normalizeApiUrl } from "./verify-server";

export type CommandName = "look" | "ideas" | "capture" | "connect" | "doctor" | "uninstall" | "help";

export type ParsedArgs = {
  command: CommandName;
  look?: LookOptions;
  ideas?: IdeasOptions;
  capture?: CaptureOptions;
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
  "look",
  "ideas",
  "connect",
  "capture",
  "doctor",
  "uninstall",
  "help",
]);

const VALID_CLIENTS = new Set<string>(CLIENT_IDS);

const VALUE_FLAGS = new Set<string>([
  "--viewport",
  "--resume",
  "--state-key",
  "--url",
  "--token",
  "--client",
  "--project",
  "--home",
  "--wait",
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
  let page: string | undefined;
  const capture: CaptureOptions = {};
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
  let wait: number | undefined;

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
        if (arg === "--viewport") {
          const match = /^(\d{3,4})x(\d{3,4})$/.exec(value);
          if (!match) throw new Error("Expected --viewport WIDTHxHEIGHT.");
          capture.viewport = { width: Number(match[1]), height: Number(match[2]) };
        } else if (arg === "--state-key") {
          if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) {
            throw new Error("Expected --state-key UUID.");
          }
          capture.stateKey = value;
        } else if (arg === "--wait") {
          wait = Number(value);
          if (!Number.isInteger(wait) || wait < 1 || wait > 3600) throw new Error("Expected --wait SECONDS, up to 3600.");
        } else if (arg === "--resume") {
          capture.resume = value;
        } else if (arg === "--url") {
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
    } else if ((command === "look" || command === "ideas") && page === undefined) {
      page = arg;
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

  let look: LookOptions | undefined;
  let ideas: IdeasOptions | undefined;
  if (wait !== undefined && command !== "ideas") throw new Error("Use --wait with ideas.");
  if (command === "look" || command === "ideas") {
    if (token || clients || repo || tokenInEnv || oauth || skipVerify || capture.viewport || capture.resume || capture.stateKey) {
      throw new Error("This command accepts only an address, --project and --url.");
    }
    if (!projectDir || !/^[a-z0-9]{1,64}$/i.test(projectDir)) {
      throw new Error("Copy the whole command from Studio OS. It names the project after --project.");
    }
    const open = { project: projectDir, studio: normalizeApiUrl(apiUrl) };
    if (command === "look") look = { ...open, url: appAddress(page) };
    else ideas = { ...open, ...(page === undefined ? {} : { url: appAddress(page) }), wait: wait ?? 100 };
  } else if (command === "capture") {
    if (apiUrl || token || clients || projectDir || repo || homeDir || tokenInEnv || oauth || skipVerify) {
      throw new Error("Capture accepts only --viewport, --state-key or --resume. Navigate inside the local browser.");
    }
    if (capture.resume && (capture.viewport || capture.stateKey)) {
      throw new Error("A resumed capture uses its original viewport and state key.");
    }
  } else if (capture.viewport || capture.resume || capture.stateKey) {
    throw new Error("Use --viewport, --state-key or --resume with capture.");
  }
  return {
    command,
    ...(command === "capture" ? { capture } : {}),
    ...(look ? { look } : {}),
    ...(ideas ? { ideas } : {}),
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

export function appAddress(value = ""): string {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    // The message below never repeats what was typed.
  }
  throw new Error("Write the address of your running app after look, such as http://localhost:3000.");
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
