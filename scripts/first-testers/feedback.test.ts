import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { makeFunctionReference } from "convex/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ProjectData from "../../app/project-data/page";
import { ownerRequest } from "../../app/cloud/editor/request";
import crons from "../../convex/crons";
import { PURGE_BATCH_LIMIT } from "../../convex/maintenance";
import { currentIssue, rememberResponse } from "../../lib/feedback";
import { receiveReport, traceFailure } from "../../lib/feedback-server";
import { feedbackStore } from "./feedback-store";

const origin = "http://localhost:3802";
const privateText = "PRIVATE source, token and address";
const report = { screen: "editor", reason: "failed", error: "conflict" };
const submit = (body: object, referer = origin) => new NextRequest(origin + "/api/feedback", {
  method: "POST", headers: { "content-type": "application/json", origin: referer, "x-real-ip": "127.0.0.5" },
  body: JSON.stringify(body),
});
const allow = async () => ({ configured: true, allowed: true, remaining: 5, retryAfterMs: 0 });

const dataPage = () => renderToStaticMarkup(createElement(ProjectData)).replace(/<[^>]*>/g, " ");

test("the project data page distinguishes local sign-out cleanup, account recovery and queued deletion", () => {
  const text = dataPage();
  assert.match(text, /signing out.*starter canvas/i);
  assert.match(text, /erase[^.]*unsynced canvas edits[^.]*online projects/i);
  assert.match(text, /screen editor[^.]*recovery copy|recovery copy[^.]*screen editor/i);
  assert.match(text, /sign back in.*same account/i);
  assert.match(text, /deletion.*connection/i);
  assert.doesNotMatch(text, /access ends immediately/i);
});

test("a report number locates the actual failure without including request or response content", async t => {
  const logged: string[] = [];
  t.mock.method(console, "info", (line: string) => logged.push(line));
  t.mock.method(console, "error", (line: string) => logged.push(line));
  const ok = traceFailure(Response.json({ source: privateText }), "editor");
  assert.equal(ok.headers.get("x-studio-error-id"), null);
  const failed = traceFailure(Response.json({ error: privateText }, { status: 409 }), "editor");
  const reply = t.mock.method(globalThis, "fetch", async () => failed);
  await assert.rejects(ownerRequest({ action: "keep", value: privateText }, privateText));
  reply.mock.restore();
  const issue = currentIssue("editor");
  assert.equal(issue.error, "conflict");
  assert.equal(issue.trace, failed.headers.get("x-studio-error-id"));
  assert.deepEqual(currentIssue("projects"), { error: "none" });
  const { saved } = feedbackStore(t);
  const result = await receiveReport(submit({ ...report, ...issue }), allow);
  const { id } = await result.json();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await saved(), [{ reportId: id, ...report, trace: issue.trace }]);
  assert.equal(logged.length, 2);
  assert.deepEqual(logged.map(line => JSON.parse(line)), [
    { event: "studio_error", screen: "editor", status: 409, trace: issue.trace },
    { event: "studio_feedback", id, ...report, trace: issue.trace },
  ]);
  assert.doesNotMatch(logged.join(""), /PRIVATE/);
  rememberResponse("editor", new Response(null, { status: 401, headers: { "x-studio-error-id": privateText } }));
  assert.deepEqual(currentIssue("editor"), { error: "access" });
  t.mock.method(Date, "now", () => 10_000_000_000_000);
  assert.deepEqual(currentIssue("editor"), { error: "none" });
});

test("a tester gets a number only after the report is saved", async t => {
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "error", () => {});
  const { http, saved } = feedbackStore(t);
  const refused = async (why: string) => {
    const response = await receiveReport(submit(report), allow);
    assert.equal(response.status, 503, why);
    assert.equal(await response.text(), "", why);
  };
  http.mock.mockImplementationOnce(async () => { throw new TypeError("fetch failed"); });
  await refused("The database can't be reached");
  process.env.CONVEX_INTERNAL_API_SECRET = "";
  await refused("The site has no database key");
  process.env.CONVEX_INTERNAL_API_SECRET = "test-only";
  assert.deepEqual(await saved(), []);
  const numbers = [];
  for (let i = 0; i < 10; i++) numbers.push((await (await receiveReport(submit(report))).json()).id);
  assert.equal((await receiveReport(submit(report))).status, 429);
  assert.deepEqual(await saved(), numbers.map(reportId => ({ reportId, ...report })));
});

test("the scheduled clean-up deletes reports after the time the data page gives", async t => {
  t.mock.method(console, "info", () => {});
  const day = 24 * 3600_000;
  const days = Number(dataPage().match(/deletes reports after (\d+) days/)?.[1]);
  const job = Object.values(crons.crons).find(({ name }) => name.startsWith("feedback:"));
  assert(job && days);
  let now = Date.UTC(2027, 0, 1);
  t.mock.method(Date, "now", () => now);
  const { db, saved } = feedbackStore(t);
  // More than one batch, as after a flood of reports.
  for (let i = 0; i <= PURGE_BATCH_LIMIT; i++) await receiveReport(submit(report), allow);
  now += day;
  const { id } = await (await receiveReport(submit(report), allow)).json();
  const clean = async () => {
    await db.mutation(makeFunctionReference<"mutation">(job.name), {});
    await new Promise(resolve => setTimeout(resolve));
    await db.finishInProgressScheduledFunctions();
    return (await saved()).length;
  };
  now += (days - 1) * day - 1000;
  assert.equal(await clean(), PURGE_BATCH_LIMIT + 2);
  now += 2000;
  assert.equal(await clean(), 1);
  assert.equal((await saved())[0].reportId, id);
  now += day;
  assert.equal(await clean(), 0);
});

test("feedback accepts fixed choices only and never trusts a pasted error, link, name or project", async t => {
  const log = t.mock.method(console, "info", () => {});
  for (const key of ["screen", "reason", "error", "trace", "address", "source", "message", "code", "project"]) {
    const response = await receiveReport(submit({ ...report, [key]: privateText }), allow);
    assert.equal(response.status, 400, key);
    assert.doesNotMatch(await response.text(), /PRIVATE/);
  }
  assert.equal((await receiveReport(submit({ ...report, error: "a".repeat(1500) }), allow)).status, 413);
  assert.equal((await receiveReport(submit(report, "https://other.invalid"), allow)).status, 403);
  const denied = await receiveReport(submit(report), async input => {
    assert.equal(input.subjectKey, "ip:127.0.0.5");
    assert.equal(input.namespace, "feedback");
    assert.equal(input.limit, 10);
    return { configured: true, allowed: false, remaining: 0, retryAfterMs: 5_000 };
  });
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get("retry-after"), "5");
  assert.equal(log.mock.calls.length, 0);
});
