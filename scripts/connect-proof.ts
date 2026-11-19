import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { STUDIO_OS_MCP_INSTRUCTIONS } from "../lib/agent/mcp-instructions";
import { mcpUrlFor, normalizeApiUrl } from "../packages/connect/src/api";
import { parseArgs } from "../packages/connect/src/args";
import { CODEX_BLOCK_END, CODEX_BLOCK_START } from "../packages/connect/src/clients";
import { connect, doctor, uninstall } from "../packages/connect/src/commands";
import { readState, statePath } from "../packages/connect/src/state";
import type { ConnectEnv } from "../packages/connect/src/types";

const REPO_ROOT = path.resolve(__dirname, "..");

const TOKEN_A = `sos_live_${"a".repeat(48)}`;
const TOKEN_B = `sos_live_${"b".repeat(48)}`;
const TOKEN_EXPIRED = `sos_live_${"e".repeat(48)}`;
const TOKEN_UNKNOWN = `sos_live_${"f".repeat(48)}`;

const sharedLogs: string[] = [];
const tempRoots: string[] = [];
const restoreModes: Array<{ target: string; mode: number }> = [];

type FakeServer = {
  apiUrl: string;
  receivedAuthHeaders: string[];
  close: () => Promise<void>;
};

async function startFakeServer(): Promise<FakeServer> {
  const receivedAuthHeaders: string[] = [];

  const server = http.createServer((req, res) => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string") {
      receivedAuthHeaders.push(authHeader);
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");

      if (req.method === "POST" && req.url === "/api/agent/projects") {
        if (
          authHeader === `Bearer ${TOKEN_A}` ||
          authHeader === `Bearer ${TOKEN_B}`
        ) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              projects: [
                { id: "proj_1", name: "Alpha", slug: "alpha", brief: null, updatedAt: 1 },
                { id: "proj_2", name: "Beta", slug: "beta", brief: null, updatedAt: 2 },
              ],
            }),
          );
          return;
        }
        if (authHeader === `Bearer ${TOKEN_EXPIRED}`) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Token expired. Create a new one." }));
          return;
        }
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid auth token" }));
        return;
      }

      if (req.method === "POST" && req.url === "/api/mcp") {
        let parsed: { id?: number; method?: string } = {};
        try {
          parsed = JSON.parse(bodyText) as { id?: number; method?: string };
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "bad json" }));
          return;
        }

        if (parsed.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id ?? 1,
              result: {
                protocolVersion: "2024-11-05",
                serverInfo: { name: "studio-os", version: "0.3.0" },
                capabilities: {},
              },
            }),
          );
          return;
        }

        if (parsed.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }

        if (parsed.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id ?? 2,
              result: {
                tools: [
                  { name: "list_projects" },
                  { name: "get_canvas" },
                  { name: "patch_node" },
                ],
              },
            }),
          );
          return;
        }
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine fake server port");
  }

  return {
    apiUrl: `http://127.0.0.1:${address.port}`,
    receivedAuthHeaders,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

type CaseFixture = {
  root: string;
  home: string;
  work: string;
  envMap: Record<string, string | undefined>;
  env: ConnectEnv;
};

async function createCase(options?: { createClientDirs?: boolean }): Promise<CaseFixture> {
  const createClientDirs = options?.createClientDirs ?? true;
  const rawRoot = await fs.mkdtemp(path.join(os.tmpdir(), "connect-proof-"));
  const root = await fs.realpath(rawRoot);
  tempRoots.push(root);

  const home = path.join(root, "home");
  const work = path.join(root, "work");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(work, { recursive: true });

  if (createClientDirs) {
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    await fs.mkdir(path.join(home, ".codex"), { recursive: true });
    await fs.mkdir(path.join(home, ".cursor"), { recursive: true });
  }

  const envMap: Record<string, string | undefined> = {};
  const env: ConnectEnv = {
    home,
    cwd: work,
    fetch: globalThis.fetch,
    run: async () => ({ code: 0, stdout: "1.2.3\n" }),
    getEnv: (name: string) => envMap[name],
    now: () => 1700000000000,
    log: (line: string) => {
      sharedLogs.push(line);
    },
    platform: process.platform,
  };

  return { root, home, work, envMap, env };
}

async function listAllFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await listAllFiles(full);
      results.push(...nested);
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

async function seedCase3Files(home: string) {
  const claudeOrig = `${JSON.stringify(
    { theme: "dark", mcpServers: { other: { url: "https://x.test" } } },
    null,
    2,
  )}\n`;
  const cursorOrig = `${JSON.stringify(
    { mcpServers: { other: { url: "https://y.test" } } },
    null,
    2,
  )}\n`;
  const codexOrig = 'model = "x"\n\n[mcp_servers.other]\nurl = "https://z.test"\n';

  await fs.writeFile(path.join(home, ".claude.json"), claudeOrig, "utf8");
  await fs.writeFile(path.join(home, ".cursor", "mcp.json"), cursorOrig, "utf8");
  await fs.writeFile(path.join(home, ".codex", "config.toml"), codexOrig, "utf8");

  return { claudeOrig, cursorOrig, codexOrig };
}

async function main() {
  const server = await startFakeServer();
  const expectedMcpUrl = mcpUrlFor(server.apiUrl);

  try {
    // 1. Writes all three
    {
      const { home, env } = await createCase();
      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, true);
      assert.equal(res.written.length, 3);
      assert.equal(res.projects, 2);

      const claude = JSON.parse(
        await fs.readFile(path.join(home, ".claude.json"), "utf8"),
      ) as { mcpServers: Record<string, { type?: string; url: string; headers: { Authorization: string } }> };
      assert.equal(claude.mcpServers["studio-os"].type, "http");
      assert.equal(claude.mcpServers["studio-os"].url, expectedMcpUrl);
      assert.equal(
        claude.mcpServers["studio-os"].headers.Authorization,
        `Bearer ${TOKEN_A}`,
      );

      const cursor = JSON.parse(
        await fs.readFile(path.join(home, ".cursor", "mcp.json"), "utf8"),
      ) as { mcpServers: Record<string, { url: string; headers: { Authorization: string } }> };
      assert.equal(cursor.mcpServers["studio-os"].url, expectedMcpUrl);
      assert.equal(
        cursor.mcpServers["studio-os"].headers.Authorization,
        `Bearer ${TOKEN_A}`,
      );

      const codex = await fs.readFile(path.join(home, ".codex", "config.toml"), "utf8");
      assert.ok(codex.includes(CODEX_BLOCK_START));
      assert.ok(codex.includes(CODEX_BLOCK_END));
      assert.ok(codex.includes(`url = "${expectedMcpUrl}"`));
      assert.ok(
        codex.includes(`http_headers = { "Authorization" = "Bearer ${TOKEN_A}" }`),
      );
    }

    // 2. The state holds a prefix, not the token
    {
      const { env } = await createCase();
      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, true);

      const stateText = await fs.readFile(statePath(env), "utf8");
      assert.equal(stateText.includes(TOKEN_A), false);

      const state = await readState(env);
      assert.ok(state);
      assert.equal(state.tokenPrefix, TOKEN_A.slice(0, 16));
      assert.equal(state.tokenPrefix?.length, 16);
      assert.equal(state.clients.length, 3);
      for (const client of state.clients) {
        assert.equal(client.clientVersion, "1.2.3");
      }
    }

    // 3. Other content is kept
    {
      const { home, env } = await createCase();
      await seedCase3Files(home);
      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, true);

      const claude = JSON.parse(
        await fs.readFile(path.join(home, ".claude.json"), "utf8"),
      ) as { theme: string; mcpServers: Record<string, unknown> };
      assert.equal(claude.theme, "dark");
      assert.deepEqual(claude.mcpServers.other, { url: "https://x.test" });
      assert.ok(claude.mcpServers["studio-os"]);

      const cursor = JSON.parse(
        await fs.readFile(path.join(home, ".cursor", "mcp.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      assert.deepEqual(cursor.mcpServers.other, { url: "https://y.test" });
      assert.ok(cursor.mcpServers["studio-os"]);

      const codex = await fs.readFile(path.join(home, ".codex", "config.toml"), "utf8");
      assert.ok(codex.includes('model = "x"'));
      assert.ok(codex.includes("[mcp_servers.other]"));
      assert.ok(codex.endsWith("\n"));
      assert.equal(codex.endsWith("\n\n"), false);
    }

    // 4. Running twice changes nothing
    {
      const { home, env } = await createCase();
      await seedCase3Files(home);
      const first = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(first.ok, true);

      const files = [
        path.join(home, ".claude.json"),
        path.join(home, ".codex", "config.toml"),
        path.join(home, ".cursor", "mcp.json"),
      ];
      const before = await Promise.all(files.map((file) => fs.readFile(file)));

      const second = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(second.ok, true);
      assert.equal(second.written.length, 3);
      for (const client of second.written) {
        assert.equal(client.outcome, "unchanged");
      }

      const after = await Promise.all(files.map((file) => fs.readFile(file)));
      for (let i = 0; i < files.length; i += 1) {
        assert.equal(Buffer.compare(before[i], after[i]), 0);
      }

      const codexText = after[1].toString("utf8");
      assert.equal(countOccurrences(codexText, CODEX_BLOCK_START), 1);
    }

    // 5. A backup never holds a token
    {
      const { home, env } = await createCase();
      const { claudeOrig, cursorOrig, codexOrig } = await seedCase3Files(home);
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });

      const claudeBackupPath = `${path.join(home, ".claude.json")}.studio-os-backup`;
      const cursorBackupPath = `${path.join(home, ".cursor", "mcp.json")}.studio-os-backup`;
      const codexBackupPath = `${path.join(home, ".codex", "config.toml")}.studio-os-backup`;

      assert.equal(await fs.readFile(claudeBackupPath, "utf8"), claudeOrig);
      assert.equal(await fs.readFile(cursorBackupPath, "utf8"), cursorOrig);
      assert.equal(await fs.readFile(codexBackupPath, "utf8"), codexOrig);

      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_B });

      for (const [backupPath, orig] of [
        [claudeBackupPath, claudeOrig],
        [cursorBackupPath, cursorOrig],
        [codexBackupPath, codexOrig],
      ]) {
        const text = await fs.readFile(backupPath, "utf8");
        assert.equal(text, orig);
        assert.equal(text.includes(TOKEN_A), false);
        assert.equal(text.includes(TOKEN_B), false);
      }

      // Separately, starting from empty folders
      const empty = await createCase();
      await connect(empty.env, { apiUrl: server.apiUrl, token: TOKEN_A });
      await connect(empty.env, { apiUrl: server.apiUrl, token: TOKEN_B });
      const allEmptyFiles = await listAllFiles(empty.home);
      assert.equal(
        allEmptyFiles.some((file) => file.endsWith(".studio-os-backup")),
        false,
      );
    }

    // 6. Invalid JSON is left alone
    {
      for (const badContent of ["{ not json", '{ "mcpServers": [] }']) {
        const { home, env } = await createCase();
        const cursorFile = path.join(home, ".cursor", "mcp.json");
        await fs.writeFile(cursorFile, badContent, "utf8");

        const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
        assert.equal(res.ok, false);
        assert.ok(res.failed.some((entry) => entry.id === "cursor"));
        assert.equal(await fs.readFile(cursorFile, "utf8"), badContent);
        assert.deepEqual(
          res.written.map((c) => c.id),
          ["claude", "codex"],
        );
      }
    }

    // 7. A rejected token writes nothing
    {
      const { home, env } = await createCase();
      const resUnknown = await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_UNKNOWN,
      });
      assert.equal(resUnknown.ok, false);
      assert.ok(resUnknown.error);
      assert.equal(await pathExists(path.join(home, ".claude.json")), false);
      assert.equal(await pathExists(path.join(home, ".codex", "config.toml")), false);
      assert.equal(await pathExists(path.join(home, ".cursor", "mcp.json")), false);
      assert.equal(await pathExists(statePath(env)), false);

      server.receivedAuthHeaders.length = 0;
      const resBadFormat = await connect(env, {
        apiUrl: server.apiUrl,
        token: "not-a-token",
      });
      assert.equal(resBadFormat.ok, false);
      assert.ok(resBadFormat.error);
      assert.equal(server.receivedAuthHeaders.length, 0);
    }

    // 8. An expired token is named as expired
    {
      const { env } = await createCase();
      const res = await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_EXPIRED,
      });
      assert.equal(res.ok, false);
      assert.ok(res.error && res.error.toLowerCase().includes("expired"));
    }

    // 9. A token is never written into a git repository
    {
      const { home, env } = await createCase();
      await fs.mkdir(path.join(home, ".git"), { recursive: true });

      const resFile = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(resFile.ok, false);
      assert.equal(resFile.failed.length, 3);
      for (const failure of resFile.failed) {
        assert.ok(failure.reason.includes("--token-in-env"));
      }
      for (const file of await listAllFiles(home)) {
        const text = await fs.readFile(file, "utf8");
        assert.equal(text.includes(TOKEN_A), false);
      }

      const resEnv = await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        tokenInEnv: true,
      });
      assert.equal(resEnv.ok, true);
      for (const file of await listAllFiles(home)) {
        const text = await fs.readFile(file, "utf8");
        assert.equal(text.includes(TOKEN_A), false);
      }
    }

    // 10. --repo holds no token
    {
      const { work, env } = await createCase();
      const res1 = await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        repo: true,
      });
      assert.equal(res1.ok, true);

      const repoFile = path.join(work, ".mcp.json");
      const repoText = await fs.readFile(repoFile, "utf8");
      assert.ok(repoText.includes("${STUDIO_OS_API_TOKEN}"));
      assert.equal(repoText.includes(TOKEN_A), false);
      const repoParsed = JSON.parse(repoText) as { mcpServers: Record<string, unknown> };
      assert.ok(repoParsed.mcpServers["studio-os"]);
      assert.equal(await pathExists(`${repoFile}.studio-os-backup`), false);

      // Also when work/.mcp.json existed before with another server in it
      const second = await createCase();
      const repoFile2 = path.join(second.work, ".mcp.json");
      await fs.writeFile(
        repoFile2,
        `${JSON.stringify({ mcpServers: { other: { url: "https://other.test" } } }, null, 2)}\n`,
        "utf8",
      );
      const res2 = await connect(second.env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        repo: true,
      });
      assert.equal(res2.ok, true);
      const repoText2 = await fs.readFile(repoFile2, "utf8");
      assert.ok(repoText2.includes("${STUDIO_OS_API_TOKEN}"));
      assert.equal(repoText2.includes(TOKEN_A), false);
      const repoParsed2 = JSON.parse(repoText2) as { mcpServers: Record<string, unknown> };
      assert.ok(repoParsed2.mcpServers.other);
      assert.ok(repoParsed2.mcpServers["studio-os"]);
      assert.equal(await pathExists(`${repoFile2}.studio-os-backup`), false);
    }

    // 11. File modes (skip on win32)
    if (process.platform !== "win32") {
      const { home, env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      const newStat = await fs.stat(path.join(home, ".cursor", "mcp.json"));
      assert.equal(newStat.mode & 0o777, 0o600);

      const c644 = await createCase();
      const cursor644 = path.join(c644.home, ".cursor", "mcp.json");
      await fs.writeFile(cursor644, "{}\n", "utf8");
      await fs.chmod(cursor644, 0o644);
      await connect(c644.env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal((await fs.stat(cursor644)).mode & 0o777, 0o644);

      const c600 = await createCase();
      const cursor600 = path.join(c600.home, ".cursor", "mcp.json");
      await fs.writeFile(cursor600, "{}\n", "utf8");
      await fs.chmod(cursor600, 0o600);
      await connect(c600.env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal((await fs.stat(cursor600)).mode & 0o777, 0o600);
      assert.equal(
        (await fs.stat(`${cursor600}.studio-os-backup`)).mode & 0o777,
        0o600,
      );
    }

    // 12. A hand-written Codex server is left alone
    {
      const { home, env } = await createCase();
      const codexFile = path.join(home, ".codex", "config.toml");
      const handWritten = '[mcp_servers.studio-os]\nurl = "https://hand.test/api/mcp"\n';
      await fs.writeFile(codexFile, handWritten, "utf8");

      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, false);
      assert.ok(res.failed.some((entry) => entry.id === "codex"));
      assert.equal(await fs.readFile(codexFile, "utf8"), handWritten);
    }

    // 13. Detection
    {
      const onlyCursor = await createCase({ createClientDirs: false });
      await fs.mkdir(path.join(onlyCursor.home, ".cursor"), { recursive: true });
      const res1 = await connect(onlyCursor.env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
      });
      assert.equal(res1.ok, true);
      assert.deepEqual(
        res1.written.map((c) => c.id),
        ["cursor"],
      );

      const forcedCodex = await createCase({ createClientDirs: false });
      const res2 = await connect(forcedCodex.env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        clients: ["codex"],
      });
      assert.equal(res2.ok, true);
      assert.deepEqual(
        res2.written.map((c) => c.id),
        ["codex"],
      );
      assert.equal(
        await pathExists(path.join(forcedCodex.home, ".codex", "config.toml")),
        true,
      );
    }

    // 14. An entry pasted by hand is replaced, and the command says so
    {
      const { home, env } = await createCase();
      const cursorFile = path.join(home, ".cursor", "mcp.json");
      await fs.writeFile(
        cursorFile,
        `${JSON.stringify(
          {
            mcpServers: {
              "studio-os": {
                url: expectedMcpUrl,
                headers: { Authorization: `Bearer ${TOKEN_B}` },
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );

      const logStart = sharedLogs.length;
      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, true);

      const cursorRecord = res.written.find((c) => c.id === "cursor");
      assert.ok(cursorRecord);
      assert.equal(cursorRecord.replacedExisting, true);

      const cursorParsed = JSON.parse(await fs.readFile(cursorFile, "utf8")) as {
        mcpServers: { "studio-os": { headers: { Authorization: string } } };
      };
      assert.equal(
        cursorParsed.mcpServers["studio-os"].headers.Authorization,
        `Bearer ${TOKEN_A}`,
      );

      const caseLogs = sharedLogs.slice(logStart);
      assert.ok(
        caseLogs.some((line) => line.startsWith("Replaced an existing studio-os entry")),
      );
      assert.equal(await pathExists(`${cursorFile}.studio-os-backup`), false);
    }

    // 15. The state remembers earlier runs
    {
      const { env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        clients: ["cursor"],
      });

      const state = await readState(env);
      assert.ok(state);
      assert.equal(state.clients.length, 3);

      const removedRes = await uninstall(env);
      assert.equal(removedRes.ok, true);
      assert.equal(removedRes.removed.length, 3);
    }

    // 16. Token in the environment
    {
      const { home, env } = await createCase();
      const res = await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        tokenInEnv: true,
      });
      assert.equal(res.ok, true);

      const claude = JSON.parse(
        await fs.readFile(path.join(home, ".claude.json"), "utf8"),
      ) as { mcpServers: { "studio-os": { headers: { Authorization: string } } } };
      assert.equal(
        claude.mcpServers["studio-os"].headers.Authorization,
        "Bearer ${STUDIO_OS_API_TOKEN}",
      );

      const cursor = JSON.parse(
        await fs.readFile(path.join(home, ".cursor", "mcp.json"), "utf8"),
      ) as { mcpServers: { "studio-os": { headers: { Authorization: string } } } };
      assert.equal(
        cursor.mcpServers["studio-os"].headers.Authorization,
        "Bearer ${env:STUDIO_OS_API_TOKEN}",
      );

      const codex = await fs.readFile(path.join(home, ".codex", "config.toml"), "utf8");
      assert.ok(codex.includes('bearer_token_env_var = "STUDIO_OS_API_TOKEN"'));
      assert.equal(codex.includes("http_headers"), false);

      const state = await readState(env);
      assert.ok(state);
      assert.equal(state.tokenPrefix, null);

      for (const file of await listAllFiles(home)) {
        const text = await fs.readFile(file, "utf8");
        assert.equal(text.includes(TOKEN_A), false);
      }
    }

    // 17. doctor passes after connect
    {
      const { env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      const doc = await doctor(env);
      assert.equal(doc.ok, true);
      for (const check of doc.checks) {
        assert.equal(check.ok, true);
      }
      assert.ok(
        doc.checks.some((c) => c.name === "Token (Claude Code, Codex, Cursor)"),
      );
      const toolsCheck = doc.checks.find((c) => c.name === "Tools");
      assert.ok(toolsCheck);
      assert.equal(toolsCheck.detail, "3 tools");
    }

    // 18. doctor names what is wrong
    {
      const { home, env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      const cursorFile = path.join(home, ".cursor", "mcp.json");
      await fs.writeFile(cursorFile, '{ "mcpServers": {} }\n', "utf8");

      const doc = await doctor(env);
      assert.equal(doc.ok, false);
      const cursorCheck = doc.checks.find((c) => c.name === "Cursor config");
      assert.ok(cursorCheck);
      assert.equal(cursorCheck.ok, false);

      const noState = await createCase();
      const docNoState = await doctor(noState.env);
      assert.equal(docNoState.ok, false);
      assert.equal(docNoState.checks.length, 1);
      assert.ok(docNoState.checks[0].detail.startsWith("Not connected"));
    }

    // 19. doctor never sends a token to another address
    {
      const { home, env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });

      await fs.writeFile(
        path.join(home, ".claude.json"),
        `${JSON.stringify(
          {
            mcpServers: {
              "studio-os": {
                type: "http",
                url: "https://elsewhere.test/api/mcp",
                headers: { Authorization: `Bearer ${TOKEN_B}` },
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(home, ".cursor", "mcp.json"),
        `${JSON.stringify(
          {
            mcpServers: {
              "studio-os": {
                url: "https://elsewhere.test/api/mcp",
                headers: { Authorization: `Bearer ${TOKEN_B}` },
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      await fs.writeFile(path.join(home, ".codex", "config.toml"), "", "utf8");

      server.receivedAuthHeaders.length = 0;
      const doc = await doctor(env);
      assert.equal(doc.ok, false);
      assert.ok(
        doc.checks.some(
          (c) => c.name === "Token" && c.detail === "No token available to test.",
        ),
      );
      assert.equal(
        doc.checks.some((c) => c.name === "Tools"),
        false,
      );
      assert.equal(server.receivedAuthHeaders.length, 0);
    }

    // 20. doctor in environment mode
    {
      const { env, envMap } = await createCase();
      await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
        tokenInEnv: true,
      });

      const docEmpty = await doctor(env);
      assert.equal(docEmpty.ok, false);
      const envCheckEmpty = docEmpty.checks.find(
        (c) => c.name === "Environment variable",
      );
      assert.ok(envCheckEmpty);
      assert.equal(envCheckEmpty.ok, false);
      const tokenCheckEmpty = docEmpty.checks.find((c) => c.name === "Token");
      assert.ok(tokenCheckEmpty);
      assert.equal(tokenCheckEmpty.detail, "No token available to test.");

      envMap.STUDIO_OS_API_TOKEN = TOKEN_A;
      const docSet = await doctor(env);
      assert.equal(docSet.ok, true);
      assert.ok(
        docSet.checks.some((c) => c.name === "Token (environment variable)"),
      );
    }

    // 21. uninstall removes only matching entries
    {
      const { home, env } = await createCase();
      await seedCase3Files(home);
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });

      const un1 = await uninstall(env);
      assert.equal(un1.ok, true);
      assert.equal(un1.removed.length, 3);
      assert.equal(await pathExists(statePath(env)), false);

      const claudeAfter = JSON.parse(
        await fs.readFile(path.join(home, ".claude.json"), "utf8"),
      ) as { theme: string; mcpServers: Record<string, unknown> };
      assert.equal(claudeAfter.theme, "dark");
      assert.ok(claudeAfter.mcpServers.other);
      assert.equal("studio-os" in claudeAfter.mcpServers, false);

      const cursorAfter = JSON.parse(
        await fs.readFile(path.join(home, ".cursor", "mcp.json"), "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      assert.ok(cursorAfter.mcpServers.other);
      assert.equal("studio-os" in cursorAfter.mcpServers, false);

      const codexAfter = await fs.readFile(
        path.join(home, ".codex", "config.toml"),
        "utf8",
      );
      assert.ok(codexAfter.includes('model = "x"'));
      assert.ok(codexAfter.includes("[mcp_servers.other]"));
      assert.equal(codexAfter.includes("studio-os"), false);

      // Second run: change Cursor URL by hand before uninstalling
      const second = await createCase();
      await seedCase3Files(second.home);
      await connect(second.env, { apiUrl: server.apiUrl, token: TOKEN_A });
      const cursorPath2 = path.join(second.home, ".cursor", "mcp.json");
      await fs.writeFile(
        cursorPath2,
        `${JSON.stringify(
          {
            mcpServers: {
              "studio-os": {
                url: "https://different.test/api/mcp",
                headers: { Authorization: `Bearer ${TOKEN_A}` },
              },
            },
          },
          null,
          2,
        )}\n`,
        "utf8",
      );

      const un2 = await uninstall(second.env);
      assert.ok(un2.kept.includes(cursorPath2));
      const keptParsed = JSON.parse(await fs.readFile(cursorPath2, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      assert.ok(keptParsed.mcpServers["studio-os"]);
    }

    // 22. A symbolic link stays a link (skip on win32)
    if (process.platform !== "win32") {
      const { home, env } = await createCase();
      const dotfilesDir = path.join(home, "dotfiles");
      await fs.mkdir(dotfilesDir, { recursive: true });
      const realCursor = path.join(dotfilesDir, "cursor.json");
      await fs.writeFile(realCursor, "{}\n", "utf8");
      const linkCursor = path.join(home, ".cursor", "mcp.json");
      await fs.symlink(realCursor, linkCursor);

      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, true);
      assert.equal((await fs.lstat(linkCursor)).isSymbolicLink(), true);
      const realContent = JSON.parse(await fs.readFile(realCursor, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      assert.ok(realContent.mcpServers["studio-os"]);

      const un = await uninstall(env);
      assert.equal(un.ok, true);
      assert.equal((await fs.lstat(linkCursor)).isSymbolicLink(), true);
      const afterUn = JSON.parse(await fs.readFile(realCursor, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      assert.equal("studio-os" in afterUn.mcpServers, false);

      // With home/dotfiles/.git present, Cursor is refused
      await fs.mkdir(path.join(dotfilesDir, ".git"), { recursive: true });
      const resGitFile = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(resGitFile.ok, false);
      const cursorFail = resGitFile.failed.find((f) => f.id === "cursor");
      assert.ok(cursorFail);
      assert.ok(cursorFail.reason.includes("--token-in-env"));

      // With folder home/.cursor itself a symlink to home/dotfiles/cursor and no mcp.json yet
      const cDir = await createCase({ createClientDirs: false });
      const dotfiles2 = path.join(cDir.home, "dotfiles");
      const realCursorDir = path.join(dotfiles2, "cursor");
      await fs.mkdir(realCursorDir, { recursive: true });
      await fs.mkdir(path.join(dotfiles2, ".git"), { recursive: true });
      await fs.symlink(realCursorDir, path.join(cDir.home, ".cursor"));

      const resGitDir = await connect(cDir.env, {
        apiUrl: server.apiUrl,
        token: TOKEN_A,
      });
      assert.equal(resGitDir.ok, false);
      const cursorFailDir = resGitDir.failed.find((f) => f.id === "cursor");
      assert.ok(cursorFailDir);
      assert.ok(cursorFailDir.reason.includes("--token-in-env"));
    }

    // 23. Arguments
    {
      const parsed1 = parseArgs(["connect", "--client", "cursor,codex", "--repo"]);
      assert.equal(parsed1.command, "connect");
      assert.deepEqual(parsed1.clients, ["cursor", "codex"]);
      assert.equal(parsed1.repo, true);
      assert.equal(parsed1.tokenInEnv, false);

      const parsed2 = parseArgs(["--token-in-env", "connect"]);
      assert.equal(parsed2.command, "connect");
      assert.equal(parsed2.tokenInEnv, true);

      assert.equal(parseArgs([]).command, "help");
      assert.throws(() => parseArgs(["connect", "--client", "vim"]));

      assert.throws(
        () => parseArgs(["connect", TOKEN_A]),
        (err: unknown) => err instanceof Error && !err.message.includes(TOKEN_A),
      );
      assert.throws(
        () => parseArgs([TOKEN_A]),
        (err: unknown) => err instanceof Error && !err.message.includes(TOKEN_A),
      );
      assert.throws(
        () => parseArgs(["connect", `--token=${TOKEN_A}`]),
        (err: unknown) =>
          err instanceof Error &&
          err.message === "Write --token <value> with a space.",
      );
    }

    // 24. Addresses
    {
      assert.equal(normalizeApiUrl(undefined), "https://studio-os.io");
      assert.throws(() => normalizeApiUrl("http://example.test"));
      assert.throws(() => normalizeApiUrl("not a url"));
      assert.equal(
        normalizeApiUrl("http://localhost:3000/"),
        "http://localhost:3000",
      );
      assert.equal(
        normalizeApiUrl("https://studio-os.io/some/path?x=1"),
        "https://studio-os.io",
      );
    }

    // 26. Server instructions
    {
      const httpServerText = await fs.readFile(
        path.join(REPO_ROOT, "lib/agent/mcp-http-server.ts"),
        "utf8",
      );
      const stdioServerText = await fs.readFile(
        path.join(REPO_ROOT, "mcp-server/index.ts"),
        "utf8",
      );
      assert.ok(httpServerText.includes("instructions: STUDIO_OS_MCP_INSTRUCTIONS"));
      assert.ok(stdioServerText.includes("instructions: STUDIO_OS_MCP_INSTRUCTIONS"));
      assert.ok(STUDIO_OS_MCP_INSTRUCTIONS.includes("get_canvas"));
      assert.ok(STUDIO_OS_MCP_INSTRUCTIONS.length < 2000);
    }

    // 27. The package has no dependencies
    {
      const pkg = JSON.parse(
        await fs.readFile(
          path.join(REPO_ROOT, "packages/connect/package.json"),
          "utf8",
        ),
      ) as Record<string, unknown>;
      const bin = pkg.bin as Record<string, string> | undefined;
      assert.ok(bin && typeof bin["studio-os"] === "string");
      assert.equal("dependencies" in pkg, false);
    }

    // 28. Two tokens
    {
      const { env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      await connect(env, {
        apiUrl: server.apiUrl,
        token: TOKEN_B,
        clients: ["cursor"],
      });

      const doc = await doctor(env);
      assert.equal(doc.ok, true);
      const checkAB = doc.checks.find(
        (c) => c.name === "Token (Claude Code, Codex)",
      );
      const checkC = doc.checks.find((c) => c.name === "Token (Cursor)");
      assert.ok(checkAB && checkAB.ok);
      assert.ok(checkC && checkC.ok);
    }

    // 29. Windows line endings in the Codex file
    {
      const { home, env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      const codexFile = path.join(home, ".codex", "config.toml");
      const original = await fs.readFile(codexFile, "utf8");
      await fs.writeFile(codexFile, original.replace(/\n/g, "\r\n"), "utf8");

      const res2 = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res2.ok, true);
      assert.ok(res2.written.some((c) => c.id === "codex"));
      const after = await fs.readFile(codexFile, "utf8");
      assert.equal(countOccurrences(after, CODEX_BLOCK_START), 1);

      const un = await uninstall(env);
      assert.equal(un.ok, true);
      assert.ok(un.removed.includes(codexFile));
      const afterUn = await fs.readFile(codexFile, "utf8");
      assert.equal(afterUn.includes(CODEX_BLOCK_START), false);
    }

    // 30. A Codex table this command cannot remove
    {
      const { home, env } = await createCase();
      await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      const codexFile = path.join(home, ".codex", "config.toml");
      const lines = (await fs.readFile(codexFile, "utf8")).split("\n");
      const withoutEnd = lines
        .filter((line) => line.trimEnd() !== CODEX_BLOCK_END)
        .join("\n");
      await fs.writeFile(codexFile, withoutEnd, "utf8");

      const un = await uninstall(env);
      assert.equal(un.ok, false);
      assert.ok(un.kept.includes(codexFile));
      assert.equal(await pathExists(statePath(env)), true);
      const remainingState = await readState(env);
      assert.ok(remainingState);
      assert.ok(remainingState.clients.some((c) => c.id === "codex"));
    }

    // 31. A failed write is reported, and what was written is remembered
    if (
      process.platform !== "win32" &&
      (typeof process.getuid !== "function" || process.getuid() !== 0)
    ) {
      const { home, env } = await createCase();
      const cursorDir = path.join(home, ".cursor");
      await fs.chmod(cursorDir, 0o500);
      restoreModes.push({ target: cursorDir, mode: 0o700 });

      const res = await connect(env, { apiUrl: server.apiUrl, token: TOKEN_A });
      assert.equal(res.ok, false);
      const cursorFailure = res.failed.find((f) => f.id === "cursor");
      assert.ok(cursorFailure);
      assert.ok(cursorFailure.reason.includes("could not be written"));

      assert.deepEqual(
        res.written.map((c) => c.id),
        ["claude", "codex"],
      );
      const state = await readState(env);
      assert.ok(state);
      assert.deepEqual(
        state.clients.map((c) => c.id),
        ["claude", "codex"],
      );

      await fs.chmod(cursorDir, 0o700);
      const allFiles = await listAllFiles(home);
      assert.equal(
        allFiles.some((file) => path.basename(file).includes(".tmp-")),
        false,
      );
    }

    // 25. Nothing printed contains a token (checked across every case)
    {
      assert.ok(sharedLogs.length > 0);
      const secrets = [TOKEN_A, TOKEN_B, TOKEN_EXPIRED, TOKEN_UNKNOWN];
      for (const line of sharedLogs) {
        for (const secret of secrets) {
          assert.equal(
            line.includes(secret),
            false,
            `Log line leaked a token: ${line}`,
          );
        }
      }
    }

    console.log("[proof:connect] ok");
  } finally {
    await server.close();
    for (const item of restoreModes) {
      await fs.chmod(item.target, item.mode).catch(() => undefined);
    }
    for (const root of tempRoots) {
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

main().catch((error) => {
  console.error("[proof:connect] FAILED:", error);
  process.exit(1);
});
