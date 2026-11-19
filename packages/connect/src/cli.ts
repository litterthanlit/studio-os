#!/usr/bin/env node
import { execFile } from "node:child_process";
import os from "node:os";
import { parseArgs, type ParsedArgs } from "./args";
import { TOKEN_ENV } from "./clients";
import { connect, doctor, uninstall } from "./commands";
import type { ConnectEnv } from "./types";

const HELP_TEXT = [
  "Usage: studio-os <command> [options]",
  "",
  "Commands:",
  "  connect        Connect Claude Code, Codex and Cursor to Studio OS",
  "  doctor         Check connected tools, token validity and MCP tools",
  "  uninstall      Remove the Studio OS entries added by connect",
  "",
  "Options:",
  "  --url <address>        Studio OS server address (default: https://studio-os.io)",
  "  --token <token>        Studio OS API token (or set STUDIO_OS_API_TOKEN)",
  "  --client <list>        Comma-separated list: claude, codex, cursor",
  "  --repo                 Also write a shared .mcp.json in the current directory",
  "  --token-in-env         Reference STUDIO_OS_API_TOKEN instead of writing the token to files",
  "  --help, -h             Show this help message",
].join("\n");

function runCommand(
  command: string,
  args: string[],
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        { timeout: 3000, encoding: "utf8" },
        (error, stdout) => {
          if (error) {
            resolve({ code: 1, stdout: "" });
            return;
          }
          resolve({ code: 0, stdout: typeof stdout === "string" ? stdout : "" });
        },
      );
    } catch {
      resolve({ code: 1, stdout: "" });
    }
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
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

function buildRealEnv(): ConnectEnv {
  return {
    home: os.homedir(),
    cwd: process.cwd(),
    fetch: globalThis.fetch,
    run: runCommand,
    getEnv: (name: string) => process.env[name],
    now: () => Date.now(),
    log: (line: string) => console.log(line),
    platform: process.platform,
  };
}

async function main(): Promise<void> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid arguments.");
    console.log(HELP_TEXT);
    process.exit(2);
  }

  if (parsed.command === "help") {
    console.log(HELP_TEXT);
    process.exit(0);
  }

  const env = buildRealEnv();

  if (parsed.command === "connect") {
    let token = parsed.token ?? env.getEnv(TOKEN_ENV);
    if (!token) {
      if (!process.stdin.isTTY) {
        console.error(
          `No token given. Pass --token or set ${TOKEN_ENV}.`,
        );
        process.exit(2);
      }
      try {
        token = await readHidden(
          "Paste your Studio OS token (create one in Studio OS, Settings, Agent connections): ",
        );
      } catch {
        process.exit(130);
      }
    }

    const result = await connect(env, {
      apiUrl: parsed.apiUrl,
      token,
      clients: parsed.clients,
      repo: parsed.repo,
      tokenInEnv: parsed.tokenInEnv,
    });

    if (result.error) {
      console.error(result.error);
    }
    process.exit(result.ok ? 0 : 1);
  }

  if (parsed.command === "doctor") {
    const result = await doctor(env);
    process.exit(result.ok ? 0 : 1);
  }

  if (parsed.command === "uninstall") {
    const result = await uninstall(env);
    process.exit(result.ok ? 0 : 1);
  }
}

void main();
