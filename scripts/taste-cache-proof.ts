/** Offline route proof. Run with npx tsx scripts/taste-cache-proof.ts. */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { ConvexHttpClient } from "convex/browser";
import { NextRequest } from "next/server";
import { POST } from "../app/api/taste/extract/route";
import { scoreImagesBatch } from "../lib/ai/image-scorer";
import { getRouter, GEMINI_FLASH, SONNET_4_6 } from "../lib/ai/model-router";
import { TasteCache, tasteCacheKey } from "../lib/canvas/taste-cache";
import type { TasteProfile } from "../types/taste-profile";

async function checkCache(profile: TasteProfile) {
  const inputs = { prompt: "private", urls: ["data:image/png;base64," + "x".repeat(300_000)] };
  const key = tasteCacheKey("user", "project", 1, inputs);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.notEqual(key, tasteCacheKey("user", "project", 2, inputs));

  let now = 100;
  mock.method(Date, "now", () => now);
  const cache = new TasteCache(2, 10);
  let calls = 0;
  const load = async () => ({ profile: { ...profile, summary: String(++calls) }, cacheable: true });
  const read = (key: string) => cache.getOrLoad(key, load);
  const a = await read("a");
  await read("b");
  assert.equal(await read("a"), a);
  await read("c");
  assert.equal(await read("a"), a);
  assert.equal((await read("b")).summary, "4", "least recently used entry evicted");
  now += 10;
  assert.notEqual(await read("a"), a, "expired entry regenerated");

  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const stale = cache.getOrLoad("race", async () => {
    await delayed;
    return { profile, cacheable: true };
  });
  const refreshed = await cache.getOrLoad("race", load, true);
  release();
  assert.notEqual(await stale, refreshed);
  assert.equal(await read("race"), refreshed);
  await assert.rejects(cache.getOrLoad("failed", async () => { throw Error("offline"); }));
  assert.ok(await read("failed"), "failed load can retry");
  await cache.getOrLoad("fallback", async () => ({ profile, cacheable: false }));
  assert.notEqual(await read("fallback"), profile, "fallback must not poison future requests");
}

type Block = { text?: string; image_url?: { url: string; detail: string } };
type ModelCall = { model: string; messages: { content: Block[] }[] };

async function main() {
  // Exercise auth, request limits, image scoring and extraction without network access.
  mock.method(globalThis, "fetch", async () => { throw Error("Unexpected network access"); });
  process.env.STUDIO_OS_DEV_AUTH_BYPASS = "false";
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://fixture.convex.cloud";
  process.env.CONVEX_INTERNAL_API_SECRET = "fixture";
  process.env.OPENROUTER_API_KEY = "fixture";
  let userId = "alice";
  let allowed = true;
  mock.method(ConvexHttpClient.prototype, "query", async () => ({ _id: userId }));
  mock.method(ConvexHttpClient.prototype, "mutation", async () => ({ allowed, retryAfterMs: 1000 }));

  let active = 0;
  let peak = 0;
  let scores = 0;
  const prompts: Block[][] = [];
  mock.method(getRouter().chat.completions, "create", async ({ model, messages }: ModelCall) => {
    const content = messages[messages.length - 1].content;
    let reply: object;
    if (model === GEMINI_FLASH) {
      scores++;
      peak = Math.max(peak, ++active);
      const url = content[1].image_url!.url;
      await new Promise((resolve) => setTimeout(resolve, url === "a" ? 5 : 1));
      active--;
      if (url === "broken") throw Error("Image unavailable");
      reply = { tags: ["tag-" + url] };
    } else {
      assert.equal(model, SONNET_4_6);
      prompts.push(content);
      reply = { summary: "extraction-" + prompts.length, referenceCount: 999 };
    }
    return { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] };
  });

  const base = { projectId: "project", referenceUrls: ["a", "b"], prompt: "dashboard" };
  function request(changes: object = {}, signedIn = true) {
    return POST(new NextRequest("http://localhost/api/taste/extract", {
      method: "POST",
      headers: signedIn ? { Authorization: "Bearer fixture" } : {},
      body: JSON.stringify({ ...base, ...changes }),
    }));
  }
  async function extract(changes?: object): Promise<TasteProfile> {
    const response = await request(changes);
    assert.equal(response.status, 200);
    return response.json();
  }

  const [first, concurrent] = await Promise.all([extract(), extract()]);
  assert.deepEqual(first, concurrent);
  assert.equal(scores, 2);
  assert.equal(prompts.length, 1, "identical in-flight requests coalesced");
  assert.equal((await request({}, false)).status, 401);
  allowed = false;
  assert.equal((await request()).status, 429);
  allowed = true;
  const equivalent = await extract({ prompt: " dashboard ", referenceWeights: { b: "default", extra: "primary" } });
  assert.deepEqual(equivalent, first, "only effective inputs matter");
  for (const change of [
    { projectId: "other" },
    { prompt: "portfolio" },
    { referenceUrls: ["b", "a"] },
    { referenceWeights: { b: "primary" } },
    { existingTokens: { colors: { accent: "#444" } } },
    { compositionContext: "Sparse editorial" },
  ]) assert.notEqual((await extract(change)).summary, first.summary);
  userId = "bob";
  assert.notEqual((await extract()).summary, first.summary);
  userId = "alice";
  const fresh = await extract({ forceRefresh: true });
  assert.notEqual(fresh.summary, first.summary);
  assert.deepEqual(await extract(), fresh);

  const compositionData = [
    { referenceIndex: 0, analysis: { density: "rich", referenceConfidence: "low" } },
    { referenceIndex: 1, analysis: { density: "sparse", referenceConfidence: "medium" } },
  ];
  assert.equal((await extract({ compositionData })).measuredDensity, "sparse");
  compositionData[0].analysis.referenceConfidence = "high";
  assert.equal((await extract({ compositionData })).measuredDensity, "dense");

  const urls = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const capped = await extract({
    referenceUrls: ["muted", ...urls, "excess"],
    referenceWeights: { muted: "muted", b: "primary" },
  });
  assert.equal(capped.referenceCount, 8);
  assert.equal(peak, 3);
  const blocks = prompts[prompts.length - 1];
  assert.match(blocks[0].text!, /Analyze these 8 visual references/);
  assert.match(blocks[0].text!, /tag-a.*tag-b/, "scores retain input order");
  assert.equal(blocks.length, 17);
  urls.forEach((url, i) => {
    const weight = url === "b" ? "primary" : "default";
    assert.equal(blocks[2 * i + 1].text, `Reference ${i + 1} (${weight})`);
    assert.deepEqual(blocks[2 * i + 2].image_url, { url, detail: weight === "primary" ? "high" : "low" });
  });

  peak = 0;
  await scoreImagesBatch(base.referenceUrls.map(url => ({ id: url, url })), { delayMs: 1 });
  assert.equal(peak, 1, "paced batches remain serial");
  const failures = mock.method(console, "error", () => {});
  const partial = await scoreImagesBatch(["a", "broken", "b"].map(url => ({ id: url, url })), { delayMs: 0 });
  failures.mock.restore();
  assert.deepEqual([...partial.keys()], ["a", "b"], "other scores stay ordered after an image fails");
  const before = scores;
  delete process.env.OPENROUTER_API_KEY;
  assert.equal((await extract({ prompt: "offline" })).referenceCount, 2);
  assert.equal(scores, before, "no model calls without a provider key");
  await checkCache(first);
  console.log("Taste cache proof passed. Auth, input identity, TTL, capacity, refresh, image ordering and concurrency verified.");
}

main().finally(() => mock.restoreAll());
