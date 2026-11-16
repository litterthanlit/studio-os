/**
 * Proof — harness fix 1: app screens are reliable.
 *
 * Screen sets used to run inside one 300 s serverless call and end `partial` (benchmark v2:
 * DD-1/DD-2 produced nothing, CC-1 shipped a header over an empty body). Now:
 *
 * 1. Each serverless invocation of an engine run attempts at most one screen, checkpoints into
 *    the run, and hands the rest to a fresh invocation with a one-time token.
 * 2. A duplicate hand-off (same token) is refused, also when two claims race (one atomic claim in the store).
 * 3. A screen whose body is empty is rejected and retried with the reason; one that fails twice
 *    is reported missing (run `partial`) with why.
 * 4. Without a continuation (agents), the set still finishes in one call within the deadline.
 * 5. The verify step fails a run whose only tree has an empty body; the scan check flags it.
 * 6. The editor's wait gives up only when the run row stops changing, not after a fixed 320 s.
 *
 * Runs the real screen-set generator and pipeline; the Anthropic endpoint is stubbed with fetch.
 *
 * Run: npm run proof:screen-set-continuation
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createEngineDeps } from "../lib/engine/deps";
import { executePipeline, pendingContinuation } from "../lib/engine/pipeline";
import { createMemoryRunStore, type RunRecord } from "../lib/engine/run-store";
import { ENGINE_STEPS, type EngineDeps, type EngineInput } from "../lib/engine/types";
import { emptyBodyReason } from "../lib/verify/empty-body";
import { stepsWithTokenClaimed } from "../lib/engine/continuation-token";
import { retryNoteFor } from "../lib/canvas/generate-screen-set-core";
import { tryRecoverTruncatedJSON } from "../lib/canvas/generate-design-core";
import { runChecks } from "../lib/verify/scan";
import type { DesignNode } from "../lib/canvas/design-node";

process.env.ANTHROPIC_API_KEY = "proof-key";
delete process.env.OPENROUTER_API_KEY;

const PLAN = {
  screens: [
    { id: "cart", name: "Cart", screenRole: "cart", purpose: "Review items", keyElements: ["line items", "subtotal", "checkout button"] },
    { id: "shipping", name: "Shipping", screenRole: "shipping", purpose: "Address and delivery", keyElements: ["address form", "delivery options"] },
    { id: "payment", name: "Payment", screenRole: "payment", purpose: "Pay", keyElements: ["card form", "pay button"] },
  ],
};

function header(): DesignNode {
  return {
    id: "header",
    type: "frame",
    name: "Header",
    style: { display: "flex", flexDirection: "row", width: "fill" },
    children: [
      { id: "logo", type: "text", name: "Logo", style: { fontSize: 18 }, content: { text: "Grounds & Glory" } },
      { id: "step", type: "text", name: "Step", style: { fontSize: 14 }, content: { text: "Shipping" } },
    ],
  };
}

function screenTree(name: string, withBody: boolean): DesignNode {
  return {
    id: `root-${name}`,
    type: "frame",
    name: `${name} Screen`,
    style: { display: "flex", flexDirection: "column", width: 1440, minHeight: 900, background: "#FAFAF8" },
    children: [
      header(),
      {
        id: `main-${name}`,
        type: "frame",
        name: "Main",
        style: { display: "flex", flexDirection: "column", gap: 16, padding: { top: 48, right: 48, bottom: 48, left: 48 } },
        children: withBody
          ? [
              { id: `h-${name}`, type: "text", name: "Heading", style: { fontSize: 32 }, content: { text: `${name} details` } },
              { id: `p-${name}`, type: "text", name: "Body", style: { fontSize: 16 }, content: { text: "Everything you need for this step." } },
              { id: `b-${name}`, type: "button", name: "Continue", style: { background: "#1A1A1A", foreground: "#FFFFFF" }, content: { text: "Continue" } },
            ]
          : [],
      },
    ],
  };
}

type Behaviour = "ok" | "empty-then-ok" | "always-invalid" | "cut-then-ok" | "always-cut";
const calls: string[] = [];
let behaviour: Record<string, Behaviour> = {};
/** Answers for single-page base calls, in order (the last one repeats). `{ cut }` ends at the token cap. */
let singlePageReplies: Array<string | { cut: string }> | null = null;
const singlePageRetryNotes: string[] = [];
const attemptsByScreen = new Map<string, number>();

function anthropicMessage(text: string, stopReason = "end_turn") {
  return {
    id: `msg_${calls.length}`,
    type: "message",
    role: "assistant",
    model: "claude-proof",
    content: [{ type: "text", text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes("/v1/messages")) return realFetch(input, init);
  const body = JSON.parse(String(init?.body ?? "{}"));
  const text = JSON.stringify(body.messages ?? body);
  let reply: string;
  let stopReason = "end_turn";
  if (text.includes("planning a multi-screen app UI flow")) {
    calls.push("plan");
    reply = JSON.stringify(PLAN);
  } else if (singlePageReplies && !/Generate ONLY the complete DesignNode tree for/.test(text) && String(init?.body ?? "").includes("Creative Brief")) {
    calls.push("single-page");
    const note = text.match(/Your previous answer[^"]{0,200}/)?.[0];
    if (note) singlePageRetryNotes.push(note);
    const next = singlePageReplies.length > 1 ? singlePageReplies.shift()! : singlePageReplies[0]!;
    if (typeof next === "string") reply = next;
    else {
      reply = next.cut;
      stopReason = "max_tokens";
    }
  } else if (!/Generate ONLY the complete DesignNode tree for/.test(text)) {
    // The intent classifier: an unparseable answer makes it fall back to its heuristic.
    calls.push("other");
    reply = "{}";
  } else {
    const match = text.match(/Generate ONLY the complete DesignNode tree for: \\"([^\\]+)\\"/);
    const name = match?.[1] ?? "unknown";
    const attempt = (attemptsByScreen.get(name) ?? 0) + 1;
    attemptsByScreen.set(name, attempt);
    calls.push(`screen:${name}:${attempt}${text.includes("A previous attempt at this screen was rejected") ? ":retry-note" : ""}${text.includes("ran past the output limit") ? ":cut-note" : ""}`);
    if (!text.includes("tables and lists show 5-8 representative rows")) calls.push(`screen:${name}:no-row-cap`);
    const mode = behaviour[name] ?? "ok";
    if (mode === "always-invalid") reply = "{\"not\":\"a tree\"}";
    else if (mode === "always-cut" || (mode === "cut-then-ok" && attempt === 1)) {
      // Cut at the token cap after the body's last complete child.
      reply = JSON.stringify(screenTree(name, true)).replace(/\]\}\]\}$/, "");
      stopReason = "max_tokens";
    }
    else reply = JSON.stringify(screenTree(name, !(mode === "empty-then-ok" && attempt === 1)));
  }
  return new Response(JSON.stringify(anthropicMessage(reply, stopReason)), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

function overrides(): Partial<EngineDeps> {
  return {
    loadProjectState: async () => null,
    perceiveReference: async () => {
      throw new Error("no references in this proof");
    },
    analyzeImages: async () => ({ ok: false, status: 500, error: "not needed" }),
    extractTaste: async () => ({ ok: false, status: 500, error: "not needed" }),
  };
}

const input: EngineInput = {
  projectId: "proj_screen_set_proof",
  mode: "screen-set",
  target: "benchmark",
  prompt: "A checkout flow for a specialty coffee shop: cart, shipping, payment.",
  breakpoint: "desktop",
  references: [],
};

function reset(next: Record<string, Behaviour>) {
  behaviour = next;
  calls.length = 0;
  attemptsByScreen.clear();
}

/** Runs a set the way the routes do: each hand-off claims its token and starts a new "invocation". */
async function runWithContinuations(runs: Map<string, RunRecord>) {
  const store = createMemoryRunStore(runs);
  const deps = createEngineDeps({ auth: {}, projectId: input.projectId, store, overrides: overrides() });
  const runId = await store.create({ projectId: input.projectId, kind: "screen-set", input: input as any, stepKeys: [...ENGINE_STEPS] });
  const invocations: Array<{ screens: number }> = [];
  const tokens: string[] = [];
  let queued: string | null = null;
  const continueRun = async (token: string) => {
    tokens.push(token);
    queued = token;
  };
  let before = calls.filter((c) => c.startsWith("screen:")).length;
  await executePipeline({ runId, input, deps, continueRun });
  invocations.push({ screens: calls.filter((c) => c.startsWith("screen:")).length - before });
  while (queued) {
    const token: string = queued;
    queued = null;
    const run = (await store.get(runId))!;
    assert.equal(run.status, "running", "a handed-off run stays running between invocations");
    assert.equal(run.progress.at(-1)?.step, "continuing", "the hand-off is a progress row");
    assert.ok(await store.claimContinuation(runId, token), "the next invocation claims its token");
    assert.equal(await store.claimContinuation(runId, token), false, "a duplicate hand-off is refused");
    before = calls.filter((c) => c.startsWith("screen:")).length;
    await executePipeline({ runId, input, deps, continueRun });
    invocations.push({ screens: calls.filter((c) => c.startsWith("screen:")).length - before });
  }
  return { run: (await store.get(runId))!, invocations, tokens };
}

async function testContinuationCompletes() {
  reset({ Shipping: "empty-then-ok" });
  const { run, invocations, tokens } = await runWithContinuations(new Map());
  assert.equal(run.status, "complete", `run completes (${run.error ?? ""})`);
  assert.equal(pendingContinuation(run), null, "no continuation is left pending");
  for (const [index, invocation] of invocations.entries()) {
    assert.ok(invocation.screens <= 1, `invocation ${index + 1} attempted ${invocation.screens} screens (at most one)`);
  }
  assert.equal(invocations.length, 4, "3 screens + 1 retry → 4 invocations");
  assert.equal(new Set(tokens).size, tokens.length, "every hand-off has its own token");
  assert.deepEqual(calls.filter((c) => c !== "other"), ["plan", "screen:Cart:1", "screen:Shipping:1", "screen:Shipping:2:retry-note", "screen:Payment:1"], "the empty Shipping screen is retried once, with the reason");
  const result = JSON.parse((run.result as any).json);
  assert.deepEqual(result.variants.map((v: any) => v.id), ["cart", "shipping", "payment"], "screens come back in plan order");
  for (const variant of result.variants) assert.equal(emptyBodyReason(variant.pageTree, "screen"), null, `${variant.id} has a body`);
  console.log(`[proof] 1-3. ${invocations.length} invocations (${invocations.map((i) => i.screens).join("/")} screens each); empty Shipping retried; duplicate token refused`);
}

async function testMissingScreenReported() {
  reset({ Payment: "always-invalid" });
  const { run, invocations } = await runWithContinuations(new Map());
  assert.equal(run.status, "partial", "a screen that fails twice leaves the set partial");
  assert.deepEqual(run.missingScreenIds, ["payment"], "the missing screen is named");
  assert.match(run.error ?? "", /Missing screens: payment/);
  assert.equal(calls.filter((c) => c.startsWith("screen:Payment")).length, 2, "Payment gets two attempts");
  const generate = run.steps.find((step) => step.key === "generate")!;
  const saved = JSON.parse((generate.checkpoint as any).json);
  assert.match(saved.result.failures.payment, /invalid tree/, "why it failed is kept on the checkpoint");
  console.log(`[proof] 3. Payment failed twice → partial, missing [payment] (${saved.result.failures.payment}); ${invocations.length} invocations`);
}

async function testWithoutContinuation() {
  reset({});
  const store = createMemoryRunStore(new Map());
  const deps = createEngineDeps({ auth: {}, projectId: input.projectId, store, overrides: overrides() });
  const runId = await store.create({ projectId: input.projectId, kind: "screen-set", input: input as any, stepKeys: [...ENGINE_STEPS] });
  const outcome = await executePipeline({ runId, input, deps });
  assert.equal(outcome.status, "complete", "agents (no continuation) still finish the set in one call");
  assert.equal(calls.filter((c) => c.startsWith("screen:")).length, 3);
  console.log("[proof] 4. without a continuation the set finishes in one invocation");

  // A screen cut at the token cap is retried compact; on its last attempt it keeps what it finished.
  reset({ Cart: "cut-then-ok", Payment: "always-cut" });
  const cutStore = createMemoryRunStore(new Map());
  const cutDeps = createEngineDeps({ auth: {}, projectId: input.projectId, store: cutStore, overrides: overrides() });
  const cutRunId = await cutStore.create({ projectId: input.projectId, kind: "screen-set", input: input as any, stepKeys: [...ENGINE_STEPS] });
  const cutOutcome = await executePipeline({ runId: cutRunId, input, deps: cutDeps });
  assert.equal(cutOutcome.status, "complete", `cut-off screens still complete the set (${(await cutStore.get(cutRunId))?.error ?? ""})`);
  assert.ok(calls.includes("screen:Cart:2:cut-note") && calls.includes("screen:Payment:2:cut-note"), `cut-off screens are retried compact (${calls.filter((c) => c.startsWith("screen:")).join(", ")})`);
  assert.ok(!calls.some((c) => c.startsWith("screen:Payment:3")), "the last attempt keeps the recovered tree");
  console.log("[proof] 4b. a screen cut at the token cap is retried compact; its last attempt keeps the sections it finished");
}

async function testVerifyRejectsEmptyBody() {
  const empty = screenTree("Checkout", false);
  assert.match(emptyBodyReason(empty, "screen") ?? "", /body is empty/);
  assert.match(emptyBodyReason(empty, "page") ?? "", /body is empty/, "a header over nothing is empty under either rule");
  assert.equal(emptyBodyReason(screenTree("Checkout", true), "screen"), null);
  const scan = runChecks({ tree: empty, breakpoint: "desktop" }, ["empty-body"]);
  assert.equal(scan.counts.error, 1, "the scan reports the empty body as an error");
  assert.equal(emptyBodyReason({ ...empty, name: "Navigation Settings" }, "screen"), emptyBodyReason(empty, "screen"), "the root's own name never counts as shell");

  const store = createMemoryRunStore(new Map());
  const deps = createEngineDeps({
    auth: {},
    projectId: input.projectId,
    store,
    overrides: {
      ...overrides(),
      generateScreen: async () => ({ ok: true, siteName: "Shop", generationResult: "v6", v6Debug: {} as any, variants: [{ id: "base", name: "Base", description: "", strategy: "safe", pageTree: empty } as any] }),
    },
  });
  const screenInput: EngineInput = { ...input, mode: "screen" };
  const runId = await store.create({ projectId: input.projectId, kind: "screen", input: screenInput as any, stepKeys: [...ENGINE_STEPS] });
  const outcome = await executePipeline({ runId, input: screenInput, deps });
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.failedStep, "verify");
  assert.match(outcome.error ?? "", /body is empty/);
  console.log(`[proof] 5. verify fails an empty-body screen: ${outcome.error}`);
}

/** Vercel refuses deep self-invocation chains (508): the run waits and the editor continues it. */
async function testRefusedHandoffWaitsForTheEditor() {
  reset({});
  const store = createMemoryRunStore(new Map());
  const deps = createEngineDeps({ auth: {}, projectId: input.projectId, store, overrides: overrides() });
  const runId = await store.create({ projectId: input.projectId, kind: "screen-set", input: input as any, stepKeys: [...ENGINE_STEPS] });
  const refuse = async () => {
    throw new Error("continue answered 508: Infinite loop detected\n\nINFINITE_LOOP_DETECTED");
  };
  const first = await executePipeline({ runId, input, deps, continueRun: refuse });
  assert.equal(first.status, "running", "a refused hand-off is not a failure");
  let run = (await store.get(runId))!;
  assert.equal(run.status, "running");
  assert.equal(run.progress.at(-1)?.step, "continuation-waiting");
  assert.match(run.progress.at(-1)?.detail ?? "", /508/);
  let editorPosts = 0;
  // The editor (lib/engine/client.ts) posts { action: "continue", token } for a waiting run.
  for (let pending = pendingContinuation(run); pending; pending = pendingContinuation(run)) {
    editorPosts++;
    assert.ok(await store.claimContinuation(runId, pending.token));
    await executePipeline({ runId, input, deps, continueRun: refuse });
    run = (await store.get(runId))!;
  }
  assert.equal(run.status, "complete", `the editor's continuations finish the set (${run.error ?? ""})`);
  assert.equal(editorPosts, 2, "three screens: two continuations after the first invocation");
  const client = readFileSync("lib/engine/client.ts", "utf8");
  assert.match(client, /action: "continue", token: pending\.token/, "the editor posts the waiting run's token");
  const route = readFileSync("app/api/engine/runs/[id]/route.ts", "utf8");
  assert.match(route, /CONTINUATION_STALE_MS/, "a run nobody continues is marked failed (resumable)");
  console.log(`[proof] 7. a 508 hand-off leaves the run waiting; ${editorPosts} editor continuations finish it`);
}

/** Single pages: one malformed base answer is retried instead of failing the run (ED-1). */
async function testSinglePageBaseRetry() {
  reset({});
  singlePageReplies = ["{\"id\": \"root\", \"type\": \"frame\", oops not json", JSON.stringify(screenTree("Landing", true))];
  const { generateV6DesignVariants } = await import("../lib/canvas/generate-design-core");
  const { defaultDesignTokens } = await import("../lib/agent/default-design-tokens");
  const result = await generateV6DesignVariants({ prompt: "A landing page for a small press", tokens: defaultDesignTokens(), siteName: "Press", referenceUrls: [], fidelityMode: "balanced", deadlineAtMs: Date.now() + 270_000 } as any);
  const baseCalls = calls.filter((c) => c === "single-page").length;
  singlePageReplies = null;
  assert.ok(result.ok && result.variants?.[0]?.pageTree, `a malformed first answer is retried (${result.ok ? "" : result.v6Failure?.message})`);
  assert.equal((result as any).v6Debug?.baseRetried, true);
  console.log(`[proof] 8. single page: a malformed base answer is retried once (${baseCalls} base calls)`);

  // CC-1: a cut-off page recovers to just its header. It is retried, told to be compact.
  reset({});
  const headerOnly = { ...screenTree("Checkout", false) };
  singlePageReplies = [JSON.stringify(headerOnly), JSON.stringify(screenTree("Checkout", true))];
  const second = await generateV6DesignVariants({ prompt: "A checkout page for a coffee shop", tokens: defaultDesignTokens(), siteName: "Grounds", referenceUrls: [], fidelityMode: "balanced", deadlineAtMs: Date.now() + 270_000 } as any);
  singlePageReplies = null;
  assert.ok(second.ok && second.variants?.[0]?.pageTree && !emptyBodyReason(second.variants[0].pageTree, "page"), "a header-only page is retried and the retry ships");
  assert.ok(calls.filter((c) => c === "single-page").length >= 2);
  assert.ok(singlePageRetryNotes.some((note) => /rejected: Empty body/.test(note)), "the retry says why");
  console.log("[proof] 8b. single page: a header-over-empty-body answer (CC-1) is retried with the reason");

  // The CC-1 tree the three-arm benchmark shipped: a header and a checkout progress bar, nothing else.
  const step = (n: number, label: string) => ({ id: `step-${n}`, type: "frame", name: `Step ${n}`, children: [{ id: `dot-${n}`, type: "frame", name: `Step ${n} Dot`, children: [{ id: `num-${n}`, type: "text", name: `Step ${n} Number`, content: { text: String(n) } }] }, { id: `label-${n}`, type: "text", name: `Step ${n} Label`, content: { text: label } }] });
  const progressOnly = {
    id: "root-cc1",
    type: "frame",
    name: "Checkout Page Root",
    children: [
      { id: "nav-cc1", type: "frame", name: "Nav Bar", children: [{ id: "logo-cc1", type: "text", name: "Logo", content: { text: "GROVE & GRIND" } }, { id: "secure-cc1", type: "text", name: "Step Indicator", content: { text: "Secure Checkout" } }] },
      { id: "progress-cc1", type: "frame", name: "Progress Bar", children: [step(1, "Cart"), step(2, "Shipping"), step(3, "Payment")] },
    ],
  } as unknown as DesignNode;
  assert.ok(emptyBodyReason(progressOnly, "page"), "a header over a progress bar is an empty body, even as a single page");
  assert.ok(emptyBodyReason(progressOnly, "screen"), "a header over a progress bar is an empty screen");

  // A first answer cut at the token cap is retried compact, even when what it finished has a body.
  reset({});
  const full = screenTree("Checkout", true) as { children: unknown[] };
  const cutAfterHeader = JSON.stringify({ ...full, children: [full.children[0], { ...(full.children[1] as object), name: "Order Summary" }] }).replace(/\]\}$/, "");
  singlePageReplies = [{ cut: cutAfterHeader }, JSON.stringify(screenTree("Checkout", true))];
  const third = await generateV6DesignVariants({ prompt: "A checkout page for a coffee shop", tokens: defaultDesignTokens(), siteName: "Grounds", referenceUrls: [], fidelityMode: "balanced", deadlineAtMs: Date.now() + 270_000 } as any);
  assert.ok(third.ok && (third as any).v6Debug?.baseRetried === true, "a cut-off first answer is retried");
  assert.ok(singlePageRetryNotes.some((note) => /ran past the output limit/.test(note)), "told to be compact");

  // The retry fails: the sections the first answer finished still ship.
  reset({});
  singlePageReplies = [{ cut: cutAfterHeader }, "{\"id\": \"root\", oops"];
  const fourth = await generateV6DesignVariants({ prompt: "A checkout page for a coffee shop", tokens: defaultDesignTokens(), siteName: "Grounds", referenceUrls: [], fidelityMode: "balanced", deadlineAtMs: Date.now() + 270_000 } as any);
  singlePageReplies = null;
  const kept = fourth.ok ? (fourth.variants?.[0]?.pageTree as DesignNode | undefined) : undefined;
  assert.ok(kept && JSON.stringify(kept).includes("Order Summary"), `a failed retry keeps the recovered sections (${fourth.ok ? "" : fourth.v6Failure?.message})`);
  console.log("[proof] 8c. single page: a progress-bar-only page (CC-1) is empty; a cut-off answer is retried compact, its sections kept if the retry fails");
}

/** A page with a shell around it: `body` is what the page shows outside the header. */
function shellPage(name: string, shell: DesignNode, body: DesignNode[]): DesignNode {
  return {
    id: `root-${name}`,
    type: "frame",
    name: `${name} Page`,
    style: { display: "flex", flexDirection: "column", width: 1440, minHeight: 900, background: "#FAFAF8" },
    children: [shell, { id: `main-${name}`, type: "frame", name: "Main", style: { display: "flex", flexDirection: "column", gap: 16 }, children: body }],
  };
}

const text = (id: string, value: string, fontSize = 16): DesignNode => ({ id, type: "text", name: id, style: { fontSize }, content: { text: value } });
const field = (id: string, label: string): DesignNode => ({ id, type: "frame", name: `${label} Field`, style: { display: "flex", flexDirection: "column", gap: 4 }, children: [text(`${id}-label`, label, 14), { id: `${id}-box`, type: "frame", name: "Input", style: { height: 40, borderWidth: 1, borderColor: "#E5E5E0" } }] });
const navBar = (): DesignNode => ({ id: "nav", type: "frame", name: "Nav", style: { display: "flex" }, children: [text("brand", "Lumen"), text("nav-about", "About")] });

/** Sparse single pages are valid pages (review of PR 42: a 404 and a coming-soon page failed generation). */
const SPARSE_PAGES: Record<string, DesignNode> = {
  "404": shellPage("NotFound", header(), [text("nf-title", "Page not found", 48), { id: "nf-home", type: "button", name: "Go home", style: { background: "#1A1A1A", foreground: "#FFFFFF" }, content: { text: "Go home" } }]),
  "coming-soon": shellPage("ComingSoon", navBar(), [text("cs-title", "Something new is brewing", 56), text("cs-sub", "We open this spring.")]),
  "sign-in": shellPage("SignIn", header(), [field("email", "Email"), field("password", "Password"), { id: "si-submit", type: "button", name: "Sign in", style: { background: "#1A1A1A", foreground: "#FFFFFF" }, content: { text: "Sign in" } }]),
};

async function testSparsePages() {
  const { generateV6DesignVariants } = await import("../lib/canvas/generate-design-core");
  const { defaultDesignTokens } = await import("../lib/agent/default-design-tokens");
  const generate = (prompt: string) => generateV6DesignVariants({ prompt, tokens: defaultDesignTokens(), siteName: "Lumen", referenceUrls: [], fidelityMode: "balanced", deadlineAtMs: Date.now() + 270_000 } as any);

  for (const [name, page] of Object.entries(SPARSE_PAGES)) {
    assert.equal(emptyBodyReason(page, "page"), null, `${name}: a valid single page`);
    const scan = runChecks({ tree: page, breakpoint: "desktop" }, ["empty-body"]);
    assert.equal(scan.counts.error, 0, `${name}: no error in the verification strip (${scan.issues.map((i) => i.message).join("; ")})`);

    reset({});
    const notesBefore = singlePageRetryNotes.length;
    singlePageReplies = [JSON.stringify(page)];
    const result = await generate(`A ${name} page for a small studio`);
    singlePageReplies = null;
    assert.ok(result.ok && result.variants?.[0]?.pageTree, `${name}: generation ships (${result.ok ? "" : result.v6Failure?.message})`);
    assert.notEqual((result as any).v6Debug?.baseRetried, true, `${name}: the first answer is kept, not retried`);
    assert.equal(singlePageRetryNotes.length, notesBefore, `${name}: no retry note`);

    const store = createMemoryRunStore(new Map());
    const deps = createEngineDeps({
      auth: {},
      projectId: input.projectId,
      store,
      overrides: { ...overrides(), generateScreen: async () => ({ ok: true, siteName: "Lumen", generationResult: "v6", v6Debug: {} as any, variants: [{ id: "base", name: "Base", description: "", strategy: "safe", pageTree: page } as any] }) },
    });
    const pageInput: EngineInput = { ...input, mode: "screen" };
    const runId = await store.create({ projectId: input.projectId, kind: "screen", input: pageInput as any, stepKeys: [...ENGINE_STEPS] });
    const outcome = await executePipeline({ runId, input: pageInput, deps });
    assert.equal(outcome.status, "complete", `${name}: the engine's verify step passes it (${outcome.error ?? ""})`);
    const strip = scan.issues.map((i) => `${i.severity}: ${i.message}`).join("; ") || "no issue";
    console.log(`[proof] 9. ${name}: ships as a single page on the first answer; strip: ${strip}`);
  }
  // The same sparse body is not enough for a screen in a set (the screen rule).
  assert.ok(emptyBodyReason(SPARSE_PAGES["404"]!, "screen"), "a 404-sized body is still empty for a screen in a set");

  // A single page that is only a header is still rejected and retried with the reason.
  const headerOnly = shellPage("HeaderOnly", header(), []);
  assert.match(emptyBodyReason(headerOnly, "page") ?? "", /body is empty \(0 content nodes/);
  assert.equal(runChecks({ tree: headerOnly, breakpoint: "desktop" }, ["empty-body"]).counts.error, 1, "a header over nothing is an error in the strip");

  // An answer cut at the token cap is held to the screen rule. Cut after the header: chrome only.
  const warnings: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
    realWarn(...args);
  };
  const full = JSON.stringify(screenTree("Checkout", true));
  const cutAfterHeader = full.slice(0, full.indexOf(',{"id":"main-Checkout"'));
  reset({});
  let notesBefore = singlePageRetryNotes.length;
  singlePageReplies = [{ cut: cutAfterHeader }, JSON.stringify(screenTree("Checkout", true))];
  const retried = await generate("A checkout page for a coffee shop");
  singlePageReplies = null;
  assert.ok(retried.ok && (retried as any).v6Debug?.baseRetried === true, "a cut-off answer repaired to chrome only is retried");
  assert.ok(warnings.some((w) => /Base answer unusable \(Empty body \(truncated\): the screen body is empty \(0 content nodes/.test(w)), "rejected as an empty body");
  assert.ok(singlePageRetryNotes.slice(notesBefore).some((note) => /ran past the output limit/.test(note)), "the retry is told why: it was cut off, keep it compact");

  // Cut after the body's first heading: one content node passes the page rule but not a cut-off answer's.
  const cutAfterHeading = full.slice(0, full.indexOf(',{"id":"p-Checkout"'));
  reset({});
  notesBefore = singlePageRetryNotes.length;
  singlePageReplies = [{ cut: cutAfterHeading }, "{\"id\": \"root\", oops"];
  const failed = await generate("A checkout page for a coffee shop");
  singlePageReplies = null;
  console.warn = realWarn;
  assert.ok(warnings.some((w) => /Empty body \(truncated\): the screen body is empty \(1 content node /.test(w)), "a cut-off answer with one body node is rejected as empty");
  assert.ok(singlePageRetryNotes.slice(notesBefore).some((note) => /ran past the output limit/.test(note)), "and retried compact");
  assert.equal(failed.ok, false, "and is not kept as the fallback when the retry fails");
  console.log("[proof] 9b. a header-only page is still empty as a single page (error in the strip); a cut-off answer repaired to chrome only (or one heading) is rejected and retried with the reason");
}

/**
 * The server's own hand-off and the editor's 20 s pickup can both read the token before either
 * claims it. The claim is one atomic check-and-write in the store, so exactly one wins.
 */
async function testConcurrentClaims() {
  reset({});
  const store = createMemoryRunStore(new Map());
  const deps = createEngineDeps({ auth: {}, projectId: input.projectId, store, overrides: overrides() });
  const runId = await store.create({ projectId: input.projectId, kind: "screen-set", input: input as any, stepKeys: [...ENGINE_STEPS] });
  let token = "";
  await executePipeline({ runId, input, deps, continueRun: async (next) => void (token = next) });
  const [server, editor] = await Promise.all([store.get(runId), store.get(runId)]);
  assert.ok(token && pendingContinuation(server!)?.token === token && pendingContinuation(editor!)?.token === token, "both invocations read the pending token");
  const claims = await Promise.all([store.claimContinuation(runId, token), store.claimContinuation(runId, token)]);
  assert.equal(claims.filter(Boolean).length, 1, `exactly one of two concurrent claims wins (${claims.join(", ")})`);
  const claimed = (await store.get(runId))!;
  assert.equal(pendingContinuation(claimed), null, "the token is consumed");
  assert.ok(typeof (claimed.steps.find((step) => step.key === "generate")!.checkpoint as { json?: string }).json === "string", "the saved progress is kept");

  // Convex: the claim is the generationRuns.claimContinuation mutation, one transaction. It reads
  // the run, applies stepsWithTokenClaimed and patches; Convex serializes concurrent mutations on the
  // run, so the second sees the token gone. (Importing convex/ here needs @convex-dev/auth's server
  // build, which tsx cannot load; the shared check-and-clear is run directly.)
  const runStore = readFileSync("lib/engine/run-store.ts", "utf8");
  assert.match(runStore, /claimContinuation: \(runId, token\) =>\s*withClient\(\(client\) =>\s*client\.mutation\(api\.generationRuns\.claimContinuation,/, "the Convex store claims with one mutation");
  const mutation = readFileSync("convex/generationRuns.ts", "utf8").match(/export const claimContinuation = mutation\(\{[\s\S]*?\n\}\);/)?.[0] ?? "";
  assert.match(mutation, /ctx\.db\.get\(args\.runId\)[\s\S]*stepsWithTokenClaimed\(run, args\.token, time\)[\s\S]*if \(!steps\) return false;[\s\S]*ctx\.db\.patch\(args\.runId, \{ steps, updatedAt: time \}\)/, "the mutation checks and clears the token in one handler");
  let doc = { status: "running", steps: structuredClone(server!.steps) };
  const serialized: boolean[] = [];
  for (const attempt of ["not-the-token", token, token]) {
    const steps = stepsWithTokenClaimed(doc, attempt, Date.now());
    serialized.push(Boolean(steps));
    if (steps) doc = { ...doc, steps };
  }
  assert.deepEqual(serialized, [false, true, false], "a wrong token is refused; of two serialized claims the first wins");
  assert.equal(pendingContinuation(doc), null);
  console.log(`[proof] 2b. two concurrent claims of one token: ${claims.filter(Boolean).length} winner (memory store); the Convex mutation's check-and-clear, serialized: ${serialized.slice(1).join(" then ")}`);
}

function testTruncationRetry() {
  // The repair keeps everything up to the last complete value; the old one assumed a cut inside a string.
  const pretty = JSON.stringify(screenTree("Members", true), null, 2);
  for (const fraction of [0.4, 0.6, 0.8, 0.95]) {
    const recovered = tryRecoverTruncatedJSON(pretty.slice(0, Math.floor(pretty.length * fraction)));
    assert.ok(recovered && (JSON.parse(recovered) as { id: string }).id === "root-Members", `a pretty tree cut at ${fraction} is repaired`);
  }
  assert.match(retryNoteFor("Truncated and recovery failed"), /ran past the output limit[\s\S]*at most 5 rows/, "a cut-off tree is retried compact");
  assert.match(retryNoteFor("invalid tree (no root)"), /was rejected: invalid tree/);
  assert.equal(retryNoteFor(undefined), "");
  assert.ok(!calls.some((c) => c.endsWith(":no-row-cap")), "every screen prompt caps table rows");
  console.log("[proof] 3b. truncated screens retry with a compact-tree note; every screen prompt caps rows (QA: a members table hit the 16k output cap twice)");
}

function testIdleWait() {
  const client = readFileSync("lib/engine/client.ts", "utf8");
  assert.match(client, /RUN_IDLE_MS/, "the editor waits on an idle timer");
  assert.match(client, /run\.updatedAt !== lastUpdatedAt/, "every row change resets the timer");
  const qa = readFileSync("scripts/qa/editor.ts", "utf8");
  assert.match(qa, /run\.status === "partial"/, "QA/benchmark stop polling on partial runs");
  console.log("[proof] 6. the editor and benchmark wait while the row keeps changing");
}

async function main() {
  await testContinuationCompletes();
  await testMissingScreenReported();
  await testConcurrentClaims();
  await testWithoutContinuation();
  await testVerifyRejectsEmptyBody();
  await testRefusedHandoffWaitsForTheEditor();
  await testSinglePageBaseRetry();
  await testSparsePages();
  testTruncationRetry();
  testIdleWait();
  console.log("screen-set-continuation proof passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
