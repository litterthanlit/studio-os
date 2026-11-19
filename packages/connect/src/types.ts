export type ClientId = "claude" | "codex" | "cursor";
export const CLIENT_IDS: ClientId[] = ["claude", "codex", "cursor"];

/** "file": the token is written into the tool's configuration. "env": the configuration refers to an environment variable. */
export type TokenMode = "file" | "env";

export type WriteOutcome = "created" | "updated" | "unchanged";

/** Everything the commands touch, passed in so tests can use a temporary folder and a fake server. */
export type ConnectEnv = {
  /** The user's home directory. Tests pass a temporary directory. */
  home: string;
  /** The directory the command was run in. */
  cwd: string;
  fetch: typeof fetch;
  /** Run a program and capture its output. Used only to read a tool's version. */
  run: (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  /** Read an environment variable. */
  getEnv: (name: string) => string | undefined;
  now: () => number;
  log: (line: string) => void;
  platform: NodeJS.Platform;
};
