/**
 * Who may read which GitHub repos. A stand-in for GitHub and the real `convex/githubRepos.ts`
 * handlers sit behind the real routes, so each case runs from connecting to reading.
 *
 * The person connecting ("dana") owns one account, works in one repo of the "acme" organization,
 * and is a collaborator on one repo of a friend's account. GitHub lists all three installations.
 *
 * Run: npm run proof:github-access
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { NextRequest } from "next/server";
import { FakeConvex, installConvexAuthStub, seedOwner } from "./lib/fake-convex";

const DANA = { id: 501, login: "dana" };
const OWN = 11, ACME = 12, FRIEND = 13;
const readOnly = { contents: "read", metadata: "read" };
const installations = [
  // The installation keeps the login GitHub had when it was made. Dana has renamed the account since.
  { id: OWN, account: { id: DANA.id, login: "dana-old", type: "User" }, repos: ["dana/site"] },
  { id: ACME, account: { id: 900, login: "acme", type: "Organization" }, repos: ["acme/website", "acme/payroll"] },
  { id: FRIEND, account: { id: 502, login: "friend", type: "User" }, repos: ["friend/shared", "friend/diary"] },
];

const env = {
  GITHUB_APP_ID: "1",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  }).privateKey,
  GITHUB_APP_SLUG: "studio-os-app",
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "secret",
  CONVEX_INTERNAL_API_SECRET: "proof-github-access-secret",
  NEXT_PUBLIC_CONVEX_URL: "https://proof-github-access.example.test",
  STUDIO_OS_DEV_AUTH_BYPASS: "false",
};
Object.assign(process.env, env);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function main() {
  installConvexAuthStub();
  const githubRepos = (await import("../convex/githubRepos")) as unknown as Record<string, Parameters<FakeConvex["run"]>[0]>;
  const access = await import("../lib/repo/installation-access");
  const { signGithubOAuthState } = await import("../lib/repo/github-app");
  const { resolveReadOnlyRepoTokenForProject } = await import("../lib/agent/agent-repo-context");
  const { analyzeTarget } = await import("../lib/repo/setup-requests");
  const callback = await import("../app/api/auth/github/callback/route");
  const install = await import("../app/api/auth/github/install/route");
  const repos = await import("../app/api/integrations/github/repos/route");
  const status = await import("../app/api/integrations/github/status/route");
  const analyze = await import("../app/api/projects/analyze-repo/route");

  const db = new FakeConvex();
  const { userId } = seedOwner(db, "dana");
  const secret = { serviceSecret: env.CONVEX_INTERNAL_API_SECRET };
  let userLookupWorks = true;
  let mintedFor: number[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin === env.NEXT_PUBLIC_CONVEX_URL) {
      const call = JSON.parse(String(init?.body)) as { path: string; args: [Record<string, unknown>] };
      const [moduleName, name = ""] = call.path.split(":");
      if (call.path === "users:current") return json({ status: "success", value: { _id: userId } });
      if (call.path === "providerSecurity:consumeServerRoute") {
        return json({ status: "success", value: { allowed: true, retryAfterMs: 0, remaining: 9 } });
      }
      if (call.path === "providerTokens:storeTokensForServer") return json({ status: "success", value: { ok: true } });
      assert.equal(moduleName, "githubRepos", `unexpected Convex call ${call.path}`);
      db.as(userId);
      return json({ status: "success", value: await db.run(githubRepos[name]!, call.args[0]) });
    }
    if (url.pathname === "/login/oauth/access_token") return json({ access_token: "dana-token" });
    if (url.pathname === "/user") return userLookupWorks ? json(DANA) : json({ message: "Server Error" }, 500);
    if (url.pathname === "/user/installations") {
      return json({
        installations: installations.map(({ id, account }) => ({
          id, account, repository_selection: "all", permissions: readOnly, suspended_at: null,
        })),
      });
    }
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (mint) {
      mintedFor.push(Number(mint[1]));
      return json({ token: `installation-${mint[1]}`, permissions: readOnly }, 201);
    }
    if (url.pathname === "/installation/repositories") {
      const id = Number(new Headers(init?.headers).get("authorization")?.split("installation-")[1]);
      const covered = installations.find((inst) => inst.id === id)?.repos ?? [];
      return json({
        repositories: covered.map((full_name, index) => ({
          id: id * 100 + index, full_name, name: full_name.split("/")[1], private: true, default_branch: "main",
        })),
      });
    }
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;

  const signedIn = { Authorization: "Bearer dana-session", "Content-Type": "application/json" };
  const connect = async () => {
    const state = signGithubOAuthState({ userId, returnTo: "/home", popup: true });
    const res = await callback.GET(
      new NextRequest(`https://studio-os.io/api/auth/github/callback?code=c&state=${encodeURIComponent(state)}`, {
        headers: { host: "studio-os.io", "x-forwarded-proto": "https", cookie: `${install.GITHUB_OAUTH_STATE_COOKIE}=${state}` },
      }),
    );
    return /"status":"(\w+)"/.exec(await res.text())?.[1];
  };
  const stored = () =>
    db.run<Array<{ installationId: number; ownAccount?: boolean }>>(githubRepos.listInstallationsForServer!, { ...secret, userId });
  const listRepos = async (query = "") => {
    mintedFor = [];
    const res = await repos.GET(new NextRequest(`https://studio-os.io/api/integrations/github/repos${query}`, { headers: signedIn }));
    return { status: res.status, body: (await res.json()) as { error?: string; repos?: Array<{ fullName: string }>; warnings?: Array<{ installationId: number; code: string }> } };
  };
  const analyzeRequest = (body: unknown) =>
    analyze.POST(new NextRequest("https://studio-os.io/api/projects/analyze-repo", { method: "POST", headers: signedIn, body: JSON.stringify(body) }));
  const agentToken = (installationId: number) => {
    mintedFor = [];
    return resolveReadOnlyRepoTokenForProject({ ownerId: userId, installationId });
  };
  const connectStep = async () => {
    const res = await install.POST(
      new NextRequest("https://studio-os.io/api/auth/github/install", { method: "POST", headers: signedIn, body: JSON.stringify({ popup: true }) }),
    );
    return new URL(((await res.json()) as { authorizeUrl: string }).authorizeUrl).pathname;
  };

  // If GitHub can't say who is connecting, nothing is saved.
  const { warn, error } = console;
  console.warn = console.error = () => {};
  userLookupWorks = false;
  assert.equal(await connect(), "error");
  assert.deepEqual(await stored(), []);
  userLookupWorks = true;
  Object.assign(console, { warn, error });

  // Connecting marks only Dana's own account, matched by account id rather than by login.
  assert.equal(await connect(), "connected");
  assert.deepEqual(
    (await stored()).map((row) => [row.installationId, row.ownAccount]),
    [[OWN, true], [ACME, false], [FRIEND, false]],
  );

  // The picker lists Dana's repos and never asks GitHub for a token to the others.
  const listed = await listRepos();
  assert.deepEqual(listed.body.repos?.map((repo) => repo.fullName), ["dana/site"]);
  assert.deepEqual(mintedFor, [OWN]);
  assert.deepEqual(
    listed.body.warnings?.map((warning) => [warning.installationId, warning.code]),
    [[ACME, "installation_organization"], [FRIEND, "installation_other_account"]],
  );
  for (const id of [ACME, FRIEND]) {
    assert.equal((await listRepos(`?installationId=${id}`)).status, 403);
    assert.deepEqual(mintedFor, []);
  }

  // Settings and the picker can say why an account is paused.
  const statusBody = await (await status.GET(new NextRequest("https://studio-os.io/api/integrations/github/status", { headers: signedIn }))).json();
  assert.equal(statusBody.connected, true);
  assert.equal(statusBody.accountLogin, "dana-old");
  assert.deepEqual(statusBody.installations.map((inst: { blockedReason: string | null }) => inst.blockedReason), [
    null, access.INSTALLATION_BLOCK_MESSAGE.organization, access.INSTALLATION_BLOCK_MESSAGE.other_account,
  ]);

  // Import refuses a repo Dana can't see, and equally one Dana can, until access is checked per repo.
  for (const [installationId, fullName, block] of [
    [ACME, "acme/payroll", "organization"], [ACME, "acme/website", "organization"], [FRIEND, "friend/diary", "other_account"],
  ] as const) {
    mintedFor = [];
    const refused = await analyzeRequest({ mode: "github", installationId, fullName });
    assert.equal(refused.status, 403, fullName);
    assert.deepEqual(await refused.json(), { error: access.INSTALLATION_BLOCK_MESSAGE[block], code: access.INSTALLATION_BLOCKED_CODE });
    assert.deepEqual(mintedFor, []);
  }

  // The client shows that reason and keeps the 403 its re-sync recovery depends on.
  const throughRoute = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/projects/analyze-repo"
      ? analyzeRequest(JSON.parse(String(init?.body)))
      : throughRoute(input, init)) as typeof fetch;
  await assert.rejects(
    analyzeTarget({ kind: "installed", repo: { installationId: ACME, fullName: "acme/payroll", id: 1 } }, undefined, new AbortController().signal, true),
    { message: access.INSTALLATION_BLOCK_MESSAGE.organization, action: "adjust_access", status: 403, code: access.INSTALLATION_BLOCKED_CODE },
  );
  globalThis.fetch = throughRoute;

  // A coding agent gets a token for Dana's own repo only. A project linked before this rule is refused too.
  assert.equal(await agentToken(OWN), `installation-${OWN}`);
  await assert.rejects(agentToken(ACME), /^Error: GITHUB_INSTALLATION_ORGANIZATION: /);
  await assert.rejects(agentToken(FRIEND), /^Error: GITHUB_INSTALLATION_OTHER_ACCOUNT: /);
  assert.deepEqual(mintedFor, []);
  assert.equal(await connectStep(), "/apps/studio-os-app/installations/new");

  // Rows saved before ownership was recorded stay closed. Reconnecting goes through sign-in, which confirms them.
  for (const row of db.rows("githubInstallations")) delete (row as { ownAccount?: boolean }).ownAccount;
  assert.deepEqual((await listRepos()).body.repos, []);
  assert.deepEqual(mintedFor, []);
  await assert.rejects(agentToken(OWN), /^Error: GITHUB_INSTALLATION_UNCONFIRMED: /);
  assert.equal(await connectStep(), "/login/oauth/authorize");
  assert.equal(await connect(), "connected");
  assert.deepEqual((await listRepos()).body.repos?.map((repo) => repo.fullName), ["dana/site"]);

  console.log("github access: only the person's own account is readable in connect, picker, import, agent reads and older rows");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
