/**
 * Proof gate — Universal Studio OS Connect CLI, Gemini CLI extension, and multi-ecosystem snippets.
 *
 * SAFETY: Never touches the real home directory (~). All tests use isolated temp directories
 * under os.tmpdir() and an ephemeral local HTTP mock server on 127.0.0.1.
 *
 * Run: npx tsx scripts/studio-connect-proof.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../packages/connect/src/args";
import { connect, doctor, uninstall } from "../packages/connect/src/commands";
import { mergeJsonServer, removeJsonServer } from "../packages/connect/src/files";
import { statePath } from "../packages/connect/src/state";
import type { ConnectEnv } from "../packages/connect/src/types";
import { normalizeApiUrl, parseMcpResponseText } from "../packages/connect/src/verify-server";
import {
  GEMINI_EXTENSION_SOURCE_PATH,
  buildAntigravityMcpConfig,
  buildConnectCliCommand,
  buildGeminiCliMcpConfig,
  buildGeminiExtensionLinkCommand,
} from "../lib/agent/mcp-config-snippets";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const TOKEN_A = `sos_live_${"a".repeat(48)}`;
const TOKEN_B = `sos_live_${"b".repeat(48)}`;
const TOKEN_EXPIRED = `sos_live_${"e".repeat(48)}`;
const TOKEN_UNKNOWN = `sos_live_${"f".repeat(48)}`;

type MockServerControl = {
  apiUrl: string;
  mcpMode: "json" | "sse";
  receivedAuthHeaders: string[];
  close: () => Promise<void>;
};

async function startMockServer(): Promise<MockServerControl> {
  const control: MockServerControl = {
    apiUrl: "",
    mcpMode: "json",
    receivedAuthHeaders: [],
    close: async () => undefined,
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const auth = String(req.headers.authorization ?? "");
      control.receivedAuthHeaders.push(auth);
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";

      if (req.method === "GET" && req.url === "/.well-known/oauth-protected-resource") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: `${control.apiUrl}/api/mcp`,
            authorization_servers: [control.apiUrl],
            scopes_supported: ["studio-os"],
          }),
        );
        return;
      }

      if (req.method === "GET" && req.url === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: control.apiUrl,
            authorization_endpoint: `${control.apiUrl}/oauth/authorize`,
            token_endpoint: `${control.apiUrl}/api/oauth/token`,
            registration_endpoint: `${control.apiUrl}/api/oauth/register`,
            revocation_endpoint: `${control.apiUrl}/api/oauth/revoke`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            client_id_metadata_document_supported: true,
          }),
        );
        return;
      }

      if (req.method === "POST" && req.url === "/api/agent/projects") {
        if (token === TOKEN_A || token === TOKEN_B) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              projects: [
                { id: "proj_1", name: "Alpha", slug: "alpha", updatedAt: 1 },
                { id: "proj_2", name: "Beta", slug: "beta", updatedAt: 2 },
              ],
            }),
          );
          return;
        }
        if (token === TOKEN_EXPIRED) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Token expired. Create a new one." }));
          return;
        }
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid auth token" }));
        return;
      }

      if (req.method === "POST" && req.url === "/api/mcp") {
        if (token !== TOKEN_A && token !== TOKEN_B) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unauthorized" }));
          return;
        }

        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsed: { id?: number; method?: string } = {};
        try {
          parsed = JSON.parse(rawBody) as { id?: number; method?: string };
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Bad JSON" }));
          return;
        }

        if (parsed.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }

        const replyPayload =
          parsed.method === "initialize"
            ? {
                jsonrpc: "2.0",
                id: parsed.id ?? 1,
                result: {
                  protocolVersion: "2024-11-05",
                  serverInfo: { name: "studio-os", version: "0.3.0" },
                  capabilities: {},
                },
              }
            : parsed.method === "tools/list"
              ? {
                  jsonrpc: "2.0",
                  id: parsed.id ?? 2,
                  result: {
                    tools: [
                      {
                        name: "get_design_brief",
                        description: "Returns design brief metadata: palette, fonts, and references",
                      },
                      { name: "submit_design" },
                      { name: "get_canvas" },
                      {
                        name: "get_render",
                        description: "Renders PNG image (data:image/png;base64,...) for inspection",
                      },
                      { name: "check_taste" },
                    ],
                  },
                }
              : {
                  jsonrpc: "2.0",
                  id: parsed.id ?? 0,
                  error: { code: -32601, message: "Unknown method" },
                };

        if (control.mcpMode === "sse") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "mcp-session-id": "mock-session-123",
          });
          res.end(`event: message\ndata: ${JSON.stringify(replyPayload)}\n\n`);
          return;
        }

        res.writeHead(200, {
          "Content-Type": "application/json",
          "mcp-session-id": "mock-session-123",
        });
        res.end(JSON.stringify(replyPayload));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  control.apiUrl = `http://127.0.0.1:${addr.port}`;
  control.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  return control;
}

const tempRoots: string[] = [];
const allLogs: string[] = [];

function makeSandbox(): {
  root: string;
  home: string;
  work: string;
  envVars: Record<string, string>;
  env: ConnectEnv;
} {
  const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), "studio-connect-proof-"));
  const root = fs.realpathSync(rawRoot);
  tempRoots.push(root);
  const home = path.join(root, "home");
  const work = path.join(root, "work");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const envVars: Record<string, string> = {};
  const env: ConnectEnv = {
    home,
    cwd: work,
    fetch: globalThis.fetch,
    run: async () => ({ code: 0, stdout: "1.4.2\n" }),
    getEnv: (name) => envVars[name],
    now: () => 1_760_000_000_000,
    log: (line) => {
      allLogs.push(line);
    },
    platform: process.platform,
  };
  return { root, home, work, envVars, env };
}

function seedAllClientDirs(home: string) {
  fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
  fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
}

function collectFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function runTests(mock: MockServerControl) {
  // 1. Connect all 5 clients + --project .mcp.json while preserving unrelated servers & TOML sections
  {
    const { home, work, envVars, env } = makeSandbox();
    seedAllClientDirs(home);

    fs.writeFileSync(
      path.join(home, ".gemini", "settings.json"),
      `${JSON.stringify({ theme: "dark", mcpServers: { docs: { httpUrl: "https://docs.example/mcp" } } }, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(home, ".gemini", "config", "mcp_config.json"),
      `${JSON.stringify({ mcpServers: { github: { serverUrl: "https://gh.example/mcp" } } }, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(home, ".cursor", "mcp.json"),
      `${JSON.stringify({ mcpServers: { figma: { url: "https://figma.example/mcp" } } }, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      `${JSON.stringify({ numStartups: 5, mcpServers: { linear: { type: "http", url: "https://linear.example/mcp" } } }, null, 2)}\n`,
    );
    fs.writeFileSync(
      path.join(home, ".codex", "config.toml"),
      'model = "o3"\n\n[mcp_servers.other]\nurl = "https://other.example/mcp"\n',
    );
    fs.writeFileSync(
      path.join(work, ".mcp.json"),
      `${JSON.stringify({ mcpServers: { local: { type: "http", url: "https://local.example/mcp" } } }, null, 2)}\n`,
    );

    const res = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
      projectDir: work,
    });
    assert.equal(res.ok, true, `connect failed: ${JSON.stringify(res)}`);
    assert.equal(res.projects, 2);
    assert.equal(res.tools, 5);
    assert.deepEqual(
      res.written.map((c) => c.id),
      ["gemini", "antigravity", "cursor", "claude", "codex"],
    );

    const expectedMcpUrl = `${mock.apiUrl}/api/mcp`;

    // Verify Gemini schema + preservation
    const geminiJson = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "settings.json"), "utf8"));
    assert.equal(geminiJson.theme, "dark");
    assert.equal(geminiJson.mcpServers.docs.httpUrl, "https://docs.example/mcp");
    assert.equal(geminiJson.mcpServers["studio-os"].httpUrl, expectedMcpUrl);
    assert.equal(geminiJson.mcpServers["studio-os"].headers.Authorization, `Bearer ${TOKEN_A}`);

    // Verify Antigravity schema + preservation
    const agJson = JSON.parse(
      fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"),
    );
    assert.equal(agJson.mcpServers.github.serverUrl, "https://gh.example/mcp");
    assert.equal(agJson.mcpServers["studio-os"].serverUrl, expectedMcpUrl);
    assert.equal(agJson.mcpServers["studio-os"].headers.Authorization, `Bearer ${TOKEN_A}`);

    // Verify Cursor schema + preservation
    const cursorJson = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.equal(cursorJson.mcpServers.figma.url, "https://figma.example/mcp");
    assert.equal(cursorJson.mcpServers["studio-os"].url, expectedMcpUrl);
    assert.equal(cursorJson.mcpServers["studio-os"].headers.Authorization, `Bearer ${TOKEN_A}`);

    // Verify Claude schema + preservation
    const claudeJson = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(claudeJson.numStartups, 5);
    assert.equal(claudeJson.mcpServers.linear.url, "https://linear.example/mcp");
    assert.equal(claudeJson.mcpServers["studio-os"].type, "http");
    assert.equal(claudeJson.mcpServers["studio-os"].url, expectedMcpUrl);
    assert.equal(claudeJson.mcpServers["studio-os"].headers.Authorization, `Bearer ${TOKEN_A}`);

    // Verify Codex TOML + preservation
    const codexToml = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.ok(codexToml.includes('model = "o3"'));
    assert.ok(codexToml.includes("[mcp_servers.other]"));
    assert.ok(codexToml.includes("[mcp_servers.studio-os]"));
    assert.ok(codexToml.includes(`url = "${expectedMcpUrl}"`));
    assert.ok(codexToml.includes(`"Authorization" = "Bearer ${TOKEN_A}"`));
    assert.equal(codexToml.endsWith("\n") && !codexToml.endsWith("\n\n"), true);

    // Verify project .mcp.json preserves existing server and holds NO plaintext token
    const projectMcpRaw = fs.readFileSync(path.join(work, ".mcp.json"), "utf8");
    assert.equal(projectMcpRaw.includes(TOKEN_A), false);
    const projectMcp = JSON.parse(projectMcpRaw);
    assert.equal(projectMcp.mcpServers.local.url, "https://local.example/mcp");
    assert.equal(projectMcp.mcpServers["studio-os"].type, "http");
    assert.equal(
      projectMcp.mcpServers["studio-os"].headers.Authorization,
      "Bearer ${STUDIO_OS_API_TOKEN}",
    );
    assert.equal(fs.existsSync(path.join(work, ".mcp.json.studio-os-backup")), false);

    // Verify state file location + prefix only (never full token)
    const stateFile = statePath(env);
    assert.ok(stateFile.endsWith(path.join(".studio-os", "connect-state.json")));
    const stateRaw = fs.readFileSync(stateFile, "utf8");
    assert.equal(stateRaw.includes(TOKEN_A), false);
    const stateObj = JSON.parse(stateRaw);
    assert.equal(stateObj.tokenPrefix, TOKEN_A.slice(0, 16));
    assert.equal(stateObj.clients.length, 5);

    // Idempotent second run
    const res2 = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
      projectDir: work,
    });
    assert.equal(res2.ok, true);
    assert.ok(res2.written.every((c) => c.outcome === "unchanged"));

    // Verify backups never hold a token even after rotating to TOKEN_B
    const res3 = await connect(env, { apiUrl: mock.apiUrl, token: TOKEN_B });
    assert.equal(res3.ok, true);
    for (const file of collectFilesRecursive(home)) {
      if (file.endsWith(".studio-os-backup")) {
        const text = fs.readFileSync(file, "utf8");
        assert.equal(text.includes(TOKEN_A), false);
        assert.equal(text.includes(TOKEN_B), false);
      }
    }

    // 2. Doctor healthy across all 5 clients (JSON mode AND SSE mode)
    // Because projectDir (.mcp.json) references STUDIO_OS_API_TOKEN, doctor flags the env var until set.
    mock.mcpMode = "json";
    const docBeforeEnv = await doctor(env);
    assert.equal(docBeforeEnv.ok, false);
    assert.equal(
      docBeforeEnv.checks.find((c) => c.name === "Environment variable")?.ok,
      false,
    );
    assert.equal(
      docBeforeEnv.checks.find((c) => c.name === "Tools")?.detail,
      "5 tools",
    );

    envVars.STUDIO_OS_API_TOKEN = TOKEN_B;
    const docJson = await doctor(env);
    assert.equal(docJson.ok, true, `doctor JSON failed: ${JSON.stringify(docJson)}`);
    assert.equal(
      docJson.checks.find((c) => c.name === "Tools")?.detail,
      "5 tools",
    );

    mock.mcpMode = "sse";
    const docSse = await doctor(env);
    assert.equal(docSse.ok, true, `doctor SSE failed: ${JSON.stringify(docSse)}`);
    assert.equal(
      docSse.checks.find((c) => c.name === "Tools")?.detail,
      "5 tools",
    );
    mock.mcpMode = "json";

    // 3. Targeted uninstall (gemini only) keeps other 4 clients intact
    const partialUninstall = await uninstall(env, { clients: ["gemini"] });
    assert.equal(partialUninstall.ok, true);
    assert.equal(partialUninstall.removed.length, 1);
    const geminiAfterPartial = JSON.parse(
      fs.readFileSync(path.join(home, ".gemini", "settings.json"), "utf8"),
    );
    assert.equal(geminiAfterPartial.mcpServers["studio-os"], undefined);
    assert.equal(geminiAfterPartial.mcpServers.docs.httpUrl, "https://docs.example/mcp");
    assert.equal(fs.existsSync(stateFile), true);

    // 4. Full uninstall removes remaining 4 clients + project .mcp.json and preserves unrelated entries
    const fullUninstall = await uninstall(env);
    assert.equal(fullUninstall.ok, true);
    assert.equal(fullUninstall.removed.length, 5); // antigravity, cursor, claude, codex, work/.mcp.json
    assert.equal(fs.existsSync(stateFile), false);

    const agAfter = JSON.parse(
      fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"),
    );
    assert.equal(agAfter.mcpServers["studio-os"], undefined);
    assert.equal(agAfter.mcpServers.github.serverUrl, "https://gh.example/mcp");

    const cursorAfter = JSON.parse(fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.equal(cursorAfter.mcpServers["studio-os"], undefined);
    assert.equal(cursorAfter.mcpServers.figma.url, "https://figma.example/mcp");

    const claudeAfter = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(claudeAfter.mcpServers["studio-os"], undefined);
    assert.equal(claudeAfter.numStartups, 5);
    assert.equal(claudeAfter.mcpServers.linear.url, "https://linear.example/mcp");

    const codexAfter = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.equal(codexAfter.includes("studio-os"), false);
    assert.ok(codexAfter.includes('model = "o3"'));
    assert.ok(codexAfter.includes("[mcp_servers.other]"));

    const projectAfter = JSON.parse(fs.readFileSync(path.join(work, ".mcp.json"), "utf8"));
    assert.equal(projectAfter.mcpServers["studio-os"], undefined);
    assert.equal(projectAfter.mcpServers.local.url, "https://local.example/mcp");
  }

  // 5. Expired & rejected tokens write nothing; doctor detects expired token accurately
  {
    const { home, env } = makeSandbox();
    seedAllClientDirs(home);

    const expiredConnect = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_EXPIRED,
    });
    assert.equal(expiredConnect.ok, false);
    assert.match(expiredConnect.error ?? "", /expired/i);
    assert.equal(fs.existsSync(statePath(env)), false);

    const badConnect = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_UNKNOWN,
    });
    assert.equal(badConnect.ok, false);
    assert.match(badConnect.error ?? "", /did not accept/i);

    // Connect with --skip-verify using expired token, then verify doctor catches expiry
    const skipped = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_EXPIRED,
      clients: ["gemini", "antigravity"],
      skipVerify: true,
    });
    assert.equal(skipped.ok, true);

    const docExpired = await doctor(env);
    assert.equal(docExpired.ok, false);
    const tokenCheck = docExpired.checks.find((c) => c.name.startsWith("Token ("));
    assert.ok(tokenCheck);
    assert.equal(tokenCheck.ok, false);
    assert.match(tokenCheck.detail, /expired/i);
    assert.equal(docExpired.checks.some((c) => c.name === "Tools"), false);
  }

  // 6. Git repository guard refuses file mode, succeeds in tokenInEnv mode without writing token
  {
    const { home, env, envVars } = makeSandbox();
    seedAllClientDirs(home);
    fs.mkdirSync(path.join(home, ".git"), { recursive: true });

    const refused = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.written.length, 0);
    assert.equal(refused.failed.length, 5);
    assert.ok(refused.failed.every((item) => item.reason.includes("--token-in-env")));

    const envMode = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
      tokenInEnv: true,
    });
    assert.equal(envMode.ok, true);
    for (const file of collectFilesRecursive(home)) {
      const content = fs.readFileSync(file, "utf8");
      assert.equal(content.includes(TOKEN_A), false, `token leaked into ${file}`);
    }

    // doctor fails without env var, passes with env var set
    const docMissingEnv = await doctor(env);
    assert.equal(docMissingEnv.ok, false);
    assert.equal(
      docMissingEnv.checks.find((c) => c.name === "Environment variable")?.ok,
      false,
    );

    envVars.STUDIO_OS_API_TOKEN = TOKEN_A;
    const docWithEnv = await doctor(env);
    assert.equal(docWithEnv.ok, true, JSON.stringify(docWithEnv));
    assert.equal(
      docWithEnv.checks.find((c) => c.name === "Token (environment variable)")?.ok,
      true,
    );
  }

  // 7. File modes (0o600 on newly created token file), invalid JSON safety, hand-written Codex refusal
  {
    const { home, env } = makeSandbox();
    seedAllClientDirs(home);

    fs.writeFileSync(path.join(home, ".cursor", "mcp.json"), "{ not valid json");
    fs.writeFileSync(
      path.join(home, ".codex", "config.toml"),
      '[mcp_servers.studio-os]\nurl = "https://hand.example/api/mcp"\n',
    );

    const res = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
    });
    assert.equal(res.ok, false);
    assert.deepEqual(
      res.written.map((c) => c.id),
      ["gemini", "antigravity", "claude"],
    );
    assert.deepEqual(
      res.failed.map((f) => f.id),
      ["cursor", "codex"],
    );
    assert.equal(
      fs.readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"),
      "{ not valid json",
    );
    assert.equal(
      fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"),
      '[mcp_servers.studio-os]\nurl = "https://hand.example/api/mcp"\n',
    );

    if (process.platform !== "win32") {
      const geminiMode = fs.statSync(path.join(home, ".gemini", "settings.json")).mode & 0o777;
      assert.equal(geminiMode, 0o600);
    }
  }

  // 8. Doctor never sends a token to a different address
  {
    const { home, env } = makeSandbox();
    seedAllClientDirs(home);
    await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
      clients: ["gemini"],
    });
    fs.writeFileSync(
      path.join(home, ".gemini", "settings.json"),
      JSON.stringify(
        {
          mcpServers: {
            "studio-os": {
              httpUrl: "https://other.example/api/mcp",
              headers: { Authorization: `Bearer ${TOKEN_B}` },
            },
          },
        },
        null,
        2,
      ),
    );
    mock.receivedAuthHeaders.length = 0;
    const doc = await doctor(env);
    assert.equal(doc.ok, false);
    assert.equal(mock.receivedAuthHeaders.length, 0);
    assert.equal(
      doc.checks.find((c) => c.name === "Token")?.detail,
      "No token available to test.",
    );
  }

  // 9. Validate extensions/gemini/ manifest, context, skill, and README
  {
    const manifestPath = path.join(ROOT, "extensions", "gemini", "gemini-extension.json");
    const manifestRaw = fs.readFileSync(manifestPath, "utf8");
    assert.equal(manifestRaw.includes("sos_live_"), false, "Manifest must not contain hardcoded secrets");
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      version: string;
      description: string;
      contextFileName: string;
      mcpServers: {
        "studio-os": {
          httpUrl: string;
          headers: { Authorization: string };
        };
      };
    };
    assert.equal(manifest.name, "studio-os");
    assert.equal(manifest.contextFileName, "GEMINI.md");
    assert.equal(manifest.mcpServers["studio-os"].httpUrl, "https://studio-os.io/api/mcp");
    assert.equal(
      manifest.mcpServers["studio-os"].headers.Authorization,
      "Bearer ${STUDIO_OS_API_TOKEN}",
    );

    const geminiMd = fs.readFileSync(path.join(ROOT, "extensions", "gemini", "GEMINI.md"), "utf8");
    assert.ok(geminiMd.includes("AGENTS.md"));
    for (const tool of [
      "get_design_brief",
      "submit_design",
      "get_render",
      "check_taste",
      "get_selection",
      "get_canvas_changes",
      "get_screen_design",
      "patch_node",
      "write_canvas",
    ]) {
      assert.ok(geminiMd.includes(tool), `GEMINI.md missing tool ${tool}`);
    }

    const tokenPattern = /sos_live_[A-Za-z0-9_-]{8,}/;
    assert.doesNotMatch(geminiMd, tokenPattern);

    const skillMd = fs.readFileSync(
      path.join(ROOT, "extensions", "gemini", "skills", "studio-canvas", "SKILL.md"),
      "utf8",
    );
    assert.ok(skillMd.includes("name: studio-canvas"));
    assert.ok(skillMd.includes("AGENTS.md"));
    assert.doesNotMatch(skillMd, tokenPattern);

    const readmeMd = fs.readFileSync(path.join(ROOT, "extensions", "gemini", "README.md"), "utf8");
    assert.ok(readmeMd.includes("gemini extensions link"));
    assert.ok(readmeMd.includes("AGENTS.md"));
    assert.doesNotMatch(readmeMd, tokenPattern);
  }

  // 10. Validate snippet helpers, CLI arg parsing, URL normalization, zero dependencies, and zero log leaks
  {
    assert.equal(GEMINI_EXTENSION_SOURCE_PATH, "extensions/gemini");
    const geminiCfg = buildGeminiCliMcpConfig("https://studio-os.io/api/mcp", TOKEN_A);
    assert.equal(geminiCfg.mcpServers["studio-os"].httpUrl, "https://studio-os.io/api/mcp");
    assert.equal(geminiCfg.mcpServers["studio-os"].headers.Authorization, `Bearer ${TOKEN_A}`);

    const agCfg = buildAntigravityMcpConfig("https://studio-os.io/api/mcp", TOKEN_A);
    assert.equal(agCfg.mcpServers["studio-os"].serverUrl, "https://studio-os.io/api/mcp");
    assert.equal(agCfg.mcpServers["studio-os"].headers.Authorization, `Bearer ${TOKEN_A}`);

    assert.equal(
      buildGeminiExtensionLinkCommand(),
      'gemini extensions link "$(pwd)/extensions/gemini"',
    );
    const cliCmd = buildConnectCliCommand(TOKEN_A, "https://studio-os.io");
    assert.ok(cliCmd.includes("packages/connect/src/cli.ts connect"));
    assert.ok(cliCmd.includes(`--token '${TOKEN_A}'`));

    assert.deepEqual(
      parseArgs(["connect", "--client", "all", "--project", "./app", "--home", "/tmp/h", "--skip-verify"]),
      {
        command: "connect",
        apiUrl: undefined,
        token: undefined,
        clients: ["gemini", "antigravity", "cursor", "claude", "codex"],
        projectDir: "./app",
        repo: false,
        homeDir: "/tmp/h",
        tokenInEnv: false,
        oauth: false,
        skipVerify: true,
      },
    );
    assert.equal(parseArgs(["connect", "--client", "antigravity", "--oauth"]).oauth, true);

    assert.throws(
      () => parseArgs(["connect", TOKEN_A]),
      (err: unknown) => err instanceof Error && !err.message.includes(TOKEN_A),
    );
    assert.throws(
      () => parseArgs(["connect", `--token=${TOKEN_A}`]),
      (err: unknown) =>
        err instanceof Error &&
        err.message === "Write --token <value> with a space." &&
        !err.message.includes(TOKEN_A),
    );

    assert.equal(normalizeApiUrl(undefined), "https://studio-os.io");
    assert.equal(normalizeApiUrl("http://localhost:3000/foo"), "http://localhost:3000");
    assert.throws(() => normalizeApiUrl("http://example.com"));

    const pkg = JSON.parse(
      fs.readFileSync(path.join(ROOT, "packages", "connect", "package.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.deepEqual(Object.keys(pkg.dependencies as object), ["playwright-core"], "only the browser commands need a package");
    assert.ok(
      typeof pkg.bin === "object" &&
        pkg.bin !== null &&
        (pkg.bin as Record<string, string>)["studio-os"] === "dist/cli.js",
    );

    // Ensure zero logs leaked any token
    assert.ok(allLogs.length > 0);
    for (const line of allLogs) {
      assert.equal(line.includes(TOKEN_A), false);
      assert.equal(line.includes(TOKEN_B), false);
      assert.equal(line.includes(TOKEN_EXPIRED), false);
      assert.equal(line.includes(TOKEN_UNKNOWN), false);
    }
  }

  // 11. Browser OAuth mode (--oauth + --project) for Antigravity + Claude: no token anywhere, passes doctor, works inside git repo
  {
    const { home, work, env } = makeSandbox();
    fs.mkdirSync(path.join(home, ".git"), { recursive: true });
    fs.mkdirSync(path.join(home, ".gemini", "antigravity"), { recursive: true }); // legacy folder still triggers detection
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });

    const oauthRes = await connect(env, {
      apiUrl: mock.apiUrl,
      oauth: true,
      projectDir: work,
    });
    assert.equal(oauthRes.ok, true, `oauth connect failed: ${JSON.stringify(oauthRes)}`);
    assert.deepEqual(
      oauthRes.written.map((c) => c.id),
      ["antigravity", "claude"],
    );

    const agConfigPath = path.join(home, ".gemini", "config", "mcp_config.json");
    const agJson = JSON.parse(fs.readFileSync(agConfigPath, "utf8"));
    assert.deepEqual(agJson.mcpServers["studio-os"], {
      serverUrl: `${mock.apiUrl}/api/mcp`,
    });
    assert.equal("headers" in agJson.mcpServers["studio-os"], false);

    const claudeJson = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.deepEqual(claudeJson.mcpServers["studio-os"], {
      type: "http",
      url: `${mock.apiUrl}/api/mcp`,
    });
    assert.equal("headers" in claudeJson.mcpServers["studio-os"], false);

    const projectMcp = JSON.parse(fs.readFileSync(path.join(work, ".mcp.json"), "utf8"));
    assert.deepEqual(projectMcp.mcpServers["studio-os"], {
      type: "http",
      url: `${mock.apiUrl}/api/mcp`,
    });
    assert.equal("headers" in projectMcp.mcpServers["studio-os"], false);

    const docOAuth = await doctor(env);
    assert.equal(docOAuth.ok, true, `oauth doctor failed: ${JSON.stringify(docOAuth)}`);
    assert.equal(
      docOAuth.checks.find((c) => c.name === "OAuth discovery")?.detail,
      "OAuth + Antigravity CIMD ready",
    );
    assert.equal(
      docOAuth.checks.some((c) => c.name === "Environment variable"),
      false,
    );

    const removed = await uninstall(env);
    assert.equal(removed.ok, true);
    assert.equal(removed.removed.length, 3); // antigravity, claude, work/.mcp.json
  }

  // 12. Reconnecting from legacy ~/.gemini/antigravity/mcp_config.json migrates and removes the old plaintext token entry
  {
    const { home, env } = makeSandbox();
    const legacyPath = path.join(home, ".gemini", "antigravity", "mcp_config.json");
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(
      legacyPath,
      `${JSON.stringify(
        {
          mcpServers: {
            github: { serverUrl: "https://gh.example/mcp" },
            "studio-os": {
              serverUrl: `${mock.apiUrl}/api/mcp`,
              headers: { Authorization: `Bearer ${TOKEN_A}` },
            },
          },
        },
        null,
        2,
      )}\n`,
    );
    const stateFile = statePath(env);
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      `${JSON.stringify(
        {
          version: 1,
          apiUrl: mock.apiUrl,
          mcpUrl: `${mock.apiUrl}/api/mcp`,
          tokenPrefix: TOKEN_A.slice(0, 16),
          clients: [
            {
              id: "antigravity",
              path: legacyPath,
              mcpUrl: `${mock.apiUrl}/api/mcp`,
              tokenMode: "file",
              outcome: "created",
              replacedExisting: false,
              clientVersion: null,
              connectedAt: 1,
            },
          ],
          repoFiles: [],
        },
        null,
        2,
      )}\n`,
    );

    const migrated = await connect(env, {
      apiUrl: mock.apiUrl,
      clients: ["antigravity"],
      oauth: true,
    });
    assert.equal(migrated.ok, true, `migration connect failed: ${JSON.stringify(migrated)}`);

    const legacyAfterRaw = fs.readFileSync(legacyPath, "utf8");
    assert.equal(legacyAfterRaw.includes(TOKEN_A), false, "legacy plaintext token removed on reconnect");
    const legacyAfter = JSON.parse(legacyAfterRaw);
    assert.equal(legacyAfter.mcpServers["studio-os"], undefined);
    assert.equal(legacyAfter.mcpServers.github.serverUrl, "https://gh.example/mcp");

    const newPath = path.join(home, ".gemini", "config", "mcp_config.json");
    const newJson = JSON.parse(fs.readFileSync(newPath, "utf8"));
    assert.deepEqual(newJson.mcpServers["studio-os"], { serverUrl: `${mock.apiUrl}/api/mcp` });

    const cleaned = await uninstall(env);
    assert.equal(cleaned.ok, true);
    assert.deepEqual(cleaned.removed, [newPath]);
    const newAfter = JSON.parse(fs.readFileSync(newPath, "utf8"));
    assert.equal(newAfter.mcpServers["studio-os"], undefined);
  }

  // 13. JSONC comments, UTF-8 BOM, trailing commas, and empty/whitespace files in mergeJsonServer, removeJsonServer, connect, and doctor
  {
    const { root, home, env } = makeSandbox();
    const jsoncFile = path.join(root, "jsonc-config.json");
    fs.writeFileSync(
      jsoncFile,
      `\uFEFF// Leading line comment\n{\n  /* Block comment */\n  "mcpServers": {\n    "existing": {\n      "url": "https://existing.example/mcp", // keep https:// intact!\n      "label": "a // b /* c */ ,}",\n    },\n  },\n}\n`,
    );

    const merged = await mergeJsonServer(
      jsoncFile,
      "studio-os",
      { url: `${mock.apiUrl}/api/mcp` },
      { privateIfNew: true, allowBackup: false },
    );
    assert.notEqual(merged, "invalid-json");
    const parsedMerged = JSON.parse(fs.readFileSync(jsoncFile, "utf8"));
    assert.deepEqual(parsedMerged.mcpServers.existing, {
      url: "https://existing.example/mcp",
      label: "a // b /* c */ ,}",
    });
    assert.deepEqual(parsedMerged.mcpServers["studio-os"], {
      url: `${mock.apiUrl}/api/mcp`,
    });

    // Re-add BOM + comments + trailing comma and verify doctor + removeJsonServer tolerate JSONC too
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const cursorPath = path.join(home, ".cursor", "mcp.json");
    fs.writeFileSync(
      cursorPath,
      `\uFEFF{\n  // Cursor config with trailing commas\n  "mcpServers": {\n    "existing": { "url": "https://existing.example/mcp", },\n  },\n}\n`,
    );
    const connected = await connect(env, {
      apiUrl: mock.apiUrl,
      token: TOKEN_A,
      clients: ["cursor"],
    });
    assert.equal(connected.ok, true, `JSONC connect failed: ${JSON.stringify(connected)}`);

    // Add comment back into written cursor config to prove doctor + uninstall (removeJsonServer) read JSONC
    const writtenCursor = JSON.parse(fs.readFileSync(cursorPath, "utf8"));
    fs.writeFileSync(
      cursorPath,
      `\uFEFF// Edited with comment\n${JSON.stringify(writtenCursor, null, 2).replace(/\n\}$/, ",\n}\n")}`,
    );
    const doc = await doctor(env);
    assert.equal(doc.ok, true, `JSONC doctor failed: ${JSON.stringify(doc)}`);

    const removed = await removeJsonServer(cursorPath, "studio-os", () => true);
    assert.equal(removed, "removed");
    const cursorAfterRemove = JSON.parse(fs.readFileSync(cursorPath, "utf8"));
    assert.equal("studio-os" in cursorAfterRemove.mcpServers, false);
    assert.deepEqual(cursorAfterRemove.mcpServers.existing, {
      url: "https://existing.example/mcp",
    });

    // Empty / whitespace-only file merges cleanly as {}
    const emptyFile = path.join(root, "empty.json");
    fs.writeFileSync(emptyFile, "\uFEFF  \n\t\n");
    const emptyMerged = await mergeJsonServer(
      emptyFile,
      "studio-os",
      { serverUrl: `${mock.apiUrl}/api/mcp` },
      { privateIfNew: true, allowBackup: false },
    );
    assert.notEqual(emptyMerged, "invalid-json");
    assert.deepEqual(JSON.parse(fs.readFileSync(emptyFile, "utf8")), {
      mcpServers: { "studio-os": { serverUrl: `${mock.apiUrl}/api/mcp` } },
    });
  }

  // 14. Bug #30 — parseMcpResponseText handles JSON containing "data:" / "data:image/..." AND multi-line/multi-event SSE
  {
    const jsonWithDataUri = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      result: {
        tools: [
          {
            name: "get_render",
            description: "Returns inline preview data:image/png;base64,iVBORw0KGgo= and metadata: ok",
          },
        ],
      },
    });
    const parsedNoCt = parseMcpResponseText(jsonWithDataUri);
    assert.equal(parsedNoCt?.result?.tools?.[0]?.name, "get_render", "JSON containing data: parses without Content-Type");

    const parsedJsonCt = parseMcpResponseText(jsonWithDataUri, "application/json; charset=utf-8");
    assert.equal(parsedJsonCt?.result?.tools?.[0]?.name, "get_render", "JSON containing data: parses with application/json");

    // Single-line SSE whose JSON payload ALSO contains "data:"
    const sseWithDataUri = `event: message\ndata: ${jsonWithDataUri}\n\n`;
    const parsedSse = parseMcpResponseText(sseWithDataUri, "text/event-stream; charset=utf-8");
    assert.equal(parsedSse?.result?.tools?.[0]?.name, "get_render", "SSE containing data: inside JSON parses cleanly");

    // Multi-line SSE event (pretty-printed JSON across multiple data: lines)
    const multiLineSse = [
      "event: message",
      "data: {",
      'data:   "jsonrpc": "2.0",',
      'data:   "id": 2,',
      'data:   "result": { "tools": [{ "name": "multi_line_tool" }] }',
      "data: }",
      "",
      "",
    ].join("\n");
    const parsedMultiLine = parseMcpResponseText(multiLineSse, "text/event-stream");
    assert.equal(
      parsedMultiLine?.result?.tools?.[0]?.name,
      "multi_line_tool",
      "multi-line SSE event joins data: lines cleanly",
    );

    // Multi-event SSE with intermediate notification + final payload + trailing [DONE]
    const multiEventSse = [
      "event: message",
      'data: {"jsonrpc":"2.0","method":"notifications/progress"}',
      "",
      "event: message",
      'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"final_tool"}]}}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    const parsedMultiEvent = parseMcpResponseText(multiEventSse, "text/event-stream");
    assert.equal(
      parsedMultiEvent?.result?.tools?.[0]?.name,
      "final_tool",
      "multi-event SSE skips [DONE] and returns last JSON-RPC payload",
    );

    // Multi-event SSE where a trailing notification arrives AFTER the JSON-RPC response
    const trailingNotifSse = [
      "event: message",
      'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"response_before_notif"}]}}',
      "",
      "event: message",
      'data: {"jsonrpc":"2.0","method":"notifications/message","params":{"level":"info","data":"done"}}',
      "",
    ].join("\n");
    const parsedTrailingNotif = parseMcpResponseText(trailingNotifSse, "text/event-stream");
    assert.equal(
      parsedTrailingNotif?.result?.tools?.[0]?.name,
      "response_before_notif",
      "multi-event SSE prioritizes JSON-RPC result/error over trailing notifications",
    );

    // UTF-8 BOM-prefixed JSON payload parses cleanly
    const parsedBomJson = parseMcpResponseText(`\uFEFF${jsonWithDataUri}`, "application/json");
    assert.equal(parsedBomJson?.result?.tools?.[0]?.name, "get_render", "UTF-8 BOM JSON parses cleanly");

    // Invalid JSON with explicit application/json returns null (does not misparse arbitrary text as SSE)
    assert.equal(parseMcpResponseText("data: {\"result\":{}}", "application/json"), null);
  }
}

async function main() {
  const mock = await startMockServer();
  try {
    await runTests(mock);
    console.log("[proof:studio-connect] ok (14/14 groups passed)");
  } finally {
    await mock.close();
    for (const dir of tempRoots) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

void main().catch((err) => {
  console.error("[proof:studio-connect] FAILED:", err);
  process.exit(1);
});
