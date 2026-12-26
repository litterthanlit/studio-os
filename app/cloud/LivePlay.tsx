import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Camera, Check, LoaderCircle, Pause, Play, Redo2, RotateCcw, Undo2 } from "lucide-react";
import { LiveLayout, type LayoutRegion } from "@/lib/cloud/layout-live/LiveLayout";
import type { InstrumentProgram } from "@/lib/cloud/instrument/types";
import type { LiveSurface } from "@/lib/cloud/live";
import { isPreviewView, type PreviewView } from "@/lib/cloud/preview-view";
import type { CloudCapture, CloudOption, CloudResponse, CloudSession, CloudValue, PlayAnnotation, PlayFocus } from "@/lib/cloud/types";
import { MomentStrip, quickName } from "./Captures";
import { ModePicker, NavigationBar, NavigationSurface, useNavigation } from "./PreviewNavigation";
import { AdaptiveActions, AdaptiveViewport, DragSurface, type Spot } from "./AdaptivePlay";
import { axesFor, nearby, PlayPoint, sourcePoint } from "./PlayPoint";
import { visiblePin } from "@/lib/cloud/mark";
import { startInstrument, type LiveTick } from "./instrument-host";
import { adaptiveReadouts } from "./adaptive-readout";
import { Slider, type Change } from "./Preview";
import type { Send } from "./useCloudSession";

type Props = {
  initial: CloudSession;
  branchId?: string;
  live: LiveSurface;
  data: CloudResponse;
  error: string;
  busy: boolean;
  refreshing?: boolean;
  send: Send;
  close: () => void;
};

// Only recalling a capture moves the view with undo. Ordinary navigation
// and adjustments stay independent, including while a capture is saving.
type Step = LiveTick & { framing?: { before: PreviewView; after?: PreviewView; prior?: PlayFocus; next?: PlayFocus } };
type Adjustments = { index: number; items: Step[] };
type Comparison = { id: string; previous: Adjustments; view?: PreviewView; focus?: PlayFocus; dirty: boolean };

function append(history: Adjustments, tick: Step) {
  const items = [...history.items.slice(0, history.index + 1), tick].slice(-60);
  return { items, index: items.length - 1 };
}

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
    s.plan?.digest, s.theme, s.reducedMotion, s.scrollY ?? 0, s.route, s.paths, idea?.edits,
    idea?.controls.map(c => [c.id, c.min, c.max, c.step, c.unit])]);
}

// Capture values follow the opening option's control order. A setting that
// needs a source render cannot change behind the visible live controls.
function matchesControls(item: CloudCapture, source: CloudOption, supported: string[], seekable: boolean) {
  const { values, runtime } = item;
  if (item.view !== undefined && !isPreviewView(item.view)) return false;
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

// Sample only the opening runner PNG. The live iframe stays opaque and
// movement, new captures and incoming ideas cannot change the room lighting.
function useDarkStage(image?: string) {
  const [opening] = useState(image);
  const [dark, setDark] = useState(false);
  useEffect(() => {
    if (!opening?.startsWith("data:image/png;base64,")) return;
    const frame = new Image();
    frame.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 12;
      canvas.height = 8;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(frame, 0, 0, 12, 8);
      const rgba = ctx.getImageData(0, 0, 12, 8).data;
      let dim = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const light = .2126 * rgba[i] + .7152 * rgba[i + 1] + .0722 * rgba[i + 2];
        if (rgba[i + 3] > 240 && light < 96) dim++;
      }
      if (dim > 12 * 8 * .6) setDark(true);
    };
    frame.src = opening;
    return () => { frame.onload = null; };
  }, [opening]);
  return dark;
}

// Local exploration is independent of request and poll latency. The owner
// decides which settings to send. Captures always refer to runner pixels.
export function LivePlay({ data, initial, live, error, busy, send, close, branchId, refreshing }: Props) {
  const { session } = data;
  const source = initial.options.find(o => o.id === initial.activeId)!;
  const activeId = branchId ?? initial.activeId;
  const option = session.options.find(o => o.id === activeId);
  const program = live.kind === "instrument" ? live.program : undefined;
  const adaptive = live.kind === "adaptive" ? live : undefined;
  const darkStage = useDarkStage(adaptive ? data.frame?.image : undefined);
  const controlReadout = useMemo(() => adaptive && adaptiveReadouts(adaptive), [adaptive]);
  const nav = useNavigation(initial.playView);
  const tuneRef = useRef<((values: CloudValue[], at?: number) => void) | null>(null);
  const orbit = useMemo(() => !!adaptive && /canvas|webgl/i.test(adaptive.html) &&
    ["pointerdown", "pointermove", "wheel"].every(event => adaptive.html.includes(event)), [adaptive]);
  const supported = live.kind === "instrument" ? live.program.controls :
    live.kind === "layout" ? live.layout.ids : live.sheet.controls.map(c => c.id);
  const seekable = !!program?.isSeekable;
  const [first] = useState<LiveTick>(() => ({
    values: controls(source), timeMs: initial.runtime?.timeMs ?? program?.timeMs ?? 0,
  }));
  const [committed, markSaved] = useState(first);
  const [unconfirmed, setUnconfirmed] = useState<{ id: string; tick: LiveTick; title?: string; pin: boolean }>();
  const [history, setHistory] = useState<Adjustments>({ index: 0, items: [first] });
  const [comparison, setComparison] = useState<Comparison>();
  const point = history.items[history.index];
  const [gesture, setGesture] = useState<Change>();
  const [shaping, shape] = useState<CloudValue[]>();
  const [showOriginal, compare] = useState(false);
  const [focus, setFocus] = useState(initial.playFocus);
  const layoutRegions = useRef<LayoutRegion[]>([]);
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
  const [saving, setSaving] = useState<"apply" | "capture" | "branch" | "pin">();
  const [pinned, setPinned] = useState(false);
  const [leavingWithDraft, setLeavingWithDraft] = useState(false);
  const discard = useRef<HTMLDialogElement>(null);
  const readout = useRef<HTMLOutputElement>(null);
  const playhead = useRef<HTMLInputElement>(null);
  const shown = useRef(first);
  const values = shaping ?? (gesture ? point.values.map(c => c.id === gesture.id ? { ...c, value: gesture.value } : c) : point.values);
  const clock = time ?? point.timeMs;
  const readyToPlay = status === "ready";
  const changed = !equal(committed.values, values) || (seekable && !playing && clock !== committed.timeMs);
  const unsaved = changed || !!comparison?.dirty;
  const sameSurface = useMemo(() => !!option && session.activeId === activeId && !session.draft && !session.approval &&
    surfaceKey(initial) === surfaceKey(session), [initial, session, activeId, option]);
  // A poll can be the first receipt after a lost response or token renewal.
  // Advance only the saved baseline. The hand may already have moved again.
  if (sameSurface && unconfirmed && data.lastPlaySaveId === unconfirmed.id) {
    markSaved(unconfirmed.tick);
    setLast(unconfirmed.title);
    setPinned(unconfirmed.pin);
    setUnconfirmed(undefined);
  }
  const conflict = !sameSurface || (!saving && option && (!equal(controls(option), committed.values) ||
    (session.runtime?.timeMs ?? program?.timeMs ?? 0) !== committed.timeMs));
  const blocked = busy || !!saving || !!conflict || !readyToPlay || showOriginal || session.status === "rendering";
  const full = (data.captures?.length ?? 0) >= 12;
  const freeze = saving === "apply" || saving === "branch";
  const knobs = source.controls.filter(c => supported.includes(c.id));
  const axes = axesFor(knobs, focus);
  const target = focus?.point;
  const shared = pinned && target && !changed && !conflict ? session.annotations?.findLast(p =>
    p.kind === "pin" && p.points[0][0] === target[0] && p.points[0][1] === target[1] &&
    p.values && visiblePin(p, session, data.capture)) : undefined;
  const canPoint = (!program || (seekable && !playing)) && !nav.rotated;
  const view = nav.snapshot();
  const newIdeas = session.options.filter(o => o.id !== activeId && !initial.options.some(i => i.id === o.id)).length;
  function localControls(p: Spot) {
    const xy = sourcePoint(p, view, size);
    if (!xy) return;
    const ids = nearby(live, xy, size, layoutRegions.current).filter(id => knobs.some(c => c.id === id));
    return { point: xy, axes: ids.slice(0, 2) };
  }
  function pick(p: Spot) {
    const choice = localControls(p);
    setPinned(false);
    if (!choice) return setFocus(undefined);
    setFocus(choice.axes.length ? choice : { point: choice.point, axes: axes.map(i => knobs[i].id) });
  }
  function hint(p: Spot) {
    const id = localControls(p)?.axes[0];
    return knobs.find(c => c.id === id)?.label;
  }
  // On the first drag use the controls under the pointer. A deliberate
  // selection then stays put, so repeated drags can start anywhere.
  function at(p: Spot) {
    const choice = localControls(p);
    if (!choice?.axes.length) return;
    setFocus(choice);
    return choice.axes.map(id => knobs.find(c => c.id === id)!);
  }
  const nearbyIds = target && canPoint && !shaping ? nearby(live, target, size, layoutRegions.current) : [];
  const labels = axes.map(i => knobs[i]).filter(c => nearbyIds.includes(c.id));
  const canRecall = readyToPlay && !freeze && !shaping && !showOriginal && !gesture;
  const moments = conflict ? [] : data.captures?.filter(item => item.optionId === activeId &&
    item.baseSha === initial.baseSha && item.route === initial.route && item.theme === initial.theme &&
    item.reducedMotion === initial.reducedMotion && item.scrollY === (data.frame?.scrollY ?? 0) &&
    matchesControls(item, source, supported, seekable)) ?? [];
  const selected = moments.find(item => item.id === comparison?.id);

  useEffect(() => {
    if (!unsaved && !saving) return;
    function protect(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [unsaved, saving]);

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
    setComparison(undefined);
    setHistory(append(history, tick));
  }
  function change(index: number) {
    if (freeze || shaping || showOriginal || index < 0 || index >= history.items.length) return;
    if (comparison && index < history.index) return recall();
    setGesture(undefined);
    setTime(undefined);
    setComparison(undefined);
    const framing = history.items[Math.max(index, history.index)].framing;
    if (framing) {
      if (adaptive) nav.restore(index < history.index ? framing.before : framing.after);
      setFocus(index < history.index ? framing.prior : framing.next);
    }
    setHistory({ ...history, index });
    if (seekable) {
      if (!framing && history.items[index].timeMs !== clock) clearTimedPoint();
      setPlaying(false);
    }
  }
  function recall(c?: CloudCapture) {
    if (!canRecall || (c && (conflict || !moments.includes(c)))) return;
    if (seekable) setPlaying(false);
    setTime(undefined);
    if (!c) {
      if (!comparison) return;
      if (adaptive) nav.restore(comparison.view);
      setFocus(comparison.focus);
      setHistory(comparison.previous);
      setComparison(undefined);
      return;
    }
    // Compare as many captures as needed without consuming undo slots or
    // discarding redo. A deliberate adjustment adopts the visible copy.
    let previous = comparison?.previous ?? history;
    if (!comparison && seekable && playing) {
      const items = history.items.slice();
      items[history.index] = { ...point, timeMs: shown.current.timeMs };
      previous = { ...history, items };
    }
    const view = comparison?.view ?? (adaptive ? nav.snapshot() : undefined);
    const prior = comparison ? comparison.focus : focus;
    setComparison({ id: c.id, previous, focus: prior, view, dirty: comparison?.dirty ?? changed });
    setFocus(c.focus);
    if (adaptive) nav.restore(c.view);
    setHistory(append(previous, {
      values: c.values, timeMs: c.runtime?.timeMs ?? program?.timeMs ?? 0,
      framing: { before: view ?? nav.snapshot(), after: c.view, prior, next: c.focus },
    }));
  }
  async function branch() {
    if (blocked || !canRecall || !selected || session.options.length >= 24) return;
    setSaving("branch");
    try {
      // Re-render and check the capture before activating the clone. The
      // original and the local undo stack survive a failed or stale request.
      if (await send({ action: "restore_capture", id: selected.id, fork: true }, session.revision)) {
        markSaved({ values: selected.values, timeMs: selected.runtime?.timeMs ?? program?.timeMs ?? 0 });
        setLast(undefined);
      }
    } finally { setSaving(undefined); }
  }
  function clearTimedPoint() {
    setFocus(current => current?.point ? { axes: current.axes } : current);
  }
  function toggle() {
    if (!program || !readyToPlay || freeze || shaping) return;
    if (playing && seekable) record({ values, timeMs: shown.current.timeMs });
    if (!playing && seekable) clearTimedPoint();
    setPlaying(!playing);
  }
  function back(saveDraft = false) {
    if (busy || shaping) return;
    if (saveDraft && changed && !comparison?.dirty) return void save(false);
    if (unsaved) {
      setLeavingWithDraft(saveDraft && changed);
      discard.current?.showModal();
    }
    else close();
  }
  async function save(capture: boolean, annotation?: PlayAnnotation) {
    if (blocked || (capture ? full : shaping || gesture)) return false;
    if (!capture && !changed && !annotation) { close(); return true; }
    // Latch the controls and a paused seek at the click. A slow GPU can
    // still be acknowledging the preceding values. Only a running clock
    // comes from the last displayed frame. Later gestures stay local.
    const snapshot = { values, timeMs: playing ? shown.current.timeMs : clock };
    const timeMs = seekable ? snapshot.timeMs : first.timeMs;
    const input = {
      saveId: crypto.randomUUID(),
      values: snapshot.values,
      ...(seekable ? { runtime: { timeMs } } : {}),
      ...(adaptive ? { view: nav.snapshot() } : {}),
      focus: focus && (nav.rotated || playing) ? { axes: focus.axes } : focus ?? null,
    };
    const title = name.trim() || quickName(data);
    setLast(undefined);
    setSavingTime(capture && seekable ? timeMs : undefined);
    setSaving(capture ? "capture" : annotation ? "pin" : "apply");
    setPinned(false);
    try {
      const ok = await send(capture ? { action: "capture", name: title, ...input }
        : { action: "tune_many", annotation, ...input }, session.revision);
      if (!ok) {
        setUnconfirmed({ id: input.saveId, tick: { values: snapshot.values, timeMs },
          title: capture ? title : undefined, pin: !!annotation });
      } else {
        setUnconfirmed(undefined);
        markSaved({ values: snapshot.values, timeMs });
        if (annotation) setPinned(true);
        else if (!capture) close();
        else { setLast(seekable ? title + " · " + seconds(timeMs) : title); setName(""); }
      }
      return ok;
    } finally { setSaving(undefined); }
  }
  const handleKey = useEffectEvent((e: KeyboardEvent) => {
      if (refreshing || e.defaultPrevented || discard.current?.open || e.repeat || e.altKey || (e.target instanceof Element && e.target.closest("dialog")) ||
          e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement ||
          (e.target instanceof HTMLInputElement && e.target.type !== "range")) return;
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() !== "z") return;
        e.preventDefault();
        change(history.index + (e.shiftKey ? 1 : -1));
      } else if (e.key.toLowerCase() === "c") {
        e.preventDefault(); void save(true);
      } else if (e.code === "Space" && program && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault(); toggle();
      } else if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) {
        if (shaping) return;
        if (target) setFocus(undefined);
        else if (comparison) recall();
        else back();
      }
  });
  useEffect(() => {
    const keys = (e: KeyboardEvent) => handleKey(e);
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const gestures = { values, preview: shape, shaping: !!shaping, disabled: !readyToPlay || freeze || !!gesture,
    commit: (next: CloudValue[]) => record({ values: next, timeMs: seekable && playing ? shown.current.timeMs : clock }) };
  const actions = !!knobs.length && (nav.mode === "Tune"
    ? <AdaptiveActions {...gestures} controls={knobs} axes={axes}
        setAxes={next => setFocus({ point: target, axes: next.map(i => knobs[i].id) })} compare={adaptive ? compare : undefined} />
    : <NavigationBar nav={nav} disabled={!readyToPlay || freeze}
        restart={() => { nav.resetCamera(); ready("opening"); restart(n => n + 1); }} />);
  const caption = !readyToPlay ? (status === "error" ? "Preview stopped" : "Starting…")
    : showOriginal ? "Original" : program ? (canPoint ? "Tap to pin · Drag to tune" : "Drag to tune")
    : nav.mode !== "Tune" ? "Live app" : nav.rotated || target ? "Drag to tune" : "Tap a detail · Drag to tune";
  return <main className={"ce-root ce-player editor-shell" + (adaptive ? " ce-adaptive" : "")}
    data-testid="live-player" data-state={status} data-revision={session.revision}
    data-editor-theme={darkStage ? "dark" : session.theme}>
    <header className="ce-header" title={session.repoKey + " · " + initial.baseSha.slice(0, 8)}>
      <div className="ce-panel ce-row ce-player-title">
        <button aria-label="Back to ideas" title="Back to ideas" disabled={busy || !!shaping} onClick={() => back()}><ArrowLeft size={16} /></button>
        <span className="ce-cut" role="status">{newIdeas ? newIdeas + (newIdeas === 1 ? " new idea" : " new ideas") + " · Back to compare" : option?.title ?? source.title}</span>
      </div>
      {adaptive && <div className="ce-play-tools ce-row" title={caption}>
        <ModePicker nav={nav} orbit={orbit} disabled={blocked || !!shaping || !!gesture} />
        {actions}
      </div>}
      <div className="ce-panel ce-actions">
        <button title="Reset to opening values" aria-label="Reset to opening values"
          onClick={() => { record(first); if (seekable) setPlaying(false); }}
          disabled={!readyToPlay || freeze || !!shaping || showOriginal}><RotateCcw size={15} /></button>
        <button title="Undo adjustment" aria-label="Undo adjustment" disabled={freeze || !!shaping || showOriginal || history.index === 0}
          onClick={() => change(history.index - 1)}><Undo2 size={16} /></button>
        <button title="Redo adjustment" aria-label="Redo adjustment" disabled={freeze || !!shaping || showOriginal || history.index === history.items.length - 1}
          onClick={() => change(history.index + 1)}><Redo2 size={16} /></button>
        <button className="ce-primary" data-testid="live-apply" disabled={busy || !!shaping || showOriginal || (changed && blocked)}
          title={changed ? "Save this idea in Studio and exit. Repository unchanged." : "Return to ideas"}
          onClick={() => back(true)}>
          {saving === "apply" ? "Applying…" : changed ? "Save & exit" : "Done"}
        </button>
      </div>
    </header>
    {(error || conflict || status === "error") && <div role="alert" className="ce-alert ce-panel ce-row">
      {conflict ? <>
        <span>This idea changed in another session. Download your adjustments before returning to ideas.</span>
        <a download="play-settings.json" href={"data:application/json;charset=utf-8," +
          encodeURIComponent(JSON.stringify({ optionId: activeId, baseSha: initial.baseSha, values, timeMs: clock, view, focus }, null, 2))}>
          Download settings
        </a>
      </>
        : status === "error" ? <>
          <span>Live view stopped. Your adjustments are still here.</span>
          <button type="button" className="ce-text-button" disabled={busy} onClick={() => {
            ready("opening");
            nav.resetCamera();
            restart(n => n + 1);
          }}>Retry live view</button>
        </> : error}
    </div>}
    <div className="ce-body">
      <section className="ce-workspace" aria-label="Play">
        {!adaptive && <div className="ce-caption ce-row">
          <span className="ce-row ce-cut"><span className="ce-status-light" data-on={readyToPlay} />
            {caption}
          </span>
          <span className="ce-cut ce-source-caption">{session.repoKey} · {initial.baseSha.slice(0, 8)}</span>
        </div>}
        <div className="ce-viewport">
          <div className="ce-artboard ce-live-screen" data-testid="live-screen"
            style={adaptive ? { aspectRatio: size.width / size.height, width: "min(100%," + (100 * size.width / size.height) + "cqh)" } : undefined}>
            {live.kind === "adaptive" ?
              <AdaptiveViewport key={attempt} cameraRef={nav.camera} tuneRef={tuneRef} transform={nav.transform} live={live} showOriginal={showOriginal} values={values} {...size}
                ready={() => ready("ready")} failed={stopped} />
              : live.kind === "layout" ? <LiveLayout key={attempt} regions={layoutRegions} layout={live.layout} values={values} onReady={ok => ready(ok ? "ready" : "error")} />
              : <Instrument key={attempt} program={live.program} tick={{ values, timeMs: clock }} playing={playing}
                  draw={draw} failed={stopped} />}
            {readyToPlay && !showOriginal && !!knobs.length && (nav.mode === "Tune"
              ? <DragSurface {...gestures} tuneRef={tuneRef} x={knobs[axes[0]]} y={knobs[axes[1]]}
                  pick={canPoint ? pick : undefined}
                  at={canPoint && !focus && !program ? at : undefined}
                  hint={canPoint && !focus && !program ? hint : undefined} />
              : !freeze && <NavigationSurface key={nav.mode} nav={nav} />)}
            {target && canPoint && readyToPlay && nav.mode === "Tune" && !showOriginal && !shaping && !gesture &&
              <PlayPoint key={target.join()} point={target} view={view} size={size} labels={labels} blocked={!!blocked || !!comparison || !!gesture}
                shared={shared}
                instant={seekable ? seconds(clock) : undefined}
                clear={() => setFocus(undefined)} pin={a => save(false, a)} error={error} />}
            {!readyToPlay && sameSurface && data.frame?.image.startsWith("data:image/png;base64,") &&
              // eslint-disable-next-line @next/next/no-img-element -- Last sealed runner still until live pixels are ready.
              <img alt="Last saved preview" src={data.frame.image} />}
          </div>
        </div>
        {!adaptive && actions}
        {program && <div className="ce-transport ce-panel ce-row">
          <button onClick={toggle} disabled={!readyToPlay || freeze} aria-label={playing ? "Pause artwork" : "Play artwork"}>
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          {seekable && <input ref={playhead} type="range" min="0" max={Math.max(30000, first.timeMs + 15000)}
            disabled={!readyToPlay || freeze} defaultValue={first.timeMs} step="1" aria-label="Playhead in milliseconds"
            onChange={e => { setPlaying(false); clearTimedPoint(); setTime(e.currentTarget.valueAsNumber); }}
            onPointerUp={e => record({ values, timeMs: e.currentTarget.valueAsNumber })}
            onKeyUp={e => { if (/^(Arrow|Page|Home|End)/.test(e.key)) record({ values, timeMs: e.currentTarget.valueAsNumber }); }}
            onBlur={e => { if (time !== undefined) record({ values, timeMs: e.currentTarget.valueAsNumber }); }} />}
          <output ref={readout} aria-live="off">{seconds(first.timeMs)}</output>
        </div>}
        {(sameSurface || comparison) && <div className="ce-quick-recall">
          <MomentStrip items={moments} disabled={!canRecall} recall={recall}
            comparing={!!comparison} selected={selected} branch={branch}
            branching={saving === "branch"} blocked={blocked} limit={session.options.length >= 24} />
        </div>}
      </section>
      <aside className="ce-inspector ce-panel ce-stack" aria-label="Live controls">
        {!adaptive && <h1 className="ce-heading">Tune</h1>}
        <div className="ce-knobs">
          {knobs.map(control => <Slider key={control.id} readout={controlReadout}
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
              title="Save this draft and a moment in Studio (C). Repository unchanged." onClick={() => save(true)}>
              {saving === "capture" ? <LoaderCircle size={15} /> : <Camera size={15} />} Capture
            </button>
          </div>
          <p role="status" className="ce-row">
            {saving === "capture" ? (savingTime === undefined ? "Saving in the cloud. Keep playing."
              : <>Saving {seconds(savingTime)}. Keep playing.</>)
              : saving === "pin" ? "Saving your note…"
              : shared && !shared.resolved ? "An idle chat needs a prompt. Paste it there to continue."
              : shared?.resolved?.by === "agent" ? "Your agent answered this pin with a new idea."
              : saving === "branch" ? "Checking the saved image before making a copy…"
              : selected && session.options.length >= 24 ? "All 24 ideas are in use. You can still compare moments."
              : selected ? "Branch to edit a copy. The original stays in Ideas."
              : comparison && branchId ? "Editing a new copy. Your original is in Ideas."
              : full ? "Return to ideas to clear a capture slot."
              : last ? <><Check size={14} /> Saved {last} in Studio{changed && ". New edits are local."}</>
              : seekable ? "Save settings and the precise playhead."
              : adaptive && orbit ? "Saves settings, pan and zoom. No motion or orbit."
              : adaptive ? "Saves settings, pan and zoom. Motion may restart."
              : program ? "Saves the settings. Motion resets on restore." : "Saves a checked layout in Studio. Code stays unchanged."}
          </p>
        </div>
        {knobs.length < source.controls.length && <p>Other controls need a source render. Use them back in the editor.</p>}
      </aside>
    </div>
    <dialog ref={discard} className="ce-dialog ce-panel ce-small-dialog" aria-label="Leave live editing">
      <div className="ce-stack"><h2>{leavingWithDraft ? "Save this draft and leave Play?" : "Leave Play?"}</h2>
        <p>{comparison?.dirty ? "Your earlier edits will be lost. Return to My edits to save them first."
          : "Saved moments will stay. Your latest adjustments will be lost."}</p>
        <div className="ce-row"><button onClick={() => discard.current?.close()}>Keep playing</button>
          {leavingWithDraft ?
            <button className="ce-primary" disabled={blocked} onClick={() => { discard.current?.close(); void save(false); }}>Save & exit</button> :
            <button className="ce-primary" onClick={close}>Discard adjustments</button>}</div>
      </div>
    </dialog>
  </main>;
}
