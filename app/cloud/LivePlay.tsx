import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Camera, Check, LoaderCircle, Pause, Play, Redo2, RotateCcw, Undo2 } from "lucide-react";
import { LiveLayout } from "@/lib/cloud/layout-live/LiveLayout";
import type { InstrumentProgram } from "@/lib/cloud/instrument/types";
import type { LiveSurface } from "@/lib/cloud/live";
import type { CloudCapture, CloudOption, CloudResponse, CloudSession, CloudValue } from "@/lib/cloud/types";
import { MomentStrip, quickName } from "./Captures";
import { ModePicker, NavigationBar, NavigationSurface, useNavigation } from "./PreviewNavigation";
import { AdaptiveActions, AdaptiveViewport, DragSurface } from "./AdaptivePlay";
import { startInstrument, type LiveTick } from "./instrument-host";
import { Slider, type Change } from "./Preview";
import type { Send } from "./useCloudSession";

type Props = {
  initial: CloudSession;
  live: LiveSurface;
  data: CloudResponse;
  error: string;
  busy: boolean;
  send: Send;
  close: () => void;
};

function controls(option: CloudOption) {
  return option.controls.map(({ id, value }) => ({ id, value }));
}
function seconds(ms: number) {
  return (ms / 1000).toFixed(3) + " s";
}
function equal(left: CloudValue[], right: CloudValue[]) {
  return left.length === right.length && left.every((v, i) => right[i].id === v.id && right[i].value === v.value);
}
function surfaceKey(s: CloudSession) {
  const idea = s.options.find(o => o.id === s.activeId);
  return JSON.stringify([s.projectId, s.sessionId, s.repoKey, s.baseSha, s.installationId, s.rootPath,
    s.activeId, s.plan?.digest, s.theme, s.reducedMotion, s.scrollY ?? 0, s.route, s.paths, idea?.edits,
    idea?.controls.map(c => [c.id, c.min, c.max, c.step, c.unit])]);
}

// Capture values follow the opening option's control order. A setting that
// needs a source render cannot change behind the visible live controls.
function matchesControls(item: CloudCapture, source: CloudOption, supported: string[], seekable: boolean) {
  const { values, runtime } = item;
  if (runtime && (!seekable || runtime.seed !== undefined || !Number.isInteger(runtime.timeMs) ||
      runtime.timeMs < 0 || runtime.timeMs > 86_400_000)) return false;
  return Array.isArray(values) && values.length === source.controls.length && source.controls.every((control, i) => {
    const saved = values[i];
    if (saved?.id !== control.id || !Number.isFinite(saved.value) ||
        saved.value < control.min || saved.value > control.max) return false;
    const ticks = (saved.value - control.min) / control.step;
    return Math.abs(ticks - Math.round(ticks)) <= 1e-6 && (supported.includes(control.id) || saved.value === control.value);
  });
}

function Instrument({ program, tick, playing, draw, failed }: {
  program: InstrumentProgram; tick: LiveTick; playing: boolean;
  draw: (frame: LiveTick) => void; failed: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<ReturnType<typeof startInstrument> | null>(null);
  const callbacks = useRef({ draw, failed });
  const [initial] = useState({ tick, playing });
  useLayoutEffect(() => { callbacks.current = { draw, failed }; });
  useLayoutEffect(() => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.title = "Live artwork";
    frame.tabIndex = -1;
    frame.inert = true;
    try {
      // The opaque document is set before attachment. Avoid handing a
      // MessagePort to the provisional about:blank frame.
      api.current = startInstrument(frame, program, initial.tick, initial.playing, {
        onFrame: t => callbacks.current.draw(t),
        onFailure: () => callbacks.current.failed(),
      });
      host.current!.appendChild(frame);
    } catch { callbacks.current.failed(); }
    return () => { api.current?.stop(); api.current = null; frame.remove(); };
  }, [program, initial]);
  useLayoutEffect(() => { api.current?.update(tick.values); }, [tick.values]);
  useLayoutEffect(() => { api.current?.playback(playing); }, [playing]);
  // Pausing while a newer draw is in flight must settle on the requested
  // instant, even when it happens to match the previous paused time.
  useLayoutEffect(() => {
    if (program.isSeekable && !playing) api.current?.seek(tick.timeMs);
  }, [program.isSeekable, tick.timeMs, playing]);
  return <div ref={host} className="ce-instrument" />;
}

// Local exploration is independent of request and poll latency. The owner
// decides which settings to send. Captures always refer to runner pixels.
export function LivePlay({ data, initial, live, error, busy, send, close }: Props) {
  const { session } = data;
  const source = initial.options.find(o => o.id === initial.activeId)!;
  const option = session.options.find(o => o.id === initial.activeId);
  const program = live.kind === "instrument" ? live.program : undefined;
  const adaptive = live.kind === "adaptive" ? live : undefined;
  const nav = useNavigation();
  const orbit = useMemo(() => !!adaptive && /canvas|webgl/i.test(adaptive.html) &&
    ["pointerdown", "pointermove", "wheel"].every(event => adaptive.html.includes(event)), [adaptive]);
  const supported = live.kind === "instrument" ? live.program.controls :
    live.kind === "layout" ? live.layout.ids : live.sheet.controls.map(c => c.id);
  const seekable = !!program?.isSeekable;
  const [first] = useState<LiveTick>(() => ({
    values: controls(source), timeMs: initial.runtime?.timeMs ?? program?.timeMs ?? 0,
  }));
  const [committed, markSaved] = useState(first);
  const [history, setHistory] = useState({ index: 0, items: [first] });
  const point = history.items[history.index];
  const [gesture, setGesture] = useState<Change>();
  const [shaping, shape] = useState<CloudValue[]>();
  const [showOriginal, compare] = useState(false);
  const [axes, setAxes] = useState(() => supported.length > 1 ? [0, 1] : [0]);
  // Keep the viewport pinned even if a different device switches the option.
  const [size] = useState(() => ({ width: data.frame?.width ?? 1280, height: data.frame?.height ?? 800 }));
  const [playing, setPlaying] = useState(() => !!program && !initial.reducedMotion && !initial.runtime &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [status, ready] = useState<"opening" | "ready" | "error">("opening");
  const [attempt, restart] = useState(0);
  const [time, setTime] = useState<number>();
  const [name, setName] = useState("");
  const [last, setLast] = useState<string>();
  const [savingTime, setSavingTime] = useState<number>();
  const [saving, setSaving] = useState<"apply" | "capture">();
  const discard = useRef<HTMLDialogElement>(null);
  const readout = useRef<HTMLOutputElement>(null);
  const playhead = useRef<HTMLInputElement>(null);
  const shown = useRef(first);
  const values = shaping ?? (gesture ? point.values.map(c => c.id === gesture.id ? { ...c, value: gesture.value } : c) : point.values);
  const clock = time ?? point.timeMs;
  const readyToPlay = status === "ready";
  const changed = !equal(committed.values, values) || (seekable && !playing && clock !== committed.timeMs);
  const sameSurface = useMemo(() => !!option && !session.draft && !session.approval &&
    surfaceKey(initial) === surfaceKey(session), [initial, session, option]);
  const conflict = !sameSurface || (!saving && option && (!equal(controls(option), committed.values) ||
    (session.runtime?.timeMs ?? program?.timeMs ?? 0) !== committed.timeMs));
  const blocked = busy || !!saving || !!conflict || !readyToPlay || showOriginal || session.status === "rendering";
  const full = (data.captures?.length ?? 0) >= 12;
  const freeze = saving === "apply";
  const knobs = source.controls.filter(c => supported.includes(c.id));
  const canRecall = readyToPlay && !freeze && !conflict && !shaping && !showOriginal;
  const moments = data.captures?.filter(item => item.optionId === initial.activeId &&
    item.baseSha === initial.baseSha && item.route === initial.route && item.theme === initial.theme &&
    item.reducedMotion === initial.reducedMotion && item.scrollY === (data.frame?.scrollY ?? 0) &&
    matchesControls(item, source, supported, seekable)) ?? [];

  useEffect(() => {
    if (!changed && !saving) return;
    function protect(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [changed, saving]);

  function draw(tick: LiveTick) {
    const firstDraw = !readyToPlay;
    shown.current = tick;
    if (readout.current) readout.current.value = seconds(tick.timeMs);
    if (playhead.current && time === undefined) {
      if (tick.timeMs > Number(playhead.current.max)) playhead.current.max = String(tick.timeMs + 15000);
      playhead.current.value = String(tick.timeMs);
    }
    if (firstDraw) ready("ready");
  }
  function stopped() {
    if (playing && seekable) setTime(shown.current.timeMs);
    shape(undefined);
    compare(false);
    setPlaying(false);
    ready("error");
  }

  function record(tick: LiveTick) {
    shape(undefined);
    setGesture(undefined);
    setTime(undefined);
    if (tick.timeMs === point.timeMs && equal(tick.values, point.values)) return;
    const items = [...history.items.slice(0, history.index + 1), tick].slice(-60);
    setHistory({ items, index: items.length - 1 });
  }
  function change(index: number) {
    if (freeze || shaping || showOriginal || index < 0 || index >= history.items.length) return;
    setGesture(undefined);
    setTime(undefined);
    setHistory({ ...history, index });
    if (seekable) setPlaying(false);
  }
  function recall(c: CloudCapture) {
    if (!canRecall || !moments.includes(c)) return;
    if (seekable) setPlaying(false);
    record({ values: c.values, timeMs: c.runtime?.timeMs ?? program?.timeMs ?? 0 });
  }
  function toggle() {
    if (!program || !readyToPlay || freeze) return;
    if (playing && seekable) record({ values, timeMs: shown.current.timeMs });
    setPlaying(!playing);
  }
  function back() {
    if (busy) return;
    if (changed) discard.current?.showModal();
    else close();
  }
  async function save(capture: boolean) {
    if (blocked || (capture && full)) return;
    if (!capture && !changed) { close(); return; }
    // Latch the controls and a paused seek at the click. A slow GPU can
    // still be acknowledging the preceding values. Only a running clock
    // comes from the last displayed frame. Later gestures stay local.
    const snapshot = { values, timeMs: playing ? shown.current.timeMs : clock };
    const timeMs = seekable ? snapshot.timeMs : first.timeMs;
    const input = {
      values: snapshot.values,
      ...(seekable ? { runtime: { timeMs } } : {}),
    };
    const title = name.trim() || quickName(data);
    setLast(undefined);
    setSavingTime(capture && seekable ? timeMs : undefined);
    setSaving(capture ? "capture" : "apply");
    try {
      const ok = await send(capture ? { action: "capture", name: title, ...input }
        : { action: "tune_many", ...input }, session.revision);
      if (ok) {
        markSaved({ values: snapshot.values, timeMs });
        if (!capture) close();
        else { setLast(seekable ? title + " · " + seconds(timeMs) : title); setName(""); }
      }
    } finally { setSaving(undefined); }
  }
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.defaultPrevented || discard.current?.open || e.repeat || e.altKey || e.target instanceof HTMLSelectElement ||
          (e.target instanceof HTMLInputElement && e.target.type !== "range")) return;
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() !== "z") return;
        e.preventDefault();
        change(history.index + (e.shiftKey ? 1 : -1));
      } else if (e.key.toLowerCase() === "c") {
        e.preventDefault(); void save(true);
      } else if (e.code === "Space" && program && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault(); toggle();
      } else if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) back();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  const gestures = { values, preview: shape, disabled: !readyToPlay || freeze || !!gesture,
    commit: (next: CloudValue[]) => record({ values: next, timeMs: clock }) };
  return <main className={"ce-root ce-player editor-shell" + (adaptive ? " ce-adaptive" : "")}
    data-testid="live-player" data-state={status} data-revision={session.revision}
    data-editor-theme={session.theme}>
    <header className="ce-header">
      <div className="ce-panel ce-row ce-player-title">
        <button aria-label="Back to ideas" title="Back to ideas" disabled={busy} onClick={back}><ArrowLeft size={16} /></button>
        <span className="ce-cut">{source.title}</span>
      </div>
      <div className="ce-panel ce-actions">
        <button title="Undo adjustment" aria-label="Undo adjustment" disabled={freeze || !!shaping || showOriginal || history.index === 0}
          onClick={() => change(history.index - 1)}><Undo2 size={16} /></button>
        <button title="Redo adjustment" aria-label="Redo adjustment" disabled={freeze || !!shaping || showOriginal || history.index === history.items.length - 1}
          onClick={() => change(history.index + 1)}><Redo2 size={16} /></button>
        <button className="ce-primary" data-testid="live-apply" disabled={busy || !!shaping || showOriginal || (changed && blocked)}
          onClick={() => changed ? void save(false) : close()}>
          {freeze ? "Applying…" : changed ? "Apply & exit" : "Done"}
        </button>
      </div>
    </header>
    {(error || conflict || status === "error") && <div role="alert" className="ce-alert ce-panel ce-row">
      {conflict ? "This idea changed in another session. Your live adjustments are still here. Return to ideas to check the saved version."
        : status === "error" ? <>
          <span>Live view stopped. Your adjustments are still here.</span>
          <button type="button" className="ce-text-button" disabled={busy} onClick={() => {
            ready("opening");
            restart(n => n + 1);
          }}>Retry live view</button>
        </> : error}
    </div>}
    <div className="ce-body">
      <section className="ce-workspace" aria-label="Play">
        <div className="ce-caption ce-row">
          <span className="ce-row ce-cut"><span className="ce-status-light" data-on={readyToPlay} />
            {readyToPlay ? (adaptive ? showOriginal ? "Original" : "Live app" : program ? "Live artwork" : "Live layout") :
              status === "error" ? "Preview stopped" : "Starting…"}
          </span>
          {adaptive && <ModePicker nav={nav} orbit={orbit} disabled={blocked || !!shaping || !!gesture} />}
          <span className="ce-cut ce-source-caption">{session.repoKey} · {initial.baseSha.slice(0, 8)}</span>
        </div>
        <div className="ce-viewport">
          <div className="ce-artboard ce-live-screen" data-testid="live-screen"
            style={adaptive ? { aspectRatio: size.width / size.height, width: "min(100%," + (100 * size.width / size.height) + "cqh)" } : undefined}>
            {live.kind === "adaptive" ?
              <AdaptiveViewport key={attempt} cameraRef={nav.camera} transform={nav.transform} live={live} showOriginal={showOriginal} values={values} {...size}
                ready={() => ready("ready")} failed={stopped} />
              : live.kind === "layout" ? <LiveLayout key={attempt} layout={live.layout} values={values} onReady={ok => ready(ok ? "ready" : "error")} />
              : <Instrument key={attempt} program={live.program} tick={{ values, timeMs: clock }} playing={playing}
                  draw={draw} failed={stopped} />}
            {adaptive && readyToPlay && !showOriginal && (nav.mode === "Tune"
              ? <DragSurface {...gestures} x={knobs[axes[0]]} y={knobs[axes[1]]} />
              : !freeze && <NavigationSurface key={nav.mode} nav={nav} />)}
            {!readyToPlay && sameSurface && data.frame?.image.startsWith("data:image/png;base64,") &&
              // eslint-disable-next-line @next/next/no-img-element -- Last sealed runner still until live pixels are ready.
              <img alt="Last saved preview" src={data.frame.image} />}
          </div>
        </div>
        {adaptive && (nav.mode === "Tune"
          ? <AdaptiveActions {...gestures} controls={knobs} axes={axes} setAxes={setAxes} compare={compare} />
          : <NavigationBar nav={nav} disabled={!readyToPlay || freeze}
              restart={() => { ready("opening"); restart(n => n + 1); }} />)}
        {program && <div className="ce-transport ce-panel ce-row">
          <button onClick={toggle} disabled={!readyToPlay || freeze} aria-label={playing ? "Pause artwork" : "Play artwork"}>
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          {seekable && <input ref={playhead} type="range" min="0" max={Math.max(30000, first.timeMs + 15000)}
            disabled={!readyToPlay || freeze} defaultValue={first.timeMs} step="1" aria-label="Playhead in milliseconds"
            onChange={e => { setPlaying(false); setTime(e.currentTarget.valueAsNumber); }}
            onPointerUp={e => record({ values, timeMs: e.currentTarget.valueAsNumber })}
            onKeyUp={e => { if (/^(Arrow|Page|Home|End)/.test(e.key)) record({ values, timeMs: e.currentTarget.valueAsNumber }); }}
            onBlur={e => { if (time !== undefined) record({ values, timeMs: e.currentTarget.valueAsNumber }); }} />}
          <output ref={readout} aria-live="off">{seconds(first.timeMs)}</output>
        </div>}
        {sameSurface && <div className="ce-quick-recall">
          <MomentStrip items={moments} disabled={!canRecall} recall={recall} />
        </div>}
      </section>
      <aside className="ce-inspector ce-panel ce-stack" aria-label="Live controls">
        <div className="ce-heading ce-row">
          <h1>Tune</h1>
          <button title="Reset to opening values" aria-label="Reset to opening values"
            onClick={() => { record(first); if (seekable) setPlaying(false); }}
            disabled={!readyToPlay || freeze || !!shaping || showOriginal}><RotateCcw size={15} /></button>
        </div>
        <div className="ce-knobs">
          {knobs.map(control => <Slider key={control.id}
            control={{ ...control, value: showOriginal ? 0 : (shaping ?? point.values).find(c => c.id === control.id)!.value }}
            revision={initial.revision} preview={setGesture} change={gesture}
            disabled={!readyToPlay || freeze || !!shaping || showOriginal}
            commit={c => record({ values: point.values.map(v => v.id === c.id ? { id: c.id, value: c.value } : v),
              timeMs: seekable && playing ? shown.current.timeMs : clock })} />)}
        </div>
        <div className="ce-stack ce-player-save">
          <div className="ce-row">
            <input maxLength={64} placeholder={quickName(data)} value={name} onChange={e => setName(e.target.value)}
              disabled={busy || full} aria-label="Moment name" />
            <button className="ce-primary" data-testid="live-capture" disabled={blocked || full}
              title="Capture this moment (C)" onClick={() => save(true)}>
              {saving === "capture" ? <LoaderCircle size={15} /> : <Camera size={15} />} Capture
            </button>
          </div>
          <p role="status" className="ce-row">
            {saving === "capture" ? (savingTime === undefined ? "Saving in the cloud. Keep playing."
              : <>Saving {seconds(savingTime)}. Keep playing.</>) : full ? "Return to ideas to clear a capture slot."
              : last ? <><Check size={14} /> Saved {last}</> : seekable ? "Save settings and the precise playhead."
              : adaptive ? "Captures save settings. Camera and motion may reset."
              : program ? "Saves the settings. Motion resets on restore." : "Studio checks the layout in the cloud when you save."}
          </p>
        </div>
        {knobs.length < source.controls.length && <p>Other controls need a source render. Use them back in the editor.</p>}
      </aside>
    </div>
    <dialog ref={discard} className="ce-dialog ce-panel ce-small-dialog" aria-label="Leave live editing">
      <div className="ce-stack"><h2>Leave without applying?</h2>
        <p>Saved captures will stay. Your latest adjustments will be lost.</p>
        <div className="ce-row"><button onClick={() => discard.current?.close()}>Keep playing</button>
          <button className="ce-primary" onClick={close}>Discard adjustments</button></div>
      </div>
    </dialog>
  </main>;
}
