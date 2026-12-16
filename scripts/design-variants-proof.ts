/** Check actual model call counts and response order without contacting any provider. */
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST } from "../app/api/canvas/generate-component/route";
import { defaultDesignTokens } from "../lib/agent/default-design-tokens";
import { tasteProfile } from "./fixtures/editorial-taste";

const modelCalls: string[] = [];
let invalidPushedTree = false;

async function mockCompletion(_input: unknown, init?: RequestInit): Promise<Response> {
  const { messages } = JSON.parse(String(init?.body));
  const content = messages[0].content;
  const kind = Array.isArray(content) ? "base"
    : content.includes("## Transformation") ? "pushed"
    : content.includes("## Restructuring") ? "restructured" : "unknown";
  modelCalls.push(kind);
  const tree = {
    type: "frame", id: kind, name: "Page", style: { display: "flex" },
    children: invalidPushedTree && kind === "pushed"
      ? []
      : [{ type: "frame", id: "hero", name: "Hero", style: { display: "flex" } }],
  };
  return Response.json({
    choices: [{ message: { content: JSON.stringify(tree) }, finish_reason: "stop" }],
  });
}

async function generate(variantCount?: number) {
  modelCalls.length = 0;
  return POST(new NextRequest("http://localhost/api/canvas/generate-component", {
    method: "POST",
    body: JSON.stringify({
      mode: "variants", useDesignNode: true, prompt: "Editorial website",
      variantCount, tasteProfile, tokens: defaultDesignTokens(),
    }),
  }));
}

async function main() {
  // This script runs in its own process. Mock transport before creating the SDK client.
  globalThis.fetch = mockCompletion;
  process.env.OPENROUTER_API_KEY = "local-mock";
  delete process.env.NEXT_PUBLIC_CONVEX_URL;
  delete process.env.STUDIO_OS_STRICT_V6_QA;
  process.env.STUDIO_OS_DEV_AUTH_BYPASS = "true";

  for (const count of [1, 2, 3, undefined]) {
    const expected = ["base", "pushed", "restructured"].slice(0, count ?? 3);
    const response = await generate(count);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.generationResult, "v6");
    assert.deepEqual(result.variants.map((v: { pageTree: { id: string } }) => v.pageTree.id), expected);
    // The base taste gate may retry the primary generation once.
    assert.deepEqual(modelCalls, result.v6Debug.retryAttempted ? ["base", ...expected] : expected);
  }

  // An invalid derivative must not discard the base or the other requested variant.
  invalidPushedTree = true;
  const partial = await (await generate()).json();
  assert.equal(partial.generationResult, "v6");
  assert.deepEqual(partial.variants.map((v: { pageTree: { id: string } }) => v.pageTree.id),
    ["base", "base", "restructured"]);

  const invalid = await generate(4);
  assert.equal(invalid.status, 400);
  assert.deepEqual(modelCalls, []);

  delete process.env.OPENROUTER_API_KEY;
  for (const count of [1, 2, undefined]) {
    const response = await generate(count);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.variants.length, count ?? 3);
    assert.deepEqual(modelCalls, []);
  }
  console.log("proof:design-variants passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
