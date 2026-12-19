/** Run offline with node --import tsx --test scripts/component-widget.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  isComponentResult,
  matchesComponentInput,
  parseEmbedTicket,
  resolveComponent,
  trackDecision,
} from "../packages/mcp-app-canvas/src/component-session";

const origin = "https://studio.test";
const request = {
  projectId: "project-a",
  decisionId: "decision-a",
  modulePath: "src/Widget.tsx",
  exportName: "Widget",
  baseSha: "a".repeat(40),
  context: { theme: "dark" },
};
const { projectId, decisionId } = request;
const resumeUrl = origin + "/projects/" + projectId + "?decision=" + decisionId;
const ready = { ok: true, projectId, decisionId, resumeUrl, canvasUrl: resumeUrl, decision: request };
const pending = {
  structuredContent: { ok: false, projectId, code: "COMPONENT_PREPARING", phase: "building", retryAfterMs: 5000 },
  _meta: { componentRequest: { ...request, inventory: {}, retryPreparation: true } },
};
function text(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}
const ticket = {
  projectId, decisionId,
  projectSlug: "docs",
  embedUrl: origin + "/embed/canvas?project=docs&host=mcp-app&decision=" + decisionId,
};
const secret = { ticket: "single-use" };
const signal = new AbortController().signal;
const quiet = () => {};

test("component results stay distinct from generic projects and galleries", () => {
  assert.ok(isComponentResult(pending));
  assert.ok(isComponentResult(text(pending.structuredContent)));
  assert.ok(isComponentResult(text({ code: "COMPONENT_PREPARATION_BLOCKED" })));
  assert.ok(isComponentResult(text(ready)));
  assert.equal(isComponentResult({ structuredContent: { projectId, items: [] } }), false);
  assert.equal(isComponentResult(text({ projects: [] })), false);
});

test("polls open_component using the original pinned selection without source or retry flags", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[] = [];
  const notes: string[] = [];
  const result = resolveComponent(pending, origin, {
    async callServerTool(call) {
      calls.push(call);
      return text(calls.length === 1 ? pending.structuredContent : ready);
    },
  }, signal, (note) => notes.push(note));
  t.mock.timers.tick(4999);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  t.mock.timers.tick(5000);
  assert.deepEqual(await result, { projectId, decisionId, name: "Widget", resumeUrl });
  assert.deepEqual(calls, Array(2).fill({ name: "open_component", arguments: request }));
  assert.match(notes[0], /Building/);
});

test("a missing bridge, unavailable metadata or a mismatched project stops without any call", async () => {
  const app = { async callServerTool(): Promise<never> { throw new Error("Unexpected call"); } };
  assert.equal(await resolveComponent(pending, origin, null, signal, quiet), null);
  assert.equal(await resolveComponent(text(pending.structuredContent), origin, app, signal, quiet), null);
  const mismatch = { ...pending, _meta: { componentRequest: { ...request, projectId: "other" } } };
  assert.equal(await resolveComponent(mismatch, origin, app, signal, quiet), null);
  assert.equal((await resolveComponent(text(ready), origin, null, signal, quiet))?.resumeUrl, resumeUrl);
});

test("cancellation prevents delayed or in-flight polls from opening an old decision", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const inFlight of [false, true]) {
    const controller = new AbortController();
    let called = false;
    const result = resolveComponent(pending, origin, {
      async callServerTool() {
        called = true;
        await setImmediate();
        return text(ready);
      },
    }, controller.signal, quiet);
    if (inFlight) {
      t.mock.timers.tick(5000);
      await Promise.resolve();
    }
    controller.abort();
    t.mock.timers.tick(60_000);
    await assert.rejects(result, { name: "AbortError" });
    assert.equal(called, inFlight);
  }
});

test("stale revision or a different decision in one project cannot replace the original", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const changed of [{ baseSha: "b".repeat(40) }, { decisionId: "other" }, { modulePath: "Other.tsx" }]) {
    const result = resolveComponent(pending, origin, {
      async callServerTool() { return text({ ...ready, decision: { ...request, ...changed } }); },
    }, signal, quiet);
    t.mock.timers.tick(5000);
    assert.equal(await result, null);
  }
});

test("an editor fallback must match the authoritative origin, project and decision", async () => {
  for (const url of [
    resumeUrl.replace(origin, "https://other.invalid"), resumeUrl + "&decision=stale",
    resumeUrl.replace(projectId, "another"), resumeUrl.replace(decisionId, "another"),
    origin + "/home",
  ]) {
    assert.equal(await resolveComponent(text({ ...ready, resumeUrl: url, canvasUrl: url }), origin, null, signal, quiet), null);
  }
});

test("credentials must come from widget metadata and target the exact component iframe", () => {
  const parse = (data: object) => parseEmbedTicket({ ...text(data), _meta: secret }, origin, projectId, decisionId);
  assert.equal(parse(ticket)?.ticket, secret.ticket);
  assert.equal(parseEmbedTicket({ structuredContent: ticket, _meta: secret }, origin, projectId, decisionId)?.project, "docs");
  assert.equal(parseEmbedTicket(text({ ...ticket, ...secret }), origin, projectId, decisionId), null);
  for (const url of [
    ticket.embedUrl.replace(origin, "https://other.invalid"), ticket.embedUrl + "&decision=wrong",
    ticket.embedUrl + "&ticket=unsafe", ticket.embedUrl.replace("docs", "other"),
    ticket.embedUrl.replace("mcp-app", "other"), ticket.embedUrl.replace(decisionId, "other"),
    ticket.embedUrl.replace("/embed/canvas", "/home"),
  ]) assert.equal(parse({ ...ticket, embedUrl: url }), null);
  for (const mismatch of [{ decisionId: "other" }, { projectId: "other" }, { expiresAt: 1 }]) {
    assert.equal(parse({ ...ticket, ...mismatch }), null);
  }
  const generic = { projectId, embedUrl: origin + "/embed/canvas?project=" + projectId + "&host=mcp-app&item=hero" };
  assert.equal(parseEmbedTicket({ ...text(generic), _meta: secret }, origin, projectId)?.ticket, secret.ticket);
});

test("model context receives only an exact decision pointer and increasing confirmed revisions", () => {
  const updates: unknown[] = [];
  const save = trackDecision({
    getHostCapabilities: () => ({ updateModelContext: {} }),
    async updateModelContext(context) {
      updates.push(context);
      return {};
    },
  }, { projectId, decisionId, resumeUrl, name: "untrusted label", revision: 3 });
  const saved = { type: "studio-os:component-saved", projectId, decisionId, revision: 4, title: "untrusted title" };
  for (const other of [
    { type: "unrelated" }, { projectId: "other" }, { decisionId: "other" },
    { revision: 2 }, { revision: 3 }, { revision: 4.1 }, { revision: "4" },
  ]) save({ ...saved, ...other });
  assert.equal(updates.length, 1);
  save(saved);
  save(saved);
  assert.deepEqual(updates, [3, 4].map(revision => ({
    content: [{ type: "text", text: `Studio OS projectId=${projectId} decisionId=${decisionId} revision=${revision}. Call open_component with these IDs to refresh the decision before editing.` }],
  })));
});

test("an explicit decision switch cannot consume the previous result in the same project", () => {
  const selected = { projectId, decisionId };
  const replaced = { projectId, decisionId: "decision-b" };
  assert.ok(matchesComponentInput(text(ready), selected));
  assert.ok(matchesComponentInput(pending, selected));
  assert.ok(!matchesComponentInput(text(ready), replaced));
  assert.ok(!matchesComponentInput(pending, replaced));
});
