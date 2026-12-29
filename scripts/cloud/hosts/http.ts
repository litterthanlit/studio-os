/** Exercise the real Streamable HTTP -> OAuth -> dispatch -> cloud route with a local Convex boundary. */
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName, type FunctionReference } from "convex/server";
import { AGENT_OAUTH_ACCESS_PREFIX, hashAgentAccessToken } from "../../../lib/agent/agent-token";
import { addPin } from "../../../lib/cloud/annotations";
import type { CloudLink, CloudRecord } from "../../../lib/cloud/store";
import type { CloudFrame } from "../../../lib/cloud/types";

export async function verifyHttp(link: CloudLink, confirmed: { record: CloudRecord; frame: CloudFrame }) {
  const credential = AGENT_OAUTH_ACCESS_PREFIX + crypto.randomUUID();
  const tokenHash = await hashAgentAccessToken(credential);
  const signingSecret = crypto.randomUUID();
  const origin = "https://studio.invalid";
  process.env.SITE_URL = origin;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://fake.convex.cloud";
  process.env.CONVEX_INTERNAL_API_SECRET = signingSecret;
  process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";
  const { GET, POST } = await import("../../../app/api/mcp/route");
  const { query, mutation } = ConvexHttpClient.prototype;
  const calls: string[] = [];
  const { sessionId, revision } = confirmed.record.session;
  let expired = false;
  const dispatch = async (ref: FunctionReference<"query" | "mutation">, args: Record<string, unknown>) => {
    const name = getFunctionName(ref);
    calls.push(name);
    assert.ok(args.serviceSecret === signingSecret);
    if (name === "oauth:resolveAccessTokenReadOnly") {
      assert.ok(args.tokenHash === tokenHash);
      return expired ? { expired: true } : {
        userId: "owner", projectId: "shop", expiresAt: Date.now() + 60_000,
      };
    }
    if (name === "providerSecurity:consumeServerRoute") return { allowed: true, retryAfterMs: 0 };
    assert.equal(args.actingUserId, "owner");
    if (name === "projects:listMineForUserAgent") return [
      { _id: "shop", name: "Shop", linkedRepo: link },
      { _id: "other", name: "Other", linkedRepo: { ...link, rootPath: "apps/other" } },
    ];
    assert.equal(args.projectId, "shop");
    if (name === "projects:assertProjectAccessForUserAgent") return { slug: "example" };
    if (name === "cloudSessions:recent") return [{ sessionId, revision, intent: confirmed.record.session.intent }];
    if (name === "cloudSessions:matching") {
      assert.deepEqual(args.link, link);
      assert.equal(args.route, "/catalog");
      assert.equal(args.cursor, null);
      return { matches: [{ sessionId, revision, intent: confirmed.record.session.intent }], cursor: null };
    }
    if (name === "cloudSessions:read") {
      if (args.key === sessionId) {
        assert.equal(args.byTask, false);
        return {
          link, preference: "visual", state: JSON.stringify(confirmed.record),
          ...(args.includeFrame ? { frame: JSON.stringify(confirmed.frame) } : {}),
        };
      }
      assert.equal(args.includeFrame, false);
      assert.equal(args.byTask, true);
      return { link, preference: "visual" };
    }
    throw new Error("Unexpected backend call " + name);
  };
  Object.assign(ConvexHttpClient.prototype, { query: dispatch, mutation: dispatch });
  try {
    async function inspect(args: object) {
      return POST(new Request(origin + "/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json", Authorization: "Bearer " + credential,
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "inspect_cloud_session", arguments: args } }),
      }));
    }
    const result = await inspect({ trigger: "visual" });
    assert.equal(result.status, 200);
    const raw = await result.text();
    assert.ok(!raw.includes(credential) && !raw.includes(signingSecret));
    const received = JSON.parse(raw).result;
    assert.ok(!received.isError, received.content[0]?.text);
    const entry = JSON.parse(received.content[0].text);
    assert.equal(entry.projectId, "shop");
    assert.equal(entry.shouldOpen, true);
    assert.equal(calls.filter(n => n === "oauth:resolveAccessTokenReadOnly").length, 1);
    assert.equal((await (await inspect({ projectId: "other" })).json()).result.isError, true);
    expired = true;
    assert.equal((await inspect({})).status, 401);
    assert.equal(calls.filter(n => n === "cloudSessions:read").length, 1);
    expired = false;
    const resume = { trigger: "explicit", resume: true, projectName: "Shop", appName: "Store", route: "/catalog" };
    const outside = (await (await inspect({ ...resume, appName: "other" })).json()).result;
    assert.equal(JSON.parse(outside.content[0].text).reason, "no_match");
    assert.ok(!calls.includes("cloudSessions:recent"));
    assert.ok(!calls.includes("cloudSessions:matching"));
    await inspect({ trigger: "explicit", resume: true });
    const found = (await (await inspect(resume)).json()).result;
    assert.deepEqual(JSON.parse(found.content[0].text).resumeArgs, { projectId: "shop", sessionId, trigger: "explicit" });
    assert.doesNotMatch(JSON.stringify(found), /base64|installationId|feed.css/);
    const current = (await (await inspect({ sessionId })).json()).result;
    assert.equal(JSON.parse(current.content[0].text).scope, "screen");
    assert.equal(current.content.length, 1);
    assert.doesNotMatch(JSON.stringify(current), /base64|installationId/);
    const screenRead = { sessionId, revision, includeScreen: true };
    const screenshot = (await (await inspect(screenRead)).json()).result;
    assert.deepEqual(screenshot.content[1], {
      type: "image", mimeType: "image/png", data: confirmed.frame.image.split(",")[1],
    });
    const stale = (await (await inspect({ ...screenRead, revision: revision - 1 })).json()).result;
    assert.equal(stale.isError, true);
    assert.doesNotMatch(JSON.stringify(stale), /base64/);
    expired = true;
    assert.equal((await inspect(screenRead)).status, 401);
    assert.equal((await inspect(resume)).status, 401);
    assert.equal(calls.filter(n => n === "cloudSessions:recent").length, 1);
    assert.equal(calls.filter(n => n === "cloudSessions:matching").length, 1);
    // Use the SDK's actual initialize, notification and tool-call transport.
    // Only the HTTP fetch boundary, the credential and DB are synthetic.
    expired = false;
    const client = new Client({ name: "fixture-remote", version: "test" });
    const transport = new StreamableHTTPClientTransport(new URL(origin + "/api/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + credential } },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        assert.equal(request.url, origin + "/api/mcp");
        return request.method === "GET" ? GET() : POST(request);
      },
    });
    try {
      await client.connect(transport);
      assert.match(client.getInstructions()!, /pointed/);
      const call = async (name: string, args: Record<string, unknown>) => {
        const raw = await client.callTool({ name, arguments: args });
        assert.ok(!raw.isError && Array.isArray(raw.content));
        assert.ok(!JSON.stringify(raw).includes(credential) && !JSON.stringify(raw).includes(signingSecret));
        return JSON.parse(raw.content[0].text);
      };
      const intent = "Let's tune this screen";
      // A person may know only the app name, not the parent project or repo.
      const visual = { trigger: "visual", intent, route: "/catalog" };
      for (const projectName of ["Sto", "other"]) {
        const unknown = await call("inspect_cloud_session", { ...visual, projectName });
        assert.equal(unknown.reason, "no_match");
        assert.equal(unknown.openArgs, undefined);
      }
      const discover = await call("inspect_cloud_session", visual);
      assert.deepEqual(discover.openArgs, { trigger: "visual", intent, route: "/catalog",
        projectId: "shop", taskId: discover.taskId });
      const named = await call("inspect_cloud_session", { ...visual, taskId: discover.taskId, projectName: "Store" });
      assert.deepEqual(named.openArgs, discover.openArgs);
      addPin(confirmed.record.session, confirmed.frame, confirmed.record.frameDigest!, {
        mark: { kind: "pin", points: [[2, 3]] }, text: "Change this detail",
      });
      const found = await call("inspect_cloud_session", { trigger: "visual", pointed: true });
      assert.equal(found.resumeArgs.sessionId, sessionId);
      assert.doesNotMatch(JSON.stringify(found), /base64|detail|feed.css/);
      const resumed = await call("open_cloud_session", found.resumeArgs);
      assert.deepEqual(resumed.annotations[0].points, [[2, 3]]);
      assert.equal(resumed.annotations[0].current, true);
      // A stale or malformed receipt must never become a clickable link.
      const published = confirmed.record.session;
      const receipt = { verified: true, dryRun: false, digest: "kept", reason: "private-reason",
        prUrl: "https://github.com/acme/shop/pull/42" };
      published.publicationEnabled = true;
      published.status = "published";
      published.draft = { digest: receipt.digest, optionId: "chosen", edits: [] };
      for (const change of [{ dryRun: true }, { verified: false }, { digest: "old" },
        { prUrl: "https://github.com/other/shop/pull/42" }, { prUrl: receipt.prUrl + "?extra" }]) {
        published.approval = { ...receipt, ...change };
        const status = await call("inspect_cloud_session", { sessionId });
        assert.equal(status.prUrl, undefined);
        assert.doesNotMatch(JSON.stringify(status), /private-reason|https:\/\/github\.com/);
      }
      expired = true;
      await assert.rejects(call("open_cloud_session", found.resumeArgs),
        error => error instanceof StreamableHTTPError && error.code === 401);
    } finally { await client.close(); }
    assert.ok(!calls.includes("cloudSessions:commit"));
  } finally {
    Object.assign(ConvexHttpClient.prototype, { query, mutation });
  }
}
