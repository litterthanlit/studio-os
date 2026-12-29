/** Run only against an authorized disposable staging deployment. This script
 * never grants consent, submits agent work, approves a draft or publishes it. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CloudResponse } from "../../lib/cloud/types";
function requireValue(name: string) {
  const value = process.env["STUDIO_TEST_" + name]?.trim();
  if (!value) throw new Error("Missing STUDIO_TEST_" + name);
  return value;
}
async function run() {
  if (process.env.STUDIO_TEST_AUTHORIZED !== "staging-only")
    throw new Error("Require STUDIO_TEST_AUTHORIZED=staging-only");
  const url = new URL(requireValue("ORIGIN"));
  if (
    url.protocol !== "https:" ||
    url.host !== requireValue("APPROVED_HOST") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    /(^|\.)studio-os\.io$/.test(url.hostname)
  )
    throw new Error("Use an explicitly approved non-production staging origin.");
  const projectId = requireValue("PROJECT_ID"),
    sessionId = requireValue("SESSION_ID"),
    sha = requireValue("BASE_SHA");
  const agentToken = requireValue("AGENT_TOKEN"),
    ownerToken = requireValue("OWNER_TOKEN");
  if (ownerToken === agentToken) throw new Error("Use independent owner and agent sessions.");
  const client = new Client({ name: "studio-staging-test", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("/api/mcp", url), {
    requestInit: { headers: { Authorization: "Bearer " + agentToken }, redirect: "error" },
  });
  async function owner(action: string, revision?: number) {
    const res = await fetch(new URL("/api/cloud", url), {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + ownerToken, "Content-Type": "application/json" },
      body: JSON.stringify({ action, projectId, sessionId, revision }),
      signal: AbortSignal.timeout(240000),
    });
    if (!res.ok) throw new Error("Owner request failed");
    const result = (await res.json()) as CloudResponse;
    if (
      result.session.projectId !== projectId ||
      result.session.sessionId !== sessionId ||
      result.session.baseSha !== sha ||
      result.session.publicationEnabled ||
      !result.session.consented ||
      !result.frame?.image
    )
      throw new Error("Expected an authorized dry-run preview");
    return result;
  }
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    if (!tools.tools.find((t) => t.name === "inspect_cloud_session")) throw new Error("Missing tool");
    let viewed = await owner("status");
    if (process.env.STUDIO_TEST_ALLOW_ONE_REBUILD === "1") {
      const prior = viewed;
      viewed = await owner("render", prior.session.revision);
      if (
        viewed.frame?.image !== prior.frame?.image ||
        viewed.frame?.pressedScale !== prior.frame?.pressedScale
      )
        throw new Error("Independent preview mismatch");
    }
    const answer = await client.callTool({
      name: "inspect_cloud_session",
      arguments: { projectId, sessionId },
    });
    const content = answer.content as { type: string; text: string }[];
    if (answer.isError || content[0]?.type !== "text") throw new Error("MCP read failed");
    const remote = JSON.parse(content[0].text);
    if (
      remote.projectId !== projectId ||
      remote.sessionId !== sessionId ||
      remote.baseSha !== sha ||
      remote.revision !== viewed.session.revision ||
      remote.activeId !== viewed.session.activeId ||
      JSON.stringify(remote.options.map((o: { controls: unknown }) => o.controls)) !==
        JSON.stringify(viewed.session.options.map((o) => o.controls))
    )
      throw new Error("Agent and owner disagree");
    console.log(
      "PASS hosted owner and MCP reads on the same saved revision. Natural host invocation requires separate testing.",
    );
  } finally {
    await client.close();
  }
}
run().catch((e) => {
  console.error(
    /^(Missing STUDIO_TEST_|Require STUDIO_TEST_|Use an explicitly approved|Use independent)/.test(e.message)
      ? e.message
      : "Staging check failed. Check isolated configuration, preview and authorizations.",
  );
  process.exitCode = 1;
});
