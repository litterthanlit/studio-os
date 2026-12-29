import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Camera, Check, ChevronDown, CopyPlus, Download, GitBranch, History, LoaderCircle, Play, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import type { CloudCapture, CloudResponse } from "@/lib/cloud/types";
import { savedPicture, type Send } from "./useCloudSession";
import { displayValue } from "./Preview";
import styles from "./moments.module.css";

type Control = { data: CloudResponse; send: Send; busy: boolean };

function Thumbnail({ item }: { item: CloudCapture }) {
  return item.image?.startsWith("data:image/jpeg;base64,") ?
    // eslint-disable-next-line @next/next/no-img-element -- Owner-only reduced preview.
    <img alt="" src={item.image} draggable={false} /> : <Camera size={18} />;
}

export function quickName(data: CloudResponse, pending: { name: string }[] = []) {
  const names = new Set(data.captures?.map(c => c.name));
  for (const item of pending) names.add(item.name);
  let n = (data.captures?.length ?? 0) + pending.length + 1;
  while (names.has("Moment " + n)) n++;
  return "Moment " + n;
}

export function PlayButton({ busy, send, creative, revision, confirmPath, adaptive, paths, onConfirm, changeFile }: Omit<Control, "data"> & {
  creative: boolean; revision: number; confirmPath?: string; adaptive?: "discover" | "resume"; paths?: string[];
  onConfirm?: () => Promise<void>; changeFile?: () => void;
}) {
  const discover = adaptive === "discover";
  const consent = useRef<HTMLDialogElement>(null);
  return <>
    <button className={confirmPath || changeFile || (discover && !onConfirm) ? "ce-primary" : "ce-play-start ce-text-button"}
      data-testid={changeFile ? "cloud-play-suggested" : discover ? "cloud-discover" : confirmPath ? "cloud-play-original" : "cloud-play"} disabled={busy}
      onClick={() => creative || adaptive ? consent.current?.showModal() : void send({ action: "play" }, revision)}>
      <Play size={14} /> {discover && !changeFile ? "Discover controls" : "Play"}
    </button>
    {(creative || adaptive) && <dialog className="ce-dialog ce-panel ce-small-dialog" ref={consent} aria-label="Start live playback">
      <div className="ce-stack">
        <h2>{discover ? "Discover live controls?" : adaptive ? "Play this app?" : "Play this artwork?"}</h2>
        {discover && <><p>{changeFile ? "Studio suggests this file. Play will test which controls change the picture." : "Studio will look for controls in the files you chose."}</p>
          <pre>{paths?.join("\n")}</pre>
          {changeFile && <button className="ce-text-button" onClick={() => { consent.current?.close(); changeFile(); }}>Choose another file</button>}
          {onConfirm && <p>Starting shares this screen and the selected files with your connected agent. You can play on your own.</p>}</>}
        {confirmPath && <>
          <strong className="ce-source-name">{confirmPath}</strong>
          <p>Start with this file. Your connected agent can read it and the screen. You can tune on your own.</p>
        </>}
        {adaptive
          ? <p>Studio builds a private copy in the cloud. The app’s code will run in an isolated frame on this device. Only start if you trust the project. Playing leaves your repository untouched.</p>
          : <p>Studio will prepare the artwork in the cloud. Its drawing code can then run in an isolated browser worker on this device, with network access blocked. Start only if you trust this project and its changes.</p>}
        <div className="ce-row">
          <button onClick={() => consent.current?.close()}>Cancel</button>
          <button className="ce-primary" data-testid="cloud-start-live" disabled={busy}
            onClick={() => {
              consent.current?.close();
              if (onConfirm) void onConfirm();
              else void send(discover ? { action: "discover_controls" } : { action: "play", confirmPath }, revision);
            }}>
            Start playing
          </button>
        </div>
      </div>
    </dialog>}
  </>;
}

function SavedPicture({ item, token, projectId, sessionId }: {
  item: CloudCapture; token?: string; projectId: string; sessionId: string;
}) {
  const [picture, setPicture] = useState<CloudResponse["savedImage"] | null>();
  const [attempt, retry] = useState(0);
  const { id, capture, fullSize } = item;
  useEffect(() => {
    if (!fullSize) return;
    const controller = new AbortController();
    savedPicture(token, projectId, sessionId, id, capture, controller.signal).then(result => {
      if (!controller.signal.aborted) setPicture(result);
    }).catch(() => {
      if (!controller.signal.aborted) setPicture(null);
    });
    return () => controller.abort();
  }, [token, projectId, sessionId, id, capture, fullSize, attempt]);
  const file = item.name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "Moment";
  const settings = { name: item.name, optionId: item.optionId, baseSha: item.baseSha, sourceDigest: item.sourceDigest,
    theme: item.theme, reducedMotion: item.reducedMotion, scrollY: item.scrollY, runtime: item.runtime,
    route: item.route, view: item.view, values: item.values, capture };
  return <div className="ce-archive">
    {picture ?
      // eslint-disable-next-line @next/next/no-img-element -- Private, owner-requested PNG.
      <img alt={item.name} data-testid="cloud-capture-image" src={picture.image} /> :
      <Thumbnail item={item} />}
    <div className="ce-row">
      {picture ? <>
        <a download={file + ".png"} data-testid="cloud-download-png" href={picture.image}><Download size={14} />PNG</a>
        {picture.pressImage?.startsWith("data:image/png;base64,") &&
          <a download={file + " pressed.png"} href={picture.pressImage}>Pressed PNG</a>}
      </> : !fullSize ? <span>Preview only</span> : picture === null ?
        <button type="button" onClick={() => { setPicture(undefined); retry(n => n + 1); }}>Retry image</button> :
        <span role="status">Loading original…</span>}
      <a download={file + ".json"} data-testid="cloud-download-settings"
        href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(settings, null, 2))}>
        <Download size={14} />Settings
      </a>
    </div>
  </div>;
}

export function CaptureShelf({ data, send, busy, token, onRestore }: Control & { token?: string; onRestore: () => void }) {
  const review = useRef<HTMLDialogElement>(null);
  const [selected, select] = useState<string>();
  const [removing, remove] = useState(false);
  const [name, setName] = useState("");
  const [naming, setNaming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string>();
  const { session, captures } = data;
  const item = captures?.find(c => c.id === selected);
  const option = session.options.find(o => o.id === item?.optionId);
  const full = (captures?.length ?? 0) >= 12;
  async function save() {
    const title = name.trim() || quickName(data);
    setSaving(true);
    setSaved(undefined);
    try {
      if (await send({ action: "capture", name: title }, session.revision)) {
        setSaved(title);
        setName("");
        setNaming(false);
      }
    } finally { setSaving(false); }
  }
  async function restore(fork: boolean) {
    if (!item) return;
    if (await send({ action: "restore_capture", id: item.id, fork }, session.revision)) {
      onRestore();
    }
    review.current?.close();
  }
  return <section className="ce-captures" aria-label="Captures">
    {session.activeId && !session.draft && <form className="ce-capture-controls" onSubmit={e => { e.preventDefault(); if (!busy && !full) void save(); }}>
      {naming && <input autoFocus aria-label="Capture name" maxLength={64} value={name}
        placeholder={quickName(data)} onChange={e => setName(e.target.value)} />}
      <div className="ce-row">
        <button type="submit" className="ce-text-button" data-testid="cloud-capture" disabled={busy || full}>
          {saving ? <LoaderCircle size={15} /> : <Camera size={15} />} {saving ? "Saving…" : "Capture"}
        </button>
        <button type="button" aria-label="Name this capture" title="Name this capture" aria-expanded={naming}
          disabled={busy || full} onClick={() => setNaming(!naming)}><ChevronDown size={16} /></button>
      </div>
    </form>}
    {full && !session.draft && <p>All 12 slots are full. Remove one to save another.</p>}
    {saved && captures?.[0]?.name === saved &&
      <span className="ce-row ce-saved" role="status"><Check size={14} />Saved {saved}</span>}
    {!!captures?.length && <>
      <h2 className="ce-row"><History size={15} /> Captures · {captures.length}</h2>
      <div className="ce-capture-tiles">
        {captures.map(c => <button key={c.id} title={c.name}
          data-testid="cloud-capture-item" onClick={() => {
            select(c.id); remove(false); review.current?.showModal();
          }}>
          <Thumbnail item={c} /><span className="ce-cut">{c.name}</span>
        </button>)}
      </div>
      <dialog className="ce-dialog ce-panel ce-saved-dialog" ref={review} aria-label="Review capture" onClose={() => select(undefined)}>
        {item && option ? <div className="ce-stack">
          <div className="ce-row"><h2 className="ce-cut">{item.name}</h2>
            <button aria-label="Close capture" onClick={() => review.current?.close()}><X size={16} /></button></div>
          <div className="ce-recipe">
          <SavedPicture key={item.id} token={token} item={item} projectId={session.projectId} sessionId={session.sessionId} />
          <div className="ce-stack">
          <div><strong>{option.title}</strong>
            <p>{item.baseSha.slice(0, 8)} · {item.theme}{item.runtime && " · " + (item.runtime.timeMs / 1000).toFixed(3) + " s"}</p>
            <p>{item.route}{item.scrollY > 0 && " · " + item.scrollY + " px down"}</p>
            {item.view && <p>Play restores pan and {Math.round(item.view.scale * 100)}% zoom.
              The PNG shows the full frame. Motion and orbit aren’t recorded.</p>}
          </div>
          <dl>{item.values.map(value => {
            const c = option.controls.find(control => control.id === value.id);
            return c && <div key={c.id}><dt>{c.label}</dt><dd>{displayValue(c, value.value)}</dd></div>;
          })}</dl>
          </div>
          </div>
          {session.draft ? <p>{session.approval ? "This version has been approved." : "Undo Keep to edit this idea again."}</p> :
            removing ? <><p>Remove this saved moment and its image? This leaves the current idea unchanged.</p>
            <div className="ce-row">
              <button onClick={() => remove(false)}>Cancel</button>
              <button disabled={busy} onClick={async () => {
                await send({ action: "remove_capture", id: item.id }, session.revision);
                review.current?.close();
              }}>Remove capture</button>
            </div></> : <>
            <p>Restore updates this idea in Studio. Make a copy keeps both versions.
              Studio checks the new render against the saved image. Code stays unchanged.</p>
            <div className="ce-row ce-recall">
              <button aria-label="Remove capture" disabled={busy} onClick={() => remove(true)}><Trash2 size={15} /></button>
              <button className="ce-text-button" data-testid="cloud-fork" disabled={busy || session.options.length >= 24}
                onClick={() => restore(true)}><CopyPlus size={14} /> Make a copy</button>
              <button className="ce-primary" data-testid="cloud-restore" disabled={busy} onClick={() => restore(false)}>
                <RotateCcw size={14} /> Restore</button>
            </div>
          </>}
        </div> : <div className="ce-stack"><p>This capture is no longer available.</p>
          <button onClick={() => review.current?.close()}>Close</button></div>}
      </dialog>
    </>}
  </section>;
}

export type PlayMoment = Pick<CloudCapture, "id" | "name" | "runtime" | "values" | "view" | "focus">;

export function MomentStrip({ pending, paused, currentId, items, disabled, recall, comparing, selected, branch, branching, blocked, limit }: {
  pending: PlayMoment[]; paused: boolean; currentId?: string;
  items: CloudCapture[]; disabled: boolean; recall: (item?: PlayMoment) => void;
  comparing: boolean; selected?: CloudCapture; branch: () => void; branching: boolean; blocked: boolean; limit: boolean;
}) {
  if (!items.length && !pending.length && !comparing) return <p>Press C to save a moment in Studio. Your code stays unchanged.</p>;
  return <div className={styles.timeline} role="group" aria-label="Compare moments">
    {comparing && <div className={styles.actions}>
      <button className="ce-text-button" data-testid="live-my-edits" disabled={disabled}
        title="Return to the adjustments you were making" onClick={() => recall()}><Undo2 size={14} />My edits</button>
      {selected && <button className="ce-text-button" data-testid="live-branch" disabled={disabled || blocked || limit}
        title={limit ? "All 24 ideas are in use" : "Make a separate idea from " + selected.name}
        onClick={branch}>
        {branching ? <LoaderCircle size={14} /> : <GitBranch size={14} />}Branch
      </button>}
    </div>}
    {(!!items.length || !!pending.length) && <div className="ce-moment-strip" role="group" aria-label="Try captured settings">
      {pending.slice().reverse().map(item => <button key={item.id} data-testid="pending-moment"
        title={"Try local settings for " + item.name} disabled={disabled || paused}
        aria-pressed={item.id === currentId} onClick={() => recall(item.id === currentId ? undefined : item)}>
        <LoaderCircle size={15} /><span className="ce-cut">{item.name}<small>{paused ? "Paused" : "Saving…"}</small></span>
      </button>)}
      {items.map(item => <button key={item.id} title={"Try " + item.name} disabled={disabled}
        aria-pressed={selected === item} data-testid="live-recall" onClick={() => recall(item === selected ? undefined : item)}>
        <Thumbnail item={item} />
        <span className="ce-cut">{item.name}{item.runtime && <small>{(item.runtime.timeMs / 1000).toFixed(3)} s</small>}</span>
        {selected === item ? <Check size={14} /> : <ArrowUpRight size={13} />}
      </button>)}
    </div>}
  </div>;
}
