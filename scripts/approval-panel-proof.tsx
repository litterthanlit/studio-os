/** Mount the real Convex hooks. Mocking useQueries hides subscription render loops. */
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import React, { act } from "react";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { ApprovalPanel } from "../app/canvas-v1/components/ApprovalPanel";

async function main() {
  const window = new Window();
  Object.assign(globalThis, { window, document: window.document });
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const mount = document.createElement("div");
  let error: unknown;
  const root = createRoot(mount, { onUncaughtError: e => { error = e; } });
  const grants: unknown[] = [];
  const client = {
    async action(fn: FunctionReference<"action">) {
      assert.equal(getFunctionName(fn), "captures:read");
      throw new Error("Missing image");
    },
    async mutation(fn: FunctionReference<"mutation">, args: unknown) {
      assert.equal(getFunctionName(fn), "approvals:shareTarget");
      grants.push(args);
    },
    watchQuery(query: FunctionReference<"query">, args: { projectId?: string }) {
      return {
        onUpdate: () => () => {},
        localQueryResult() {
          if (getFunctionName(query) === "embedSessions:currentScope") return null;
          if (getFunctionName(query) === "approvals:reviewHistory") return [];
          if (getFunctionName(query) === "captures:destination") return "Test";
          if (getFunctionName(query) === "approvals:targetConnections") return {
            sharedWith: "one", connections: [{ id: "one", label: "Agent" }, { id: "two", label: "Other" }],
          };
          assert.equal(getFunctionName(query), "approvals:history");
          if (args.projectId === "viewer") throw new Error("Forbidden");
          return [{ approvalId: "id", targetCaptureId: "target", metadata: {}, optionId: args.projectId, approvalHash: "abcdef123", current: true }];
        },
      };
    },
  } as unknown as ConvexReactClient;
  try {
    for (const id of ["first", "first", "second", "viewer", "owner"]) {
      flushSync(() => root.render(
        <ConvexProvider client={client}>
          <ApprovalPanel projectId={id as Id<"projects">} direction={null} selection={null} />
        </ConvexProvider>,
      ));
      if (error) throw error;
      if (id === "viewer") assert.equal(mount.textContent, "");
      else assert.ok(mount.textContent?.includes(id + " · abcdef12"));
    }
    const button = (label: string) => {
      const match = Array.from(mount.querySelectorAll("button")).find(b => b.textContent === label);
      assert.ok(match, label);
      return match;
    };
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await act(async () => button("View approval").click());
    if (error) throw error;
    assert.match(mount.textContent!, /Approved target unavailable/);
    assert.match(mount.textContent!, /shared with Agent/);
    assert.equal(mount.querySelector("select"), null, "cannot switch access without target");
    await act(async () => button("Revoke access").click());
    assert.deepEqual(grants, [{
      projectId: "owner", approvalId: "id", approvalHash: "abcdef123", expectedConnectionId: "one",
    }]);
    console.log("Approval history survives rerenders, project switches and denied reads.");
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
