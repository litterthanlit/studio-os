/** Exercise the real Streamable HTTP -> OAuth -> dispatch -> cloud route with a local Convex boundary. */
import assert from "node:assert/strict";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName, type FunctionReference } from "convex/server";
import { AGENT_OAUTH_ACCESS_PREFIX, hashAgentAccessToken } from "../../../lib/agent/agent-token";
import type { CloudLink } from "../../../lib/cloud/store";

export async function verifyHttp(link: CloudLink) {
  const credential = AGENT_OAUTH_ACCESS_PREFIX + crypto.randomUUID();
  const tokenHash = await hashAgentAccessToken(credential);
  const signingSecret = crypto.randomUUID();
  const origin = "https://studio.invalid";
  process.env.SITE_URL = origin;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://fake.convex.cloud";
  process.env.CONVEX_INTERNAL_API_SECRET = signingSecret;
  process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";
  const { POST } = await import("../../../app/api/mcp/route");
  const { query, mutation } = ConvexHttpClient.prototype;
  const calls: string[] = [];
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
    assert.equal(args.projectId, "shop");
    if (name === "projects:assertProjectAccessForUserAgent") return { slug: "example" };
    if (name === "cloudSessions:read") {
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
    assert.ok(!calls.includes("cloudSessions:commit"));
  } finally {
    Object.assign(ConvexHttpClient.prototype, { query, mutation });
  }
}
