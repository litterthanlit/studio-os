"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight, Check, Component, Focus, Frame, LoaderCircle, Moon, MousePointer2, Redo2, RefreshCw, Sun, Undo2, X } from "lucide-react";
import type { CloudResponse, CloudTarget } from "@/lib/cloud/types";
import { Confirm, Launch, Note, Outcome, Preferences, Review } from "./Panels";
import { Preview, Slider, displayValue, type Change } from "./Preview";
import { useCloudSession, type EditorProps } from "./useCloudSession";
import "./editor.css";

export function Notice({ children }: { children: ReactNode }) {
  return <main className="ce-root ce-center"><section className="ce-panel ce-notice" role="status">{children}</section></main>;
}

export function CloudEditor(props: EditorProps) {
  const { data, pending, busy, error, send, refresh } = useCloudSession(props);
  const [picked, setPicked] = useState<CloudTarget>();
  const [change, setChange] = useState<Change>();
  const [review, setReview] = useState<CloudResponse>();
  const [zoom, setZoom] = useState(false);
  const [route, setRoute] = useState<string>();

  if (!data) return <Notice>{error || "Opening your project…"}
    {error && <button className="ce-primary" disabled={busy} onClick={refresh}>Try again</button>}</Notice>;
  const { session, frame } = data;
  if (session.dismissed) return <Notice>Studio is paused for this task.
    <button className="ce-primary" disabled={busy} onClick={() => send({ action: "resume" })}>Reopen</button>{error}</Notice>;

  const selected = frame?.targets.find(t => t.selector === (picked ?? session.selection)?.selector);
  const active = session.options.find(o => o.id === session.activeId);
  const depth = active?.controls.find(c => c.unit === "scale");
  const mismatch = depth && frame?.pressedScale !== undefined && Math.abs(frame.pressedScale - depth.value) > 0.003;
  const waiting = session.status === "rendering";
  const canCancel = pending ? ["consent", "render", "switch", "tune", "view", "undo", "redo"].includes(pending) : waiting;
  const locked = busy || waiting;
  const blocked = locked || !!session.draft || !!session.approval || !!picked;
  const panel = { session, send, busy: locked };
  const shaping = {
    revision: session.revision, change, disabled: blocked, preview: setChange,
    commit: async (c: Change) => {
      const current = active?.controls.find(control => control.id === c.id);
      if (current && c.value !== current.value) await send({ action: "tune", controlId: c.id, value: c.value }, c.revision);
      setChange(undefined);
    },
  };
  const showFrame = frame && session.consented && session.status !== "cancelled";
  const hasPanel = showFrame && (picked || session.selection);
  const failure = error || session.error;

  return <main className="ce-root editor-shell" data-editor-theme={session.theme} data-busy={locked}
    data-testid="cloud-editor" data-revision={session.revision} aria-busy={locked}>
    <header className="ce-header">
      <Preferences {...panel} />
      {showFrame && session.options.length > 0 && <nav className="ce-options ce-panel" aria-label="Compare ideas">
        <button data-testid="cloud-original" aria-pressed={!active} disabled={blocked}
          onClick={() => send({ action: "switch", optionId: null })}>Original</button>
        {session.options.map((o, index) => <button key={o.id} aria-pressed={o.id === session.activeId} title={o.title}
          data-testid={"cloud-option-" + o.id} disabled={blocked}
          onClick={() => send({ action: "switch", optionId: o.id })}>
          <span>{String.fromCharCode(65 + index)}</span><span className="ce-cut ce-option-title">{o.title}</span>
        </button>)}
      </nav>}
      {canCancel ? <div className="ce-actions ce-panel" role="status">
        <button onClick={() => send({ action: "cancel" })}><X size={14} />Cancel preview</button>
      </div> : showFrame && <div className="ce-actions ce-panel">
        <button title="Undo" aria-label="Undo" data-testid="cloud-undo" disabled={locked || !!picked || !session.canUndo || !!session.approval}
          onClick={() => send({ action: "undo" })}><Undo2 /></button>
        <button title="Redo" aria-label="Redo" data-testid="cloud-redo" disabled={locked || !!picked || !session.canRedo || !!session.approval}
          onClick={() => send({ action: "redo" })}><Redo2 /></button>
        {session.approval ? <Outcome session={session} /> : session.draft ?
          <button className="ce-primary" data-testid="cloud-review" disabled={locked || !!mismatch || !selected}
            onClick={() => setReview(data)}>Review draft</button> :
          <button className="ce-primary" data-testid="cloud-keep" disabled={blocked || !active || !!mismatch || !selected}
            onClick={() => send({ action: "keep" })}>Keep</button>}
      </div>}
    </header>
    {failure && <div className="ce-alert ce-panel ce-row" role="alert">
      <span>{failure}</span><button disabled={busy} onClick={refresh}>Refresh</button>
    </div>}
    <div className="ce-body">
      {showFrame ? <section className="ce-workspace" aria-label="Working preview">
        <div className="ce-caption ce-row">
          {route === undefined ? <button title="Go to a route" aria-label="Go to a route" disabled={blocked || session.options.length > 0}
            onClick={() => setRoute(session.route)}><Frame size={14} /><span className="ce-cut">{session.route}</span></button> :
            <form className="ce-row" onSubmit={async (e) => {
              e.preventDefault();
              if (await send({ action: "view", route })) setRoute(undefined);
            }}>
              <input aria-label="App path" value={route} maxLength={256} placeholder="/checkout" autoFocus
                onChange={(e) => setRoute(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setRoute(undefined); }} />
              <button disabled={blocked} aria-label="Go"><ArrowRight size={15} /></button>
              <button type="button" aria-label="Cancel" onClick={() => setRoute(undefined)}><X size={15} /></button>
            </form>}
          <div className="ce-row ce-view">
            <span className="ce-update" role="status">{locked && <><LoaderCircle size={14} />Updating…</>}</span>
            {selected && <button aria-pressed={zoom} title="Focus selection" aria-label="Focus selection"
              onClick={() => setZoom(!zoom)}><Focus size={16} /></button>}
            <button title="Rebuild preview" aria-label="Rebuild preview" disabled={blocked}
              onClick={() => send({ action: "render" })}><RefreshCw size={14} /></button>
            <button title="Toggle theme" aria-label="Toggle theme" disabled={blocked}
              onClick={() => send({ action: "view", theme: session.theme === "light" ? "dark" : "light" })}>
              {session.theme === "light" ? <Moon size={16} /> : <Sun size={16} />}</button>
          </div>
        </div>
        <div className="ce-viewport">
          <Preview {...shaping} frame={frame} selection={selected} depth={picked ? undefined : depth} zoom={zoom}
            onPoint={(target) => { setPicked(target); setZoom(false); }} />
        </div>
        <div className="ce-hint ce-row" role="status">
          {picked ? "Check the selection before asking for ideas." : session.draft ?
            session.approval ? "Approved version" : "Choose Undo to keep editing this draft." : session.selection && !selected ?
            "This target moved. Select it again." : depth ?
            <>Hold to try the press. Drag sideways to adjust.</> :
            frame.targets.length ? <><MousePointer2 size={14} />Point at something to change it.</> : "No selectable elements on this screen."}
        </div>
        {session.selection && !picked && !session.draft && <Note {...panel} />}
      </section> : <Launch {...panel} />}
      {hasPanel && <aside className="ce-panel ce-inspector" aria-label="Selection">
        {picked ? <Confirm {...panel} target={picked} close={() => setPicked(undefined)} /> :
          <div className="ce-stack">
            <div className="ce-row ce-heading">
              <Component size={18} /><h1 className="ce-cut">{session.selection?.label}</h1>
              <span>{session.scope === "component" ? "Shared" : "Instance"}</span>
            </div>
            {active ? <>
              <div><h2>{active.title}</h2><p>{active.summary}</p></div>
              {active.controls.map((control) => <Slider key={control.id} control={control} {...shaping} />)}
              {depth && (mismatch ? <p role="alert">The app rendered a different press depth. Ask your agent to check it before keeping.</p> :
                <div className="ce-row ce-measure" role="status">{frame.pressedScale === undefined ?
                  "Press depth hasn’t been measured" :
                  <><Check size={14} /> Measured press {displayValue(depth, frame.pressedScale)}</>}</div>)}
            </> : <p>{session.options.length ? "This is the original. Choose an idea to try it here." :
              "Your selection is saved. Continue in your agent’s chat to see ideas here."}</p>}
            {session.paths.length > 0 && <details>
              <summary>Source files</summary>
              {session.paths.map((path) => <p key={path}>{path}</p>)}
            </details>}
          </div>}
      </aside>}
    </div>
    {review && <Review snapshot={review} current={session} close={() => setReview(undefined)} send={send} busy={busy} error={failure || ""} />}
  </main>;
}
