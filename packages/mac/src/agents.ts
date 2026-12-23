import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { AgentId, AgentStep } from "./shared";
import { inLoginShell } from "./terminal";

export const AGENTS: Record<AgentId, { name: string; program: string; get: string }> = {
  claude: { name: "Claude Code", program: "claude", get: "https://code.claude.com/docs/en/setup" },
  codex: { name: "Codex", program: "codex", get: "https://developers.openai.com/codex/cli" },
  cursor: { name: "Cursor", program: "cursor-agent", get: "https://cursor.com/cli" },
};

const IDS = Object.keys(AGENTS) as AgentId[];
const FOUND = "studio-os-found:";
const DONE = "studio-os-done";
const LOOKING = 8000;
/** A plain sh looks, with the login shell's PATH, so an alias or a shell function never counts. */
const LOOK = `echo; for program; do case "$(command -v "$program")" in /*) echo "${FOUND}$program";; esac; done; echo ${DONE}`;

export function findAgents(): Promise<AgentId[]> {
  const { file, args, env } = inLoginShell(["/bin/sh", "-c", LOOK, "sh", ...IDS.map((id) => AGENTS[id].program)], homedir());
  return new Promise((resolve) => {
    let out = "";
    // Its own session, so a shell file that asks something can't reach the terminal Studio was started from.
    const shell = spawn(file, args, { env: env as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const finish = () => {
      clearTimeout(timer);
      shell.stdout.destroy();
      const lines = new Set(out.split("\n"));
      resolve(IDS.filter((id) => lines.has(FOUND + AGENTS[id].program)));
    };
    const timer = setTimeout(() => {
      try { process.kill(-shell.pid!, "SIGKILL"); } catch { /* Gone, or never started. */ }
      finish();
    }, LOOKING);
    shell.stdout.setEncoding("utf8").on("data", (text: string) => {
      out = (out + text).slice(-100_000);
      // Not waiting for the end: something a shell file left running can hold it open.
      if (out.includes(`\n${DONE}\n`)) finish();
    });
    shell.once("error", finish);
    shell.once("close", finish);
  });
}

const asWord = (text: string) => (/^[\w./~-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

/**
 * `command` is the path to Studio's command. Claude Code must be started at the repo's root: a path in a rule that
 * starts with one slash is read from there, and that is where Studio's folder is.
 */
export function agentCommand(agent: AgentId, { command, project }: { command: string; project: string }): string[] {
  const ideas = `${asWord(command)} ideas --project ${project}`;
  const message = `I want to try ideas in my running app. It is already open in Studio. Run \`${ideas}\` in this folder and do what it prints. Run it again after each step, until I say I’m done.`;
  if (agent !== "claude") return [AGENTS[agent].program, message];
  // The message comes first, because the list of allowed tools takes every word after it.
  return [AGENTS.claude.program, message, "--allowedTools",
    // Each is one exact command. A * would let through an address for it to open, too.
    `Bash(${ideas})`,
    `Bash(${ideas} --wait 3600)`,
    "Edit(/.studio-os/ideas/**)",
  ];
}

/**
 * Agents draw something all the time while they work, so this much silence means they wait for the person.
 * After that only an answer counts. A question that is drawn again, as when its window changes size, is still a question.
 */
const QUIET = 8000;

export function agentStep({ agent, running, started, owed, listening, waiting, quietFor }: {
  agent: AgentId | null; running: boolean; started: boolean; owed: "nothing" | "asked" | "working"; listening: boolean; waiting: boolean; quietFor: number;
}): AgentStep {
  if (!agent || !started) return { step: "none" };
  if (!running) return { step: "stopped", agent, unfinished: owed !== "nothing" };
  if (owed === "nothing" || listening) return { step: "ready", agent };
  return { step: waiting || quietFor >= QUIET ? "needs-you" : "working", agent };
}
