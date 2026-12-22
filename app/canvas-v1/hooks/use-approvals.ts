import * as React from "react";
import { useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

export type Approval = FunctionReturnType<typeof api.approvals.history>[number];

const noQueries = {};

/** The owner's approvals, newest first. "denied" for a viewer or an embedded session. */
export function useApprovals(projectId: Id<"projects">): Approval[] | "denied" | undefined {
  const scope = useQuery(api.embedSessions.currentScope, {});
  // A read-only viewer may open the canvas without access to the owner's private history.
  // useQueries returns the authorization error as a value, keeping the thread usable.
  // Convex subscribes by request identity, including when there are no queries.
  const unscoped = scope === null;
  const history = React.useMemo(
    () => ({ history: { query: api.approvals.history, args: { projectId } } }),
    [projectId],
  );
  const approvals: Approval[] | Error | undefined = useQueries(unscoped ? history : noQueries).history;
  return scope || approvals instanceof Error ? "denied" : approvals;
}
