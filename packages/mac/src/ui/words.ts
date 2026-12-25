import type { AgentId } from "../shared";

export const AGENT_NAMES: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", cursor: "Cursor" };

/** Said the same way wherever Studio asks to run a folder. */
export const runs = (name: string, command: string) => `${installs(command) ? "Install & run" : "Run"} ${name}`;
export const installs = (command: string) => command.includes(" install, then ");

/** The home folder as ~, and the middle of a deep path left out. */
export function shortPath(path: string) {
  const parts = path.replace(/^\/(Users|home)\/[^/]+/, "~").split("/");
  return (parts.length > 4 ? [parts[0], "…", ...parts.slice(-2)] : parts).join("/");
}

export const shortAddress = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

// Titles, then colors and cursor moves, then any other two-byte sequence and stray control characters.
const ESCAPES = /\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b.|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** The last thing a terminal said, as plain text. */
export function lastLine(output: string) {
  return output.replace(ESCAPES, "").split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}
