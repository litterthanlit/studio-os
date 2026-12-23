import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { Problem } from "../../connect/src/problem";

type Pty = {
  pid: number;
  write(text: string): void;
  resize(columns: number, rows: number): void;
  onData(listener: (text: string) => void): unknown;
  onExit(listener: (end: { exitCode: number; signal?: number }) => void): unknown;
};
type PtyModule = { spawn(file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }): Pty };

const KEPT = 400_000;
/** Cutting a tenth at once means a busy terminal doesn't copy everything it holds on each line. */
const CUT_TO = 360_000;
/** A shell and the program after it can take a while to say anything. That is not yet quiet. */
const START = 20_000;
/** Short enough that quitting Studio can wait for it. */
const POLITE = 1000;

/** What belongs to Studio itself, or to whatever started it, and would change how the person's programs behave. */
const OWN = /^(ELECTRON_|npm_|STUDIO_OS_|TERM_PROGRAM|(NODE_OPTIONS|NODE_ENV|NODE_PATH|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE|INIT_CWD|TERM_SESSION_ID|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_CHILD_SESSION|AI_AGENT)$)/;

function environment(shell: string, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !OWN.test(name)) env[name] = value;
  }
  if (env.PATH) env.PATH = env.PATH.split(path.delimiter).filter((folder) => !/node_modules[\\/]\.bin$|node-gyp-bin$/.test(folder)).join(path.delimiter);
  // A Mac app gets no language, and programs then take every letter outside English for two or three.
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
  return { ...env, SHELL: shell, TERM: "xterm-256color", COLORTERM: "truecolor", ...extra };
}

function ownShell(): string {
  const shell = process.env.SHELL || userInfo().shell || "";
  if (/^(zsh|bash|fish|sh|dash|ksh)$/.test(path.basename(shell)) && existsSync(shell)) return shell;
  return existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
}

/**
 * How to run `command` in `cwd` through the person's login shell. The arguments reach the program as they are,
 * because the shell never reads them as code. It goes to the folder again, since some shell files move elsewhere.
 */
export function inLoginShell(command: string[], cwd: string, extra: Record<string, string> = {}): { file: string; args: string[]; env: Record<string, string> } {
  const file = ownShell();
  const script = path.basename(file) === "fish" ? "cd -- $argv[1]; and exec $argv[2..-1]" : 'cd -- "$0" && exec "$@"';
  return { file, args: ["-ilc", script, cwd, ...command], env: environment(file, extra) };
}

type Running = { pid: number; parent: number; group: number; state: string };

function processes(): Promise<Running[]> {
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-A", "-o", "pid=,ppid=,pgid=,stat="], { maxBuffer: 8 * 1024 * 1024 }, (error, out) => {
      resolve(error ? [] : out.trim().split("\n").map((line) => {
        const [pid, parent, group, state] = line.trim().split(/\s+/);
        return { pid: Number(pid), parent: Number(parent), group: Number(group), state: state ?? "" };
      }));
    });
  });
}

/** The program, what it started, and whatever shares a group with any of those, so orphans are found too. */
function family(all: Running[], pids: Set<number>, groups: Set<number>): number[] {
  const ours = all.find(({ pid }) => pid === process.pid)?.group;
  const found = new Set<number>();
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const { pid, parent, group } of all) {
      if (pid <= 1 || pid === process.pid) continue;
      if (!pids.has(pid) && !pids.has(parent) && !groups.has(group)) continue;
      found.add(pid);
      pids.add(pid);
      if (group > 1 && group !== ours) groups.add(group);
    }
  }
  return all.filter(({ pid, state }) => found.has(pid) && !state.startsWith("Z")).map(({ pid }) => pid);
}

const signal = (pid: number, name: NodeJS.Signals) => {
  try { process.kill(pid, name); } catch { /* Already gone. */ }
};
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function endFamily(root: number) {
  const pids = new Set([root]);
  const groups = new Set([root]);
  const alive = async () => family(await processes(), pids, groups);
  let left = await alive();
  if (!left.length) { signal(-root, "SIGKILL"); return; }
  for (const pid of left) for (const name of ["SIGTERM", "SIGHUP", "SIGCONT"] as const) signal(pid, name);
  for (const until = performance.now() + POLITE; left.length && performance.now() < until;) {
    await sleep(100);
    left = await alive();
  }
  for (let tries = 0; left.length && tries < 20; tries++) {
    for (const pid of left) signal(pid, "SIGKILL");
    await sleep(100);
    left = await alive();
  }
}

const SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/y;

/** The end of `text`, starting at a line where one is near, and never inside a character or an escape sequence. */
function tail(text: string): string {
  let from = text.length - CUT_TO;
  const line = text.indexOf("\n", from);
  if (line >= 0 && line - from < 4000) return text.slice(line + 1);
  const escape = text.lastIndexOf("\x1b", from - 1);
  if (escape >= 0 && from - escape < 200) {
    SEQUENCE.lastIndex = escape;
    if (SEQUENCE.test(text)) from = Math.max(from, SEQUENCE.lastIndex);
  }
  const code = text.charCodeAt(from);
  if (code >= 0xdc00 && code <= 0xdfff) from++;
  return text.slice(from);
}

export class Terminal {
  private held = "";
  private code: number | null = null;
  private heard = 0;
  private readonly started = performance.now();
  private readonly pty: Pty;
  private readonly texts = new Set<(text: string) => void>();
  private readonly ends = new Set<(code: number) => void>();
  private readonly ended: Promise<void>;
  private stopping: Promise<void> | null = null;

  constructor({ command, cwd, env, columns = 80, rows = 24 }: { command: string[]; cwd: string; env?: Record<string, string>; columns?: number; rows?: number }) {
    const shell = inLoginShell(command, cwd, env);
    try {
      // Loaded when first needed, so the rest of this package also runs where the native part isn't installed.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { spawn } = require("node-pty") as PtyModule;
      this.pty = spawn(shell.file, shell.args, { name: "xterm-256color", cols: columns, rows, cwd, env: shell.env });
    } catch {
      throw new Problem("Studio couldn’t start a terminal on this computer.");
    }
    this.pty.onData((text) => {
      this.heard = performance.now();
      this.held += text;
      if (this.held.length > KEPT) this.held = tail(this.held);
      for (const listener of this.texts) listener(text);
    });
    this.ended = new Promise((resolve) => {
      this.pty.onExit(({ exitCode, signal: killed }) => {
        const code = killed ? 128 + killed : exitCode;
        this.code = code;
        // What it left behind goes now, while the numbers it had still mean the same programs.
        this.stopping ??= endFamily(this.pty.pid);
        for (const listener of this.ends) listener(code);
        resolve();
      });
    });
  }

  get text(): string { return this.held; }
  get running(): boolean { return this.code === null; }
  get quietFor(): number {
    const now = performance.now();
    return this.heard ? now - this.heard : Math.max(0, now - this.started - START);
  }

  onText(listener: (text: string) => void): () => void {
    this.texts.add(listener);
    return () => { this.texts.delete(listener); };
  }

  onEnd(listener: (code: number) => void): () => void {
    this.ends.add(listener);
    const code = this.code;
    if (code !== null) queueMicrotask(() => { if (this.ends.has(listener)) listener(code); });
    return () => { this.ends.delete(listener); };
  }

  write(text: string): void {
    if (this.running && !this.stopping) this.pty.write(text);
  }

  resize(columns: number, rows: number): void {
    if (!this.running || !(columns >= 1 && rows >= 1 && columns < 10_000 && rows < 10_000)) return;
    try { this.pty.resize(Math.floor(columns), Math.floor(rows)); } catch { /* It ended a moment ago. */ }
  }

  stop(): Promise<void> {
    this.stopping ??= endFamily(this.pty.pid);
    return Promise.all([this.stopping, Promise.race([this.ended, sleep(POLITE)])]).then(() => undefined);
  }
}
