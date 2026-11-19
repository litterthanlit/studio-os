import { CLIENT_IDS, type ClientId } from "./types";

export type ParsedArgs = {
  command: "connect" | "doctor" | "uninstall" | "help";
  apiUrl?: string;
  token?: string;
  clients?: ClientId[];
  repo: boolean;
  tokenInEnv: boolean;
};

const VALID_COMMANDS = new Set(["connect", "doctor", "uninstall", "help"]);
const VALID_CLIENTS = new Set<string>(CLIENT_IDS);

function parseClients(raw: string): ClientId[] {
  const parts = raw.split(",").map((part) => part.trim());
  if (parts.length === 0) {
    throw new Error("Unknown client. Use claude, codex or cursor.");
  }
  const result: ClientId[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!VALID_CLIENTS.has(part)) {
      throw new Error("Unknown client. Use claude, codex or cursor.");
    }
    if (!seen.has(part)) {
      seen.add(part);
      result.push(part as ClientId);
    }
  }
  return result;
}

export function parseArgs(argv: string[]): ParsedArgs {
  let command: "connect" | "doctor" | "uninstall" | "help" | undefined;
  let helpRequested = false;
  let apiUrl: string | undefined;
  let token: string | undefined;
  let clients: ClientId[] | undefined;
  let repo = false;
  let tokenInEnv = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg.startsWith("-")) {
      const eqIndex = arg.indexOf("=");
      if (eqIndex !== -1) {
        const flag = arg.slice(0, eqIndex);
        throw new Error(`Write ${flag} <value> with a space.`);
      }

      if (arg === "--help" || arg === "-h") {
        helpRequested = true;
        continue;
      }
      if (arg === "--repo") {
        repo = true;
        continue;
      }
      if (arg === "--token-in-env") {
        tokenInEnv = true;
        continue;
      }
      if (arg === "--url" || arg === "--token" || arg === "--client") {
        if (i + 1 >= argv.length || argv[i + 1].startsWith("-")) {
          throw new Error(`Missing value for ${arg}`);
        }
        const value = argv[i + 1];
        i += 1;
        if (arg === "--url") {
          apiUrl = value;
        } else if (arg === "--token") {
          token = value;
        } else {
          clients = parseClients(value);
        }
        continue;
      }

      throw new Error(`Unknown option: ${arg}`);
    }

    if (command === undefined) {
      if (!VALID_COMMANDS.has(arg)) {
        throw new Error("Unknown command. Run studio-os --help.");
      }
      command = arg as "connect" | "doctor" | "uninstall" | "help";
    } else {
      throw new Error("Unexpected argument. Run studio-os --help.");
    }
  }

  return {
    command: helpRequested ? "help" : (command ?? "help"),
    apiUrl,
    token,
    clients,
    repo,
    tokenInEnv,
  };
}
