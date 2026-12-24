/**
 * Start from an already registered Studio OS server. Keep the PKCE verifier,
 * callback and tokens inside the CLI process. Only print the browser link
 * and a short comparison code. No listener or forwarded port is required.
 */
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const name = process.argv[2] || "studio-os";
if (!/^[\w-]+$/.test(name)) throw new Error("Invalid MCP name");
const registration = JSON.parse(execFileSync("codex", ["mcp", "get", name, "--json"], { encoding: "utf8" }));
const server = new URL(registration.transport.url);
const local = server.protocol === "http:" && ["localhost", "127.0.0.1"].includes(server.hostname);
if ((!local && server.protocol !== "https:") || server.href !== server.origin + "/api/mcp")
  throw new Error("Expected a Studio OS MCP server");

const login = spawn("codex", ["mcp", "login", name, "--no-browser"], { stdio: ["pipe", "pipe", "pipe"] });
const exit = new Promise(resolve => login.once("exit", resolve));
login.stderr.resume();
login.stdin.on("error", () => {});
const deadline = setTimeout(() => login.kill(), 11 * 60_000);

async function post(form) {
  const res = await fetch(server.origin + "/api/oauth/pair", {
    method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (form.has("device") && (res.status === 429 || res.status >= 500)) return { pending: true };
  if (!res.ok) throw new Error("Pairing unavailable");
  return res.json();
}

async function pair() {
  for await (const line of createInterface({ input: login.stdout })) {
    if (!line.startsWith(server.origin + "/oauth/authorize?")) continue;
    const params = new URL(line).searchParams;
    const callback = new URL(params.get("redirect_uri"));
    const state = params.get("state");
    if (!state || params.get("resource") !== server.href ||
        !/^http:\/\/127\.0\.0\.1:\d+\/callback(?:\/[a-zA-Z0-9_-]+)?$/.test(callback.href))
      throw new Error("Unexpected login");
    params.delete("state");
    const { requestId, device, confirmation } = await post(params);
    if (!/^[a-z0-9]{16,64}$/.test(requestId) || !/^[a-f0-9]{64}$/.test(device) ||
        !/^[A-F0-9]{8}$/.test(confirmation)) throw new Error("Invalid response");
    console.log("Review in your browser: " + server.origin + "/oauth/pair?request=" + requestId);
    // The CLI may close stdin after five minutes, before the server request expires.
    console.log("Enter " + confirmation + " in Studio within 4 minutes. Only allow the project you intended.");
    for (let i = 0; i < 120 && login.exitCode === null; i++) {
      await sleep(5000);
      if (login.exitCode !== null || login.signalCode) break;
      const result = await post(new URLSearchParams({ device })).catch(error => {
        if (error?.name === "TimeoutError" || error instanceof TypeError && error.cause?.code)
          return { pending: true };
        throw error;
      });
      if (result.pending === true) continue;
      if (!/^sos_oac_[0-9a-f]{64}$/.test(result.code)) throw new Error("Invalid response");
      callback.searchParams.set("code", result.code);
      callback.searchParams.set("state", state);
      callback.searchParams.set("iss", server.origin);
      login.stdin.end(callback.href + "\n");
      if (await exit !== 0) throw new Error("CLI login failed");
      console.log("Connected Studio OS to Codex.");
      return;
    }
  }
  throw new Error("Login ended");
}

try {
  await pair();
} catch {
  console.error("Couldn’t complete pairing. Check your Studio URL and request a new connection.");
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  if (login.exitCode === null) login.kill();
}
