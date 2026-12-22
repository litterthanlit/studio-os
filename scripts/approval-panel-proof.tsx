/** Mount the real Convex hooks. Mocking useQueries hides subscription render loops. */
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import React, { act } from "react";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { ApprovalPanel } from "../app/canvas-v1/components/ApprovalPanel";
import { CanvasContext } from "../lib/canvas/canvas-context";
import type { AgentDirection } from "../lib/canvas/unified-canvas-state";

async function main() {
  const window = new Window();
  Object.assign(globalThis, {
    MutationObserver: window.MutationObserver, Element: window.Element, window, document: window.document, requestAnimationFrame: window.requestAnimationFrame.bind(window),
  });
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const mount = document.createElement("div");
  document.body.append(mount);
  let error: unknown;
  const root = createRoot(mount, { onUncaughtError: e => { error = e; } });
  const grants: unknown[] = [];
  const accepted: unknown[] = [];
  const discarded: unknown[] = [];
  const subscribers = new Set<() => void>();
  const sent: Array<{ type: string; directionId: string; message: { text: string } }> = [];
  let extra: Record<string, unknown> = {};
  const direction = { id: "thread", prompt: "Invoices", status: "picked", messages: [] } as unknown as AgentDirection;
  const canvas = {
    state: { items: [], agentDirections: [direction] },
    dispatch: (action: (typeof sent)[number]) => {
      sent.push(action);
      direction.messages = [...direction.messages!, action.message as never];
    },
  } as unknown as React.ContextType<typeof CanvasContext>;
  const client = {
    async action(fn: FunctionReference<"action">, args: { projectId: string }) {
      assert.equal(getFunctionName(fn), "captures:read");
      if (args.projectId === "reviewed") return new ArrayBuffer(8);
      throw new Error("Missing image");
    },
    async mutation(fn: FunctionReference<"mutation">, args: unknown) {
      if (getFunctionName(fn) === "approvals:acceptDifferences") return void accepted.push(args);
      if (getFunctionName(fn) === "captures:remove") {
        discarded.push(args);
        extra = {};
        for (const update of subscribers) update();
        return;
      }
      assert.equal(getFunctionName(fn), "approvals:shareTarget");
      grants.push(args);
    },
    watchQuery(query: FunctionReference<"query">, args: { projectId?: string }) {
      return {
        onUpdate(update: () => void) {
          subscribers.add(update);
          return () => subscribers.delete(update);
        },
        localQueryResult() {
          if (getFunctionName(query) === "embedSessions:currentScope") return null;
          if (getFunctionName(query) === "approvals:reviewHistory") return [];
          if (getFunctionName(query) === "captures:destination") return "Test";
          if (getFunctionName(query) === "approvals:targetConnections") return {
            sharedWith: "one", connections: [{ id: "one", label: "Agent" }, { id: "two", label: "Other" }],
          };
          assert.equal(getFunctionName(query), "approvals:history");
          if (args.projectId === "viewer") throw new Error("Forbidden");
          return [{
            approvalId: "id", targetCaptureId: "target", optionId: args.projectId, approvalHash: "abcdef123", current: true,
            directionId: "thread", acknowledgedAt: 1, approvedAt: 1, expectedRevision: 1,
            metadata: { width: 1440, height: 900, scrollX: 0, scrollY: 0, stateKey: "state" },
            ...(args.projectId === "reviewed" ? extra : {}),
          }];
        },
      };
    },
  } as unknown as ConvexReactClient;
  const panel = (projectId: string, key?: string) => (
    <ConvexProvider client={client} key={key}>
      <CanvasContext.Provider value={canvas}>
        <ApprovalPanel projectId={projectId as Id<"projects">} direction={null} selection={null} />
      </CanvasContext.Provider>
    </ConvexProvider>
  );
  try {
    for (const id of ["first", "first", "second", "viewer", "owner"]) {
      flushSync(() => root.render(panel(id)));
      if (error) throw error;
      if (id === "viewer") assert.equal(mount.textContent, "");
      else assert.ok(mount.textContent?.includes(`${id} · Approved`));
    }
    const button = (label: string) => {
      const match = Array.from(mount.querySelectorAll("button")).find(b => b.textContent === label);
      assert.ok(match, label);
      return match;
    };
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await act(async () => button("Open").click());
    if (error) throw error;
    assert.match(mount.textContent!, /Your pick is unavailable/);
    assert.match(mount.textContent!, /shared with Agent/);
    assert.equal(mount.querySelector("select"), null, "cannot switch access without target");
    await act(async () => button("Revoke access").click());
    assert.deepEqual(grants, [{
      projectId: "owner", approvalId: "id", approvalHash: "abcdef123", expectedConnectionId: "one",
    }]);

    // Reopen the window for one saved state at a time.
    async function open(fields: typeof extra) {
      extra = fields;
      for (const id of ["owner", "reviewed"]) {
        await act(async () => root.render(panel(id, id + JSON.stringify(fields))));
      }
      await act(async () => button("Open").click());
      if (error) throw error;
    }
    const label = "Looks right";
    const offered = () => Array.from(mount.querySelectorAll("button")).some(b => b.textContent === label);
    const load = async (picture: "built" | "pick") => act(async () => {
      const image = mount.querySelector(`img[data-picture="${picture}"]`);
      assert.ok(image, picture);
      image.dispatchEvent(new window.Event("load") as unknown as Event);
    });
    const differs = { verdict: "inconclusive", reason: "Differs", reviewedAt: 1 };
    const acceptance = { acceptedBy: "user", acceptedAt: 2, reason: "Softer shadow" };
    const linked = { implementationCaptureId: "result" };
    for (const [why, fields, text] of [
      ["before there is a result", {}, /Your agent is building this/],
      ["for an exact match", { ...linked, latestReview: { ...differs, verdict: "pass" }, verifiedAt: 1 }, /matches your pick exactly/],
      ["twice", { ...linked, latestReview: { ...differs, acceptance } }, /You said it looks right on .* · Softer shadow/],
      ["again before the check", { ...linked, uncheckedAcceptance: acceptance }, /Your agent still has to run the check/],
      ["on a superseded version", { ...linked, latestReview: differs, current: false }, /You approved a newer version/],
    ] as const) {
      await open(fields);
      assert.ok(!offered(), `no answer ${why}`);
      assert.match(mount.textContent!, text);
      if (why === "twice") {
        assert.match(mount.textContent!, /Check · inconclusive/);
        assert.doesNotMatch(mount.textContent!, /matches your pick exactly/);
      }
    }
    for (const fields of [
      { ...linked, latestReview: differs },
      { ...linked, latestReview: { ...differs, verdict: "fail" } },
      { ...linked },
      { pendingImplementationCaptureId: "result" },
    ]) {
      await open(fields);
      assert.ok(button(label).disabled, "nothing seen yet");
      await load("pick");
      assert.ok(button(label).disabled, "the running result has not been seen");
      await load("built");
      assert.ok(!button(label).disabled);
      await act(async () => button(label).click());
      assert.deepEqual(accepted.pop(), {
        projectId: "reviewed", approvalId: "id", approvalHash: "abcdef123", implementationCaptureId: "result", reason: undefined,
      });
    }

    for (const [fields, removed] of [[linked, 0], [{ pendingImplementationCaptureId: "result" }, 1]] as const) {
      direction.messages = [];
      await open(fields);
      await act(async () => button("Fix it").click());
      await act(async () => button("Send").click());
      assert.equal(discarded.splice(0).length, removed, "a rejected upload is deleted and linked evidence stays");
      const [message, ...rest] = sent.splice(0);
      assert.equal(rest.length, 0);
      assert.equal(message?.directionId, "thread");
      assert.match(message!.message.text, /Match my pick/);
      assert.equal(accepted.length, 0);
      assert.match(mount.textContent!, /You asked for a fix/);
      assert.ok(!offered());
    }
    // A new thread lists what was chosen before, with the owner's reason, and copies what still stands.
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
    const offers = (name: string) => Array.from(mount.querySelectorAll("button")).some(b => b.textContent === name);
    const list = async (fields: typeof extra) => {
      extra = fields;
      copied = "";
      await act(async () => root.render(panel("reviewed", `list${JSON.stringify(fields)}`)));
      if (error) throw error;
      assert.equal(mount.querySelector("h3")?.textContent, "Past choices");
      if (offers("Copy for your repo")) await act(async () => button("Copy for your repo").click());
      return mount.querySelector("section")!.textContent!;
    };
    const choice = {
      asked: "Make orders easier to scan", screen: "Orders",
      picked: { label: "Option B", title: "Dense table", summary: "One line per order" },
      over: [{ title: "Cards", summary: "One card per order" }],
    };
    const shown = await list({ choice, reason: "Support reads 50 at a time" });
    assert.match(shown, /Dense table · Orders · Approved/);
    assert.match(shown, /Support reads 50 at a time/);
    assert.doesNotMatch(shown, /Option B/, "a letter means nothing outside its thread");
    for (const line of ["## Dense table", "Not chosen: Cards. One card per order", "Why: Support reads 50 at a time"]) assert.ok(copied.includes(line), line);

    assert.match(await list({ choice }), /Dense table/);
    assert.doesNotMatch(copied, /Why:/, "a missing reason stays missing");

    assert.match(await list({ choice, reason: "Old reason", current: false }), /Dense table · Orders · Older version/);
    assert.ok(!offers("Copy for your repo"), "a replaced choice is not one to follow");

    // Approvals saved before choices were kept still have their thread.
    direction.messages = [{
      id: "round", author: "agent", createdAt: "2026-12-01T00:00:00.000Z", text: "", options: [
        { id: "a", label: "Option A", title: "Tabs", summary: "Three tabs" }, { id: "b", label: "Option B", title: "Timeline", summary: "By day" },
      ],
    }] as never;
    assert.match(await list({ optionId: "b", pickedOptionMessageId: "round" }), /Timeline · Approved/);
    assert.match(copied, /Not chosen: Tabs/);
    console.log("The owner can answer only after both pictures load. A fix request accepts nothing.");
    console.log("Approval history survives rerenders, project switches and denied reads.");
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
