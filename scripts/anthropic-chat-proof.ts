/**
 * Proof gate — Claude models go straight to Anthropic.
 *
 * Runs the real Anthropic SDK against a local stand-in for the Messages API
 * (ANTHROPIC_BASE_URL), so nothing leaves the machine.
 *
 * 1. Keys: Claude routes work with ANTHROPIC_API_KEY alone; other families
 *    need OPENROUTER_API_KEY; with no key a call fails with MISSING_MODEL_KEY.
 * 2. Request: system → top-level system, cache breakpoints kept, URL and
 *    data-URL images become url / base64 sources, response_format dropped,
 *    temperature kept only where the model accepts it, Haiku gets low effort
 *    and room for thinking.
 * 3. Response: text joined, stop reasons mapped, usage folded into
 *    OpenAI-style totals (cached tokens reach telemetry).
 * 4. Streaming: tracedStreamCompletion forwards each text delta and resolves
 *    to the full text with usage.
 *
 * Run: npm run proof:anthropic-chat
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const received: any[] = [];

function send(res: ServerResponse, body: any) {
  const text = "Hello from Claude";
  const message = {
    id: "msg_proof",
    type: "message",
    role: "assistant",
    model: body.model,
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text },
    ],
    stop_reason: body.max_tokens < 100 ? "max_tokens" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
  };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(message));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const event = (type: string, data: any) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event("message_start", { message: { ...message, content: [], stop_reason: null, usage: { ...message.usage, output_tokens: 0 } } });
  event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  for (const piece of ["Hello ", "from ", "Claude"]) event("content_block_delta", { index: 0, delta: { type: "text_delta", text: piece } });
  event("content_block_stop", { index: 0 });
  event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } });
  event("message_stop", {});
  res.end();
}

async function startServer(): Promise<{ url: string; close: () => void }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      received.push({ path: req.url, key: req.headers["x-api-key"], body });
      send(res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

async function main() {
  const server = await startServer();
  const saved = { anthropic: process.env.ANTHROPIC_API_KEY, base: process.env.ANTHROPIC_BASE_URL, openrouter: process.env.OPENROUTER_API_KEY };
  process.env.ANTHROPIC_BASE_URL = server.url;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENROUTER_API_KEY;

  const router = await import("../lib/ai/model-router");
  const telemetry = await import("../lib/ai/model-telemetry");
  telemetry.setModelTelemetrySink(null);

  try {
    // 1. Keys
    assert.equal(router.hasModelKeyFor("generate"), false);
    await assert.rejects(
      router.tracedCompletion("proof.nokey", { model: router.modelFor("classify"), messages: [{ role: "user", content: "hi" }] }),
      (error: Error) => error.message.startsWith(router.MISSING_MODEL_KEY),
    );
    process.env.ANTHROPIC_API_KEY = "proof-anthropic-key";
    for (const route of ["perceive", "measure", "classify", "tag", "generate", "variant", "judge", "judgeRealtime"] as const) {
      assert.equal(router.modelFamily(router.modelFor(route)), "anthropic", `${route} is a Claude route`);
      assert.equal(router.hasModelKeyFor(route), true, `${route} runs on ANTHROPIC_API_KEY alone`);
    }
    assert.equal(router.hasModelKey("google/gemini-2.5-pro"), false, "other families still need OpenRouter");
    console.log(`[proof] 1. every route is Claude and runs on ANTHROPIC_API_KEY alone; no key → "${router.MISSING_MODEL_KEY}"`);

    // 2 + 3. Request and response, Haiku route
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    const haiku = await router.tracedCompletion("proof.haiku", {
      model: router.modelFor("classify"),
      max_tokens: 300,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Return JSON." },
        {
          role: "user",
          content: [
            ...router.cacheablePromptParts("stable prefix", "per-request suffix"),
            router.imageUrlBlock("https://example.com/ref.png", "low"),
            router.imageUrlBlock(dataUrl),
          ],
        },
      ],
    });
    const haikuReq = received.at(-1)!;
    assert.equal(haikuReq.path, "/v1/messages");
    assert.equal(haikuReq.key, "proof-anthropic-key");
    assert.equal(haikuReq.body.model, "claude-haiku-5-5");
    assert.deepEqual(haikuReq.body.system, [{ type: "text", text: "Return JSON." }]);
    assert.equal(haikuReq.body.max_tokens, 4096, "room for thinking on a 300-token answer");
    assert.equal(haikuReq.body.temperature, undefined, "Haiku 5.5 rejects non-default temperature");
    assert.equal(haikuReq.body.response_format, undefined);
    assert.deepEqual(haikuReq.body.output_config, { effort: "low" });
    const [prefix, suffix, urlImage, dataImage] = haikuReq.body.messages[0].content;
    assert.deepEqual(prefix, { type: "text", text: "stable prefix", cache_control: { type: "ephemeral" } });
    assert.deepEqual(suffix, { type: "text", text: "per-request suffix" });
    assert.deepEqual(urlImage, { type: "image", source: { type: "url", url: "https://example.com/ref.png" } });
    assert.deepEqual(dataImage, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } });
    assert.equal(haiku.choices[0]!.message.content, "Hello from Claude", "thinking blocks skipped, text kept");
    assert.equal(haiku.choices[0]!.finish_reason, "stop");
    assert.equal(haiku.model, "anthropic/claude-haiku-5-5");
    const record = telemetry.pendingModelCallRecords().filter((r) => r.step === "proof.haiku").at(-1)!;
    assert.equal(record.inputTokens, 1000, "input + cached");
    assert.equal(record.cachedInputTokens, 900);
    assert.equal(record.outputTokens, 20);
    assert.ok((record.costUsd ?? 0) > 0, "Haiku has a price entry");

    // Sonnet 4.6 still takes temperature; a short cap maps to "length".
    const sonnet = await router.tracedCompletion("proof.sonnet", {
      model: router.modelFor("generate"),
      max_tokens: 50,
      temperature: 0.4,
      messages: [{ role: "user", content: "hi" }],
    });
    const sonnetReq = received.at(-1)!.body;
    assert.equal(sonnetReq.model, "claude-sonnet-4-6");
    assert.equal(sonnetReq.temperature, 0.4);
    assert.equal(sonnetReq.max_tokens, 50);
    assert.equal(sonnetReq.output_config, undefined);
    assert.equal(sonnet.choices[0]!.finish_reason, "length");

    // Structured JSON schema translates to Anthropic output_config.format (preserving Haiku effort).
    const testSchema = {
      type: "object",
      additionalProperties: false,
      required: ["ok"],
      properties: { ok: { type: "boolean" } },
    };
    await router.tracedCompletion("proof.haiku-schema", {
      model: router.modelFor("classify"),
      max_tokens: 300,
      response_format: { type: "json_schema", json_schema: { name: "test", strict: true, schema: testSchema } },
      messages: [{ role: "user", content: "hi" }],
    });
    assert.deepEqual(received.at(-1)!.body.output_config, {
      effort: "low",
      format: { type: "json_schema", schema: testSchema },
    });
    await router.tracedCompletion("proof.sonnet-schema", {
      model: router.modelFor("generate"),
      max_tokens: 300,
      response_format: { type: "json_schema", json_schema: { name: "test", strict: true, schema: testSchema } },
      messages: [{ role: "user", content: "hi" }],
    });
    assert.deepEqual(received.at(-1)!.body.output_config, {
      format: { type: "json_schema", schema: testSchema },
    });
    console.log("[proof] 2. request: system, cache breakpoint, url + base64 images, json_object dropped, json_schema → output_config.format; Haiku: low effort, 4096 floor, no temperature; Sonnet 4.6 keeps temperature");
    console.log("[proof] 3. response: text only, stop reasons mapped, usage 100+900 cached → telemetry 1000 input / 900 cached");

    // 4. Streaming
    const deltas: string[] = [];
    const streamed = await router.tracedStreamCompletion(
      "proof.stream",
      { model: router.modelFor("generate"), max_tokens: 16000, messages: [{ role: "user", content: "stream" }] },
      (text) => deltas.push(text),
    );
    assert.equal(received.at(-1)!.body.stream, true);
    assert.deepEqual(deltas, ["Hello ", "from ", "Claude"]);
    assert.equal(streamed.choices[0]!.message.content, "Hello from Claude");
    assert.equal(streamed.choices[0]!.finish_reason, "stop");
    assert.equal(telemetry.pendingModelCallRecords().filter((r) => r.step === "proof.stream").at(-1)!.cachedInputTokens, 900);
    console.log("[proof] 4. streaming: 3 deltas forwarded, final text and usage assembled");
  } finally {
    server.close();
    for (const [name, value] of [["ANTHROPIC_API_KEY", saved.anthropic], ["ANTHROPIC_BASE_URL", saved.base], ["OPENROUTER_API_KEY", saved.openrouter]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  console.log("anthropic-chat proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
