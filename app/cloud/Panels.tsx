import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, Cloud, Component, GitPullRequestDraft, Plus, Sparkles, X } from "lucide-react";
import type { CloudPreference, CloudResponse, CloudSession, CloudTarget } from "@/lib/cloud/types";
import type { Send } from "./useCloudSession";

type PanelProps = { session: CloudSession; send: Send; busy: boolean };

export function Launch({ session, send, busy }: PanelProps) {
  const { plan, consented } = session;
  const launch = plan && !consented;
  return <section className="ce-launch ce-panel">
    <Cloud size={24} />
    <h1>{busy ? "Preparing your app…" : launch ? "Run this app in Studio?" : "Open your preview"}</h1>
    <p>{session.repoKey} · {session.baseSha.slice(0, 8)}{session.rootPath && " · " + session.rootPath}</p>
    {launch && <>
      <pre>{[plan.install, plan.command].filter(Boolean).join("\n")}</pre>
      <p>These commands run repository code in an isolated cloud workspace. Your GitHub files stay untouched.</p>
    </>}
    {launch
      ? <button className="ce-primary" data-testid="cloud-consent" disabled={busy}
          onClick={() => send({ action: "consent", digest: plan.digest })}>{plan.install ? "Install & run" : "Run app"}</button>
      : <button className="ce-primary" disabled={busy}
          onClick={() => send({ action: consented ? "render" : "plan" })}>
          {consented ? "Rebuild preview" : "Check startup plan"}</button>}
  </section>;
}

export function Preferences({ session, send, busy }: PanelProps) {
  return <details className="ce-project ce-panel" onBlur={(e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
  }} onKeyDown={(e) => {
    if (e.key === "Escape") {
      e.currentTarget.open = false;
      e.currentTarget.querySelector("summary")?.focus();
    }
  }}>
    <summary>
      <span className="ce-brand" aria-label="Studio OS" role="img" />
      <span className="ce-cut">{session.repoKey.split("/").pop()}</span><ChevronDown size={14} />
    </summary>
    <section className="ce-panel ce-settings">
      <strong>{session.repoKey}</strong>
      <p>{session.rootPath || "Repository root"} · {session.baseSha.slice(0, 8)}</p>
      <label>Open Studio
        <select disabled={busy} value={session.preference} onChange={(e) =>
          send({ action: "preference", preference: e.target.value as CloudPreference })}>
          <option value="visual">For visual work</option>
          <option value="always">Always for this project</option>
          <option value="manual">Only when I ask</option>
        </select>
      </label>
      <label className="ce-row">Reduce motion
        <input type="checkbox" checked={session.reducedMotion} disabled={busy || !session.consented || !!session.draft || !!session.approval}
          onChange={(e) => send({ action: "view", reducedMotion: e.target.checked })} />
      </label>
      <button disabled={busy} onClick={() => send({ action: "dismiss" })}>Skip this time</button>
    </section>
  </details>;
}

export function Confirm({ session, send, busy, target, close }: PanelProps & { target: CloudTarget; close: () => void }) {
  const choices = session.availablePaths;
  const known = target.path && choices.includes(target.path) ? target.path : "";
  const [paths, setPaths] = useState([known || (choices.length === 1 ? choices[0] : "")]);
  const [scope, setScope] = useState<CloudSession["scope"]>("instance");
  if (session.options.length) {
    return <div className="ce-stack">
      <strong>{target.label}</strong>
      <p>Start a new direction for this selection. Your current ideas will stay here.</p>
      <a href={"/cloud?projectId=" + encodeURIComponent(session.projectId)}>Open a new direction</a>
      <button onClick={close}>Back to my ideas</button>
    </div>;
  }
  return <div className="ce-stack">
    <div className="ce-row">
      <Component size={16} /><strong className="ce-cut">{target.label}</strong>
      <button aria-label="Cancel selection" onClick={close}><X size={16} /></button>
    </div>
    <label>Apply to
      <select value={scope} data-testid="cloud-scope" onChange={(e) => setScope(e.target.value as CloudSession["scope"])}>
        <option value="instance">Just this instance</option><option value="component">Shared component</option>
      </select>
    </label>
    <p>{known ? "Check the source before sharing this selection with your agent." : "Check where this lives. Studio couldn’t confirm a source match."}</p>
    {paths.map((path, i) => <div className="ce-row" key={i}>
      <select aria-label={"Source file " + (i + 1)} data-testid={i ? undefined : "cloud-path"} value={path}
        onChange={(e) => setPaths(paths.map((item, index) => i === index ? e.target.value : item))}>
        <option value="">Choose a source file</option>
        {choices.map((file) => <option key={file} disabled={path !== file && paths.includes(file)}>{file}</option>)}
      </select>
      {i > 0 && <button aria-label="Remove file" onClick={() => setPaths(paths.filter((_, n) => n !== i))}><X size={14} /></button>}
    </div>)}
    {paths.length < Math.min(4, choices.length) && <button disabled={paths.includes("")} onClick={() => setPaths([...paths, ""])}>
      <Plus size={14} /> Add file
    </button>}
    {!choices.length && <p>No editable source files were found for this app.</p>}
    <button className="ce-primary" data-testid="cloud-confirm" disabled={busy || paths.includes("")}
      onClick={async () => {
        if (await send({ action: "select", selector: target.selector, paths, scope })) close();
      }}>Confirm selection</button>
  </div>;
}

export function Note({ send, busy, session }: PanelProps) {
  const [text, setText] = useState("");
  return <div className="ce-compose">
    {session.notes.length > 0 && <details>
      <summary className="ce-cut">Saved for your agent · {session.notes.length}</summary>
      {session.notes.map((note, i) => <p key={i}>{note}</p>)}
    </details>}
    <form className="ce-panel ce-row" onSubmit={async (e) => {
      e.preventDefault();
      if (text.trim() && await send({ action: "note", text })) setText("");
    }}>
      <Sparkles size={18} />
      <input aria-label="Note for your agent" placeholder="Leave a note for your agent…" maxLength={2048}
        value={text} readOnly={busy} onChange={(e) => setText(e.target.value)} />
      <button className="ce-primary" aria-label="Save note for your agent" disabled={!text.trim() || busy}><ArrowUp size={17} /></button>
    </form>
  </div>;
}

export function Review({ snapshot, current, close, send, busy, error }: {
  snapshot: CloudResponse; current: CloudSession; close: () => void; send: Send; busy: boolean; error: string;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const { draft, repoKey, baseSha, publicationEnabled, revision } = snapshot.session;
  const changed = current.revision !== revision || current.draft?.digest !== draft?.digest;
  useEffect(() => {
    const node = modal.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  if (!draft) return null;
  return <dialog className="ce-dialog ce-panel" ref={modal} aria-labelledby="cloud-review-title" onCancel={close}>
    <div className="ce-stack">
      <div className="ce-row">
        <GitPullRequestDraft size={18} /><h2 id="cloud-review-title">Review your draft</h2>
        <button aria-label="Close review" onClick={close}><X size={16} /></button>
      </div>
      <p>{repoKey} · {baseSha.slice(0, 8)} · {snapshot.session.scope === "component" ? "Shared component" : "One instance"}</p>
      {snapshot.frame?.image.startsWith("data:image/png;base64,") &&
        // eslint-disable-next-line @next/next/no-img-element -- Frozen PNG, never a public URL.
        <img alt="Draft preview" src={snapshot.frame.image} />}
      {draft.edits.map((edit, i) => <div key={i}>
        <strong>{edit.path}</strong>
        <pre><del>{"− " + edit.find.split("\n").join("\n− ")}</del>{"\n"}<ins>{"+ " + edit.replace.split("\n").join("\n+ ")}</ins></pre>
      </div>)}
      <label>Why this direction? (optional)
        <textarea data-testid="cloud-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
      </label>
      {changed ? <p role="alert">This draft has changed. Close this review and check the new version.</p>
        : <p>{publicationEnabled
          ? "Studio will check the approved code in a clean build before opening a draft pull request."
          : "Dry run. Studio will save your decision and check the approved code. No pull request will be opened."}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="ce-row">
        <button onClick={close}>Back</button>
        <button className="ce-primary" data-testid="cloud-approve" disabled={busy || changed || !snapshot.frame}
          onClick={async () => {
            if (await send({ action: "approve", digest: draft.digest, reason: reason.trim() || undefined }, revision)) close();
          }}>{busy ? "Checking…" : publicationEnabled ? "Approve & open draft PR" : "Approve & run checks"}</button>
      </div>
    </div>
  </dialog>;
}

export function Outcome({ session }: { session: CloudSession }) {
  if (!session.approval) return null;
  const { dryRun, prUrl, verified } = session.approval;
  const safe = prUrl?.startsWith("https://github.com/" + session.repoKey + "/pull/") && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(prUrl);
  return <section className="ce-outcome ce-row" role="status">
    {verified && <Check size={16} />}
    {verified ? dryRun ? "Checks passed · Dry run" : "Checks passed" : "Check the approval result"}
    {safe && <a href={prUrl} rel="noreferrer" target="_blank">Open draft PR</a>}
  </section>;
}
