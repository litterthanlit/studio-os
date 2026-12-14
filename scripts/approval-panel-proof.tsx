/** Mount the real Convex hooks. Mocking useQueries hides subscription render loops. */
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import React from "react";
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
  const client = {
    watchQuery(query: FunctionReference<"query">, args: { projectId?: string }) {
      return {
        onUpdate: () => () => {},
        localQueryResult() {
          if (getFunctionName(query) === "embedSessions:currentScope") return null;
          assert.equal(getFunctionName(query), "approvals:history");
          if (args.projectId === "viewer") throw new Error("Forbidden");
          return [{ approvalId: "id", optionId: args.projectId, approvalHash: "abcdef123", current: true }];
        },
      };
    },
  } as unknown as ConvexReactClient;
  try {
    for (const id of ["first", "first", "second", "viewer"]) {
      flushSync(() => root.render(
        <ConvexProvider client={client}>
          <ApprovalPanel projectId={id as Id<"projects">} direction={null} selection={null} />
        </ConvexProvider>,
      ));
      if (error) throw error;
      if (id === "viewer") assert.equal(mount.textContent, "");
      else assert.ok(mount.textContent?.includes(id + " · abcdef12"));
    }
    console.log("Approval history survives rerenders, project switches and denied reads.");
  } finally {
    root.unmount();
    await window.happyDOM.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
