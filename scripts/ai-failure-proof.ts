/**
 * A failed AI call is reported, never saved as an analysis, and retried within
 * a bound. The real route, tagger, extraction hook and notice run against a
 * loopback stand-in for the model provider; no real provider is called.
 *
 * Run: npm run proof:ai-failure
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { NextRequest } from "next/server";
import { launchProofBrowser } from "./fixtures/browser-proof";
import { POST } from "../app/api/ai/tag/route";

declare const aiProof: typeof import("./fixtures/ai-failure");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const KEY = "sk-ant-proof-secret";

type Reply = { status: number; text?: string; error?: string };
const TAGS = '{"tags":{"confirmed":["poster"]},"colors":["#111111"]}';
let reply: Reply = { status: 200, text: TAGS };
let providerCalls = 0;
let routeCalls = 0;
const logs: string[] = [];
const sent = new Map<string, number>();

const provider = createServer((req, res) => {
  providerCalls++;
  req.resume();
  const { status, text, error } = reply;
  res.writeHead(status, { "content-type": "application/json", "retry-after-ms": "5", "retry-after": "1" });
  res.end(JSON.stringify(status === 200
    ? { id: "msg", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } }
    : { type: "error", error: { type: "api_error", message: error ?? `provider said ${status} for ${KEY}` } }));
});

async function tag(body: string) {
  routeCalls++;
  const res = await POST(new NextRequest("http://localhost/api/ai/tag", { method: "POST", headers: { "content-type": "application/json" }, body }));
  return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() };
}

/** Requests to lose on the way, and an image the provider always fails on. */
let drops = 0;
let badImage: string | null = null;

async function tagFromEditor(body: string) {
  const { referenceId } = JSON.parse(body) as { referenceId: string };
  sent.set(referenceId, (sent.get(referenceId) ?? 0) + 1);
  if (drops > 0) {
    drops--;
    return null;
  }
  if (referenceId !== badImage) return tag(body);
  return { status: 503, headers: { "retry-after": "1" }, body: '{"error":"AI is unavailable","code":"AI_UNAVAILABLE"}' };
}

async function routeAnswers() {
  const cases: [string, Reply, number, string | undefined, string?][] = [
    ["rejected key", { status: 401 }, 503, "AI_UNAVAILABLE"],
    ["no permission", { status: 403 }, 503, "AI_UNAVAILABLE"],
    ["no credit", { status: 400, error: "Your credit balance is too low" }, 503, "AI_UNAVAILABLE"],
    ["payment required", { status: 402 }, 503, "AI_UNAVAILABLE"],
    ["unknown model", { status: 404 }, 503, "AI_UNAVAILABLE"],
    ["provider down", { status: 500 }, 503, "AI_UNAVAILABLE", "1"],
    ["rate limit", { status: 429 }, 429, "AI_BUSY", "1"],
    ["overloaded", { status: 529 }, 429, "AI_BUSY", "1"],
    ["rejected image", { status: 400, error: "image exceeds 5 MB maximum" }, 422, "IMAGE_UNREADABLE"],
    ["prose answer", { status: 200, text: "I cannot help with that" }, 502, "AI_UNREADABLE"],
    ["cut-off answer", { status: 200, text: '{"tags":{"confirmed":["po' }, 502, "AI_UNREADABLE"],
    ["other JSON", { status: 200, text: '{"error":"no"}' }, 502, "AI_UNREADABLE"],
    ["nothing to say", { status: 200, text: '{"tags":[],"colors":[]}' }, 200, undefined],
  ];
  for (const [name, next, status, code, retryAfter] of cases) {
    reply = next;
    logs.length = 0;
    const res = await tag(JSON.stringify({ imageUrl: PNG }));
    assert.equal(res.status, status, `${name}: status`);
    assert.equal(JSON.parse(res.body).code, code, `${name}: code`);
    assert.ok(!res.body.includes(KEY) && !res.body.includes("provider said"), `${name}: no provider details`);
    assert.equal(res.headers["retry-after"], retryAfter, `${name}: Retry-After`);
    assert.deepEqual(
      logs.map((line) => JSON.parse(line)),
      code ? [{ event: "ai_failure", route: "/api/ai/tag", code, providerStatus: next.status === 200 ? null : next.status }] : [],
      `${name}: one log line`,
    );
  }
  const refused = await tag(JSON.stringify({ imageUrl: "https://127.0.0.1/private.png" }));
  assert.equal(JSON.parse(refused.body).code, "IMAGE_UNREADABLE", "unfetchable image");
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(JSON.parse((await tag(JSON.stringify({ imageUrl: PNG }))).body).code, "AI_UNAVAILABLE", "no key");
  process.env.ANTHROPIC_API_KEY = KEY;
  console.log("[ai-failure] route answers ok");
}

async function inTheEditor() {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["scripts/fixtures/ai-failure.tsx"],
    alias: { "@convex-dev/auth/react": "./scripts/fixtures/canvas-provider-convex.ts" },
    define: { "process.env.NODE_ENV": '"development"' },
    jsx: "automatic",
    bundle: true,
    write: false,
    globalName: "aiProof",
  });
  const browser = await launchProofBrowser();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setRequestInterception(true);
    page.on("request", (req) => req.respond({ contentType: "text/html", body: "<!doctype html><body>" }));
    await page.goto("https://canvas.invalid/");
    await page.exposeFunction("tagRoute", tagFromEditor);
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.evaluate(() => {
      window.fetch = async (_url, init) => {
        aiProof.sentAt.push({ id: JSON.parse(init!.body as string).referenceId, at: performance.now() });
        const res = await (window as unknown as { tagRoute: (body: string) => Promise<{ status: number; headers: Record<string, string>; body: string } | null> }).tagRoute(init!.body as string);
        if (!res) throw new TypeError("Failed to fetch");
        return new Response(res.body, { status: res.status, headers: res.headers });
      };
    });

    const snapshot = () => page.evaluate(() => aiProof.snapshot());
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    /** Wait for the line or for all analyses, then check nothing else is sent. */
    const settle = async () => {
      await page.waitForFunction(() => aiProof.snapshot().busy === 0, { timeout: 30_000, polling: 100 });
      const before = [...sent];
      await pause(2_500);
      assert.deepEqual([...sent], before, "Nothing sent after settling");
      return snapshot();
    };
    /** The shortest wait before each further try of one image. A slow machine can only make it longer. */
    const waits = () => page.evaluate(() => {
      const byImage = Map.groupBy(aiProof.sentAt, ({ id }) => id);
      return [1, 2].map((attempt) => Math.min(...[...byImage.values()].filter((tries) => tries[attempt]).map((tries) => tries[attempt].at - tries[attempt - 1].at)));
    });
    const visit = async (next: Reply, ids: string[]) => {
      reply = next;
      routeCalls = providerCalls = 0;
      sent.clear();
      await page.evaluate(() => { aiProof.sentAt.length = 0; });
      await page.evaluate((url, ids) => aiProof.open(url, ids), PNG, ids);
    };
    const eight = ["a", "b", "c", "d", "e", "f", "g", "h"];

    await visit({ status: 401 }, eight);
    let seen = await settle();
    assert.deepEqual(seen.analyzed, [], "Nothing stored as analyzed");
    assert.equal(routeCalls, 3, "A rejected key costs one round of three");
    assert.equal(providerCalls, 3);
    assert.equal(seen.message, "AI is unavailable, so 8 images weren't analyzed.");
    assert.equal(seen.regions, 1, "One message for all of them");
    await page.evaluate((url) => aiProof.add("i", url), PNG);
    seen = await settle();
    assert.equal(routeCalls, 3, "A new image waits while the service is down");
    assert.equal(seen.message, "AI is unavailable, so 9 images weren't analyzed.");

    reply = { status: 200, text: TAGS };
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Try again", "Button reached by Tab");
    await page.keyboard.press("Enter");
    seen = await settle();
    assert.equal(seen.analyzed.length, 9, "Try again works once the key is fixed");
    assert.equal(seen.message, null);
    assert.equal(seen.regions, 1, "The status region stays mounted");
    assert.equal(routeCalls, 12);

    await visit({ status: 401 }, ["screen-home"]);
    assert.equal((await settle()).message, null, "A screen of the app itself needs no analysis to work");

    await visit({ status: 401 }, ["a"]);
    await settle();
    reply = { status: 200, text: TAGS };
    await page.evaluate((url) => aiProof.open(url, ["a"]), PNG);
    seen = await settle();
    assert.deepEqual(seen.analyzed, ["a"], "A later visit tries again");
    console.log("[ai-failure] unavailable ok");

    await visit({ status: 200, text: "no" }, ["a", "b"]);
    seen = await settle();
    assert.equal(routeCalls, 6, "Three tries an image");
    let [second, third] = await waits();
    assert.ok(second >= 1_990 && third >= 7_990, `Backs off before each further try: ${second}, ${third}`);
    assert.equal(seen.message, "Couldn't analyze 2 images.");
    assert.deepEqual(seen.analyzed, []);
    console.log("[ai-failure] unreadable ok");

    for (const [name, next, analyzed] of [
      ["unreadable", { status: 502, text: '{"error":"no","code":"AI_UNREADABLE"}' }, []],
      ["analyzed", { status: 200, text: '{"tags":["poster"],"colors":["#111111"]}' }, ["b"]],
    ] as const) {
      const overlap = await page.evaluate((url, next) => aiProof.answerBeforeEffects(url, next), PNG, next);
      assert.equal(overlap.order[0], "answer", `${name}: the answer lands before the effects`);
      assert.deepEqual(overlap.sent, ["a", "b"], `${name}: an answered image is not sent again`);
      assert.deepEqual(overlap.analyzed, analyzed, `${name}: the answer is kept`);
    }
    console.log("[ai-failure] overlapping answers ok");

    await visit({ status: 429 }, eight);
    seen = await settle();
    [second, third] = await waits();
    assert.ok(second >= 1_990 && third >= 7_990, `Waits while busy: ${second}, ${third}`);
    assert.equal(routeCalls, 9, "Three busy rounds, then stops");
    assert.equal(seen.message, "AI is busy, so 8 images weren't analyzed.");
    assert.deepEqual(seen.analyzed, []);
    console.log("[ai-failure] busy ok");

    drops = 3;
    await visit({ status: 200, text: TAGS }, eight);
    seen = await settle();
    assert.equal(seen.analyzed.length, 8, "Three dropped requests do not stop the rest");
    assert.equal(seen.message, null);

    drops = 100;
    await visit({ status: 200, text: TAGS }, eight);
    seen = await settle();
    drops = 0;
    assert.equal([...sent.values()].reduce((a, b) => a + b, 0), 9, "Out of reach for three rounds, then stops");
    assert.equal(seen.message, "AI is unavailable, so 8 images weren't analyzed.");
    console.log("[ai-failure] dropped requests ok");

    badImage = "a";
    await page.evaluate(() => aiProof.watch());
    await visit({ status: 200, text: TAGS }, eight);
    seen = await settle();
    badImage = null;
    assert.equal(seen.analyzed.length, 7, "One bad image does not hold back the others");
    assert.equal(sent.get("a"), 3, "It is sent three times");
    assert.equal(seen.message, "Couldn't analyze 1 image.");
    assert.deepEqual(await page.evaluate(() => aiProof.shown()), [seen.message], "No other message on the way");
    await page.click('[aria-label="Dismiss"]');
    assert.equal((await snapshot()).message, null, "The line can be put away");
    await page.evaluate((url) => aiProof.add("i", url), PNG);
    await page.waitForFunction(() => aiProof.snapshot().analyzed.includes("i"));
    assert.equal((await settle()).message, null, "And stays away while nothing about it changed");
    console.log("[ai-failure] one bad image ok");

    // An older version saved a failure as three empty lists.
    reply = { status: 200, text: '{"tags":[],"colors":[]}' };
    routeCalls = 0;
    await page.evaluate((url) => aiProof.open(url, [], aiProof.legacy(url)), PNG);
    seen = await settle();
    assert.equal(routeCalls, 1, "An empty record from before is analyzed again");
    await page.evaluate((url, saved) => aiProof.open(url, [], saved), PNG, seen.saved);
    seen = await settle();
    assert.equal(routeCalls, 1, "Once only, even when there is nothing to say");
    assert.equal(seen.message, null);
    console.log("[ai-failure] stored empty results ok");

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

async function main() {
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.NEXT_PUBLIC_CONVEX_URL;
  const { error } = console;
  console.error = (line: unknown, ...rest: unknown[]) => {
    if (typeof line === "string" && line.startsWith('{"event":"ai_failure"')) logs.push(line);
    else error(line, ...rest);
  };
  try {
    await routeAnswers();
    await inTheEditor();
    console.log("proof:ai-failure passed");
  } finally {
    provider.close();
  }
}

main().catch((error) => {
  console.log(error);
  process.exitCode = 1;
});
