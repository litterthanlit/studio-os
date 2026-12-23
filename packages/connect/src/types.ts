export type ClientId = "gemini" | "antigravity" | "cursor" | "claude" | "codex";

export const CLIENT_IDS: ClientId[] = [
  "gemini",
  "antigravity",
  "cursor",
  "claude",
  "codex",
];

export const CLIENT_LABELS: Record<ClientId, string> = {
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  cursor: "Cursor",
  claude: "Claude Code",
  codex: "Codex",
};

/**
 * "file": the token is written into the tool's configuration.
 * "env": the configuration refers to the STUDIO_OS_API_TOKEN environment variable.
 * "oauth": token-free config; the client signs in via browser OAuth (CIMD/DCR).
 */
export type TokenMode = "file" | "env" | "oauth";

export type WriteOutcome = "created" | "updated" | "unchanged";

/**
 * Everything commands interact with, injected explicitly so tests and proofs
 * always run against a temporary home directory and local mock server.
 */
export type ConnectEnv = {
  /** User home directory. Tests MUST pass a temporary directory. */
  home: string;
  /** Working directory where the command was invoked. */
  cwd: string;
  fetch: typeof fetch;
  /** Run a program and capture stdout (used only for client version detection). */
  run: (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  /** Read an environment variable. */
  getEnv: (name: string) => string | undefined;
  now: () => number;
  log: (line: string) => void;
  platform: NodeJS.Platform;
};

export type CaptureManifest = {
  version: 1;
  sha256: string;
  stateKey: string;
  scope: "viewport";
  width: number;
  height: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
  pixelWidth: number;
  pixelHeight: number;
};

export type CaptureOptions = {
  viewport?: { width: number; height: number };
  resume?: string;
  stateKey?: string;
};

export type IdeasOptions = {
  /** Left out once the app is open. Then the command only waits. */
  url?: string;
  project: string;
  studio: string;
  /** How long to wait for the builder, in seconds. */
  wait: number;
};

export type LookOptions = {
  /** The app's address. */
  url: string;
  /** The Studio project the picture is for. */
  project: string;
  /** The only site that may ask for a picture. */
  studio: string;
};
