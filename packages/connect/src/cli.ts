#!/usr/bin/env node
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "./args";
import { TOKEN_ENV } from "./clients";
import { capture, connect, doctor, uninstall } from "./commands";
import { ideas, look } from "./look";
import type { ConnectEnv } from "./types";

const HELP_TEXT = [
  "Studio OS Connect — configure MCP for Gemini CLI, Antigravity, Cursor, Claude Code, and Codex",
  "",
  "Commands:",
  "  studio-os look       Open your running app so Studio OS can take its picture <address> --project <id>",
  "  studio-os ideas      Let the builder point at something in the running app and ask for ideas [address] --project <id> [--wait SECONDS]",
  "  studio-os connect    Verify token and write MCP configs for agent clients",
  "  studio-os capture    Review and export a local screen [--viewport WIDTHxHEIGHT] [--state-key UUID] or [--resume screen.json]",
  "  studio-os doctor     Verify saved configs, token validity, and MCP tools",
  "  studio-os uninstall  Remove Studio OS entries written by connect",
  "",
  "Options:",
  "  --token <token>      Studio OS personal access token (or set STUDIO_OS_API_TOKEN)",
  "  --oauth              Write token-free OAuth config for Antigravity / Claude Code (no token needed)",
  "  --url <address>      Studio OS base URL (default: https://studio-os.io)",
  "  --client <list>      gemini, antigravity, cursor, claude, codex, or all (comma-separated)",
  "  --project <dir>      Also write <dir>/.mcp.json using ${STUDIO_OS_API_TOKEN}",
  "  --repo               Alias for --project <cwd>",
  "  --home <dir>         Override home directory (useful for isolated testing)",
  "  --token-in-env       Reference STUDIO_OS_API_TOKEN instead of writing the token to config files",
  "  --skip-verify        Skip live /api/agent/projects and /api/mcp checks during connect",
  "  -h, --help           Show this help text",
].join("\n");

function runProgram(
  command: string,
  args: string[],
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 3000 }, (error, stdout) => {
      if (error) {
        resolve({ code: 1, stdout: "" });
        return;
      }
      resolve({ code: 0, stdout: String(stdout ?? "") });
    });
  });
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          finish();
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003" || ch === "\u0004") {
          finish();
          reject(new Error("Cancelled"));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    stdin.on("data", onData);
  });
}

export function createCliEnv(homeOverride?: string): ConnectEnv {
  return {
    home: homeOverride ? path.resolve(homeOverride) : os.homedir(),
    cwd: process.cwd(),
    fetch: globalThis.fetch,
    run: runProgram,
    getEnv: (name: string) => process.env[name],
    now: () => Date.now(),
    log: (line: string) => {
      console.log(line);
    },
    platform: process.platform,
  };
}

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid arguments";
    console.error(message);
    console.error("");
    console.error(HELP_TEXT);
    process.exit(2);
    return;
  }

  if (parsed.command === "help") {
    console.log(HELP_TEXT);
    process.exit(0);
    return;
  }

  const env = createCliEnv(parsed.homeDir);

  if (parsed.look) {
    process.exit(await look(env, parsed.look) ? 0 : 1);
    return;
  }

  if (parsed.ideas) {
    process.exit(await ideas(env, parsed.ideas) ? 0 : 1);
    return;
  }

  if (parsed.command === "capture") {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.error("Capture needs an interactive terminal and a local graphical browser.");
      process.exitCode = 2;
      return;
    }
    try {
      await capture(env, parsed.capture ?? {});
    } catch {
      // Playwright and file errors can contain private paths, URLs or browser details.
      console.error("Capture stopped. Check the manifest and viewport (320–2560 by 240–2000). Install Google Chrome if it is missing.");
      process.exitCode = 1;
    }
    return;
  }

  if (parsed.command === "connect") {
    let token = parsed.oauth ? undefined : (parsed.token ?? env.getEnv(TOKEN_ENV));
    if (!parsed.oauth && !token) {
      if (!process.stdin.isTTY) {
        console.error(
          `No token given. Pass --oauth (for Antigravity/Claude Code), --token, or set ${TOKEN_ENV}.`,
        );
        process.exit(2);
        return;
      }
      try {
        token = await readHidden(
          "Paste your Studio OS token (create one in Studio OS, Settings, Agent connections): ",
        );
      } catch {
        process.exit(130);
        return;
      }
    }

    const result = await connect(env, {
      apiUrl: parsed.apiUrl,
      token,
      clients: parsed.clients,
      projectDir: parsed.projectDir,
      repo: parsed.repo,
      tokenInEnv: parsed.tokenInEnv,
      oauth: parsed.oauth,
      skipVerify: parsed.skipVerify,
    });
    if (result.error) {
      console.error(result.error);
    }
    process.exit(result.ok ? 0 : 1);
    return;
  }

  if (parsed.command === "doctor") {
    const result = await doctor(env, { apiUrl: parsed.apiUrl });
    process.exit(result.ok ? 0 : 1);
    return;
  }

  if (parsed.command === "uninstall") {
    const result = await uninstall(env, { clients: parsed.clients });
    process.exit(result.ok ? 0 : 1);
  }
}

void main();
