import React, {
  useEffect as effect,
  useRef as ref,
  useState as state,
} from "react";
import {
  ArrowLeft,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Code2,
  Columns2,
  Copy,
  FileCode2,
  Layers,
  Link2,
  ListTree,
  Minus,
  Monitor,
  Moon,
  MousePointer2,
  PanelLeft,
  PanelRight,
  Plus,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  SquareSplitHorizontal,
  Sun,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { useRailResize } from "../../app/canvas-v1/hooks/useRailResize";
import { before as was, checkChange, unresolvedFrom } from "../../lib/editor/check";
import { unreadable } from "../../lib/editor/contrast";
import {
  activeOf,
  afterWrite,
  applyOps,
  linesOf,
  MAX_TEXT,
  same,
} from "../../lib/editor/document";
import { formatGap, parseGap } from "../../lib/canvas/alignment-grid";
import { nameOf } from "../../lib/editor/differences";
import { diff, patch } from "../../lib/editor/patch";
import * as grouping from "../../lib/editor/groups";
import { openFrame, shownIn, SILENT } from "../../lib/editor/frame";
import { B, clamp, ic } from "./controls";
import { Layers as LayersPanel, layerName } from "./Layers.jsx";
import { Segmented } from "./Segmented";
import { changed, isUse, nodeOf, pick, scopesOf } from "./parts.mjs";
import { inWindow, laidOut, onBench, RAIL } from "./room.mjs";
import { useGlide, useSelectionGlide, useStable } from "./smooth.mjs";
import { checkPlaces, PlacesReview, recheck, useReach, WhatElse } from "./WhatElse.jsx";
import { drawnName, isPage, pageTitle } from "../../lib/editor/cloud/pages";

/** Each corner of the frame, and which way is inward from it. */
const CORNERS = [
  ["nw", "top left", 1],
  ["ne", "top right", -1],
  ["se", "bottom right", -1],
  ["sw", "bottom left", 1],
];
/** A page with only the reason it stopped on it is no taller than this. */
const NOTICE = 120;
const STATES = {
  Default: null,
  Hover: "hover",
  Pressed: "active",
  Focus: "focus",
};
const uid = () => Math.random().toString(36).slice(2, 10);
const moment = (name, edits) => ({ id: uid(), name, at: Date.now(), edits });
const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");
const withActive = (doc, edits) => ({
  ...doc,
  variants: doc.variants.map((v) =>
    v.id === activeOf(doc).id ? { ...v, edits } : v,
  ),
});

/** Gets code for a page that started without it. Every frame in the editor asks the same one.
 *  @type {React.Context<import("../../lib/editor/local").CodeHost["later"]>} */
export const Rest = React.createContext(undefined);
/** The address a whole app is at, when that isn't the one it opens with. */
const At = React.createContext(undefined);

/** The component itself, running in a page of its own. `line` is how the editor talks to it. */
function Live({ html, shown, line: lineRef, hear, width, height, least = 0, title, inert, theme, dragging }) {
  const frame = ref(null);
  const own = ref(null);
  const on = useStable({ hear: hear ?? (() => {}) });
  const rest = React.useContext(Rest);
  const at = React.useContext(At);
  const [tall, setTall] = state(700);
  const [response, answered] = state(null);
  const starting = !response || response.html !== html || response.at !== at;
  const silent = !starting && response.silent;
  effect(() => {
    const live = openFrame(frame.current, html, (message) => {
      if (message.type === "ready" || message.type === "problem") {
        answered({ html, at, silent: message.type === "problem" && message.message === SILENT });
      }
      if (message.type === "size") setTall(Math.max(24, message.height));
      on.hear(message);
    }, { later: rest && ((names) => rest(html, names)), at });
    own.current = live;
    if (lineRef) lineRef.current = live;
    return () => {
      live.close();
      if (lineRef?.current === live) lineRef.current = null;
    };
  }, [html, at, lineRef, on, rest]);
  effect(() => {
    if (!dragging) own.current?.show(shown, false);
  }, [shown, html, at, dragging]);
  effect(() => {
    if (theme) own.current?.send({ type: "theme", theme });
  }, [theme, html, at]);
  effect(() => {
    if (least && !dragging) own.current?.fill(least);
  }, [least, tall, html, at, dragging]);
  return (
    <>
    {starting && <span className="code-starting" role="status">Opening component…</span>}
    {silent && <p className="code-silent" style={{ width }}>{SILENT}</p>}
    {/* A new build gets a new frame, and so does another address. Replacing the page inside a loaded one adds
        a browser Back step that reloads the component without its edits. */}
    <React.Fragment key={at}>
    <iframe
      key={html}
      ref={frame}
      hidden={silent}
      title={title}
      className="code-frame"
      tabIndex={inert ? -1 : undefined}
      style={{
        width,
        height: Math.max(height ?? tall, least),
        pointerEvents: inert ? "none" : "auto",
      }}
    />
    </React.Fragment>
    </>
  );
}

/** Another page, built for itself. It has an address of its own. */
const Elsewhere = (props) => <At.Provider value={undefined}><Live {...props} /></At.Provider>;

function Small({ html, shown, width, title, theme, review }) {
  const holder = ref(null);
  const [scale, setScale] = state(0.4);
  const [tall, setTall] = state(500);
  const [problem, report] = state("");
  const [attempt, retry] = state(0);
  effect(() => {
    const watch = new ResizeObserver(([it]) =>
      setScale(it.contentRect.width / width),
    );
    watch.observe(holder.current);
    return () => watch.disconnect();
  }, [width]);
  return (
    <>
    <div
      ref={holder}
      className="code-small"
      style={{ height: Math.min(tall * scale, 520) }}
    >
      <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
        <Live
          key={attempt}
          html={html}
          shown={shown}
          width={width}
          title={title}
          theme={theme}
          inert
          hear={(m) => {
            if (m.type === "size") setTall(m.height);
            if (review && m.type === "ready") report("");
            if (review && m.type === "problem") report(m.message);
          }}
        />
      </div>
    </div>
    {problem && <B i={RotateCcw} onClick={() => { report(""); retry(n => n + 1); }}>Retry preview</B>}
    </>
  );
}

const NONE = [];
const CHOSE = "studio:chose";

function SaveStatus({ host }) {
  const [message, show] = state(() => host.saved());
  effect(() => host.onStatus?.(() => show(host.saved())), [host]);
  return <p role="status">{message}</p>;
}

function LostValues({ values }) {
  const field = ref(null);
  const [status, report] = state("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(values);
      report("Copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      report("Copy the selected values");
    }
  };
  return (
    <>
      <textarea className="field code-values" aria-label="Edits that no longer fit" ref={field} readOnly rows={5} value={values} />
      <div className="code-copy-values">
        <B i={Copy} onClick={copy}>Copy values</B>
        <span role="status">{status}</span>
      </div>
    </>
  );
}

// A cold open has no previous page to show behind the conflict screen.
// Keep the editor unmounted until the person resolves it.
export function OpeningConflict({ host, initial, ready }) {
  const [issue, report] = state(initial);
  // Neither the chat card nor the editor is mounted to receive other tabs'
  // saves. Consume them here so a stale choice can return the updated values.
  effect(() => host.onRemote(update => host.commit(update.onto(host.current()))), [host]);
  const [busy, setBusy] = state(false);
  const reopen = async (without) => {
    setBusy(true);
    try { ready(await host.load(true, without)); }
    catch (error) { report(error.conflict ?? { ...issue, message: error.message }); }
    finally { setBusy(false); }
  };
  return <main className="wide light">
    <div className="scrim">
      <div className="dialog reopen" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className="title"><h2 id="modal-title">Some edits no longer fit</h2></div>
        <p role="alert">{issue.message}</p>
        {issue.values && <LostValues key={issue.confirmation} values={issue.values} />}
        <div className="foot code-choices">
          <B className="ink" i={RotateCcw} disabled={busy} onClick={() => reopen()}>Retry opening</B>
          {issue.confirmation && <B disabled={busy} onClick={() => reopen(issue.confirmation)}>Open without these edits</B>}
        </div>
      </div>
    </div>
  </main>;
}

/** Where a group is on screen. When every layer is drawn as often as the others, such as in a list, there is one frame for each time. */
function framesOf(parts, places) {
  const found = parts.map((id) => places[id]).filter(Boolean);
  if (!found.length) return NONE;
  const around = (boxes) => {
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    return {
      x,
      y,
      w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
      h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
    };
  };
  return found.every((boxes) => boxes.length === found[0].length)
    ? found[0].map((_, i) => around(found.map((boxes) => boxes[i])))
    : [around(found.flat())];
}

/** Only Studio's own site knows more than the page itself: what the `app` is called, its other `pages`, where this
 *  page came from (`nav`, which shows less when a whole page has the window) and what else its menu offers (`more`).
 *  `at` is the address to show when the design is a whole app.
 *  `behind` is the commit GitHub has newer code for, if that is the one on screen.
 *  `onDrawn` hears when there is something to see, or a reason there isn't, and `onSeen` which changed parts a whole
 *  app has at the address it is at.
 *  @param {{ host: any, opened: any, root: any, loadInspector: any, loadParts: any, app?: string, at?: string, nav?: (whole: boolean) => React.ReactNode, pages?: React.ReactNode, more?: React.ReactNode, mend?: () => boolean, behind?: string, onDrawn?: (fine: boolean) => void, onLinks?: (links: import("@/lib/editor/page/protocol").PageLink[]) => void, onSeen?: (at: string, parts: string[]) => void }} props */
export function CodeEditor(props) {
  const { host } = props;
  // The document learns what is in the code before the page runs it. Only what shows that has to be drawn again.
  const [learned, learn] = React.useReducer((n) => n + 1, 0);
  const rest = React.useCallback(async (...asked) => {
    const scripts = await host.later(...asked);
    learn();
    return scripts;
  }, [host]);
  return <Rest.Provider value={host.later && rest}><At.Provider value={props.at}><Editor {...props} learned={learned} /></At.Provider></Rest.Provider>;
}

function Editor({ host, opened, root, loadInspector, loadParts, app, at, nav, pages, more, mend, behind, onDrawn, onLinks, onSeen, learned }) {
  const rail = useRailResize({ side: "right", ...RAIL });
  const [html, setHtml] = state(opened.html);
  const [doc, save] = state(opened.doc);
  const current = ref(doc);
  const past = ref([]);
  const future = ref([]);
  const first = ref(null);
  const [gesture, setGesture] = state(null);
  const [mode, setMode] = state("edit");
  const [spot, setSpot] = state(null);
  const [path, setPath] = state(NONE);
  const [hover, setHover] = state(null);
  const [seen, setSeen] = state(null);
  const [size, setSize] = state(null);
  const [forced, force] = state("Default");
  const [dark, theme] = state(!!opened.dark);
  // The component keeps its own look until a dark chat or the person asks for another.
  const [scheme, setScheme] = state(opened.dark ? "dark" : undefined);
  const flip = () => {
    theme(!dark);
    setScheme(dark ? "light" : "dark");
  };
  const [folded, fold] = state(false);
  const [zoom, scale] = state(1);
  const [offset, shift] = state([0, 0]);
  const [steps, step] = React.useReducer((n) => n + 1, 0);
  /** The original shows while it is `"held"`, or from one press to the next. */
  const [orig, hold] = state(false);
  const letGo = () => hold((was) => was !== "held" && was);
  const [popup, pop] = state(null);
  const openingNote = opened.note ?? opened.reviewHint;
  const [notice, announce] = state(openingNote ?? "");
  const [modal, show] = state(opened.conflict ? "moved" : "");
  const [full, setFull] = state(false);
  const [FullInspector, setInspector] = state(null);
  const [loading, setLoading] = state(false);
  const [inspectorFailed, setInspectorFailed] = state(false);
  const [panel, setPanel] = state(null);
  const [panelFailed, setPanelFailed] = state(false);
  const [each, setEach] = state(null);
  const scrubbing = ref(false);
  const pressed = ref(false);
  const [rounding, setRounding] = state("");
  const [device, setDevice] = state(null);
  const [text, write] = state("");
  const [rejected, revise] = state(null);
  const [why, reason] = state("");
  const [kept, setKept] = state(null);
  const [busy, setBusy] = state("");
  const [trouble, setTrouble] = state(opened.conflict ?? "");
  const conflict = typeof trouble === "object" ? trouble : null;
  const keeping = ref(null);
  const writing = ref(false);
  const [frameProblem, setFrameProblem] = state("");
  const [frameRun, restartFrame] = state(0);
  const [blank, setBlank] = state(false);
  const stopped = blank && !!frameProblem;
  const drawnTall = ref(0);
  /** Where the app is, by the address people know it by. */
  const [address, locate] = state(null);
  const landed = ref("");
  const used = ref(false);
  const born = ref(0);
  const blankTimer = ref(null);
  const [slow, setSlow] = state(false);
  const slowTimer = ref(null);
  const [waiting, setWaiting] = state(false);
  const retryLoad = ref(null);
  const [showcode, code] = state(false);
  const [approved, approve] = state(false);
  const line = ref(null);
  const stage = ref(null);
  const frameRef = ref(null);
  const timer = ref(null);
  const drag = ref(null);
  const spaces = ref(null);
  const asking = ref(false);
  // While other code is opening, the page on screen names parts the document may not have.
  const opening = ref(false);
  const newer = ref(0);
  const gone = ref(false);
  const area = () => {
    const r = root.getBoundingClientRect();
    return [r.width || innerWidth, r.height || innerHeight, r.left, r.top];
  };
  const [[W, H, L, T], resize] = state(area);
  const whole = !!doc.source.route || isPage(doc.source.entry.file);
  // A whole page has the window to itself until someone asks for the list.
  const [listed, list] = state((W >= 1100 && !whole) || !!doc.suggested);
  const [several, pickSeveral] = state(NONE);
  const [group, holdGroup] = state(null);
  const [naming, nameGroup] = state(null);
  const [pointed, point] = state(NONE);
  const [places, setPlaces] = state({});
  const [request, ask] = state(null);
  const [asked, setAsked] = state(false);
  const fromList = ref(false);
  const typing = ref(false);
  const quiet = ref(0);

  const mobile = W < 560;
  const snug = !mobile && W < 820;
  const railWidth = snug ? 272 : rail.width;
  const edit = mode === "edit";
  const compare = mode === "compare";
  const listOn = edit && listed;
  const short = H <= 750;
  const docked = listOn && !mobile;
  // A whole page fills the window, as it does in a browser. A part of one stands on a bench between its controls.
  const filling = whole && W >= 820;
  // The app's other pages stand beside it, and the controls take their place. So choosing something moves nothing.
  const column = filling && pages && W >= 1180 ? railWidth + 24 : 0;
  const view = filling && { left: docked ? 268 : 20, top: short ? 56 : 64, right: W - 20 - column, bottom: H - 20 };
  // It opens as wide as a laptop, where its desktop layout starts. A part needs less room.
  const desktop = view ? laidOut(view.right - view.left) : whole ? 1440 : 816;
  const phone = device ? device === "phone" : W < 820;
  const pageWidth = phone ? 390 : desktop;
  const top = mobile ? undefined : view?.top ?? (short ? 68 : 80);
  // Below this width the page would be hidden between the list and the inspector, so one shows at a time.
  const single = W < 980;
  const panelOn = edit && !folded && !!spot && !(single && listOn);
  const variant = activeOf(doc);
  const fixing = modal === "words";
  const stale = fixing && (rejected.variant !== variant || rejected.part !== spot?.part);
  const title = at ? pageTitle(at) : drawnName(doc.source);
  const styles = React.useMemo(() => new WeakMap(), []);
  const shown = React.useMemo(() => (orig ? NONE : shownIn(doc, styles)), [doc, orig, styles]);
  const hasdraft = !!kept && kept.doc === current.current;
  const reviewWarning = kept?.unresolved.length ? "review-warning" : undefined;
  const count = Object.keys(variant.edits).length;
  const part = spot && doc.parts[spot.part];
  const partLabel = part && layerName(doc, spot.part);
  const mine = spot ? variant.edits[spot.part] : undefined;
  const scopes = spot && scopesOf(path, spot.part);
  const touched = [...new Set([...Object.keys(variant.edits), ...(spot ? [spot.part, ...(scopes ? [scopes.own.part] : NONE)] : NONE)])];
  const others = useReach(host, html, doc.source, touched);
  const [rows, setRows] = state(null);
  const [later, setLater] = state(null);
  const [wrote, setWrote] = state(opened.written ?? null);
  const [declined, decline] = state("");
  const outdated = !!behind && behind === doc.source.commit && behind !== declined;
  // With room for it, it stands next to the controls, so other places are in view while a hand is on a slider.
  const roomy = !!host.reach && !whole && W >= (docked ? 1520 : 1280);
  const apart = panelOn && roomy && !!others.reach?.places.length && !others.waits;
  // Room for the controls is kept from the start. Choosing something never moves the page from under the pointer.
  const taken = railWidth + (roomy ? 312 : 0);

  const note = (words) => {
    announce(words);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => announce(""), 3600);
  };
  effect(() => {
    if (openingNote) note(openingNote);
    return () => clearTimeout(timer.current);
  }, [openingNote]);

  /* The document and its history */

  const pushPast = (history, before) => {
    history.push(before);
    if (history.length > 80) history.shift();
  };
  const remember = (before) => {
    pushPast(past.current, before);
    future.current = [];
  };
  const put = (next, how) => {
    hold(false);
    if (kept && next !== kept.doc) {
      setKept(null);
      approve(false);
      show((open) => open === "review" ? "" : open);
    }
    if (how === "drag") {
      if (!first.current) {
        first.current = current.current;
        setGesture({ height, scrub: scrubbing.current });
      }
      // Send directly to the running frame. A React render mustn't queue a
      // second, non-live draw behind it or turn transitions back on mid-drag.
      line.current?.show(shownIn(next, styles), true);
      host.preview?.(next);
    } else if (how === "add") remember(current.current);
    current.current = next;
    save(next);
    if (how !== "drag") host.commit(next);
  };
  const finish = () => {
    setRounding("");
    if (!first.current) return;
    const before = first.current;
    first.current = null;
    setGesture(null);
    // A gesture edits variants only. Don't sort and serialize every source part.
    if (!same(before.variants, current.current.variants)) {
      remember(before);
      host.commit(current.current);
    } else host.preview?.();
    save({ ...current.current });
  };
  const cancel = () => {
    if (!first.current) return;
    current.current = first.current;
    first.current = null;
    setGesture(null);
    host.preview?.();
    save(current.current);
  };
  // All properties saves as it goes. Start the checkpoint at the first keystroke.
  const typedOver = ref(null);
  const beforeTyping = (on) => {
    if (!on) typedOver.current = null;
    else if (!scrubbing.current) typedOver.current ??= {
      doc: current.current, part: spot.part, past: [...past.current], future: [...future.current],
    };
  };
  const untype = () => {
    const was = typedOver.current;
    typedOver.current = null;
    if (!was || was.doc === current.current || was.part !== spot?.part) return;
    [past.current, future.current] = [was.past, was.future];
    if (!same(was.doc.variants, current.current.variants)) put({ ...current.current, variants: was.doc.variants }, "quiet");
    else save({ ...current.current });
  };
  const change = (ops, how = "add") => {
    const { doc: next, refused } = applyOps(current.current, ops);
    if (next !== current.current) put(next, how);
    // Keep the whole paste available without sending a partial edit.
    const bad = refused.find(({ op }) => op.op === "text" && op.text?.length > MAX_TEXT);
    if (bad) {
      // The document hasn't changed. A pending review would otherwise
      // replace this dialog and throw away the unsaved words.
      if (keeping.current) keeping.current.superseded = true;
      open("words");
      write(bad.op.text);
      revise({ part: bad.op.part, why: bad.why, variant: activeOf(current.current) });
    } else if (refused.length) note(refused[0].why);
  };
  const adjust = (set) =>
    change({ op: "style", part: spot.part, set }, "drag");
  const restore = (back) => {
    finish();
    const [from, to] = back ? [past, future] : [future, past];
    const next = from.current.pop();
    if (!next) return;
    to.current.push(current.current);
    // Undo is for edits. A capture stays until someone removes it.
    put({ ...next, captures: current.current.captures }, "quiet");
  };
  const reset = () => {
    const edits = { ...activeOf(current.current).edits };
    if (!edits[spot.part]) return note("This part is as the code has it");
    delete edits[spot.part];
    put(withActive(current.current, edits), "add");
  };
  /** Back to what the code says, as one step. Captures, groups and other versions stay. */
  const undoAll = () => {
    finish();
    if (!Object.keys(activeOf(current.current).edits).length) return note("Nothing is changed yet");
    put(withActive(current.current, {}), "add");
    note("Everything is as the code has it. Undo brings your edits back");
  };
  /** Only here, or everywhere. The look someone already gave it goes along, as one step. */
  const rescope = (use) => {
    const [from, to] = use ? [scopes.own, scopes.use] : [scopes.use, scopes.own];
    if (from.part !== spot.part) return;
    const edits = { ...activeOf(current.current).edits };
    const { style, ...rest } = edits[from.part] ?? {};
    if (style && Object.keys(style).length && !Object.keys(edits[to.part]?.style ?? {}).length) {
      finish();
      edits[to.part] = { ...edits[to.part], style };
      if (rest.text === undefined) delete edits[from.part];
      else edits[from.part] = { ...rest, style: {} };
      put(withActive(current.current, edits), "add");
    }
    select(to);
  };
  const duplicate = () => {
    const names = current.current.variants.map((v) => v.name);
    const letter = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find(
      (l) => !names.includes("Version " + l),
    );
    const id = uid();
    const { doc: next, refused } = applyOps(current.current, {
      op: "variant",
      id,
      name: "Version " + letter,
    });
    if (refused.length) return note(refused[0].why);
    put({ ...next, active: id }, "add");
    note("Version " + letter + " is a copy. The other one stays as it was.");
  };
  const removeVersion = (id) => {
    const variants = doc.variants.filter((v) => v.id !== id);
    put(
      { ...doc, variants, active: id === variant.id ? variants[0].id : doc.active },
      "add",
    );
  };

  /* What is selected */

  const choose = (next) => {
    finish();
    pop(null);
    setHover(null);
    setMode(next);
    if (next === "play") used.current = true;
  };
  // Whoever has changed something once knows how it starts.
  const [unsure, settle] = state(() => {
    try { return !localStorage.getItem(CHOSE); } catch { return true; }
  });
  const learn = () => {
    if (!unsure) return;
    settle(false);
    try { localStorage.setItem(CHOSE, "1"); } catch { /* It says so again next time. */ }
  };
  const select = (next, along = path) => {
    finish();
    hold(false);
    setSeen(null);
    setSpot(next && { part: next.part, copy: next.copy });
    setPath(along);
    pickSeveral(NONE);
    holdGroup(null);
    fromList.current = false;
    force("Default");
    pop(null);
    setEach(null);
    if (next) {
      fold(false);
      learn();
    }
    host.select(next && { id: next.part, label: layerName(doc, next.part) });
  };
  // Another address is another page. It starts at its top, with nothing chosen on it.
  const atWas = ref(at);
  effect(() => {
    if (atWas.current === at) return;
    atWas.current = at;
    select(null, NONE);
    shift([0, 0]);
    scale(1);
  }, [at]);
  effect(() => {
    line.current?.send({ type: "select", spot, state: STATES[forced] });
  }, [spot, forced, html, at, frameRun]);
  const hear = (message) => {
    if (message.type === "links") {
      onLinks?.(message.links);
      // An address can lead on to another by itself, and is still the one they chose. Only someone who uses the app goes elsewhere.
      if (!landed.current || !used.current) landed.current = message.at;
      locate({ at: (message.at === landed.current && at) || message.at });
    }
    if (message.type === "problem" || (message.type === "size" && !message.waiting)) onDrawn?.(message.type === "size");
    if (message.type === "size") {
      drawnTall.current = message.height;
      setSize((was) => ({ height: message.height, real: was?.real || !message.waiting }));
      // Most of it comes too quickly to say anything about.
      clearTimeout(slowTimer.current);
      if (message.waiting) slowTimer.current = setTimeout(() => setSlow(true), 1000);
      else setSlow(false);
    }
    else if (message.type === "watched") setPlaces(message.boxes);
    else if (message.type === "selected") {
      setSeen(message.part === spot?.part ? message : null);
      if (fromList.current && message.part === spot?.part) find(message);
    }
    else if (message.type === "gone") setSeen(null);
    else if (message.type === "pan") touch.pan(message.x, message.y);
    else if (message.type === "problem") {
      setFrameProblem(message.message);
      clearTimeout(blankTimer.current);
      setBlank(false);
      // Something can go wrong on a page that is still there. One with nothing but the reason on it never opened.
      if (mend && message.message && message.message !== SILENT && performance.now() - born.current < 15_000)
        blankTimer.current = setTimeout(() => {
          if (gone.current || opening.current || !(message.blank ?? drawnTall.current <= NOTICE)) return;
          if (mend()) reopen(undefined, true);
          else setBlank(true);
        }, 1000);
    }
    else if (message.type === "ready") {
      born.current = performance.now();
      landed.current = "";
      used.current = mode === "play";
      locate(null);
      setFrameProblem("");
    }
  };
  const pointAt = (e) => [
    (e.clientX - L - (G.X - (pageWidth * G.factor) / 2)) / G.factor,
    (e.clientY - T - G.top) / G.factor,
  ];
  // The app's own code runs in that page, so a part it names has to be one the code really has.
  const under = async (e) => {
    const found = await line.current?.at(...pointAt(e));
    return opening.current ? undefined : found?.filter((s) => Object.hasOwn(current.current.parts, s.part));
  };
  const over = async (e) => {
    if (asking.current || drag.current || e.pointerType === "touch") return;
    asking.current = true;
    const found = await under(e);
    asking.current = false;
    const next = found && pick(found, doc.parts, spot);
    setHover(next && next.part !== spot?.part ? next : null);
  };
  const click = async (e, deeper) => {
    const found = await under(e);
    if (!found) return;
    // Two clicks on words mean those words, whatever is chosen now.
    const words = deeper && found.slice(0, 3).find((s) => doc.parts[s.part].words);
    // Words that come from data are chosen too, so the panel can say why nobody can type over them.
    const said = deeper && !words && found.find((s) => !s.lent);
    const next = words || (said?.says && said) || pick(found, doc.parts, spot, deeper);
    typing.current = !!words;
    if (deeper) quiet.current = Date.now();
    setHover(null);
    select(next, found);
    if (single) list(false);
  };

  // A change shows wherever the app uses that part, and only the page knows whether it does here.
  const changed = onSeen && address ? Object.keys(variant.edits).join("\n") : "";
  const tell = useStable({ seen: (parts) => onSeen(address.at, parts) });
  effect(() => {
    if (!changed || gesture) return;
    let over = false;
    void line.current?.has(changed.split("\n")).then((parts) => !over && parts.length && tell.seen(parts));
    return () => { over = true; };
  }, [changed, address, !!gesture, size?.height, tell]);

  /* The layers list. Groups live in the document, so undo and saving work as they do for any edit. */

  // The phone's Layers button follows the list in tab order. Move keyboard
  // focus after the new panel mounts, including when it replaces the list.
  const layerFocus = ref(null);
  const toggleLayers = (e) => {
    if (e.detail === 0) layerFocus.current = listed ? "[data-layers-toggle]" : '.layers-tree [tabindex="0"]';
    list(!listed);
  };
  React.useLayoutEffect(() => {
    if (!layerFocus.current) return;
    root.querySelector(layerFocus.current)?.focus();
    layerFocus.current = null;
  }, [root, listOn, panelOn]);
  const chooseLayers = (ids, keyboard) => {
    typing.current = false;
    if (ids.length > 1) {
      select(null, NONE);
      return pickSeveral(ids);
    }
    if (!ids.length) return select(null, NONE);
    const along = [];
    for (let id = ids[0]; id; id = doc.parts[id].parent) along.push({ part: id, copy: 0 });
    select(along[0], along);
    fromList.current = true;
    if (single && keyboard) layerFocus.current = ".inshead .selector button";
    if (mobile || (single && keyboard)) list(false);
  };
  /** A layer chosen in the list is brought into view, and gets the same choices as one picked on the page. */
  const find = async ({ part: id, boxes, copy }) => {
    fromList.current = false;
    const box = boxes[copy];
    const [at, tall] = [G.top + box.y * G.factor, box.h * G.factor];
    if (at + tall < (view ? view.top + 24 : 110) || at > (view ? view.bottom - 48 : H - 150)) {
      step();
      panTo(offset[0], offset[1] + (view ? middle : H / 2) - at - Math.min(tall, room) / 2);
    }
    const found = await line.current?.at(box.x + box.w / 2, box.y + box.h / 2);
    if (!opening.current && found?.some((s) => s.part === id) && found.every((s) => Object.hasOwn(current.current.parts, s.part)))
      setPath((now) => (now[0]?.part === id && !now[0].box ? found : now));
  };
  const regroup = (next) => next !== current.current && put(next, "add");
  const makeGroup = () => {
    const why = several.length > 1 ? grouping.whyNotTogether(current.current, several) : "Choose two or more layers first";
    if (why) return note(why);
    const id = "g" + uid();
    finish();
    regroup(grouping.group(current.current, several, "New group", id));
    pickSeveral(NONE);
    holdGroup(id);
    nameGroup(id);
  };
  const breakGroup = (id) => {
    if (!id) return;
    finish();
    regroup(grouping.ungroup(current.current, [id]));
    holdGroup(null);
  };
  const inspect = () => {
    fold(false);
    if (single) list(false);
  };
  const closePanel = (e) => {
    if (e.detail === 0) layerFocus.current = listOn ? '.layers-tree [tabindex="0"]' : "[data-layers-toggle]";
    select(null, NONE);
  };
  const childless = spot && !Object.values(doc.parts).some((p) => p.parent === spot.part);
  const inside = spot && (childless ? part.parent : spot.part);
  const askForGroups = async () => {
    const words = grouping.groupingRequest(current.current, title, host.designId, inside ?? undefined);
    setAsked(true);
    if (!(await host.ask(words))) {
      setAsked(false);
      ask(words);
    }
  };
  // An agent may answer in words alone, so the button comes back by itself.
  effect(() => {
    if (!asked) return;
    const late = setTimeout(() => setAsked(false), 90_000);
    return () => clearTimeout(late);
  }, [asked]);
  const layerActs = {
    choose: chooseLayers,
    hold: (id) => (select(null, NONE), holdGroup(id)),
    close: toggleLayers,
    group: makeGroup,
    ungroup: breakGroup,
    ask: askForGroups,
    forget: () => ask(null),
    name: nameGroup,
    rename: (id, name) => (nameGroup(null), regroup(grouping.rename(current.current, id, name))),
    leaveOut: (id, layer) => regroup(grouping.leaveOut(current.current, id, layer)),
    dismiss: (ids) => (point(NONE), regroup(grouping.ungroup(current.current, ids))),
    accept: (ids) => {
      point(NONE);
      regroup(grouping.accept(current.current, ids));
      note("Grouped in your layers list. Your code stays the same");
    },
  };
  const layerHand = useStable(layerActs);
  const marked = !edit || orig ? NONE : [
    ...(listOn ? Object.entries(doc.suggested ?? {}).map(([id, it]) => ({ id, ...it, idea: true })) : NONE),
    ...(group && doc.groups?.[group] ? [{ id: group, ...doc.groups[group] }] : NONE),
    ...several.map((id) => ({ id, parts: [id] })),
    ...(listOn && pointed.length && !same(pointed, [spot?.part]) ? [{ id: "pointed", parts: pointed, light: true }] : NONE),
  ];
  // The spaces between the parts of a stack can be dragged, so the page has to say where those parts are.
  const stack = edit && !mobile && seen?.look.display === "flex" && !/^space/.test({ ...seen.look, ...variant.edits[seen.part]?.style }.justifyContent)
    ? Object.keys(doc.parts).filter((id) => doc.parts[id].parent === seen.part) : NONE;
  const watching = [...new Set([...marked.flatMap((it) => it.parts), ...stack])].sort();
  effect(() => {
    line.current?.watch(watching);
    if (!watching.length) setPlaces({});
  }, [watching.join("\n"), html, at, frameRun]);

  /* Where it is on screen */

  const height = size?.height ?? 500;
  // The view holds still under a drag, and makes room once the hand lets go.
  const fit = gesture?.height ?? height;
  const sheet = !mobile ? 0 : listOn ? Math.min(420, H * 0.52) : panelOn ? Math.min(324, H * 0.405) : 0;
  // Without other pages beside it, the page goes on under the controls.
  const covered = view && panelOn && !column ? railWidth + 24 : 0;
  const beside = !mobile && !folded && !(single && listOn);
  const stand = view
    ? inWindow({ view, fit, pageWidth, zoom, covered })
    : onBench({ W, H, top, sheet, mobile, snug, whole, fit, pageWidth, zoom, panels: beside && taken, list: docked ? 236 : 0 });
  const { shown: drawnAt, factor, room, middle, tall, least } = stand;
  // With another scale, such as next to the layers, the same part of the page stays in view.
  const [drawnWas, redraw] = state(drawnAt);
  if (drawnWas !== drawnAt) {
    redraw(drawnAt);
    if (view) shift((was) => was.map((n) => (n * drawnAt) / drawnWas));
  }
  const G = useGlide(stand.place(offset), size?.real ? [panelOn, listOn, apart, steps, fit].join() : null);
  // The window ends with the page, which is narrower than it when it is a phone's or drawn smaller.
  const frame = view && {
    left: Math.max(G.left, G.X - (pageWidth * G.factor) / 2),
    right: Math.min(G.right, G.X + (pageWidth * G.factor) / 2),
    top: view.top,
    bottom: Math.min(view.bottom, G.top + Math.max(fit, least) * G.factor),
  };
  const panTo = (x, y, z = zoom) => {
    const to = typeof z === "function" ? z(zoom) : z;
    shift((was) => stand.hold(typeof x === "function" ? x(was) : [x, y], to));
    scale(z);
  };
  // Several moves can come in before one is drawn, and each has to count.
  const panBy = (dx, dy, z) => panTo(([x, y]) => [x + dx, y + dy], undefined, z);
  /** What is at this point of the window stays there. It is measured from the middle of its upper edge. */
  const zoomTo = (to, x = 0, y = room / 2) => {
    if (!view) return panTo(offset[0], offset[1], to);
    const [atX, atY] = stand.hold(offset);
    const less = 1 - to / zoom;
    panTo(atX + (x - atX) * less, atY + (y - atY) * less, to);
  };
  const zoomBy = (ratio) => {
    step();
    zoomTo(clamp(zoom * ratio, 0.5, 3));
  };
  const fitView = () => {
    step();
    if (view) return zoomTo(1);
    scale(1);
    shift([0, 0]);
  };
  const { wheel } = useStable({
    wheel: (e) => {
      // A drag holds the view still. A field that is only open for typing or a color doesn't.
      if (first.current && pressed.current) return;
      e.preventDefault();
      const px = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) {
        const to = clamp(zoom * Math.exp(-clamp(e.deltaY * px, -60, 60) * 0.008), 0.5, 3);
        zoomTo(to, e.clientX - L - (view.left + view.right) / 2, e.clientY - T - view.top);
      } else panBy(-e.deltaX * px, -e.deltaY * px);
    },
  });
  effect(() => {
    const el = stage.current;
    el?.addEventListener("wheel", wheel, { passive: false });
    return () => el?.removeEventListener("wheel", wheel);
  }, [compare, wheel]);
  // One finger moves the page and two bring it closer. A tap still chooses, and a handle keeps its own drag.
  const spare = Math.max(0, tall - room);
  const fingers = ref(new Map());
  const swiped = ref(false);
  const flick = ref(0);
  const touch = useStable({
    pan: (x, y) => !first.current && panTo(([ox, oy]) => [ox + x, clamp(oy + y, Math.min(-spare, oy), Math.max(0, oy))]),
    // Pulled past its edge, or already at it, there is nowhere left to glide.
    out: (speed) => speed > 0 ? offset[1] >= 0 : offset[1] <= -spare,
    // Pulled past its edge, the page comes back when the finger lets go.
    rest: () => {
      if (!mobile || gone.current) return;
      step();
      panTo(([x, y]) => [pageWidth * factor > W ? x : 0, clamp(y, -spare, 0)]);
    },
    down: (e) => {
      cancelAnimationFrame(flick.current);
      if (e.pointerType !== "touch" || first.current) return;
      if (!fingers.current.size) {
        swiped.current = false;
        if (e.target !== e.currentTarget && !e.target.closest(".code-hit, .code-hover, .code-copy, .group-mark")) return;
      }
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, at: e.timeStamp, vy: 0 });
      if (fingers.current.size > 1) swiped.current = true;
    },
    move: (e) => {
      const all = fingers.current;
      const was = all.get(e.pointerId);
      if (!was) return;
      const [x, y] = [e.clientX - was.x, e.clientY - was.y];
      if (!swiped.current && Math.hypot(x, y) < 8) return;
      if (!swiped.current) setHover(null);
      swiped.current = true;
      if (all.size === 1) panBy(x, y);
      else {
        const other = [...all].find(([id]) => id !== e.pointerId)[1];
        const apart = (at) => Math.max(24, Math.hypot(at.x - other.x, at.y - other.y));
        const ratio = apart({ x: e.clientX, y: e.clientY }) / apart(was);
        panBy(x / 2, y / 2, (now) => clamp(now * ratio, 0.5, 3));
      }
      all.set(e.pointerId, { x: e.clientX, y: e.clientY, at: e.timeStamp, vy: 0.6 * (y / Math.max(1, e.timeStamp - was.at)) + 0.4 * was.vy });
    },
    up: (e) => {
      const last = fingers.current.get(e.pointerId);
      if (!last || !fingers.current.delete(e.pointerId) || fingers.current.size) return;
      if (e.type === "pointercancel" || e.timeStamp - last.at > 60 || matchMedia("(prefers-reduced-motion: reduce)").matches) return touch.rest();
      // It glides on a little, as a page does.
      let [speed, then] = [last.vy, performance.now()];
      const glide = (now) => {
        const passed = Math.min(32, now - then);
        then = now;
        speed *= Math.exp(-passed / 325);
        if (Math.abs(speed) < 0.03 || gone.current || touch.out(speed)) return touch.rest();
        touch.pan(0, speed * passed);
        flick.current = requestAnimationFrame(glide);
      };
      flick.current = requestAnimationFrame(glide);
    },
    // The click that ends a swipe chooses nothing.
    tap: (e) => {
      if (!swiped.current) return;
      swiped.current = false;
      e.stopPropagation();
    },
  });
  // The controls come up over the lower half on a phone, and can lie over the right side of a whole page.
  // What was chosen moves out from under them.
  const tapped = (mobile || covered) && panelOn && spot && seen?.part === spot.part ? spot.part + spot.copy : "";
  effect(() => {
    if (!tapped || fingers.current.size) return;
    const { x, y, w, h } = seen.boxes[seen.copy];
    const at = stand.place(offset);
    const into = (from, to, start, size) => start < from ? from - start : start + size > to ? Math.max(from - start, to - start - size) : 0;
    const by = mobile ? [0, into(middle - room / 2, middle + room / 2, at.top + y * factor, h * factor)]
      : [Math.min(0, into(view.left + 24, view.right - covered, at.X + (x - pageWidth / 2) * factor, w * factor)), 0];
    if (!by[0] && !by[1]) return;
    step();
    panBy(...by);
  }, [tapped]);
  // With the controls gone it goes back, and the next choice starts from there.
  effect(() => { if (view && !covered) shift((was) => stand.hold(was)); }, [!!covered]);
  const edge = frame || { left: 0, top: 0 };
  const inFrame = frame && { left: frame.left, top: frame.top, width: frame.right - frame.left, height: frame.bottom - frame.top };
  // Studio's marks end with the window too. Where the page itself ends, they can go around it.
  const half = (pageWidth * G.factor) / 2;
  const cut = frame && "inset(" + [
    G.top >= frame.top - 1,
    G.X + half <= frame.right + 1,
    G.top + Math.max(fit, least) * G.factor <= frame.bottom + 1,
    G.X - half >= frame.left - 1,
  ].map((ends) => (ends ? "-12px" : "0")).join(" ") + ")";
  // The iframe clips an overflowing page. Keep Studio's marks inside the same edges
  // without changing the app's layout or drawing a new corner where it was cut off.
  const place = (box, by = 0) => {
    const left = Math.max(0, box.x);
    const right = Math.min(pageWidth, box.x + box.w);
    return {
      display: box.x >= pageWidth || box.x + box.w <= 0 ? "none" : undefined,
      left: G.X - (pageWidth * G.factor) / 2 + left * G.factor - by - edge.left,
      top: G.top + box.y * G.factor - by - edge.top,
      width: Math.max(0, right - left) * G.factor + by * 2,
      height: box.h * G.factor + by * 2,
      borderLeftColor: box.x < 0 ? "transparent" : undefined,
      borderRightColor: box.x + box.w > pageWidth ? "transparent" : undefined,
    };
  };
  const selectedBox = seen?.boxes[seen.copy];
  useSelectionGlide(frameRef, seen && [seen.part, seen.copy].join());

  /* Keep, approve, and what comes after */

  const keep = async () => {
    if (busy || keeping.current || opening.current) return;
    if (notice && notice === opened.reviewHint) {
      clearTimeout(timer.current);
      announce("");
    }
    finish();
    if (host.continueInStudio) {
      keeping.current = {};
      setBusy("Saving");
      try { await host.continueInStudio(current.current); }
      catch (error) { note(error.message); }
      finally { keeping.current = null; setBusy(""); }
      return;
    }
    if (hasdraft) return open("review");
    if (!count) return note("Change something first, then keep it");
    // Disabling Keep while we check the code can blur it before the dialog opens.
    const origin = document.activeElement;
    const mineNow = current.current;
    const changedSince = () => {
      if (keeping.current?.superseded) return true;
      if (current.current === mineNow && !gone.current) return false;
      if (!gone.current) note("You made more edits. Keep again to check the latest version.");
      return true;
    };
    const { edits } = activeOf(mineNow);
    keeping.current = {};
    setTrouble("");
    setBusy("Building the change");
    try {
      let result = await host.keep(mineNow);
      if (changedSince()) return;
      let checked = null;
      if (result.ok && result.html) {
        const look = (it) => checkChange(mineNow, it, html, it.html, pageWidth, { later: host.later, at });
        checked = await look(result);
        if (changedSince()) return;
        if (checked.lost.length) {
          const again = await host.keep(mineNow, checked.lost);
          if (changedSince()) return;
          if (again.ok && again.html) {
            result = again;
            checked = await look(again);
            if (changedSince()) return;
          }
        }
      }
      if (!result.ok) {
        setTrouble(result.why);
        return open("moved", origin);
      }
      const unresolved = [
        ...result.unresolved,
        ...(checked ? unresolvedFrom(mineNow, checked.lost) : []),
      ];
      // Reopening Review reuses this comparison, even if the editor resized.
      setKept({ doc: mineNow, edits, change: result, checked, unresolved, width: pageWidth });
      setRows(null);
      if (host.reach && host.draw && result.html && result.edits.length) lookAround(mineNow, result, unresolved);
      approve(false);
      reason("");
      code(false);
      open("review", origin);
    } catch (error) {
      if (!changedSince()) {
        setTrouble(error.message);
        open("retry", origin);
      }
    } finally {
      keeping.current = null;
      setBusy("");
    }
  };
  /** The review opens at once, and each place is added to it as it is checked. */
  const looking = ref(0);
  const lookAround = async (doc, change, unresolved, allowed, previous) => {
    const mine = ++looking.current;
    const active = () => mine === looking.current && doc === current.current && !gone.current;
    const tell = (next) => active() && setRows(next);
    const offer = (requested, rows) => setLater(() => () => {
      if (!active()) return;
      others.show(requested);
      lookAround(doc, change, unresolved, requested, rows);
    });
    const here = { id: "here", title, here: true };
    // “Check these places” must never build screens for a previous change.
    setLater(null);
    tell([here]);
    try {
      let reach = allowed ?? await others.reachOf(Object.keys(activeOf(doc).edits));
      if (!active()) return;
      if (!allowed && others.needsConsent(reach) && reach.places.some((p) => p.draw)) {
        const requested = reach;
        reach = { ...reach, places: reach.places.map((p) => (p.draw ? { ...p, draw: undefined, why: "Studio hasn’t drawn it yet." } : p)) };
        offer(requested);
      }
      const pages = await others.draw(reach.places.slice(0, 12));
      if (!active()) return;
      const checked = await checkPlaces({ host, doc, title, at, change, unresolved, before: html, reach, pages, width: pageWidth, tell, previous });
      // Another batch costs more builds. Wait for a click, even when only
      // the changed copy is missing. Bind it to this exact review.
      if (active() && checked.some(row => row.retry)) offer(reach, checked);
    } catch (error) {
      // Even if other screens are unreachable, the current screen is
      // already built. Check it now and keep both versions for Write and Undo.
      const failed = { id: "failed", title: "The rest of your app", state: "unchecked", words: error.message };
      await checkPlaces({ host, doc, title, at, change, unresolved, before: html, width: pageWidth,
        reach: { parts: Object.keys(activeOf(doc).edits), places: [] }, tell: (rows) => tell([...rows, failed]) });
    }
  };
  const again = async (next, without) => {
    if (opening.current) return;
    select(null, NONE);
    opening.current = true;
    setBusy("Opening the code again");
    try {
      if (next) host.commit(next);
      const fresh = await host.load(true, without);
      past.current = [];
      future.current = [];
      current.current = fresh.doc;
      save(fresh.doc);
      setHtml(fresh.html);
      // The same code gives the same page, which has to start over to say how it went.
      restartFrame((n) => n + 1);
      setKept(null);
      show("");
      return fresh;
    } finally {
      opening.current = false;
      setBusy("");
    }
  };
  /** Studio's own repair of a stopped page asks nothing more when it doesn't work out. The page then offers another try. */
  const reopen = async (without, repair) => {
    try { note((await again(undefined, without))?.note ?? "Opened the code as it is now"); }
    catch (error) {
      if (repair && !error.conflict) return setBlank(true);
      setTrouble(error.conflict ?? error.message);
      open("reopen");
    }
  };
  /** Someone else opened this design on newer code. Only the page is missing, so the document stays as it is here. */
  const follow = async () => {
    newer.current++;
    if (opening.current) return;
    opening.current = true;
    setBusy("Opening newer code");
    // Picking stays off until the page is here, because an edit could land on the wrong part.
    for (let failed = 0, seen; seen !== newer.current && !gone.current;) {
      const next = newer.current;
      try {
        setHtml((await host.load("page")).html);
        seen = next;
      } catch {
        if (gone.current) break;
        // Keep the last working frame on screen and let the owner retry now.
        setWaiting(true);
        await new Promise((done) => {
          const retry = () => { clearTimeout(delay); retryLoad.current = null; done(); };
          const delay = setTimeout(retry, Math.min(30_000, 1000 * 2 ** failed++));
          retryLoad.current = retry;
        });
        setWaiting(false);
      }
    }
    opening.current = false;
    setBusy("");
    note("Opened on newer code");
  };
  const sayYes = async () => {
    if (kept.doc !== current.current) return;
    try {
      await host.approve(kept.change.id, why);
      if (kept.doc === current.current) approve(true);
    } catch (error) {
      note(error.message);
    }
  };
  const goOn = async () => {
    if (writing.current || !approved || kept.doc !== current.current) return;
    writing.current = true;
    setBusy(host.next.label);
    try {
      const it = await host.next.run(kept.change.id, kept.checked?.lost);
      if (!it.ok) {
        setTrouble(it.why);
        return open("moved");
      }
      const was = rows;
      // The file write has already succeeded. Its undo receipt must not
      // depend on a second build, which can fail or lose its connection.
      show("");
      setKept(null);
      if (host.undo) setWrote({ what: it.note, rows: was, receipt: it.receipt });
      // The chat server already reconciled its copy. A browser-only draft lives here.
      const fresh = await again(it.saved ? undefined : afterWrite(current.current, kept.doc,
        kept.unresolved.map(({ part, field }) => ({ part, property: field }))));
      if (fresh?.note || !fresh || !host.undo) note(fresh?.note ?? it.note);
      if (fresh && host.undo) await lookAgain(was, "after", { note: it.note, html: fresh.html, receipt: it.receipt });
    } catch (error) {
      note(error.message);
    } finally {
      writing.current = false;
      setBusy("");
    }
  };

  /** From the files, not from the copy that was approved. `want` is what every place should look like now. */
  const lookAgain = async (was, want, { note: what, html: now, receipt }) => {
    setWrote({ what, back: want === "before", rows: was, busy: true });
    let said = "";
    try {
      if (was?.length) {
        const { count, wrong, uncheckedHere } = await recheck({ host, rows: was, html: now, want });
        const like = want === "before" ? "as before" : "like the version you approved";
        if (uncheckedHere && !wrong.length) said = "Studio couldn’t verify this screen. " + uncheckedHere;
        else if (!count) said = "Studio couldn’t compare these files. Open the screen again to check the change.";
        else {
          said = wrong.length ? "Look at " + wrong.join(" and ") + ". It isn’t " + like + "." : count === 1 ? "Checked again from your files. It looks " + like + "." : "Checked again from your files. All " + count + " places look " + like + ".";
          if (count < was.length) said += " Some screens were not checked.";
        }
      }
    } catch (error) {
      said = "Studio couldn’t check it again. " + error.message;
    }
    setWrote({ what, said, receipt, back: want === "before", rows: was });
  };
  const refreshRestored = async ({ what, rows }) => {
    // The files are already back. Retrying this read must never reuse Undo.
    const restored = { what, rows, back: true };
    setWrote({ ...restored, busy: true });
    try {
      const fresh = await again();
      if (fresh) return await lookAgain(rows, "before", { note: what, html: fresh.html });
    } catch {
      // Keep the result visible even if the screen cannot be rebuilt.
    }
    setWrote({ ...restored, refresh: true, said: "The preview is out of date." });
  };
  const takeBack = async () => {
    if (writing.current) return;
    writing.current = true;
    const change = wrote.unconfirmed ?? wrote;
    setBusy(wrote.unconfirmed ? "Checking your files" : "Taking it back");
    try {
      const it = wrote.unconfirmed ? await host.checkUndo(change.receipt) : await host.undo(change.receipt);
      if (!it) return setWrote({ ...change, said: "Studio has no record of that Undo. Try Undo again." });
      if (!it.ok) return setWrote({ ...change, said: it.why, back: true });
      await refreshRestored({ what: it.note, rows: change.rows });
    } catch (error) {
      if (host.checkUndo) setWrote({ what: "Studio couldn’t confirm Undo", unconfirmed: change,
        said: "Check your connection, then check your files." });
      else note(error.message);
    } finally {
      writing.current = false;
      setBusy("");
    }
  };

  /* Around the edges */

  const returnFocus = ref(null);
  const menuButton = (element) => element?.closest?.("[data-menu]")?.querySelector(":scope > button[aria-expanded]");
  function open(name, fallback) {
    // A menu item disappears as the dialog opens. Return to the button that
    // reveals it, and respect a move elsewhere while a check was in progress.
    const here = document.activeElement;
    if (!modal) returnFocus.current = menuButton(here) ?? (root.contains(here) ? here : fallback);
    finish();
    pop(null);
    write(name === "capture" ? "Capture " + (doc.captures.length + 1) : "");
    show(name);
  }
  const capture = () => {
    const next = {
      ...current.current,
      captures: [
        ...current.current.captures,
        moment(text.trim(), variant.edits),
      ],
    };
    put(next, "quiet");
    show("");
    note("Captured “" + text.trim() + "”");
  };
  const menu = (name) => pop(popup === name ? null : name);

  const receive = useStable({
    remote: ({ onto, note: words }) => {
      finish();
      const next = onto(current.current);
      const moved = !same(next.source, current.current.source);
      // Keep Escape's history as if the local typing never happened. Replay
      // only incoming changes, including replacements of the focused value.
      const field = typedOver.current;
      if (moved || next.active !== current.current.active) typedOver.current = null;
      else if (field) {
        const incoming = diff(current.current.variants, next.variants, ["variants"]);
        const { variants } = patch({ variants: field.doc.variants }, incoming);
        const rebased = { ...next, variants };
        if (!same(rebased, field.doc)) {
          pushPast(field.past, field.doc);
          field.future = [];
          field.doc = rebased;
        }
      }
      const known = current.current.suggested ?? {};
      if (Object.keys(next.suggested ?? {}).some((id) => !known[id])) {
        list(true);
        setAsked(false);
        ask(null);
      }
      put(next, "add");
      note(words);
      if (moved) {
        // The selection, the history and a kept draft all belong to the code before.
        select(null, NONE);
        past.current = [];
        future.current = [];
        setKept(null);
        show((open) => (["review", "moved"].includes(open) ? "" : open));
      }
      if (host.stale?.()) follow();
    },
  }).remote;
  effect(() => host.onRemote(receive), [host, receive]);
  effect(() => {
    gone.current = false;
    born.current = performance.now();
    return () => { gone.current = true; clearTimeout(slowTimer.current); retryLoad.current?.(); };
  }, []);
  effect(() => {
    const on = () => resize(area());
    const outside = (e) => e.target.closest?.("[data-menu]") || pop(null);
    const blur = letGo;
    const press = (e) => { pressed.current = e.type === "pointerdown"; };
    const presses = ["pointerdown", "pointerup", "pointercancel"];
    const watch = new ResizeObserver(on);
    watch.observe(root);
    window.addEventListener("pointerdown", outside);
    for (const type of presses) window.addEventListener(type, press, true);
    window.addEventListener("blur", blur);
    return () => {
      watch.disconnect();
      window.removeEventListener("pointerdown", outside);
      for (const type of presses) window.removeEventListener(type, press, true);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const keys = useStable({
    down: (e) => {
      // The owner keeps this draft mounted while checking a different login.
      // Document shortcuts must leave the hidden draft alone.
      if (!root.isConnected || root.closest("[hidden], [inert]")) return;
      const k = e.key.toLowerCase();
      if (k === "escape") {
        // A picker opened from Studio's own inspector closes itself.
        if (document.querySelector(".editor-shell .editor-dialog")) return;
        // In Studio's own fields it only takes back what was typed.
        if (e.target.closest?.(".editor-inspector") && e.target.matches("input,textarea,select")) return;
        if (modal) return show("");
        if (popup) {
          menuButton(e.target)?.focus();
          return pop(null);
        }
        if (!edit) return choose("edit");
        const steps = path.filter((s) => !s.lent);
        const at = steps.findIndex((s) => s.part === spot?.part);
        return select(at >= 0 ? (steps[at + 1] ?? null) : null);
      }
      if (modal || e.altKey || e.target.closest?.("input,textarea,select,[contenteditable=true]")) return;
      if (e.metaKey || e.ctrlKey) {
        if (k === "z") (e.preventDefault(), restore(!e.shiftKey));
        if (k === "d") (e.preventDefault(), duplicate());
        if (k === "g" && edit) {
          e.preventDefault();
          if (e.shiftKey) breakGroup(group);
          else makeGroup();
        }
        return;
      }
      // The page is scrolled by Studio, so these keys are too. In a panel they belong to the panel.
      const far = view && !compare && !e.target.closest?.("aside, .beside-page, .menu, [role=tree]")
        && { pageup: room * 0.9, pagedown: room * -0.9, home: Infinity, end: -Infinity }[k];
      if (far) {
        e.preventDefault();
        step();
        return panBy(0, far);
      }
      if (e.repeat) return;
      // Someone who types right after two clicks expects to write, not to press shortcuts.
      if (Date.now() - quiet.current < 1500) return void (quiet.current = Date.now());
      if (k === "o") hold("held");
      if (k === "e") choose("edit");
      if (k === "i") choose("play");
      if (k === "t") flip();
      if (k === "c") open("capture");
      if (k === "k") keep();
      if (k === "0") fitView();
      if (k === "[") panelOn ? fold(true) : inspect();
      if (k === "l" && edit) toggleLayers(e);
      if (k === "?") open("help");
    },
    up: (e) => e.key.toLowerCase() === "o" && letGo(),
  });
  effect(() => {
    document.addEventListener("keydown", keys.down);
    document.addEventListener("keyup", keys.up);
    return () => {
      document.removeEventListener("keydown", keys.down);
      document.removeEventListener("keyup", keys.up);
    };
  }, [keys]);
  const dialog = ref(null);
  effect(() => {
    if (!modal) return;
    const back = returnFocus.current;
    dialog.current?.querySelector(".field, .title button")?.focus();
    return () => back?.focus?.();
  }, [modal]);
  const trap = (e) => {
    if (e.key !== "Tab") return;
    const all = [...dialog.current.querySelectorAll("button:not(:disabled), input, textarea")];
    const end = e.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement !== end) return;
    e.preventDefault();
    (e.shiftKey ? all.at(-1) : all[0]).focus();
  };

  /* The panel's few controls */

  async function allProperties() {
    if (FullInspector) return setFull(true);
    setLoading(true);
    try {
      const inspector = await loadInspector();
      setInspectorFailed(false);
      setInspector(() => inspector);
      setFull(true);
    } catch {
      setInspectorFailed(true);
      note("Couldn’t load all properties. Try again.");
    } finally { setLoading(false); }
  }

  // The sliders and the Layout block arrive while the component opens, so they are there at the first click.
  const fetchPanel = async () => {
    setPanelFailed(false);
    try {
      const parts = await loadParts();
      if (!gone.current) setPanel(parts);
    } catch {
      if (!gone.current) setPanelFailed(true);
    }
  };
  effect(() => void fetchPanel(), []);

  const look = seen && { ...seen.look, ...mine?.style, padding: { ...seen.look.padding, ...mine?.style.padding } };
  // The space between parts side by side is the column gap, and between parts in a column the row gap.
  const sideways = look?.flexDirection === "row";
  const between = sideways ? "column" : "row";
  const words = part?.words && (seen?.text || mine?.text !== undefined);
  const holds = !words && !!spot && (!!look?.display || !childless);
  const uneven = !!look && (look.padding.left !== look.padding.right || look.padding.top !== look.padding.bottom);
  const eachSide = each ?? uneven;
  const pad = (...names) => (v) => ({ padding: Object.fromEntries(names.map((side) => [side, v])) });
  const sets = {
    sides: pad("left", "right"),
    ends: pad("top", "bottom"),
    top: pad("top"),
    right: pad("right"),
    bottom: pad("bottom"),
    left: pad("left"),
    radius: (v) => ({ borderRadius: v }),
    font: (v) => ({ fontSize: v }),
    opacity: (v) => ({ opacity: v / 100 }),
  };
  const hand = useStable({ set: (id, v) => adjust(sets[id](v)), finish, cancel });
  const sizeNoteId = React.useId();
  const sizeNote = <p id={sizeNoteId} className="hint size-note">Size changes apply across preview widths, including phones.</p>;
  const slide = (id, label, value, max, more) => (
    <panel.Tune key={spot.part + id} id={id} label={label} max={max} value={Math.round(value)} on={hand}
      describedBy={id === "opacity" ? undefined : sizeNoteId} {...more} />
  );
  const side = (id, label, names) => slide(id, label, look.padding[names[0]], 64, {
    name: label + " padding",
    otherSide: names.length > 1 ? look.padding[names[1]] : undefined,
    mixed: look.padding[names[0]] !== look.padding[names.at(-1)],
  });
  const faint = look && words && seen.drives.ink && !gesture && unreadable({ ...seen.reads, size: look.fontSize, weight: look.fontWeight });
  // A solid color written another way, such as oklch, is shown as the hex a designer knows.
  const colorName = (field) => (field === "foreground" && /^[a-z]+\([^/]*\)$/.test(look[field]) && seen.reads?.ink) || (look[field] ?? "None");
  const paint = (label, field) => (
    <div className="fillrow">
      <span>{label}</span>
      <span className="code-paint">
        <code>{colorName(field)}</code>
        <label className={look[field] ? "code-swatch" : "code-swatch none"} style={{ "--swatch": look[field] ?? "transparent" }}>
          <input
            type="color"
            aria-label={label}
            value={/^#/.test(look[field]) ? look[field].slice(0, 7) : (field === "foreground" && seen.reads?.ink) || "#FFFFFF"}
            onChange={(e) => adjust({ [field]: e.target.value.toUpperCase() })}
            onBlur={finish}
          />
        </label>
      </span>
    </div>
  );
  const originalProps = {
    onPointerDown: (e) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      hold("held");
    },
    onLostPointerCapture: letGo,
    onKeyDown: (e) => [" ", "Enter"].includes(e.key) && hold("held"),
    onKeyUp: letGo,
    onBlur: letGo,
    onContextMenu: (e) => e.preventDefault(),
  };
  // One press switches between the two. Held down, the original shows for only as long as that.
  const pressedAt = ref(null);
  const before = (
    <B className="key hold" aria-pressed={!!orig} disabled={!count} label="Before (O)"
      onPointerDown={(e) => {
        if (e.button) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        pressedAt.current = { time: e.timeStamp, was: orig };
        hold("held");
      }}
      onLostPointerCapture={(e) => {
        const { time, was } = pressedAt.current;
        hold(!was && e.timeStamp - time < 300 && "on");
      }}
      // The pointer has been heard above. A key has no detail.
      onClick={(e) => !e.detail && hold(!orig && "on")}>
      Before
    </B>
  );
  const modes = (
    <Segmented
      label="Mode"
      className="modes"
      value={mode}
      onChange={choose}
      options={[
        { value: "edit", text: "Edit", title: "Edit (E)" },
        { value: "play", text: "Use the app", title: "Use the app (I)" },
      ]}
    />
  );
  const undo = (
    <>
      <B i={Undo2} disabled={!past.current.length} label="Undo (⌘Z)" onClick={() => restore(true)} />
      <B i={Redo2} disabled={!future.current.length} label="Redo (⇧⌘Z)" onClick={() => restore(false)} />
    </>
  );
  const widths = (
    <div className="quiet widths" role="group" aria-label="Screen width">
      {[
        ["desktop", Monitor, "Desktop", desktop],
        ["phone", Smartphone, "Phone", 390],
      ].map(([kind, icon, label, width]) => (
        <B
          key={kind}
          i={icon}
          aria-pressed={phone === (kind === "phone")}
          label={label + " · " + width + " px"}
          onClick={() => (step(), setDevice(kind))}
        />
      ))}
    </div>
  );
  const zooms = (
    <div className="quiet zoom">
      <B i={Minus} label="Zoom out" disabled={zoom <= 0.5} onClick={() => zoomBy(1 / 1.15)} />
      <B className="percentage" label="Fit to view (0)" onClick={fitView}>
        {Math.round(G.factor * 100)}%
      </B>
      <B i={Plus} label="Zoom in" disabled={zoom >= 3} onClick={() => zoomBy(1.15)} />
    </div>
  );
  const named = title + (doc.variants.length > 1 ? " · " + variant.name : "");
  const states = Object.keys(STATES).map((k) => (
    <B key={k} className={modal === "state" ? "full" : ""} onClick={() => (force(k), pop(null), show(""))}>
      {k}
      {k === forced && ic(Check, 15)}
    </B>
  ));
  const original = (
    <B className={"key hold" + (orig ? " on" : "")} aria-pressed={!!orig} label="Hold for the original (O)" i={W < 640 ? SquareSplitHorizontal : undefined} {...originalProps}>
      {!mobile && (W < 640 ? "Hold" : "Hold for the original")}
    </B>
  );

  const whatElse = look && others.reach && (
    <WhatElse
      Live={Elsewhere}
      reach={others}
      part={spot.part}
      copies={seen?.boxes.length}
      title={title}
      shown={shown}
      width={pageWidth}
      theme={scheme}
      dragging={!!first.current}
      canDraw={!!host.draw}
      style={apart ? { top, right: 20 + railWidth + 16 } : undefined}
    />
  );

  return (
    <main
      className={
        (mobile ? "mobile" : snug ? "wide snug" : "wide") +
        (dark ? " dark" : " light") +
        (compare ? " comparing" : "") +
        (panelOn ? " opened" : "") +
        (!compare && !view && G.top < (mobile ? 118 : 72) ? " under-bar" : "")
      }
      data-mode={mode}
      data-code=""
      data-page={view ? "" : undefined}
      data-material="matte"
      style={view ? {
        "--from": view.left + "px",
        "--top": view.top + "px",
        "--middle": (view.left + view.right - covered) / 2 + "px",
        "--rail": railWidth + "px",
      } : undefined}
    >
      <div className="grid" style={{ backgroundPosition: offset[0] + "px " + offset[1] + "px" }} />
      <header>
        <div className="project">
          {nav?.(!!view)}
          {view && app && <strong className="app" title={app}>{app}</strong>}
          <div data-menu="" className="selector">
            <B className="brand" label={view ? named + ", page menu" : "Studio OS · Project menu"} aria-expanded={popup === "project"} onClick={() => menu("project")}>
              <span>{named}</span>
              {ic(ChevronDown, 14)}
            </B>
            {popup === "project" && (
              <div className="menu left">
                <small>{doc.source.entry.file}</small>
                {view && more && (
                  <div onClick={(e) => (menuButton(e.target)?.focus(), pop(null))}>
                    {more}
                    <hr />
                  </div>
                )}
                <B i={Camera} onClick={() => open("capture")}>Capture this moment</B>
                <B i={Bookmark} onClick={() => open("saved")}>Captures ({doc.captures.length})</B>
                <hr />
                <B i={Copy} onClick={() => (pop(null), duplicate())}>Duplicate this version</B>
                <B i={Columns2} onClick={() => choose("compare")}>
                  Compare versions{doc.variants.length > 1 ? " (" + doc.variants.length + ")" : ""}
                </B>
                <hr />
                {(mobile || snug || view) && <B i={RotateCcw} disabled={!count} onClick={() => (pop(null), undoAll())}>Undo all</B>}
                {(mobile || view) && <B i={dark ? Sun : Moon} onClick={() => (pop(null), flip())}>{dark ? "Light" : "Dark"}</B>}
                {view && zooms}
                {!host.continueInStudio && <B i={RotateCcw} disabled={!!busy} onClick={() => reopen()}>
                  Open the code again
                </B>}
                <B i={CircleHelp} onClick={() => open("help")}>How it works</B>
              </div>
            )}
          </div>
          {view && <span className={"live-dot" + (orig || stopped ? " off" : "")}><i aria-hidden="true" />{stopped ? "Stopped" : orig ? "Before" : "Live"}</span>}
          {view && !compare && <B i={PanelLeft} className="key" data-layers-toggle="" aria-keyshortcuts="L" aria-pressed={listOn} disabled={!edit} label="Layers (L)" onClick={toggleLayers} />}
          {!mobile && !view && !compare && (
            <>
              <B i={PanelLeft} className="key" data-layers-toggle="" aria-keyshortcuts="L" aria-pressed={listOn} disabled={!edit} label="Layers (L)" onClick={toggleLayers} />
              <B i={PanelRight} className="key" aria-pressed={panelOn} disabled={!edit || !spot} label={panelOn ? "Close the panel ([)" : "Open the panel ([)"}
                onClick={() => (panelOn ? fold(true) : inspect())} />
              <B i={dark ? Moon : Sun} label="Toggle theme (T)" onClick={flip} />
            </>
          )}
        </div>
        {view && !compare && W >= 1100 && <div className="ways">{modes}{widths}</div>}
        <div className="actions">
          {compare ? (
            <B className="key" i={ArrowLeft} onClick={() => choose("edit")}>Back to editing</B>
          ) : (
            <>
              {undo}
              {!mobile && !snug && !view && <B className="all" disabled={!count} onClick={undoAll}>Undo all</B>}
              {view ? before : !mobile && original}
            </>
          )}
          <B className={"ink" + (view && !count && !hasdraft && !host.continueInStudio ? " resting" : "")}
            label={host.continueInStudio && !busy ? "Open in Studio" : undefined} disabled={!!busy || fixing} onClick={keep}>
            {host.continueInStudio ? (busy ? "Saving" : mobile ? "Studio" : "Open in Studio") : busy ? "Checking" : hasdraft ? "Review" : "Keep"}
          </B>
        </div>
      </header>

      {compare ? (
        <section className="compare">
          <div className="compareintro">
            <h2>Compare</h2>
            <p>Pick the version you want to keep working on.</p>
          </div>
          <div className="comparegrid">
            {[null, ...doc.variants].map((v) => (
              <div key={v?.id ?? "code"} className={"version" + (v?.id === variant.id ? " current" : "")}>
                <div>
                  <b>{v ? v.name : "In the code now"}</b>
                  {v && doc.variants.length > 1 && (
                    <B i={Trash2} label={"Remove " + v.name} onClick={() => removeVersion(v.id)} />
                  )}
                </div>
                <div className="choose">
                  <Version html={html} edits={v?.edits} width={pageWidth} title={v ? v.name : "In the code now"} theme={scheme} />
                </div>
                {v && (
                  <B
                    className="editchoice"
                    i={MousePointer2}
                    onClick={() => {
                      put({ ...current.current, active: v.id }, "add");
                      choose("edit");
                    }}
                  >
                    Edit {v.name}
                  </B>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div className="space" ref={stage} onPointerDown={touch.down} onPointerMove={touch.move} onPointerUp={touch.up} onPointerCancel={touch.up}
          onClickCapture={touch.tap} onClick={(e) => edit && e.target === e.currentTarget && spot && select(null, NONE)}>
          {/* One element for both layouts. In another one, the page would start again. */}
          <div className={view ? "window" : "bench"} style={inFrame || undefined}>
          <div
            className="object"
            style={{
              width: pageWidth,
              left: G.X - edge.left,
              top: G.top - edge.top,
              transform: "translateX(-50%) scale(" + G.factor + ")",
            }}
          >
            <Live key={frameRun} html={html} shown={shown} line={line} hear={hear} width={pageWidth} least={least}
              dragging={!!gesture} height={gesture?.height} title={title} inert={edit} theme={scheme} />
          </div>
          {edit && (
            <div
              className="code-hit"
              style={place({ x: 0, y: 0, w: pageWidth, h: Math.max(height, least) })}
              onPointerMove={over}
              onPointerLeave={() => setHover(null)}
              onClick={(e) => click(e, false)}
              onDoubleClick={(e) => click(e, true)}
            />
          )}
          </div>
          <div className={view ? "marks" : "bench"} style={inFrame ? { ...inFrame, clipPath: cut } : undefined}>
          {marked.map((it) => framesOf(it.parts, places).map((box, i) => (
            <div key={it.id + i} className={"group-mark" + (it.idea ? " idea-mark" : "") + (it.light ? " light" : "")} style={place(box, it.name ? 5 : 2)}>
              {it.name && !i && <span>{it.name}</span>}
            </div>
          )))}
          {edit && hover && <div className="code-hover" style={place(hover.box, 3)} />}
          {edit && !orig && seen && (
            <>
              {seen.boxes.map(
                (box, i) => i !== seen.copy && <div key={i} className="code-copy" style={place(box, 2)} />,
              )}
              <div ref={frameRef} aria-hidden="true" className="selection-frame" style={place(selectedBox, 4)} />
              {/* This holds the pointer, because a handle goes away when its space closes or its part wraps. */}
              <div
                ref={spaces}
                className={"gap-handles " + look.flexDirection}
                onPointerMove={(e) => {
                  if (!drag.current) return;
                  const { at, from, pull } = drag.current;
                  const moved = ((sideways ? e.clientX : e.clientY) - at) / G.factor;
                  const next = clamp(Math.round(from[between] + moved * pull), 0, 400);
                  adjust({ gap: formatGap({ ...from, [between]: next }) });
                }}
                onLostPointerCapture={() => {
                  drag.current = null;
                  finish();
                }}
              >
                {spacesOf(stack.flatMap((id) => places[id] ?? NONE), seen.boxes[seen.copy], look, rounding === "gap").map(({ box, pull }, i) => (
                  <div
                    key={i}
                    className={"gap-handle " + look.flexDirection}
                    title="Drag to change the gap"
                    style={place(box)}
                    onPointerDown={(e) => {
                      spaces.current.setPointerCapture(e.pointerId);
                      drag.current = { at: sideways ? e.clientX : e.clientY, from: parseGap(look.gap), pull };
                      setRounding("gap");
                    }}
                  />
                ))}
              </div>
              <div className="selection" style={place(selectedBox, 4)}>
                {CORNERS.map(([corner, words, way]) => (way > 0 ? selectedBox.x >= 0 : selectedBox.x + selectedBox.w <= pageWidth) && (
                  <button
                    key={corner}
                    tabIndex={-1}
                    className={"handle " + corner}
                    aria-label={"Drag the " + words + " corner to round it"}
                    title="Drag inward to round the corners"
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      drag.current = { x: e.clientX, from: look.borderRadius ?? 0 };
                      setRounding("corner");
                    }}
                    onPointerMove={(e) => {
                      if (!drag.current) return;
                      const most = Math.round(Math.min(selectedBox.w, selectedBox.h) / 2);
                      const next = drag.current.from + (way * (e.clientX - drag.current.x)) / G.factor;
                      adjust({ borderRadius: clamp(Math.round(next), 0, most) });
                    }}
                    onLostPointerCapture={() => {
                      drag.current = null;
                      finish();
                    }}
                  />
                ))}
                {rounding && <span className="measurement">{rounding === "gap" ? "Gap " + parseGap(look.gap)[between] : "Corner " + look.borderRadius}</span>}
              </div>
            </>
          )}
          </div>
        </div>
      )}

      {apart && whatElse}
      {listOn && (
        <LayersPanel
          doc={doc}
          learned={learned}
          chosen={spot ? [spot.part] : several}
          held={doc.groups?.[group] ? group : null}
          naming={naming}
          request={request}
          waiting={asked}
          canAsk={!!host.designId}
          inside={inside ? "“" + layerName(doc, inside).replace(/[“”]/g, "") + "”" : title}
          act={layerHand}
          point={point}
          top={top}
        />
      )}
      {column > 0 && !compare && <div className="beside-page" data-away={panelOn || undefined}>{pages}</div>}
      {edit && !spot && !mobile && !view && !single && !compare && !folded && !(several.length || group) && (
        <aside className="inspector full-rail nothing-chosen" aria-label="How to edit" style={{ "--rail-width": railWidth + "px", top }}>
          <h3>Choose something to change</h3>
          <p>Click any part of the page. Click words twice to type over them.</p>
          <p>In Layers, use the arrow keys to find a part and Enter to select it.</p>
        </aside>
      )}
      {panelOn && !compare && (
        <aside
          className="inspector full-rail"
          aria-label={partLabel}
          style={{ "--rail-width": railWidth + "px", top: view ? undefined : top }}
        >
          {!mobile && !snug && <div {...rail.handleProps} aria-label="Resize inspector panel" className="rail-resize" />}
          <div className="inshead">
            <div className="selector" data-menu="">
              <B onClick={() => menu("part")} label="Select part" aria-expanded={popup === "part"}>
                <span>{partLabel}</span>
                {ic(ChevronDown, 14)}
              </B>
              {seen?.boxes.length > 1 ? (
                <p className="repeat-scope">Edits affect all {seen.boxes.length} on screen</p>
              ) : (
                <p>{about(part, look, words)}</p>
              )}
              {popup === "part" && (
                <div className="menu left code-path">
                  <small>From the outside in</small>
                  {path.filter((s) => !s.lent).reverse().map((s) => (
                    <B key={s.part} onClick={() => select(s)}>
                      {layerName(doc, s.part)}
                      {s.part === spot.part && ic(Check, 15)}
                    </B>
                  ))}
                </div>
              )}
            </div>
            <div className="short selector" data-menu="">
              {!mobile && (
                <B className="state" label="Preview state" aria-expanded={popup === "state"} onClick={() => menu("state")}>
                  {forced}
                  {ic(ChevronDown, 14)}
                </B>
              )}
              {popup === "state" && <div className="menu right">{states}</div>}
              {view && <B i={X} label="Close" onClick={closePanel} />}
              {mobile && <B i={ChevronDown} label="Collapse inspector ([)" onClick={() => fold(true)} />}
            </div>
          </div>
          {look && part.made && (
            <p className="hint code-style-limit">
              Keep may leave out style changes here. The app sets these styles elsewhere.
              {scopes && !isUse(spot.part) && " Try Only here."}
            </p>
          )}
          <div className={"inspectscroll" + (full ? " full-scroll" : "")}>
            {scopes && (
              <div className="scope-bar">
                <Segmented
                  label="Change scope"
                  value={isUse(spot.part)}
                  onChange={rescope}
                  options={[
                    { value: true, text: "Only here" },
                    { value: false, icon: Link2, text: "Everywhere", title: "Every " + doc.parts[scopes.use.part].tag },
                  ]}
                />
              </div>
            )}
            {look && (full || !words) && sizeNote}
            {!look ? (
              <p className="hint">This part isn’t on screen right now.</p>
            ) : full ? (
              <>
                <div className="drill back">
                  <B i={ArrowLeft} size={16} onClick={() => setFull(false)}>
                    Main controls
                  </B>
                </div>
                <FullInspector
                  key={variant.id + spot.part}
                  node={nodeOf(spot.part, partLabel, seen.look, mine, words ? seen.text : "")}
                  zoom={G.factor}
                  dragging={!!gesture && !gesture.scrub}
                  onScrub={(on) => {
                    scrubbing.current = on;
                    if (!on) finish();
                  }}
                  onTyping={beforeTyping}
                  onCancel={untype}
                  dark={dark}
                  forced={forced}
                  force={force}
                  onEdit={(before, after, _variables, firstEdit) => {
                    const set = changed(before.style, after.style);
                    const ops = [];
                    if (Object.keys(set).length) ops.push({ op: "style", part: spot.part, set });
                    if (before.content?.text !== after.content?.text) ops.push({ op: "text", part: spot.part, text: after.content.text });
                    if (ops.length) change(ops, scrubbing.current ? "drag" : firstEdit ? "add" : "quiet");
                  }}
                />
              </>
            ) : (
              <>
                {panel && holds && (
                  <panel.LayoutBlock key={spot.part} part={spot.part} look={look} dark={dark} finish={finish} cancel={cancel}
                    write={(set, typing) => change({ op: "style", part: spot.part, set }, typing ? "drag" : "add")} />
                )}
                {panelFailed && <B className="full soft" i={RotateCcw} onClick={fetchPanel}>Load the controls again</B>}
                {!words && childless && !part.words && seen.text && !(scopes && doc.parts[scopes.use.part].words) && (
                  <p className="hint">These words are filled in while the app runs, so you can’t type over them here. Change them where the app gets them.</p>
                )}
                {words && (
                  <input
                    className="field code-words"
                    aria-label="Words"
                    ref={(el) => {
                      // Two clicks on words are how people start typing over them.
                      if (!el || !typing.current) return;
                      typing.current = false;
                      el.focus({ preventScroll: true });
                      el.select();
                    }}
                    key={spot.part + spot.copy}
                    value={mine?.text ?? seen.text}
                    onChange={(e) => change({ op: "text", part: spot.part, text: e.target.value }, "drag")}
                    onBlur={finish}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                )}
                {words && sizeNote}
                {panel && (
                  <>
                    <section className="tunes" aria-label="Padding">
                      <h3>Padding</h3>
                      <B className="each" aria-pressed={eachSide} onClick={() => setEach(!eachSide)}>Each side</B>
                      {eachSide ? (
                        <>
                          {side("top", "Top", ["top"])}
                          {side("right", "Right", ["right"])}
                          {side("bottom", "Bottom", ["bottom"])}
                          {side("left", "Left", ["left"])}
                        </>
                      ) : (
                        <>
                          {side("sides", "Sides", ["left", "right"])}
                          {side("ends", "Top, bottom", ["top", "bottom"])}
                        </>
                      )}
                    </section>
                    <section className="tunes" aria-label="Look">
                      {seen.drives.size && slide("font", "Type size", look.fontSize, 72, { min: 8 })}
                      {slide("radius", "Corners", look.borderRadius ?? 0, 48)}
                      {slide("opacity", "Opacity", (look.opacity ?? 1) * 100, 100, { suffix: "%" })}
                    </section>
                  </>
                )}
                <div className="paints">
                  {paint("Fill", "background")}
                  {seen.drives.ink && paint("Ink", "foreground")}
                </div>
                {faint && (
                  <div className="faint-words" role="status">
                    <p>
                      <b>Hard to read.</b> Contrast is {faint.ratio} to 1. Words this size need {faint.need}.
                    </p>
                    <B className="key" onClick={() => change({ op: "style", part: spot.part, set: { foreground: faint.fix } })}>
                      <i className="dot" style={{ "--swatch": faint.fix }} /> Use {faint.fix}
                    </B>
                  </div>
                )}
                <div className="drill">
                  <B i={SlidersHorizontal} size={16} disabled={loading} onClick={allProperties}>
                    {loading ? "Loading properties…" : inspectorFailed ? "Retry all properties" : "All properties"}
                    {ic(ChevronRight, 15)}
                  </B>
                </div>
              </>
            )}
            {!apart && whatElse}
          </div>
          <div className="under">
            <span className="code-where" title={part.file + ":" + part.line}>{part.file.split("/").pop()}:{part.line}</span>
            {mine && <B label="Reset selected part" onClick={reset}>Reset</B>}
          </div>
        </aside>
      )}

      {!compare && !(view && W >= 1100) && (
        <div className={mobile ? "mobiletools" : "stand"}>
          {modes}
          {view && widths}
          {mobile && (
            <div className="pod">
              {edit && <B i={ListTree} className={listed ? "on" : ""} data-layers-toggle="" aria-keyshortcuts="L" aria-pressed={listed} label="Layers" onClick={toggleLayers} />}
              <B i={Layers} label="Preview state" disabled={!spot} onClick={() => open("state")} />
              {original}
            </div>
          )}
        </div>
      )}
      {!mobile && !view && !compare && <>{zooms}{widths}</>}
      {view && zoom !== 1 && !compare && zooms}
      {view && edit && unsure && !notice && !busy && !slow && !waiting && !frameProblem && <p className="first-hint">Click anything to change it</p>}
      {wrote && (
        <div className="pod else-wrote" role="status">
          <p>
            <b>{wrote.what}.</b> {wrote.busy ? "Checking every place again…" : wrote.said}
          </p>
          {!wrote.back && <B i={wrote.unconfirmed ? RotateCcw : Undo2} disabled={!!busy || wrote.busy}
            onClick={takeBack}>{wrote.unconfirmed ? "Check files" : "Undo this change"}</B>}
          {wrote.refresh && <B disabled={!!busy} onClick={() => refreshRestored(wrote)}>Retry preview</B>}
          <B i={X} label="Dismiss" disabled={wrote.busy} onClick={() => setWrote(null)} />
        </div>
      )}
      {outdated && !wrote && !compare && !modal && !busy && !notice && !waiting && !frameProblem && !(mobile && spot) && (
        <div className="pod else-wrote newer-code" role="status">
          <p>
            <b>This page has newer code.</b> Your edits stay.
          </p>
          <B i={RotateCcw} onClick={() => reopen()}>Update</B>
          <B i={X} label="Dismiss" onClick={() => decline(behind)} />
        </div>
      )}
      {(waiting || frameProblem) ? (
        <div className="toast code-retry" role="alert">
          {waiting ? "Couldn’t load the newer code. Showing the last preview." : blank ? "This didn’t open." : frameProblem}{" "}
          <button onClick={() => {
            if (waiting) retryLoad.current?.();
            else {
              finish();
              setFrameProblem("");
              if (blank) reopen();
              else restartFrame(n => n + 1);
            }
          }}>{blank ? "Build it again" : "Retry preview"}</button>
        </div>
      ) : (busy || notice || slow) && (
        <div className="toast" role="status">
          {busy ? busy + "…" : notice || "Loading more of your app…"}
        </div>
      )}

      {modal && (
        <div className="scrim" onMouseDown={(e) => !fixing && e.target === e.currentTarget && show("")}>
          <div ref={dialog} className={"dialog " + modal} role="dialog" aria-modal="true" aria-labelledby="modal-title"
            aria-describedby={modal === "review" && kept ? (host.approve ? reviewWarning : "draft-status") : undefined} onKeyDown={trap}>
            <div className="title">
              <h2 id="modal-title">
                {{
                  review: approved ? "Approved" : "Review the change",
                  moved: conflict ? "Some edits no longer fit" : host.approve ? "The code moved on" : "Couldn’t keep this draft",
                  retry: "Couldn’t keep this draft",
                  reopen: conflict ? "Some edits no longer fit" : "Couldn’t reopen the code",
                  capture: "Capture this moment",
                  words: "Unsaved words",
                  saved: "Captures",
                  state: "Preview state",
                  help: "How it works",
                }[modal]}
              </h2>
              <B i={X} label="Close" onClick={() => show("")} />
            </div>
            {fixing && (
              <>
                <p id="word-limit">{stale ? "This part changed. Copy your words before closing." : rejected.why}</p>
                <textarea className="field code-values" rows={5} aria-label="Unsaved words" aria-describedby="word-limit"
                  aria-invalid={text.length > MAX_TEXT} value={text} onChange={(e) => write(e.target.value)} />
                <div className="foot">
                  <B onClick={() => show("")}>Discard</B>
                  <B className="ink" disabled={stale || text.length > MAX_TEXT}
                    onClick={() => { change({ op: "text", part: rejected.part, text }); show(""); }}>Use words</B>
                </div>
              </>
            )}
            {modal === "capture" && (
              <form onSubmit={(e) => (e.preventDefault(), capture())}>
                <p>A capture holds {variant.name}’s edits. It doesn’t change any code.</p>
                <input className="field" aria-label="Capture name" value={text} maxLength={60} onFocus={(e) => e.target.select()} onChange={(e) => write(e.target.value)} />
                <div className="foot">
                  <B onClick={() => show("")}>Cancel</B>
                  <button type="submit" className="b ink" disabled={!text.trim()}>
                    Capture
                  </button>
                </div>
              </form>
            )}
            {modal === "saved" && (
              <>
                <p>{doc.captures.length ? "Restoring one replaces the edits in " + variant.name + ". You can undo it." : "Capture a version to come back to it here."}</p>
                {doc.captures.map((c) => (
                  <div className="item" key={c.id}>
                    <Camera size={17} />
                    <span>{c.name}</span>
                    <B
                      className="soft"
                      onClick={() => {
                        put(withActive(current.current, c.edits), "add");
                        show("");
                        note("Restored “" + c.name + "”");
                      }}
                    >
                      Restore
                    </B>
                  </div>
                ))}
              </>
            )}
            {modal === "state" && states}
            {modal === "help" && (
              <>
                <p>
                  This is your own component, running. Click a part to change it, and click again to go further in.{" "}
                  {host.continueInStudio ? "Open in Studio to keep the draft and review its code." :
                    !host.approve ? "Keep saves a draft and checks it. Your code stays as it is." :
                    "Keep works out the change to your code and builds a copy to check it. Approving it is a separate step."}
                </p>
                {[
                  ["Edit / Use the app", "E / I"],
                  ["Select what is around it", "Esc"],
                  ["Open or close Layers", "L"],
                  ["Select a part in Layers", "↑ ↓ Enter"],
                  ["Group layers", "⌘ G"],
                  [view ? "See it as it was, while you hold" : "Hold for the original", "O"],
                  ["Open or close the panel", "["],
                  ["Capture moment", "C"],
                  ["Duplicate", "⌘ D"],
                  [host.continueInStudio ? "Open in Studio" : "Keep", "K"],
                  ["Recenter", "0"],
                ].map(([a, k]) => (
                  <div className="helpRow" key={k}>
                    {a}
                    <kbd>{k}</kbd>
                  </div>
                ))}
                <SaveStatus host={host} />
              </>
            )}
            {["moved", "retry", "reopen"].includes(modal) && (
              <>
                <p role="alert">{conflict?.message ?? trouble}</p>
                {conflict && <LostValues key={conflict.confirmation} values={conflict.values} />}
                <div className={conflict ? "foot code-choices" : "foot"}>
                  <B onClick={() => show("")}>{host.approve ? "Not now" : "Keep editing"}</B>
                  {!host.continueInStudio && (modal === "retry" ?
                    <B className="ink" i={RotateCcw} disabled={!!busy} onClick={() => { show(""); keep(); }}>Retry Keep</B> :
                    <B className="ink" i={RotateCcw} disabled={!!busy} onClick={() => reopen()}>
                      {modal === "reopen" ? "Retry opening" : "Open it again"}
                    </B>)}
                  {conflict && <B disabled={!!busy} onClick={() => reopen(conflict.confirmation)}>
                    Open without these edits
                  </B>}
                </div>
              </>
            )}
            {modal === "review" && kept && (
              <Review
                kept={kept}
                parts={doc.parts}
                html={html}
                width={kept.width}
                theme={scheme}
                showcode={showcode}
                code={code}
                approved={approved}
                why={why}
                reason={host.approve ? reason : undefined}
                here={rows?.[0]}
                places={<PlacesReview Live={Elsewhere} rows={rows} check={later} cost={host.drawAsked} width={kept.width} theme={scheme} />}
              >
                <B onClick={() => show("")}>Keep editing</B>
                {approved && host.next ? (
                  <B className="ink" i={FileCode2} aria-describedby={reviewWarning} disabled={!hasdraft || !!busy} onClick={goOn}>
                    {host.next.label}
                  </B>
                ) : approved || !host.approve ? (
                  <CopyPatch diff={kept.change.diff} warning={reviewWarning} code={code} />
                ) : (
                  <B
                    className={rows?.some((r) => r.state === "differs") ? "soft" : "ink"}
                    i={Check}
                    aria-describedby={reviewWarning}
                    disabled={!hasdraft || !kept.change.edits.length || !!rows?.some((r) => !r.state)}
                    onClick={sayYes}
                  >
                    {approval(rows)}
                  </B>
                )}
              </Review>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

/** The empty space between each part of a stack and the next one, and how much its gap changes for each
 *  pixel it is pulled, so that an edge of the space stays under the pointer. */
function spacesOf(boxes, around, { flexDirection, justifyContent }, pulling) {
  const [at, size, across, tall] = flexDirection === "row" ? ["x", "w", "y", "h"] : ["y", "h", "x", "w"];
  const inside = boxes
    .filter((b) => b.x >= around.x - 1 && b.y >= around.y - 1 && b.x + b.w <= around.x + around.w + 1 && b.y + b.h <= around.y + around.h + 1);
  // Parts that wrap start a new line, and each line is pushed from its own end.
  const lines = [];
  let end = -Infinity;
  for (const b of [...inside].sort((a, b) => a[across] - b[across])) {
    if (b[across] >= end) lines.push([]);
    lines.at(-1).push(b);
    end = Math.max(end, b[across] + b[tall]);
  }
  return lines.flatMap((line) => {
    line.sort((a, b) => a[at] - b[at]);
    const count = line.length - 1;
    // A reversed or right-to-left stack grows the other way.
    const backwards = inside.indexOf(line[0]) > inside.indexOf(line[count]);
    const still = justifyContent === "center" ? count / 2 : (justifyContent === "flex-end") !== backwards ? count : 0;
    return line.slice(1).flatMap((b, i) => {
      const a = line[i];
      const [from, to] = [Math.max(a[across], b[across]), Math.min(a[across] + a[tall], b[across] + b[tall])];
      const room = Math.max(0, b[at] - a[at] - a[size]);
      if (to <= from || (room < 4 && !pulling)) return [];
      const [near, far] = [i - still, i + 1 - still];
      return [{ box: { [at]: a[at] + a[size], [size]: room, [across]: from, [tall]: to - from }, pull: 1 / (far >= -near ? far : near) }];
    });
  }).slice(0, 12);
}

/** What kind of thing the selected part is, in a few words. */
function about(part, look, words) {
  if (["img", "picture", "svg", "video", "canvas"].includes(part.tag)) return "Picture";
  if (words) return "Words";
  if (!look?.display) return /^[A-Z]|\./.test(part.tag) ? "Component" : "Box";
  if (look.display === "grid") return "Parts in a grid";
  return look.flexDirection === "column" ? "Parts stacked" : "Parts side by side";
}

/** One yes covers every place, so the button says how many. */
function approval(rows) {
  if (rows?.some((r) => !r.state)) return "Checking " + plural(rows.filter((r) => !r.state).length, "place");
  if (rows?.some((r) => r.state === "differs")) return "Approve anyway";
  const count = rows?.filter((r) => r.state === "changes").length ?? 0;
  return count > 1 ? "Approve for " + count + " places" : "Approve";
}

/** A small live picture of the component with some edits on it. */
export const Version = React.memo(function Version({ edits, ...rest }) {
  const shown = React.useMemo(
    () => (edits ? shownIn({ variants: [{ id: "a", edits }], active: "a" }) : NONE),
    [edits],
  );
  return <Small shown={shown} {...rest} />;
});

// A clipboard prompt can outlive the review. Only this button may show its result.
function CopyPatch({ diff, warning, code }) {
  const [message, report] = state("");
  const latest = ref(0);
  const copy = async ({ currentTarget }) => {
    const attempt = ++latest.current;
    report("");
    try {
      await navigator.clipboard.writeText(diff);
      if (latest.current === attempt) report("Copied. Paste the draft into your coding agent.");
    } catch {
      if (!currentTarget.isConnected || latest.current !== attempt) return;
      code(true);
      report("This window blocks copying. Select the code above to copy it.");
    }
  };
  return <>
    <B className="ink" i={Copy} aria-describedby={warning} disabled={!diff} onClick={copy}>
      Copy for your coding agent
    </B>
    <span className="copy-result" role="status">{message}</span>
  </>;
}

function Review({ kept, parts, html, width, theme, showcode, code, approved, why, reason, here, places, children }) {
  const { change, checked, unresolved } = kept;
  const partial = unresolved.length > 0;
  const files = new Set(change.edits.map((e) => e.path)).size;
  // Match linesOf's "on hover, opacity" to the writer's "opacity on hover".
  const no = new Set(unresolved.map((u) => u.part + " " + u.field.replace(/^(.+) on (hover|focus|active)$/, "on $2, $1")));
  const rows = Object.entries(kept.edits).flatMap(([id, edit]) =>
    linesOf(edit)
      .filter((l) => !no.has(id + " everything") && !no.has(id + " " + l.split(":")[0]))
      .map((l) => {
        const [name, ...value] = l.split(": ");
        const now = value.join(": ");
        const repeated = here?.repeated?.[id];
        const measured = repeated?.[name];
        const old = measured?.old ?? was(checked, id, name);
        const unknown = !here?.repeated || (repeated && !measured);
        return { id, name, copies: measured?.count, old, unknown, now: name === "words" ? JSON.parse(now) : now };
      })
      // Only omit an unchanged value (such as half a gap) once we know it held for every copy.
      .filter(({ old, now, copies, unknown }) => old !== now || copies || unknown),
  );
  return (
    <>
      {!reason && (
        <p id="draft-status" className="minor">
          {partial ? "Partial draft" : "Draft"} saved in Studio with your repository unchanged. Both previews show the {width} px layout you saw when you chose Keep.
        </p>
      )}
      {partial && (
        <div className="code-left">
          <h3>{ic(TriangleAlert, 16)} {checked?.lost.length ? "Edits to check" : "Not in this change"}</h3>
          {unresolved.map((u) => (
            <p key={u.part + u.field}>
              <b>{u.name}, {nameOf(u.field)}.</b> {u.why}
            </p>
          ))}
          <p>Choose Keep editing to try a different change, or ask your developer for help.</p>
        </div>
      )}
      <div className={width === 390 ? "pair portrait-preview" : "pair"}>
        <div>
          <Small html={html} shown={NONE} width={width} title="In the code now" theme={theme} review />
          <strong>In the code now</strong>
        </div>
        <div>
          <Version
            edits={change.html ? undefined : kept.edits}
            html={change.html ?? html}
            width={width}
            theme={theme}
            title={change.html ? "Built with the change" : "Your version"}
            review
          />
          <strong>{change.html ? "Built with the change" : "Your version"}</strong>
        </div>
      </div>
      <div className="diffhead">
        <h3>
          {plural(rows.length, "change")} in {plural(files, "file")}
        </h3>
        {change.diff && (
          <B i={Code2} aria-expanded={showcode} onClick={() => code(!showcode)}>
            {showcode ? "Summary" : "View code"}
          </B>
        )}
      </div>
      {showcode ? (
        <pre className="code-diff" role="region" aria-label="Code changes" tabIndex={0}>
          {change.diff.split("\n").map((l, i) => (
            <span key={i} data-line={/^(\+\+\+|---)/.test(l) ? "file" : { "+": "in", "-": "out", "@": "at" }[l[0]]}>
              {l + "\n"}
            </span>
          ))}
        </pre>
      ) : (
        <div className="diff">
          {rows.map(({ id, name, old, now, copies }) => (
            <div className="diffrow" key={id + name}>
              <span>
                {parts[id]?.name}
                {copies > 1 && <small className="repeat-summary">{copies} copies on this screen</small>}
              </span>
              <div>
                {nameOf(name)}
                {old !== undefined && old !== now && <><s>{old}</s> to</>}
                <b>{now}</b>
              </div>
            </div>
          ))}
        </div>
      )}
      {places}
      {change.notes.map((n) => (
        <p className="minor" key={n}>
          {n}
        </p>
      ))}
      {!approved && reason && (
        <input className="field" value={why} onChange={(e) => reason(e.target.value)} placeholder="Why this version? (optional)" aria-label="Reason" />
      )}
      <p className="minor">
        {approved
          ? "Approved. Your code hasn’t changed yet, and nothing was published."
          : !checked ? "This hasn’t been built yet."
          : here && !here.state ? "Built. Checking this screen…"
          : here?.state === "unchecked" || here?.state === "differs" ? "Built. Check your edit in the app before using this change."
          : checked.unseen.length ? "Studio couldn’t compare " + plural(checked.unseen.length, "part") + ". Check the change in your app."
          : partial ? "Check the edits listed above before using this code."
          : "Built and compared with what you made. Hover and pressed looks aren’t compared."}
      </p>
      <div className="foot">
        {partial && <strong id="review-warning">{ic(TriangleAlert, 16)}
          {unresolved.length === 1 ? "1 edit needs attention" : unresolved.length + " edits need attention"}
        </strong>}
        {children}
      </div>
    </>
  );
}
