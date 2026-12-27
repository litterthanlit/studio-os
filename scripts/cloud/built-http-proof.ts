/** Real route handlers and auth with simulated Convex and GitHub. */
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { dispatchStudioAgentRoute } from "../../lib/agent/mcp-inprocess-dispatch";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName, type FunctionReference } from "convex/server";
import { AGENT_OAUTH_ACCESS_PREFIX, hashAgentAccessToken } from "../../lib/agent/agent-token";
import { computeGitBlobSha } from "../../lib/repo/github-app";
import { POST as open } from "../../app/api/agent/cloud/build/route";
import { POST as view } from "../../app/api/cloud/build/route";

async function proof() {
  const agent = AGENT_OAUTH_ACCESS_PREFIX + randomUUID(), hash = await hashAgentAccessToken(agent);
  const owner = randomUUID(), secret = randomUUID();
  const saved = { ...process.env }, savedFetch = globalThis.fetch;
  const { query, mutation } = ConvexHttpClient.prototype;
  const config = {
    STUDIO_CLOUD_ENABLED: "1", STUDIO_OS_DEV_AUTH_BYPASS: "false",
    NEXT_PUBLIC_CONVEX_URL: "https://fake.convex.cloud", CONVEX_INTERNAL_API_SECRET: secret,
    GITHUB_APP_ID: "1", GITHUB_APP_SLUG: "fixture", GITHUB_CLIENT_SECRET: "fixture", GITHUB_CLIENT_ID: "fixture",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      .export({ type: "pkcs8", format: "pem" }).toString(),
  };
  Object.assign(process.env, config);
  const projectId = "cards", repo = "test-owner/cards", entry = "index.html", ref = "review/v1";
  const sha = "a".repeat(40), tree = "b".repeat(40);
  let source = Buffer.from("<input><button>Press</button>"), blob = computeGitBlobSha(source);
  const linked = { repoKey: repo, repoId: 47, installationId: 65, rootPath: "", baseSha: "c".repeat(40), branch: "main" };
  let duplicate = false;
  let link = linked, userId = "alice", scoped = false, revoked = false, limited = false, fetches = 0;
  async function dispatch(this: { auth?: string }, fn: FunctionReference<"query" | "mutation">, args: Record<string, unknown>) {
    const name = getFunctionName(fn);
    if (name === "users:current") return this.auth === owner ? { _id: userId } : null;
    if (name === "embedSessions:currentScope") return scoped ? { projectId } : null;
    if (name === "projects:assertProjectAccess") {
      assert.equal(this.auth, owner);
      return { slug: "cards" };
    }
    assert.equal(args.serviceSecret, secret);
    if (name === "providerSecurity:consumeServerRoute") return { allowed: !limited, retryAfterMs: 2000 };
    if (name === "oauth:resolveAccessTokenReadOnly")
      return args.tokenHash === hash ? { userId, projectId: duplicate ? undefined : projectId, expiresAt: Date.now() + 60_000 } : null;
    if (name === "projects:listMineForUserAgent") {
      const match = { _id: projectId, name: "Cards", linkedRepo: { fullName: repo, rootPath: link.rootPath } };
      return duplicate ? [match, { ...match, _id: "other" }] : [match];
    }
    if (name === "projects:assertProjectAccessForUserAgent") return { slug: "cards" };
    assert.equal(name, "cloudSessions:read");
    if (args.actingUserId) assert.equal(args.actingUserId, userId);
    else assert.equal(this.auth, owner);
    assert.equal(args.key, "built-view");
    assert.equal(args.byTask, false);
    assert.equal(args.includeFrame, false);
    if (revoked) throw new Error("FORBIDDEN");
    return { link, preference: "visual" };
  }
  Object.assign(ConvexHttpClient.prototype, { query: dispatch, mutation: dispatch });
  globalThis.fetch = async (input) => {
    fetches++;
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    if (url.pathname === "/app/installations/65/access_tokens")
      return Response.json({ token: "fake-installation", permissions: { contents: "read", metadata: "read" } });
    const base = "/repos/" + repo;
    if (url.pathname === base) return Response.json({ id: 47, full_name: repo, private: true });
    if (url.pathname === base + "/git/ref/heads/" + ref)
      return Response.json({ ref: "refs/heads/" + ref, object: { type: "commit", sha } });
    if (url.pathname === base + "/git/commits/" + sha) return Response.json({ sha, tree: { sha: tree } });
    if (url.pathname === base + "/git/trees/" + tree) return Response.json({ sha: tree, truncated: false, tree: [
      { type: "blob", mode: "100644", sha: blob, size: source.length, path: entry },
    ] });
    assert.equal(url.pathname, base + "/git/blobs/" + blob);
    return Response.json({ sha: blob, size: source.length, encoding: "base64", content: source.toString("base64") });
  };

  async function call(handler: typeof open, token: string, input: object, status: number) {
    const route = handler === open ? "/api/agent/cloud/build" : "/api/cloud/build";
    const response = await handler(new NextRequest("https://studio.invalid" + route, {
      method: "POST", headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: JSON.stringify(input),
    }));
    const raw = await response.text();
    assert.equal(response.status, status, raw);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    for (const value of [agent, owner, secret, "fake-installation", "installationId"])
      assert.ok(!raw.includes(value));
    if (status !== 200 || handler === open) assert.doesNotMatch(raw, /files|base64/);
    return JSON.parse(raw);
  }

  try {
    const input = { projectId, repo, ref, path: "." };
    process.env.STUDIO_CLOUD_ENABLED = "0";
    await call(open, agent, input, 404);
    await call(view, owner, input, 404);
    process.env.STUDIO_CLOUD_ENABLED = "1";
    await call(open, "", input, 401);
    await call(open, agent, { ...input, projectId: "other" }, 403);
    await call(open, agent, { ...input, repo: "elsewhere/cards" }, 409);
    await call(open, agent, { ...input, path: "../dist" }, 400);
    limited = true;
    await call(open, agent, input, 429);
    limited = false;
    assert.equal(fetches, 0);
    const origin = "https://studio.invalid";
    const { registerStudioOsMcpTools } = await import("../../lib/agent/mcp-tool-registry");
    const server = new McpServer({ name: "studio", version: "test" });
    let bound: string | undefined = projectId;
    registerStudioOsMcpTools(server, () => ({
      apiBase: origin, defaultProjectId: bound,
      headers: { Authorization: "Bearer " + agent },
      dispatch: (route, init) => dispatchStudioAgentRoute(origin, route, init),
    }));
    const client = new Client({ name: "simulated-cloud-host", version: "test" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    const preview = (args: Record<string, unknown>) => client.callTool({ name: "open_cloud_session", arguments: args });
    function receipt(result: Awaited<ReturnType<typeof preview>>) {
      assert.ok(!result.isError, JSON.stringify(result));
      const data = JSON.parse((result.content as { text: string }[])[0].text);
      assert.deepEqual(result.structuredContent, { cloudSession: data });
      return data;
    }
    const tool = (await client.listTools()).tools.find(t => t.name === "open_cloud_session")!;
    for (const key of ["repo", "ref", "path"]) assert.ok(tool.inputSchema.properties?.[key]);
    assert.ok(!tool.inputSchema.required?.includes("trigger"));
    const path = input.path;
    const missing = await preview({ repo: "elsewhere/cards", ref, path });
    const needs = receipt(missing) as { status: string; approvalUrl: string };
    assert.equal(needs?.status, "needs_project", JSON.stringify(missing));
    assert.equal(needs.approvalUrl, origin + "/home?repo=github.com%2Felsewhere%2Fcards");
    for (const invalid of [{ repo, path }, { ref, path }, { repo, ref }, { repo, ref, path, route: "/" },
      { repo, ref, path, projectId: "other" }, { repo, ref, path, sessionId: "unrelated" }])
      assert.ok((await preview(invalid)).isError);
    bound = undefined;
    duplicate = true;
    const choice = await preview({ repo, ref, path });
    assert.equal((receipt(choice) as { status: string })?.status, "choose_project");
    duplicate = false;
    assert.equal(fetches, 0);
    const response = await preview({ repo, ref, path });
    const details = receipt(response) as {
      projectId: string; repo: string; sha: string; entry: string; sessionUrl: string; status: string;
      views: { width: number; theme: string; url: string }[];
    };
    assert.deepEqual([details.projectId, details.repo, details.sha, details.entry], [projectId, repo, sha, entry]);
    assert.equal(details.status, "ready");
    for (const value of [agent, owner, secret, "fake-installation", "installationId", "base64"])
      assert.ok(!JSON.stringify(response).includes(value));
    const sessionId = new URL(details.sessionUrl).searchParams.get("s")!;
    assert.equal(details.sessionUrl, origin + "/cloud/build?p=" + projectId + "&s=" + sessionId);
    assert.deepEqual(details.views, [390, 1280].flatMap(width => ["light", "dark"].map(theme => ({
      width, theme, url: details.sessionUrl + "&width=" + width + "&theme=" + theme,
    }))));
    const bySha = await preview({ repo, ref: sha, path: entry });
    assert.equal((receipt(bySha) as { sha: string }).sha, sha);
    // A real browser opened both builds above. This one asks for a script nobody pushed.
    const good = source;
    source = Buffer.from('<h1>Card</h1><script src="app.js"></script>');
    blob = computeGitBlobSha(source);
    const broken = receipt(await preview({ repo, ref, path })) as { status: string; problems: string[]; sessionUrl: string };
    assert.equal(broken.status, "needs_fixes");
    assert.deepEqual(broken.problems, ["app.js is missing from the build folder."]);
    assert.ok(broken.sessionUrl);
    source = good;
    blob = computeGitBlobSha(source);
    // The repo is linked to another folder. Asking the owner to link it again would go nowhere.
    link = { ...linked, rootPath: "web" };
    const outside = await preview({ repo, ref, path: "dist" });
    assert.ok(outside.isError);
    assert.match(JSON.stringify(outside.content), /web\/\. Push the build inside/);
    link = linked;
    assert.equal((receipt(await preview({ repo, ref, path: "/index.html" })) as { status: string }).status, "ready");
    await client.close();
    await server.close();
    console.log("PASS · real SDK + in-process routes, no fallback, branch and SHA, one private URL plus four live views");

    assert.match(sessionId, /^[A-Za-z0-9_-]+$/);
    assert.notEqual((await call(open, agent, input, 200)).sessionId, sessionId);
    assert.ok(!Buffer.from(sessionId, "base64url").includes(entry));
    const request = { sessionId, projectId };
    link = { ...linked, baseSha: "f".repeat(40) };
    assert.deepEqual(await call(view, owner, request, 200), {
      repo, sha, entry, files: [{ path: entry, data: source.toString("base64") }],
    });
    console.log("PASS · cloud gate, actual scoped auth path, owner-only bytes and stable pins when main moves");

    const settled = fetches;
    await call(view, "", request, 401);
    await call(view, agent, request, 403);
    await call(view, owner, { ...request, path: "./elsewhere" }, 400);
    scoped = true;
    await call(view, owner, request, 403);
    scoped = false;
    revoked = true;
    await call(view, owner, request, 403);
    revoked = false;
    const altered = Buffer.from(sessionId, "base64url");
    altered[30] ^= 1;
    await call(view, owner, { ...request, sessionId: altered.toString("base64url") }, 404);
    await call(view, owner, { ...request, projectId: "other" }, 404);
    userId = "bob";
    await call(view, owner, request, 404);
    userId = "alice";
    for (const changed of [{ installationId: 3 }, { repoId: 23 }, { repoKey: "test-owner/other" }, { rootPath: "elsewhere" }]) {
      link = { ...linked, ...changed };
      await call(view, owner, request, 404);
    }
    assert.equal(fetches, settled);
    console.log("PASS · signed-out, scoped, revoked, cross-owner, relinked and altered requests refused before GitHub");
  } finally {
    Object.assign(ConvexHttpClient.prototype, { query, mutation });
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(config)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
