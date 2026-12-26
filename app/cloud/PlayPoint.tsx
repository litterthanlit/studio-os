import { ChatPrompt } from "./ChatPrompt";
import { useRef, useState } from "react";
import { MessageSquarePlus, X } from "lucide-react";
import { controlsAt } from "@/lib/cloud/adaptive/point";
import type { LayoutRegion } from "@/lib/cloud/layout-live/LiveLayout";
import type { LiveSurface } from "@/lib/cloud/live";
import type { CloudAnnotation, CloudControl, MarkPoint, PlayAnnotation, PlayFocus } from "@/lib/cloud/types";
import type { PreviewView } from "@/lib/cloud/preview-view";
import type { Spot } from "./AdaptivePlay";
import styles from "./adaptive.module.css";

type Size = { width: number; height: number };

/** Pins use the checked source viewport regardless of local display size and framing. */
export function sourcePoint(p: Spot, view: PreviewView, size: Size): MarkPoint | undefined {
  const x = .5 + (p.x - view.x - .5) / view.scale;
  const y = .5 + (p.y - view.y - .5) / view.scale;
  if (!(x >= 0 && y >= 0 && x <= 1 && y <= 1)) return;
  return [Math.min(size.width - 1, Math.floor(x * size.width)), Math.min(size.height - 1, Math.floor(y * size.height))];
}

export function nearby(live: LiveSurface, [x, y]: MarkPoint, size: Size, regions: LayoutRegion[]) {
  if (live.kind === "adaptive") return controlsAt(live, x / size.width, y / size.height);
  if (live.kind !== "layout") return [];
  // Prefer a heading over the container wrapping it. Multiple linked nodes
  // can be driven by one binding, which should only take up one axis.
  const sorted = regions.filter(b => x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height)
    .sort((a, b) => a.width * a.height - b.width * b.height);
  return Array.from(new Set(sorted.map(b => b.id)));
}

export function axesFor(controls: CloudControl[], focus?: PlayFocus) {
  const indices = focus?.axes.map(id => controls.findIndex(c => c.id === id));
  return indices?.length && indices.every(i => i >= 0) ? indices : controls.length > 1 ? [0, 1] : [0];
}

export function PlayPoint({ point, view, size, labels, blocked, pin, clear, error, instant, shared }: {
  shared?: CloudAnnotation;
  point: MarkPoint; view: PreviewView; size: Size; labels: CloudControl[];
  blocked: boolean; clear: () => void; error: string;
  pin?: (a: PlayAnnotation) => Promise<boolean>;
  instant?: string;
}) {
  const [x, y] = point;
  const left = .5 + view.x + (x / size.width - .5) * view.scale;
  const top = .5 + view.y + (y / size.height - .5) * view.scale;
  const dialog = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const names = labels.map(c => c.label).join(" · ");
  if (left < 0 || top < 0 || left > 1 || top > 1) return null;
  return <>
    <div className={styles.marker} data-testid="play-point" aria-hidden
      style={{ left: left * 100 + "%", top: top * 100 + "%" }} />
    <div className={styles.tag + " ce-panel ce-row"} data-testid="play-target" style={{
      left: "clamp(8px, calc(" + left * 100 + "% - 144px), 100% - 296px)",
      top: "clamp(6px, calc(" + top * 100 + "% + " + (top > .55 ? "-77px" : "25px") + "), 100% - 54px)",
    }}>
      <span className="ce-cut" role="status" title={names || undefined}>
        {shared && !shared.resolved ? "Note saved · #" + shared.number : names || instant || "No nearby controls"}
      </span>
      {shared && !shared.resolved && <ChatPrompt key={shared.id} pin={shared.number} />}
      {pin && (!shared || shared.resolved) && <button className="ce-text-button" aria-label="Add note for agent" disabled={blocked}
        onClick={() => dialog.current?.showModal()}><MessageSquarePlus size={15}/> Ask</button>}
      <button aria-label="Clear point" onClick={clear}><X size={15}/></button>
    </div>
    {pin && <dialog ref={dialog} className="ce-dialog ce-panel ce-small-dialog" aria-label="Add note for agent"
      onCancel={e => { if (pending) e.preventDefault(); }}>
      <form className="ce-stack" onSubmit={async e => {
        e.preventDefault();
        if (blocked || pending || !note.trim()) return;
        setPending(true);
        try {
          const ok = await pin({ mark: { kind: "pin", points: [point] }, text: note.trim(),
            ...(labels.length ? { controlIds: labels.map(c => c.id) } : {}) });
          if (ok) { setNote(""); dialog.current?.close(); }
        } finally { setPending(false); }
      }}>
        <h2>{names || (instant ? "At " + instant : "At this point")}</h2>
        <textarea rows={3} maxLength={500} aria-label="Request for your agent" placeholder="What should change here?"
          value={note} onChange={e => setNote(e.target.value)} disabled={pending}/>
        <p>Save your edits in Studio and share this point and note with your connected agent. An idle chat needs a prompt to continue.</p>
        {error && <p role="alert">{error}</p>}
        <div className="ce-row">
          <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="ce-primary" disabled={blocked || pending || !note.trim()}>{pending ? "Saving…" : "Save & share"}</button>
        </div>
      </form>
    </dialog>}
  </>;
}
