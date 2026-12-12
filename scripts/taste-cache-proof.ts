/** Offline route proof. Run with npx tsx scripts/taste-cache-proof.ts. */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { ConvexHttpClient } from "convex/browser";
import { NextRequest } from "next/server";
import { POST } from "../app/api/taste/extract/route";
import { scoreImagesBatch } from "../lib/ai/image-scorer";
import { getRouter, modelFor } from "../lib/ai/model-router";
import { setModelTelemetrySink } from "../lib/ai/model-telemetry";
import { createEngineDeps } from "../lib/engine/deps";
import { TasteCache, tasteCacheKey } from "../lib/taste/taste-cache";
import type { TasteProfile } from "../types/taste-profile";

async function checkCache(profile: TasteProfile) {
  const signature = "data:image/png;base64," + "x".repeat(300_000);
  const scope = { source: "http" as const, userId: "alice" };
  const key = tasteCacheKey(scope, "project", "a", signature);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.notEqual(key, tasteCacheKey(scope, "project", "b", signature));

  let now = 100;
  mock.method(Date, "now", () => now);
  const cache = new TasteCache(2, 10);
  let calls = 0;
  const load = async () => ({ profile: { ...profile, summary: String(++calls) } });
  const read = (key: string) => cache.getOrLoad(key, load);
  const a = await read("a");
  await read("b");
  assert.equal(a.cached, false);
  a.profile.summary = "user changes";
  assert.equal((await read("a")).profile.summary, "1", "consumers cannot mutate the cached profile");
  await read("c");
  assert.equal((await read("a")).cached, true);
  assert.equal((await read("b")).profile.summary, "4", "least recently used entry evicted");
  now += 10;
  assert.equal((await read("a")).cached, false, "expired entry regenerated");

  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const stale = cache.getOrLoad("race", async () => {
    await delayed;
    return { profile };
  });
  const refreshed = await cache.getOrLoad("race", load, true);
  release();
  assert.notDeepEqual((await stale).profile, refreshed.profile);
  assert.deepEqual((await read("race")).profile, refreshed.profile);
  await assert.rejects(cache.getOrLoad("failed", async () => { throw Error("offline"); }));
  assert.equal((await read("failed")).cached, false, "failed load can retry");
  const fallback = () => cache.getOrLoad("fallback", async () => ({ profile, fallback: true }));
  const pair = await Promise.all([fallback(), fallback()]);
  assert.ok(pair.every((result) => result.fallback && !result.cached));
  assert.equal((await read("fallback")).cached, false, "fallback must not poison future requests");
}

type Block = { text?: string; image_url?: { url: string; detail: string } };
type ModelCall = { model: string; messages: { content: Block[] }[] };

async function main() {
  // Exercise auth, request limits, image scoring and extraction without network access.
  mock.method(globalThis, "fetch", async () => { throw Error("Unexpected network access"); });
  setModelTelemetrySink(null);
  const logs = mock.method(console, "log", () => {});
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
    if (messages.length === 1) {
      assert.equal(model, modelFor("judgeRealtime"));
      scores++;
      peak = Math.max(peak, ++active);
      const url = content[1].image_url!.url;
      await new Promise((resolve) => setTimeout(resolve, url === "a" ? 5 : 1));
      active--;
      if (url === "broken") throw Error("Image unavailable");
      reply = { tags: ["tag-" + url] };
    } else {
      assert.equal(model, modelFor("perceive"));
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
    { references: [{ id: "changed", url: "a" }, { url: "b" }] },
    { referenceWeights: { b: "primary" } },
    { existingTokens: { colors: { accent: "#444" } } },
    { compositionContext: "Sparse editorial" },
  ]) assert.notEqual((await extract(change)).summary, first.summary);
  userId = "bob";
  assert.notEqual((await extract({ userId: "alice" })).summary, first.summary, "the route trusts only authenticated identity");
  userId = "alice";
  assert.deepEqual(await extract(), first, "switching inputs preserves a prior cache entry");
  const fresh = await extract({ forceRefresh: true });
  assert.notEqual(fresh.summary, first.summary);
  assert.deepEqual(await extract(), fresh);
  const engine = (actingUserId: string) => createEngineDeps({ projectId: base.projectId, auth: { actingUserId } });
  const alice = engine(userId);
  const internal = await alice.extractTaste(base);
  assert.ok(internal.ok && !internal.cached, "engine and HTTP callers have separate namespaces");
  const repeated = await alice.extractTaste(base);
  assert.ok(repeated.ok && repeated.cached);
  const other = await engine("bob").extractTaste(base);
  assert.ok(other.ok && !other.cached, "engine acting users have separate namespaces");

  const compositionData = [
    { referenceIndex: 0, analysis: { density: "rich", referenceConfidence: "low" } },
    { referenceIndex: 1, analysis: { density: "sparse", referenceConfidence: "medium" } },
  ];
  assert.equal((await extract({ compositionData })).measuredDensity, "sparse");
  compositionData[0].analysis.referenceConfidence = "high";
  assert.equal((await extract({ compositionData })).measuredDensity, "dense");

  const urls = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const capped = await extract({
    referenceUrls: [...urls, "excess"],
    referenceWeights: { b: "primary" },
  });
  assert.equal(capped.referenceCount, 8);
  assert.equal(peak, 3);
  const blocks = prompts[prompts.length - 1];
  assert.match(blocks[0].text!, /Analyze these 8 visual references/);
  assert.match(blocks[0].text!, /tag-a.*tag-b/, "scores retain input order");
  assert.equal(blocks.length, 17);
  urls.forEach((url, i) => {
    const weight = url === "b" ? "primary" : "default";
    assert.equal(blocks[2 * i + 1].text, `Image ${i + 1} · reference-${i + 1} · ${weight}`);
    assert.deepEqual(blocks[2 * i + 2].image_url, { url, detail: weight === "primary" ? "high" : "low" });
  });

  const canvas = {
    canvasReferences: [
      { url: "ignored", roles: ["ignore"] }, { url: "muted", weight: "muted" },
      ...urls.map((url) => ({ id: url, url, weight: url === "b" ? "primary" : "default" })),
    ],
  };
  const original = await extract(canvas);
  assert.equal(original.referenceCount, 6);
  assert.deepEqual(prompts.at(-1)?.flatMap((b) => b.image_url?.url ?? []), ["b", "a", "c", "d", "e", "f"]);
  const refreshed = await extract({ ...canvas, forceRefresh: true });
  assert.notEqual(refreshed.summary, original.summary);
  assert.equal(refreshed.referenceCacheKey, original.referenceCacheKey);
  assert.deepEqual(await extract(canvas), refreshed);

  peak = 0;
  await scoreImagesBatch(base.referenceUrls.map(url => ({ id: url, url })), { delayMs: 1 });
  assert.equal(peak, 1, "paced batches remain serial");
  const failures = mock.method(console, "error", () => {});
  const progress: number[] = [];
  const partial = await scoreImagesBatch(["a", "broken", "b"].map(url => ({ id: url, url })), {
    delayMs: 0, onProgress: (completed) => progress.push(completed),
  });
  failures.mock.restore();
  assert.deepEqual(progress, [1, 2, 3]);
  assert.deepEqual([...partial.keys()], ["a", "b"], "other scores stay ordered after an image fails");
  const before = scores;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  assert.equal((await extract({ prompt: "offline" })).referenceCount, 0);
  assert.equal((await request({ ...canvas, forceRefresh: true })).status, 503);
  assert.equal(scores, before, "no model calls without a provider key");
  process.env.OPENROUTER_API_KEY = "fixture";
  assert.equal((await extract({ prompt: "offline" })).referenceCount, 2, "recovery after fallback");
  assert.notEqual((await extract(canvas)).summary, refreshed.summary, "failed refresh can retry");
  await checkCache(first);
  logs.mock.restore();
  console.log("Taste cache proof passed. Auth, input identity, TTL, capacity, refresh, image ordering and concurrency verified.");
}

main().finally(() => {
  setModelTelemetrySink(undefined);
  mock.restoreAll();
});
