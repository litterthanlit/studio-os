"use client";

import { useState } from "react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { mcpResourceUrl } from "@/lib/oauth/paths";
import { ConsentMessage, ConsentShell } from "../authorize/ConsentCard";

export function Pair({ requestId }: { requestId: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const request = useQuery(api.oauth.pairInfo, isAuthenticated ? { requestId } : "skip");
  const projects = useQuery(api.projects.listMine, isAuthenticated ? {} : "skip");
  const decide = useMutation(api.oauth.decidePair);
  const [project, select] = useState("");
  const [confirmation, setCode] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = projects?.find(p => p._id === project && p.status === "active");
  const next = "/oauth/pair?request=" + requestId;

  async function submit(allow: boolean) {
    if (busy || (allow && !selected)) return;
    setBusy(true);
    setError("");
    try {
      const status = await decide({
        requestId: requestId as Id<"oauthPairings">,
        resource: mcpResourceUrl(location.origin),
        decision: allow && selected ? { projectId: selected._id, confirmation } : "deny",
      });
      if (status === "mismatch") setError("That code didn’t match. Check your agent’s message.");
      else setResult(status);
    } catch {
      setError("Studio couldn’t confirm the request. Check your sign-in and try again.");
    } finally { setBusy(false); }
  }

  if (isLoading) return <ConsentMessage title="Checking your sign-in…" body="" />;
  if (!isAuthenticated) return <ConsentShell>
    <a className="text-accent-text" href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in to review this request</a>
  </ConsentShell>;
  if (result === "approved") return <ConsentShell>
    <h1 className="text-[20px] font-medium" role="status">Access approved</h1>
    <p className="my-4 text-[14px]">Return to your chat to confirm the connection. You can revoke access in Settings.</p>
    {selected && "cloudEligible" in selected && selected.cloudEligible === true && <a className="text-accent-text" href={"/cloud?projectId=" + project}>Open {selected.name}</a>}
  </ConsentShell>;
  if (result || (!busy && (request === null || (request && request.resource !== mcpResourceUrl(location.origin)))))
    return <ConsentMessage title="Request closed" body="If you still want to connect, start a new request in your chat." />;
  if (!request || !projects) return <ConsentMessage title="Checking the request…" body="" />;

  return <ConsentShell>
    <form className="grid gap-4 text-[14px]" onSubmit={e => { e.preventDefault(); void submit(true); }}>
      <h1 className="text-[21px] font-medium">Connect a cloud agent</h1>
      <p className="break-words">The remote client identifies itself as <strong>{request.name}</strong>. Only continue if you started this connection in your own chat.</p>
      <label className="grid gap-1.5">Code from your chat
        <input required autoComplete="off" value={confirmation} spellCheck={false} disabled={busy}
          className="min-h-11 rounded-panel bg-bg-input px-3 font-mono tracking-widest"
          onChange={e => setCode(e.target.value.toUpperCase().replace(/[\s-]/g, "").slice(0, 8))} />
      </label>
      <label className="grid min-w-0 gap-1.5">Project
        <select required disabled={busy} value={project} onChange={e => select(e.target.value)}
          className="min-h-11 w-full rounded-panel bg-bg-input px-3">
          <option value="">Choose one project</option>
          {projects.filter(p => p.status === "active").map(p => <option key={p._id} value={p._id}>{p.name} · {p.slug}</option>)}
        </select>
      </label>
      <p className="text-[13px] text-text-secondary">The agent can read connected source, edit designs and generate options in this project. You control startup and approval. Revoke access in Settings.</p>
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void submit(false)} className="min-h-11 flex-1">Deny</button>
        <button type="submit" className="min-h-11 flex-1 rounded-panel bg-button-primary-bg text-button-primary-text disabled:opacity-50"
          disabled={busy || !selected || !/^[A-F0-9]{8}$/.test(confirmation)}>Allow access</button>
      </div>
    </form>
  </ConsentShell>;
}
