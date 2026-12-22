"use client";

import * as React from "react";
import { useMutation, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

type ApprovalIdentity = {
  projectId: Id<"projects">;
  approvalId: Id<"approvals">;
  approvalHash: string;
};
type Access = FunctionReturnType<typeof api.approvals.targetConnections>;

const noQueries = {};

/** Which connections may read the approved picture, and the owner's way to add one. */
export function useTargetAccess({ projectId, approvalId, approvalHash }: ApprovalIdentity, skip = false) {
  const shareTarget = useMutation(api.approvals.shareTarget);
  // An approval may be superseded or removed in another tab while the window is open.
  const query = React.useMemo(() => ({
    access: { query: api.approvals.targetConnections, args: { projectId, approvalId } },
  }), [projectId, approvalId]);
  const found: Access | Error | undefined = useQueries(skip ? noQueries : query).access;
  const access = found instanceof Error ? undefined : found;
  return {
    access,
    failed: found instanceof Error,
    share: async (connectionId?: string) => {
      await shareTarget({
        projectId, approvalId, approvalHash, expectedConnectionId: access?.sharedWith,
        ...(connectionId ? { connectionId } : {}),
      });
    },
  };
}

export function ApprovalSharing({ targetAvailable, ...identity }: ApprovalIdentity & { targetAvailable: boolean }) {
  const { access, failed, share } = useTargetAccess(identity);
  if (failed) return <p role="alert" className="text-xs text-error">Image access unavailable. Reopen the current approval.</p>;
  if (!access) return <p role="status" className="text-xs">Checking image access…</p>;
  return (
    <SharingControls key={JSON.stringify([identity.projectId, identity.approvalId, identity.approvalHash, access.sharedWith])}
      access={access} share={share} targetAvailable={targetAvailable} />
  );
}

const control = "min-h-8 cursor-pointer px-3 text-xs focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50";

function SharingControls({ access, share, targetAvailable }: {
  access: Access; share: (connectionId?: string) => Promise<void>; targetAvailable: boolean;
}) {
  const [choice, setChoice] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const { connections, sharedWith } = access;
  const current = connections.find((c) => c.id === sharedWith);
  const alternatives = connections.filter((c) => c.id !== sharedWith);
  const selected = alternatives.find((c) => c.id === choice);

  async function changeAccess(connectionId?: string) {
    setSaving(true);
    setFailed(false);
    try {
      await share(connectionId);
      setChoice("");
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset disabled={saving} aria-label="Agent access to the approved image"
      className="editor-group min-w-0 space-y-2 p-3 text-xs text-text-secondary">
      <p role="status" className="break-words font-medium text-text-primary">
        {saving ? "Updating access…" : sharedWith
          ? `Approved image shared with ${current?.label || "an unavailable connection"}`
          : "Approved image private"}
      </p>
      {connections.length || sharedWith ? (
        <p>Every tool using the selected credential can read this target. Use a dedicated token for one agent.
          Before and implementation images stay private.
          Switching or revoking access cannot recall copies the agent already has.</p>
      ) : <p>Connect an agent to this project to share the approved image.</p>}
      <div className="flex flex-wrap gap-2">
        {targetAvailable && alternatives.length > 0 && (
          <>
            <select aria-label="Agent connection" className={`editor-field min-w-0 flex-1 ${control}`}
              value={selected?.id ?? ""} onChange={(e) => { setChoice(e.target.value); setFailed(false); }}>
              <option value="">Choose a connection</option>
              {alternatives.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            <button type="button" className={`editor-ink-button ${control}`} disabled={!selected}
              onClick={() => selected && void changeAccess(selected.id)}>
              {sharedWith ? "Switch access" : "Share target image"}
            </button>
          </>
        )}
        {sharedWith && <button type="button" className={`editor-field ${control}`}
          onClick={() => void changeAccess()}>Revoke access</button>}
      </div>
      {failed && <p role="alert" className="text-error">Could not update access. Check the approval and try again.</p>}
    </fieldset>
  );
}
