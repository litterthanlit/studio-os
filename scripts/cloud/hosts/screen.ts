/** Test-only MCP client. The caller supplies the same store and renderer as the owner view. */
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
import { CloudError } from "../../../lib/cloud/edits";

export async function screenHost(services: CloudServices) {
  process.env.STUDIO_CLOUD_ENABLED = "1";
  const { registerStudioOsMcpTools, STUDIO_OS_MCP_INSTRUCTIONS } = await import("../../../lib/agent/mcp-tool-registry");
  const server = new McpServer({ name: "studio-os", version: "test" }, { instructions: STUDIO_OS_MCP_INSTRUCTIONS });
  registerStudioOsMcpTools(server, () => ({
    apiBase: services.origin,
    defaultProjectId: services.projectId,
    headers: {},
    dispatch: async (route, init) => {
      assert.equal(route, "/api/agent/cloud");
      try {
        return Response.json(await cloudSession({ ...services, role: "agent" }, JSON.parse(init.body!)));
      } catch (error) {
        if (error instanceof CloudError) return Response.json({ error: error.message }, { status: error.status });
        throw error;
      }
    },
  }));
  const client = new Client({ name: "screen-proof", version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  assert.match(client.getInstructions()!, /sourcePath/);
  assert.match(client.getInstructions()!, /get_workspace_context/);
  const tools = (await client.listTools()).tools;
  assert.ok(tools.some(t => t.name === "inspect_cloud_session"));
  assert.ok(!tools.some(t => /approve|publish|mix_cloud/.test(t.name)));
  async function call(tool: string, args: Record<string, unknown>, fails = false) {
    const raw = await client.callTool({ name: tool, arguments: args });
    // Failure output must not echo private source or the rendered screenshot.
    assert.equal(Boolean(raw.isError), fails, tool);
    assert.ok(Array.isArray(raw.content));
    assert.equal(raw.content[0]?.type, "text");
    const data = fails ? {} : JSON.parse(raw.content[0].text);
    return { raw: { ...raw, content: raw.content }, data };
  }
  return { call, close: async () => { await client.close(); await server.close(); } };
}
