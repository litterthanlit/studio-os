import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Cloud, Component, Copy, GitPullRequestDraft, PanelsTopLeft, Plus, Search, Sparkles, X } from "lucide-react";
import { ChatPrompt } from "./ChatPrompt";
import type { CloudFrame, CloudMark, CloudPreference, CloudResponse, CloudSession, CloudTarget } from "@/lib/cloud/types";
import { supportsDiscovery, type Send } from "./useCloudSession";
import { DraftChanges } from "./DraftChanges";
import { PlayButton } from "./Captures";
import { draftRequest } from "./agent-draft";

type PanelProps = { session: CloudSession; send: Send; busy: boolean };

function visibleRange(frame: CloudFrame) {
  const start = frame.scrollY ?? 0;
  return (start + 1) + "–" + (start + frame.height) + " of " + (frame.scrollHeight ?? frame.height) + " px";
}

export function ScreenPager({ frame, disabled, send }: { frame: CloudFrame; disabled: boolean; send: Send }) {
  const current = frame.scrollY ?? 0;
  const last = Math.min(40_000, (frame.scrollHeight ?? frame.height) - frame.height);
  if (last <= 0) return null;
  return <div className="ce-row ce-pager" role="group" aria-label="Preview another part of the screen">
    <button disabled={disabled || current <= 0} title="Render the previous area" aria-label="Previous screen area"
      data-testid="cloud-page-up" onClick={() => send({ action: "view", scrollY: Math.max(0, Math.floor((current - 1) / frame.height) * frame.height) })}>
      <ArrowUp size={14} />
    </button>
    <span role="status" data-testid="cloud-visible-range">{visibleRange(frame)}</span>
    <button disabled={disabled || current >= last} title="Render the next area" aria-label="Next screen area"
      data-testid="cloud-page-down" onClick={() => send({ action: "view", scrollY: Math.min(last, current + frame.height) })}>
      <ArrowDown size={14} />
    </button>
  </div>;
}

export function Launch({ session, send, busy, openInPlay }: PanelProps & { openInPlay?: () => Promise<void> }) {
  const { plan, consented } = session;
  const launch = plan && !consented;
  const subject = session.route.startsWith("/_studio/scene/") ? "WebGL preset" :
    session.route.startsWith("/_studio/static/") ? "HTML document" : "app";
  const app = (session.rootPath || session.repoKey).split("/").pop()?.replace(/[-_]+/g, " ")
    .replace(/\b[a-z]/g, c => c.toUpperCase());
  return <section className="ce-launch ce-panel">
    <Cloud size={24} />
    <h1>{busy ? "Preparing your app…" : launch ? `Open ${subject === "app" ? app : "this " + subject} in Play?` : "Open your preview"}</h1>
    <p>{session.repoKey} · {session.baseSha.slice(0, 8)}{session.rootPath && " · " + session.rootPath}</p>
    {session.route !== "/" && <p>Opening {session.route.replace(/^\/_studio\/(?:scene|static)\//, "") || "the first preset"}</p>}
    {launch && <>
      <p>Studio will run this project’s code in a private cloud workspace. Only continue if you trust it. Your GitHub files stay untouched.</p>
      <details>
        <summary>View startup commands</summary>
        <pre aria-label="Startup commands">{[plan.install, plan.command].filter(Boolean).join("\n")}</pre>
      </details>
    </>}
    {openInPlay && <>
      <p>Play also runs the app in an isolated frame on this device. Your connected agent can read
        this screen and <strong>{session.suggestedDrawing}</strong>.</p>
      <button className="ce-primary" data-testid="cloud-open-play" disabled={busy} onClick={openInPlay}>Open in Play</button>
    </>}
    {launch
      ? <button className={openInPlay ? "ce-text-button" : "ce-primary"} data-testid="cloud-consent" disabled={busy}
          onClick={() => send({ action: "consent", digest: plan.digest })}>{openInPlay ? "Run preview only" : plan.install ? "Install & run" : "Run app"}</button>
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

// Filename matching is a convenience, never evidence of ownership. Show the
// complete path and require confirmation even when there's a single candidate.
function suggestPage(route: string, choices: string[]) {
  const part = route.toLowerCase().split("/").filter(Boolean).at(-1);
  const routes: string[] = [];
  const others: string[] = [];
  for (const path of choices) {
    const pieces = path.toLowerCase().split("/");
    const file = pieces.pop()!;
    if (!/\.[jt]sx?$/.test(file)) continue;
    const name = file.replace(/\.[jt]sx?$/, "").replace(/^\d+[-_]/, "");
    const index = ["index", "page"].includes(name) &&
      (part ? pieces.at(-1) === part : ["app", "pages", "src"].includes(pieces.at(-1) ?? ""));
    if (!index && name !== part) continue;
    if (pieces.some(folder => ["pages", "routes", "app"].includes(folder))) routes.push(path);
    else others.push(path);
  }
  const matches = routes.length ? routes : others;
  return matches.length === 1 ? matches[0] : "";
}

export function Confirm({ session, send, busy, target, screen, close, mark }: PanelProps & {
  target: CloudTarget;
  mark?: CloudMark;
  screen: boolean;
  close: () => void;
}) {
  const choices = session.availablePaths;
  const known = target.path && choices.includes(target.path) ? target.path : "";
  const [paths, setPaths] = useState(() => {
    if (screen && session.scope === "screen" && session.paths.length) return session.paths;
    const page = screen && (session.suggestedDrawing || suggestPage(session.route, choices));
    return [known || page || (choices.length === 1 ? choices[0] : "")];
  });
  const [scope, setScope] = useState<CloudSession["scope"]>(screen ? "screen" : "instance");
  const [brief, setBrief] = useState(() => mark || session.intent === "Explore this app" ? "" : session.intent);
  const [filter, setFilter] = useState("");
  const files = filter.trim() && paths.includes("")
    ? choices.filter(file => file.toLowerCase().includes(filter.trim().toLowerCase()))
    : choices;
  const limit = screen ? 8 : 4;
  const canPlay = screen && !mark && supportsDiscovery(session);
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
      {screen ? <PanelsTopLeft size={17} /> : <Component size={16} />}
      <strong className="ce-cut">{mark ? "Mark this area" : canPlay ? "Explore this screen" : screen ? "Redesign this screen" : target.label}</strong>
      <button disabled={busy} aria-label="Cancel selection" onClick={close}><X size={16} /></button>
    </div>
    {screen ? <label>{canPlay ? "Brief for your agent (optional for Play)" : "What should change?"}
      <textarea data-testid="cloud-brief" rows={4} maxLength={mark ? 500 : 2048} value={brief} disabled={busy}
        placeholder={mark ? "What should your agent add or change here?" : "Try three layouts with a calmer header and more space for the gallery."}
        onChange={(e) => setBrief(e.target.value)} />
    </label> : <label>Apply to
      <select value={scope} disabled={busy} data-testid="cloud-scope" onChange={(e) => setScope(e.target.value as CloudSession["scope"])}>
        <option value="instance">Just this instance</option><option value="component">Shared component</option>
      </select>
    </label>}
    {screen ? <div>
        <h2>Files to share</h2>
        <p>{canPlay ? "Choose where Studio should look for controls. You can also add styles or another drawing file." : "Check the page file and add its layout or styles."}</p>
    </div> : <p>{known ? "Check the source before sharing this selection with your agent." : "Check where this lives. Studio couldn’t confirm a source match."}</p>}
    <div className="ce-files">
      {choices.length > 20 && paths.includes("") && <label className="ce-row ce-filter">
        <Search size={14} />
        <input type="search" aria-label="Filter available files" placeholder="Find a source file…" value={filter}
          disabled={busy} onChange={(e) => setFilter(e.target.value)} />
      </label>}
      {paths.map((path, i) => <div key={i}>
        <div className="ce-row">
          <select aria-label={"Source file " + (i + 1)} data-testid={i ? undefined : "cloud-path"} value={path}
            disabled={busy} title={path} onChange={(e) => setPaths(paths.map((item, index) => i === index ? e.target.value : item))}>
            <option value="">{path || files.length ? "Choose a source file" : "No matching files"}</option>
            {(path ? choices : files).map((file) => <option key={file} value={file} disabled={path !== file && paths.includes(file)}>
              {file === path && file.length > 24 ? file.split("/").at(-1) : file}
            </option>)}
          </select>
          {i > 0 && <button aria-label={"Remove file " + (i + 1)} disabled={busy} onClick={() => setPaths(paths.filter((_, n) => n !== i))}><X size={14} /></button>}
        </div>
        {path.length > 24 && <p>{path}</p>}
      </div>)}
      {paths.length < Math.min(limit, choices.length) && <button className="ce-text-button" data-testid="cloud-add-path" disabled={busy || paths.includes("")} onClick={() => { setFilter(""); setPaths([...paths, ""]); }}>
        <Plus size={14} /> Add file
      </button>}
      {!choices.length && <p>No editable source files were found for this app.</p>}
    </div>
    {screen && <p>Your connected agent can read this screen and the files you select. Changes to shared files may affect other screens.</p>}
    {canPlay && <PlayButton adaptive="discover" creative send={send} paths={paths} busy={busy || paths.includes("")}
      revision={session.revision} onConfirm={async () => {
        if (!await send({ action: "select", selector: target.selector, paths, scope: "screen",
          intent: brief.trim() || "Explore the live controls on this screen" }, session.revision)) return;
        close();
        await send({ action: "discover_controls" });
      }} />}
    <button className="ce-primary" data-testid="cloud-confirm" disabled={busy || paths.includes("") || (screen && !brief.trim())}
      onClick={async () => {
        if (await send({ action: "select", selector: target.selector, paths, scope, mark, ...(screen && { intent: brief.trim() }) })) close();
      }}>{screen ? "Confirm & request 3 ideas" : "Confirm selection"}</button>
  </div>;
}

export function WaitingForAgent({ session }: { session: CloudSession }) {
  const prompt = "Continue the screen redesign I just started in Studio. Show me three directions that I can mix and adjust.";
  const [state, setState] = useState<"ready" | "copied" | "manual">("ready");
  return <div className="ce-stack">
    <p>{session.intent}</p>
    <div className="ce-waiting">
      <h2>Waiting for your agent</h2>
      <p>Ideas appear here as your agent sends them. If it’s idle, send this in your connected chat.</p>
      {state === "manual" && <textarea aria-label="Prompt for your agent" readOnly value={prompt} onFocus={(e) => e.target.select()} />}
      <button className="ce-text-button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          setState("copied");
        } catch { setState("manual"); }
      }}>{state === "copied" ? <Check size={14} /> : <Copy size={14} />}{state === "copied" ? "Prompt copied" : "Copy prompt"}</button>
    </div>
  </div>;
}

export function DetailNote({ session, target, mark, send, close, busy }: PanelProps & { target: CloudTarget; mark?: CloudMark; close: () => void }) {
  const [text, setText] = useState("");
  const [section, setSection] = useState("");
  const active = session.options.find(o => o.id === session.activeId);
  const sections = [...new Set(active?.edits.flatMap(e => e.section ? [e.section] : []))];
  const x = Math.ceil(target.x), y = Math.ceil(target.y);
  const right = Math.floor(target.x + target.width - 1), bottom = Math.floor(target.y + target.height - 1);
  const area: CloudMark = mark ?? (right > x && bottom > y
    ? { kind: "box", points: [[x, y], [right, bottom]] } : { kind: "pin", points: [[x, y]] });
  return <div className="ce-stack">
    <div className="ce-row">
      <Component size={16} /><strong className="ce-cut">{target.label}</strong>
      <button aria-label="Cancel feedback" disabled={busy} onClick={close}><X size={16} /></button>
    </div>
    <label>What should your agent refine?
      <textarea data-testid="cloud-detail" value={text} readOnly={busy}
        onChange={e => setText(e.target.value)} placeholder="Add, build or change something here…" rows={4} maxLength={500} />
    </label>
    {sections.length > 0 && <label>Section
      <select aria-label="Section" value={section} disabled={busy} onChange={e => setSection(e.target.value)}>
        <option value="">Just the marked area</option>
        {sections.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>}
    <p>{session.scope === "screen" ? "Your agent can see this mark on the current screen." : "Your agent gets this note and its position. Only the confirmed files are shared."}</p>
    <button className="ce-primary" disabled={busy || !text.trim()} data-testid="cloud-detail-save"
      onClick={async () => {
        if (await send({ action: "annotate", mark: area, text, section: section || undefined })) close();
      }}>Save pin for your agent</button>
  </div>;
}

export function Note({ send, busy, session, hidden, text, setText }: PanelProps & {
  hidden?: boolean; text: string; setText: (text: string) => void;
}) {
  const [savedAt, setSavedAt] = useState<number>();
  return <div className="ce-compose" hidden={hidden}>
    {!text && savedAt !== undefined && session.options.length === savedAt && <div className="ce-row">
      <span role="status">Saved. If chat is idle, send this prompt.</span>
      <ChatPrompt key={session.revision} />
    </div>}
    {session.notes.length > 0 && <details>
      <summary className="ce-cut">Saved for your agent · {session.notes.length}</summary>
      {session.notes.map((note, i) => <p key={i}>{note}</p>)}
    </details>}
    <form className="ce-panel ce-row" onSubmit={async (e) => {
      e.preventDefault();
      if (text.trim() && await send({ action: "note", text })) {
        setSavedAt(session.options.length);
        setText("");
      }
    }}>
      <Sparkles size={18} />
      <input aria-label="Note for your agent" placeholder="Leave a note for your agent…" maxLength={2048}
        value={text} readOnly={busy} onChange={(e) => setText(e.target.value)} />
      <button className="ce-primary" aria-label="Save note for your agent" disabled={!text.trim() || busy}><ArrowUp size={17} /></button>
    </form>
  </div>;
}

export function Review({ snapshot, current, close, send, busy, error, token }: {
  token?: string;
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
  return <dialog className="ce-dialog ce-panel ce-review" ref={modal} aria-labelledby="cloud-review-title" onCancel={close}>
    <div className="ce-stack">
      <div className="ce-row">
        <GitPullRequestDraft size={18} /><h2 id="cloud-review-title">Review your draft</h2>
        <button aria-label="Close review" onClick={close}><X size={16} /></button>
      </div>
      <p>{repoKey} · {baseSha.slice(0, 8)} · {snapshot.session.scope === "screen" ? "Whole screen · " + snapshot.session.route : snapshot.session.scope === "component" ? "Shared component" : "One instance"}</p>
      {snapshot.frame && snapshot.session.scope === "screen" &&
        <p>Visual checks cover this viewport only ({visibleRange(snapshot.frame)}).</p>}
      {snapshot.frame?.image.startsWith("data:image/png;base64,") &&
        // eslint-disable-next-line @next/next/no-img-element -- Frozen PNG, never a public URL.
        <img alt="Draft preview" src={snapshot.frame.image} />}
      <DraftChanges session={snapshot.session} token={token} adaptive={snapshot.adaptiveOptions?.includes(draft.optionId)} />
      <label>Why this direction? (optional)
        <textarea data-testid="cloud-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
      </label>
      {(changed || error) && <p role="alert">{error || "This draft has changed. Close this review and check the new version."}</p>}
      <p>{publicationEnabled
          ? "Studio will check the approved code in a clean build before opening a draft pull request."
          : "Dry run. Studio will save your decision and check the approved code. No pull request will be opened."}</p>
      <div className="ce-row">
        {changed ? <button onClick={close}>Close review</button> :
          <button disabled={busy || !current.canUndo} onClick={async () => {
            if (await send({ action: "undo" }, revision)) close();
          }}>Keep editing</button>}
        <button className="ce-primary" data-testid="cloud-approve" disabled={busy || changed || !snapshot.frame}
          onClick={async () => {
            if (await send({ action: "approve", digest: draft.digest, reason: reason.trim() || undefined }, revision)) close();
          }}>{busy ? "Checking…" : publicationEnabled ? "Approve & open draft PR" : "Approve & run checks"}</button>
      </div>
    </div>
  </dialog>;
}

function AgentDraft({ request }: { request: string }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const modal = useRef<HTMLDialogElement>(null);
  return <>
    <button onClick={() => modal.current?.showModal()}>Draft PR with agent</button>
    <dialog ref={modal} className="ce-dialog ce-panel" aria-label="Draft PR with agent" onClose={() => setState("idle")}>
      <div className="ce-stack">
        <div className="ce-row">
          <h2>Draft PR with agent</h2>
          <button aria-label="Close draft request" onClick={() => modal.current?.close()}><X size={16} /></button>
        </div>
        <p>Copy the approved code changes and paste them into a coding agent with GitHub access. Studio won’t send anything.</p>
        {state === "manual" ?
          <textarea aria-label="Draft PR request" readOnly value={request} onFocus={e => e.currentTarget.select()} /> :
          <button className="ce-primary" onClick={async () => {
            try {
              await navigator.clipboard.writeText(request);
              setState("copied");
            } catch { setState("manual"); }
          }}><Copy size={14} />{state === "copied" ? "Copied" : "Copy PR request"}</button>}
      </div>
    </dialog>
  </>;
}

export function Outcome({ session, send, busy, publishing }: PanelProps & { publishing?: boolean }) {
  if (!session.approval) return null;
  const { digest, dryRun, prUrl, verified } = session.approval;
  const request = draftRequest(session);
  const safe = prUrl?.toLowerCase().startsWith("https://github.com/" + session.repoKey + "/pull/") && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(prUrl);
  if (verified && !dryRun && !prUrl) return <section className="ce-outcome ce-row" role="status">
    {publishing ? "Approval saved · Opening draft PR…" : <>
      Approval saved · PR unconfirmed
      <button disabled={busy} onClick={() => send({ action: "approve", digest }, session.revision)}>Retry draft PR</button>
    </>}
  </section>;
  return <section className="ce-outcome ce-row" role="status">
    {verified && <Check size={16} />}
    {verified ? dryRun ? "Checks passed · Dry run" : "Checks passed" : "Check the approval result"}
    {request && <AgentDraft request={request} key={digest} />}
    {safe && <a href={prUrl} rel="noreferrer" target="_blank">Open draft PR</a>}
  </section>;
}
