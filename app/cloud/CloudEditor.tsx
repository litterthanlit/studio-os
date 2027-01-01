"use client";

import { Activity, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, Columns2, Component, Focus, Frame, LoaderCircle, Moon, MousePointer2, PanelsTopLeft, Redo2, RefreshCw, Sun, Undo2, X } from "lucide-react";
import { MessageSquarePlus } from "lucide-react";
import type { CloudMark, CloudResponse, CloudTarget } from "@/lib/cloud/types";
import { markBounds, markTarget, visiblePin } from "@/lib/cloud/mark";
import { MarkToolbar, PinList } from "./Marks";
import { Compare, ideaLetter, MixSections } from "./Directions";
import { orderedOptions } from "@/lib/cloud/layout";
import { Confirm, DetailNote, Launch, Note, Outcome, Preferences, Review, ScreenPager, WaitingForAgent } from "./Panels";
import { CaptureShelf, PlayButton } from "./Captures";
import { LivePlay } from "./LivePlay";
import { MotionPreview } from "./MotionPreview";
import { Preview, Slider, displayValue, type Change } from "./Preview";
import { mayUseDrawingCode, supportsDiscovery, useCloudSession, type EditorProps } from "./useCloudSession";
import { playBlocked, PlayBlocked } from "./PlayBlocked";
import "./editor.css";

function Back({ onExit }: Pick<EditorProps, "onExit">) {
  return onExit && <button className="ce-back" data-testid="cloud-exit" onClick={onExit}
    aria-label="Back to canvas" title="Back to canvas"><ArrowLeft size={17} /></button>;
}

export function Notice({ children, onExit }: { children: ReactNode; onExit?: () => void }) {
  return <main className="ce-root ce-center"><section className="ce-panel ce-notice" role="status">
    <Back onExit={onExit} />{children}
  </section></main>;
}

export function CloudEditor(props: EditorProps) {
  return <Session key={JSON.stringify([props.projectId, props.sessionId])} {...props} />;
}

function Session(props: EditorProps) {
  const state = useCloudSession(props);
  const { data, busy, reconnecting, refreshing, error, refresh } = state;
  if (!data && state.blocked) return <main className="ce-root ce-center"><section className="ce-launch ce-panel" role="status">
    <Back onExit={props.onExit} />
    <h1>{playBlocked}</h1>
    <PlayBlocked projectId={props.projectId} reason={error} button="ce-primary" />
    {!props.onExit && <div className="ce-row"><a href="/home">View projects</a></div>}
  </section></main>;
  if (!data) return <Notice onExit={props.onExit}>{error || "Opening your project…"}
    {error && <button className="ce-primary" disabled={busy} onClick={refresh}>Try again</button>}</Notice>;
  return <>
    {(reconnecting || refreshing) && <Notice>{(reconnecting && error) || "Reconnecting to Studio…"}
      {reconnecting && <button className="ce-primary" disabled={busy} onClick={refresh}>Try again</button>}</Notice>}
    <Activity mode={reconnecting ? "hidden" : "visible"}>
      {/* Keep the running frame and gesture effects mounted across a normal
          JWT refresh. Hide the prior owner's view until access is confirmed. */}
      <div inert={refreshing} style={{ display: "contents", visibility: refreshing ? "hidden" : undefined }}>
        <Editor props={props} data={data} state={state} />
      </div>
    </Activity>
  </>;
}

function Editor({ props, data, state }: { props: EditorProps; data: CloudResponse; state: ReturnType<typeof useCloudSession> }) {
  const { player, closePlayer, pending, busy, error, send, refresh, buildPreviews } = state;
  const [picked, setPicked] = useState<{ target: CloudTarget; screen: boolean; revision: number; mark?: CloudMark }>();
  const [markMode, setMarkMode] = useState<CloudMark["kind"]>();
  const [focusedPin, focusPin] = useState<{ id: string }>();
  const [change, setChange] = useState<Change & { unsaved?: boolean }>();
  // An agent can append ideas during a gesture. A newer revision is safe
  // only when the original target, bindings, values and pixels still match.
  const targetKey = useMemo(() => {
    const s = data.session;
    return JSON.stringify([s.projectId, s.sessionId, s.repoKey, s.baseSha, s.installationId, s.rootPath,
      s.plan?.digest, s.route, s.scrollY, s.selection, s.scope, s.paths, s.theme, s.reducedMotion,
      s.runtime, s.consented, s.activeId, s.options.find(o => o.id === s.activeId), data.capture]);
  }, [data]);
  // Freeze the successful keep response for the modal. Any later update
  // must show a stale review, never replace what the owner was reading.
  const [snapshot, setReview] = useState<CloudResponse | "opening">();
  const review = snapshot === "opening" ? undefined : snapshot;
  if (snapshot === "opening")
    setReview(data.session.draft && !data.session.approval ? data : undefined);
  const [zoom, setZoom] = useState(false);
  const [comparing, setComparing] = useState(props.initialCompare);
  const [route, setRoute] = useState<string>();
  // Play temporarily replaces the inspector. Keep an unsent note in this
  // editor mount only, scoped to the session that composed it.
  const [note, setNote] = useState<{ sessionId: string; text: string }>();

  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    // When a mix is appended beyond a phone's visible strip, keep its letter visible.
    const nav = tabs.current;
    const active = nav?.querySelector("button[aria-pressed=true]");
    if (nav && active && nav.scrollWidth > nav.clientWidth)
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [data?.session.activeId, data?.session.options.length, comparing]);

  const { session, frame } = data;
  if (session.dismissed) return <Notice onExit={props.onExit}>Studio is paused for this task.
    <button className="ce-primary" disabled={busy} onClick={() => send({ action: "resume" })}>Reopen</button>{error}</Notice>;

  if (player) return <LivePlay {...player} data={data} busy={busy} send={send} error={error} refreshing={state.refreshing}
    close={() => { closePlayer(); setComparing(false); setChange(undefined); }} />;

  const screen = session.scope === "screen" && !!session.selection;
  const selected = screen && (!picked || picked.mark) ? session.selection :
    frame?.targets.find(t => t.selector === (picked?.mark ? session.selection : picked?.target ?? session.selection)?.selector);
  const active = session.options.find(o => o.id === session.activeId);
  const depth = !screen ? active?.controls.find(c => c.unit === "scale") : undefined;
  const mismatch = depth && frame?.pressedScale !== undefined && Math.abs(frame.pressedScale - depth.value) > 0.003;
  const waiting = session.status === "rendering";
  const discovering = pending === "discover_controls";
  const canCancel = pending ? ["consent", "render", "switch", "tune", "mix", "view", "undo", "redo", "restore_capture", "play", "discover_controls"].includes(pending) : waiting;
  const locked = busy || waiting;
  const readOnly = !!session.draft || !!session.approval || !!picked || !session.consented || session.status === "cancelled";
  const staleChange = change && (change.targetKey !== targetKey || readOnly || (locked && change.revision !== session.revision));
  const adjusting = change && !staleChange && (!locked || pending === "tune")
    ? { ...change, revision: session.revision } : undefined;
  // A rejected release is no longer a gesture. After owner verification,
  // only the explicit retry can send it, never another blur or pointer event.
  const retry = adjusting?.unsaved ? adjusting : undefined;
  const blocked = locked || readOnly || !!retry;
  const marking = !blocked && !route && !adjusting && markMode;
  const hasOptions = session.options.length > 0;
  const compare = (comparing ?? !active) && screen && hasOptions && !session.draft && !picked;
  const panel = { session, send, busy: locked || !!retry };
  async function tune(c: Change) {
    const current = active?.controls.find(control => control.id === c.id);
    let expired = false;
    if (current && c.value !== current.value) {
      const ok = await send({ action: "tune", controlId: c.id, value: c.value }, c.revision,
        { onExpired: () => { expired = true; } });
      if (!ok && change?.unsaved) return;
    }
    const next = expired ? { ...c, unsaved: true } : undefined;
    setChange(previous => previous === change ? next : previous);
  }
  const shaping = {
    revision: session.revision, targetKey, change: adjusting, disabled: blocked,
    preview: (c?: Change) => { if (!blocked) setChange(c); },
    commit: (c: Change) => { if (!blocked) void tune(c); },
  };
  const showFrame = frame && session.consented && session.status !== "cancelled";
  const scene = session.route.startsWith("/_studio/scene/");
  const standalone = session.route.startsWith("/_studio/static/");
  const mountedArt = session.paths.some(path => /(?:^|\/)studio\.live\.js$/.test(path));
  const direct = !session.selection && session.status === "ready" ? session.playPath : undefined;
  const suggested = !direct && !session.selection && session.status === "ready" && supportsDiscovery(session)
    ? session.suggestedDrawing : undefined;
  const adaptive = !!active && data.adaptiveOptions?.includes(active.id);
  const canDiscover = screen && !active && !data.adaptiveOptions?.length && session.paths.length > 0 &&
    supportsDiscovery(session) && session.selection?.selector === ":screen" && session.options.length < 24 &&
    (session.status === "waiting_for_agent" || session.status === "ready");
  const title = scene || standalone ? session.route.split("/").at(-1) || "Gradient" : session.route;
  const hasPanel = showFrame && !compare && (picked || session.selection);
  const failure = error || session.error;

  function chooseScreen() {
    if (!frame) return;
    setZoom(false);
    setPicked({ screen: true, revision: session.revision, target: {
      selector: ":screen", label: "Whole screen", x: 0, y: 0, width: frame.width, height: frame.height,
      path: direct ?? suggested ?? (scene ? frame.targets.find(t => t.selector === "#studio-shader")?.path : undefined),
    } });
  }

  async function focus(optionId: string | null) {
    if (session.activeId === optionId || await send({ action: "switch", optionId })) {
      setComparing(false);
      setZoom(false);
    }
  }

  return <main className="ce-root editor-shell" data-editor-theme={session.theme} data-busy={locked}
    data-testid="cloud-editor" data-revision={session.revision} aria-busy={locked}>
    <header className="ce-header">
      <div className="ce-row ce-identity ce-panel">
        <Back onExit={props.onExit} />
        <Preferences {...panel} />
      </div>
      {showFrame && hasOptions && <nav ref={tabs} className="ce-options ce-panel" aria-label="Compare ideas">
        {screen && !session.draft && <button className="ce-text-button" data-testid="cloud-compare" aria-pressed={!!compare}
          disabled={blocked} onClick={() => setComparing(!compare)}>
          <Columns2 size={15} />Compare
        </button>}
        <button data-testid="cloud-original" aria-pressed={!active && !compare} disabled={blocked}
          onClick={() => focus(null)}>Original</button>
        {orderedOptions(session).map(o => <button key={o.id} aria-pressed={o.id === session.activeId && !compare} title={o.title}
          data-testid={"cloud-option-" + o.id} disabled={blocked}
          onClick={() => focus(o.id)}>
          <span>{ideaLetter(session.options.indexOf(o))}</span><span className="ce-cut ce-option-title">{o.title}</span>
        </button>)}
      </nav>}
      {canCancel ? <div className="ce-actions ce-panel" role="status">
        <button className="ce-text-button" onClick={() => send({ action: "cancel" })}><X size={14} />Cancel preview</button>
      </div> : showFrame && hasOptions && <div className="ce-actions ce-panel">
        <button title="Undo" aria-label="Undo" data-testid="cloud-undo" disabled={panel.busy || !!picked || !session.canUndo || !!session.approval}
          onClick={() => send({ action: "undo" })}><Undo2 /></button>
        <button title="Redo" aria-label="Redo" data-testid="cloud-redo" disabled={panel.busy || !!picked || !session.canRedo || !!session.approval}
          onClick={() => send({ action: "redo" })}><Redo2 /></button>
        {session.approval ? <Outcome session={session} send={send} busy={locked} publishing={data.publishing} /> : session.draft ?
          <button className="ce-primary" data-testid="cloud-review" disabled={locked || !!mismatch || !selected}
            onClick={() => setReview(data)}>Review draft</button> :
          !compare && <button className="ce-primary" data-testid="cloud-keep" disabled={blocked || !active || !!mismatch || !selected || !!data.untouchedInstrument}
            onClick={async () => {
              if (await send({ action: "keep" }, session.revision)) setReview("opening");
            }}>Review changes</button>}
      </div>}
    </header>
    {retry && !locked && <div className="ce-alert ce-panel ce-row" role="alert">
      <span>Your change wasn’t saved.</span>
      <button onClick={() => tune(retry)}>Retry change</button>
      <button onClick={() => setChange(undefined)}>Discard change</button>
    </div>}
    {staleChange && !locked && <div className="ce-alert ce-panel ce-row" role="alert">
      <span>The idea changed during your adjustment. Your value for {change.id} was {change.value}. The saved idea is unchanged.</span>
      <button onClick={() => setChange(undefined)}>Dismiss</button>
    </div>}
    {failure && !review && <div className="ce-alert ce-panel ce-row" role="alert">
      <span>{failure}</span>{failure.includes("Startup plan changed")
        ? <button disabled={busy} onClick={() => send({ action: "plan" })}>Review startup</button>
        : <button disabled={busy} onClick={refresh}>Refresh</button>}
    </div>}
    <div className="ce-body">
      {showFrame ? <section className="ce-workspace" aria-label="Working preview">
        <div className="ce-caption ce-row">
          {route === undefined ? <button title="Go to a route" aria-label="Go to a route" disabled={blocked || hasOptions || scene || standalone}
            onClick={() => setRoute(session.route)}><Frame size={14} /><span className="ce-cut">{title}</span></button> :
            <form className="ce-row" onSubmit={async (e) => {
              e.preventDefault();
              if (await send({ action: "view", route })) setRoute(undefined);
            }}>
              <input aria-label="App path" value={route} maxLength={256} placeholder="/checkout" autoFocus
                onChange={(e) => setRoute(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setRoute(undefined); }} />
              <button disabled={blocked} aria-label="Go"><ArrowRight size={15} /></button>
              <button type="button" aria-label="Cancel" onClick={() => setRoute(undefined)}><X size={15} /></button>
            </form>}
          {!compare && (!session.selection || screen) && !session.draft && route === undefined &&
            <ScreenPager frame={frame} disabled={blocked} send={send} />}
          <div className="ce-row ce-view">
            <span className="ce-update" role="status">{locked && <><LoaderCircle size={14} />{discovering ? "Finding controls…" : "Updating…"}</>}</span>
            {!compare && !session.draft && <button aria-pressed={!!marking} title="Annotate" aria-label="Annotate"
              data-testid="cloud-annotate" disabled={blocked || !!shaping.change || route !== undefined} onClick={() => setMarkMode(marking ? undefined : "pin")}>
              <MessageSquarePlus size={16} /><span className="ce-mark-label">Annotate</span>
            </button>}
            {selected && !compare && <button aria-pressed={zoom} title={screen ? "Actual size" : "Focus selection"}
              aria-label={screen ? "Actual size" : "Focus selection"}
              onClick={() => setZoom(!zoom)}><Focus size={16} /></button>}
            {!compare && !picked && !locked && !session.draft && frame.motion?.length && <MotionPreview key={session.revision} samples={frame.motion} />}
            <button title="Rebuild preview" aria-label="Rebuild preview" disabled={blocked}
              onClick={() => send({ action: "render" })}><RefreshCw size={14} /></button>
            <button title="Toggle theme" aria-label="Toggle theme" disabled={blocked}
              onClick={() => send({ action: "view", theme: session.theme === "light" ? "dark" : "light" })}>
              {session.theme === "light" ? <Moon size={16} /> : <Sun size={16} />}</button>
          </div>
        </div>
        {compare ? <Compare data={data} busy={locked} send={send} focus={focus} buildPreviews={(ids) => { setComparing(true); void buildPreviews(ids); }} /> : <>
          <div className="ce-viewport" data-actual={!!screen && zoom}>
            <Preview {...shaping} frame={frame} option={active} selection={screen && !picked ? undefined : selected}
              depth={picked ? undefined : depth} zoom={!screen && zoom} actualSize={!!screen && zoom}
              marks={!session.draft ? {
                mode: marking || undefined,
                draft: picked?.revision === session.revision ? picked.mark : undefined,
                pins: session.annotations?.filter(p => !p.resolved && visiblePin(p, session, data.capture)) ?? [],
                cancel: () => setMarkMode(undefined),
                inspect: id => focusPin({ id }),
                finish: mark => {
                  const target = markTarget(frame, mark);
                  setMarkMode(undefined);
                  setPicked({ revision: session.revision, screen: !session.selection, mark,
                    target: session.selection ? target ?? { selector: ":screen", label: "Marked area", ...markBounds(mark) }
                      : { selector: ":screen", label: "Whole screen", x: 0, y: 0, width: frame.width, height: frame.height,
                        path: scene ? frame.targets.find(t => t.selector === "#studio-shader")?.path : undefined } });
                },
              } : undefined}
              onPoint={(target) => { setPicked({ target, screen: false, revision: session.revision }); setZoom(false); }} />
          </div>
          {marking ? <MarkToolbar mode={marking} set={setMarkMode} /> : !hasOptions && !picked && route === undefined ?
            <div className="ce-launch-screen ce-panel ce-row">
              {direct && <PlayButton key={session.revision} revision={session.revision} send={send}
                busy={blocked} creative confirmPath={direct} />}
              {suggested && <PlayButton key={session.revision} revision={session.revision} send={send}
                busy={blocked} creative adaptive="discover" paths={[suggested]} changeFile={chooseScreen}
                onConfirm={async () => {
                  if (await send({ action: "select", selector: ":screen", scope: "screen", paths: [suggested],
                    intent: session.intent || "Explore the live controls on this screen" }, session.revision))
                    await send({ action: "discover_controls" });
                }} />}
              <button className={direct || suggested ? "ce-text-button" : "ce-primary"} data-testid="cloud-screen"
                disabled={blocked} onClick={chooseScreen}>
                <PanelsTopLeft size={15} />{screen ? "Edit brief" : direct || suggested ? "Request ideas" : scene ? "Tune scene" : standalone ? "Redesign poster" :
                  supportsDiscovery(session) ? "Play or redesign" : "Redesign screen"}
              </button>
              <span className="ce-row"><MousePointer2 size={14} />Or point at a detail</span>
            </div> :
            <div className="ce-hint ce-row" role="status">
              {picked?.mark ? "Add a note to this area." : picked ? "Check the selection before asking for ideas." : session.draft ?
                session.approval ? "Approved version" : "Draft saved in Studio. Review it or return to editing." : session.selection && !selected ?
                "This target moved. Select it again." : depth ?
                <>Hold to try the press. Drag sideways to adjust.</> : screen ?
                "Point at a detail to leave feedback for your agent." :
                frame.targets.length ? <><MousePointer2 size={14} />Point at something to change it.</> : "Use Annotate to point anywhere on this screen."}
            </div>}
        </>}
        {session.selection && <Note {...panel} hidden={!!picked || !!session.draft || compare}
          text={note?.sessionId === session.sessionId ? note.text : ""}
          setText={text => setNote(text ? { sessionId: session.sessionId, text } : undefined)} />}
      </section> : <Launch {...panel} openInPlay={state.openInPlay} />}
      {hasPanel && <aside className="ce-panel ce-inspector" aria-label="Selection">
        {picked && picked.revision !== session.revision ? <div className="ce-stack">
          <p role="status">This screen changed. Check the latest version before continuing.</p>
          <button onClick={() => setPicked(undefined)}>Show latest version</button>
        </div> : picked ? ((screen && hasOptions) || (picked.mark && session.selection)
          ? <DetailNote {...panel} target={picked.target} mark={picked.mark} close={() => setPicked(undefined)} />
          : <Confirm {...panel} target={picked.target} mark={picked.mark} screen={picked.screen} close={() => setPicked(undefined)} />) :
          <div className="ce-stack">
            <div className="ce-row ce-heading">
              {screen ? <PanelsTopLeft size={18} /> : <Component size={18} />}
              <h1 className="ce-cut">{screen ? "Whole screen" : session.selection?.label}</h1>
              {screen && !session.draft && (!!active?.controls.length || (!hasOptions && (scene || mountedArt))) &&
                <PlayButton key={session.revision} revision={session.revision} busy={locked || !!adjusting || !!marking}
                  send={send} creative={mayUseDrawingCode(session)} adaptive={adaptive ? "resume" : undefined} />}
              {!screen && <span>{session.scope === "component" ? "Shared" : "Instance"}</span>}
            </div>
            {discovering ? <p role="status">Studio is checking which changes are visible on this screen. You can cancel and keep the original.</p> :
              canDiscover && !session.draft && <PlayButton key={session.revision} revision={session.revision}
                busy={locked || !!adjusting || !!marking} send={send} creative adaptive="discover" paths={session.paths} />}
            {!discovering && (active ? <>
              <div><h2>{active.title}</h2><p>{active.summary}</p></div>
              {active.controls.map((control) => <Slider key={control.id} control={control} {...shaping} />)}
              {data.untouchedInstrument && <p>Change a setting to keep this idea.</p>}
              {screen && !session.draft && <MixSections active={active} options={session.options} disabled={panel.busy} send={send} />}
              {depth && (mismatch ? <p role="alert">The app rendered a different press depth. Ask your agent to check it before keeping.</p> :
                <div className="ce-row ce-measure" role="status">{frame.pressedScale === undefined ?
                  "Press depth hasn’t been measured" :
                  <><Check size={14} /> Measured press {displayValue(depth, frame.pressedScale)}</>}</div>)}
            </> : screen && !hasOptions ? <WaitingForAgent session={session} /> :
              <p>{hasOptions ? "This is the original. Choose an idea to try it here." :
                "Your selection is saved. Continue in your agent’s chat to see ideas here."}</p>)}
            {((active && !session.draft) || !!data.captures?.length) &&
              <CaptureShelf data={data} send={send} token={props.token} busy={locked || !!adjusting || !!marking}
                onRestore={() => { setZoom(false); setComparing(false); setChange(undefined); }} />}
            <PinList {...panel} focus={focusedPin} capture={data.capture} />
            {session.paths.length > 0 && <details>
              <summary>Source files</summary>
              {session.paths.map((path) => <p key={path}>{path}</p>)}
            </details>}
          </div>}
      </aside>}
    </div>
    {review && <Review token={props.token} snapshot={review} current={session} close={() => setReview(undefined)} send={send} busy={busy} error={failure || ""} />}
  </main>;
}
