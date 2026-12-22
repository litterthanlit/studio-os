"use client";

import * as React from "react";
import { useAuthToken } from "@convex-dev/auth/react";
import { useAction, useMutation, useQuery } from "convex/react";
import { Check, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { computeMemoizedPersistInputs, useCanvas } from "@/lib/canvas/canvas-context";
import { hashCanvasPersistState, hashStoredCanvasState } from "@/lib/canvas/canvas-content-hash";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import type { AgentDirection, BrainstormOption, CanvasItem, DirectionMessage } from "@/lib/canvas/unified-canvas-state";
import { cn } from "@/lib/utils";
import { readCaptureFiles, sameCaptureState, sha256Hex, validViewport, type CaptureMetadata } from "@/lib/verify/approval";
import { agentMessage, approvalStep, fixMessage, openFix } from "@/lib/verify/approval-step";
import { HelperNotRunning, openAppCommand, runIdeaMessage, safeAddress, saveFilesCommand, takePicture } from "@/lib/verify/helper";
import type { Approval } from "../hooks/use-approvals";
import { ApprovalDiff, useDifference } from "./ApprovalDiff";
import { ComparePicture, OnePicture, PictureArea, PngImage, stageStyle, type Stage } from "./ApprovalPicture";
import { ApprovalSharing, useTargetAccess } from "./ApprovalSharing";
import { CaptureFieldset, RunningScreenImport } from "./RunningScreenImport";

type Project = Id<"projects">;
export type Selection = { messageId: string; option: BrainstormOption };
type Capture = { png: ArrayBuffer; metadata: CaptureMetadata };

const focus = "focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]";
const control = `min-h-9 cursor-pointer px-4 text-[13px] ${focus} disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-11 max-sm:flex-1`;
const primary = `editor-ink-button ${control}`;
const secondary = `rounded-[8px] font-medium text-[var(--ed-text)] transition-colors hover:not-disabled:bg-[var(--ed-group)] ${control}`;
const raised = `rounded-[8px] bg-[var(--ed-panel)] font-medium text-[var(--ed-text)] ${control}`;
const small = `min-h-7 cursor-pointer rounded-[4px] px-1 text-xs font-medium text-[var(--ed-text)] underline decoration-[var(--ed-text-muted)] underline-offset-[3px] ${focus} disabled:cursor-not-allowed disabled:opacity-50`;
const field = `block w-full rounded-[4px] bg-[var(--ed-group)] px-2.5 py-2 text-[13px] placeholder:text-[var(--ed-text-muted)] ${focus}`;

function useOperation() {
  const [busy, setBusy] = React.useState<"saving" | "taking">();
  const [failure, setFailure] = React.useState<{ message: string; about: string }>();
  async function run(work: () => Promise<void>, message: string | ((error: unknown) => string), about = "", kind: typeof busy = "saving") {
    const pressed = document.activeElement as HTMLElement | null;
    setBusy(kind);
    setFailure(undefined);
    try { await work(); }
    catch (error) { setFailure({ message: typeof message === "string" ? message : message(error), about }); }
    finally {
      setBusy(undefined);
      // Disabling the pressed button drops its focus. Give it back if the button is still there.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && pressed?.isConnected) pressed.focus();
      });
    }
  }
  // An answer can land although its reply was lost. A failure is shown only while its question is still open.
  return { busy, run, problem: (about = "") => failure?.about === about ? failure.message : "" };
}

const helperProblem = (error: unknown) => error instanceof HelperNotRunning
  ? "Studio can’t find that window on this computer. Do step 1 first, then try again." : fileProblem(error);

/** File checks explain themselves in plain words. */
const fileProblem = (error: unknown) => error instanceof Error ? error.message : "Choose the two files again.";

/** Typed words survive closing the window, until they are sent. */
const drafts = new Map<string, string>();
function useDraft(key: string, initial: () => string) {
  const [draft, setDraft] = React.useState(() => ({ key, text: drafts.get(key) ?? initial() }));
  return {
    text: draft.key === key ? draft.text : drafts.get(key) ?? initial(),
    write: (text: string) => { drafts.set(key, text); setDraft({ key, text }); },
    clear: () => { drafts.delete(key); setDraft({ key, text: "" }); },
  };
}

function subscribeToConnection(update: () => void) {
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}

/** The picture is the window. One question sits under it, and everything else is behind Details. */
export function ApprovalWindow({ title, onClose, children }: {
  title: string; onClose: () => void; children: (actualSize: boolean) => React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const [actualSize, setActualSize] = React.useState(false);
  const online = React.useSyncExternalStore(subscribeToConnection, () => navigator.onLine, () => true);
  // Closing before the dialog leaves the page returns focus to the button that opened it.
  React.useLayoutEffect(() => {
    const dialog = ref.current!;
    const focusQuestion = () => dialog.querySelector<HTMLElement>("[data-question]")?.focus();
    dialog.showModal();
    focusQuestion();
    // The focused button often disappears with its question. The next question takes the focus.
    const observer = new MutationObserver((changes) => {
      if (document.activeElement === document.body && changes.some(({ removedNodes }) =>
        [...removedNodes].some((node) => node instanceof Element))) focusQuestion();
    });
    observer.observe(dialog, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      dialog.close();
    };
  }, []);
  return (
    <dialog ref={ref} role="dialog" aria-modal="true" aria-label={title}
      // Closing a file picker without choosing also sends "cancel", from the file input.
      onCancel={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={(e) => e.stopPropagation()}
      className="editor-dialog mx-auto mb-auto mt-[4dvh] max-h-[92dvh] w-[min(96vw,1120px)] max-w-none overflow-y-auto p-4 text-[13px] leading-[1.45] backdrop:bg-black/40 max-sm:p-3">
      <header className="mb-3 flex items-center gap-1">
        <h2 className="mr-auto min-w-0 truncate font-medium">{title}</h2>
        <button type="button" aria-pressed={actualSize} onClick={() => setActualSize(!actualSize)}
          className={`h-8 shrink-0 cursor-pointer rounded-[6px] px-2.5 text-[var(--ed-text-secondary)] transition-colors hover:bg-[var(--ed-group)] ${focus}`}>
          {actualSize ? "Fit to window" : "Actual size"}
        </button>
        <button type="button" aria-label="Close" onClick={onClose}
          className={`flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-[var(--ed-icon)] transition-colors hover:bg-[var(--ed-group)] ${focus}`}>
          <X size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </header>
      {!online && <p role="status" className="mb-3">You’re offline. Nothing is saved until you reconnect.</p>}
      {children(actualSize)}
    </dialog>
  );
}

function Placeholder({ stage, children }: { stage: Stage; children: React.ReactNode }) {
  return (
    <div role="status" className="mx-auto grid max-w-full place-items-center rounded-[4px] bg-[var(--ed-group)] p-4 text-center text-[var(--ed-text-muted)]"
      style={stageStyle({ ...stage, actualSize: false })}>
      {children}
    </div>
  );
}

/** The one question, or the one thing to do next. */
export function Question({ title, done, children, actions }: {
  title: string; done?: boolean; children: React.ReactNode; actions?: React.ReactNode;
}) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div role="status" className="min-w-0 flex-[1_1_280px]">
        <h3 tabIndex={-1} data-question className="flex items-center gap-1.5 text-[15px] font-medium leading-[1.4] outline-none!">
          {done && <Check size={17} strokeWidth={2} aria-hidden="true" className="shrink-0 text-success" />}
          {title}
        </h3>
        <div className="break-words text-[var(--ed-text-secondary)]">{children}</div>
      </div>
      {actions && <div className="flex shrink-0 gap-1.5 max-sm:w-full">{actions}</div>}
    </div>
  );
}

function Problem({ children }: { children: React.ReactNode }) {
  return children ? <p role="alert" className="mt-3 text-error">{children}</p> : null;
}

/** Said aloud, because the button that started it is disabled while the picture is taken. */
function Taking({ busy }: { busy?: string }) {
  return <p role="status" className="sr-only">{busy === "taking" ? "Taking the picture…" : ""}</p>;
}

/** Opens the running app for Studio. Files stay available for a computer where the window does not work. */
function OpenYourApp({ projectId, metadata, label, idea, taking, onTake, onRead }: {
  projectId: Project; metadata: Pick<CaptureMetadata, "width" | "height"> & { stateKey?: string }; label: string;
  /** The picked idea when it is not in the app yet. It opens at its own address, or the agent has to run it first. */
  idea?: CanvasItem & { name: string };
  taking: boolean; onTake: () => void; onRead: (files: File[]) => void;
}) {
  const [copied, setCopied] = React.useState(false);
  const address = idea?.kind === "code" ? safeAddress(idea.previewUrl) : undefined;
  const command = openAppCommand(window.location.origin, projectId, address);
  const agentRunsIt = idea && !address;
  const text = agentRunsIt ? runIdeaMessage({ projectId, idea, command }) : command;
  return (
    <div className="editor-group space-y-3 p-4 text-left text-[var(--ed-text)]">
      <ol className="list-decimal space-y-4 pl-5">
        <li>
          <p>{agentRunsIt ? "Ask your agent to run this idea on this computer."
            : <>Paste this to your agent, or into a terminal on this computer. It needs Node and Google Chrome or Edge.
              {!idea && " Change http://localhost:3000 if your app uses another address."}</>}</p>
          {!agentRunsIt && <code className="mt-2 block select-all text-xs text-[var(--ed-text-secondary)] [overflow-wrap:anywhere]">{text}</code>}
          <CopyText text={text} label={agentRunsIt ? "Copy message" : "Copy command"} className={`mt-2 ${copied ? raised : primary}`} onCopied={() => setCopied(true)} />
        </li>
        <li>
          <p className="mb-2">{idea ? "The idea opens in its own window. Check that it’s the one you picked."
            : "Your app opens in its own window. Sign in if you need to, and open the screen."}</p>
          <button type="button" className={copied ? primary : raised} onClick={onTake}>{taking ? "Taking the picture…" : "Take the picture"}</button>
        </li>
      </ol>
      <details>
        <summary className={`w-max cursor-pointer rounded-[4px] py-1 text-xs text-[var(--ed-text-secondary)] ${focus}`}>Use files instead</summary>
        <div className="mt-1 space-y-2 text-xs">
          <p>Run this, open the screen and save it. Then choose the two files.</p>
          <code className="block select-all break-all">{saveFilesCommand(window.location.origin, metadata)}</code>
          <RunningScreenImport label={label} onRead={onRead} />
        </div>
      </details>
    </div>
  );
}

function Details({ children }: { children: React.ReactNode }) {
  return (
    <details className="mt-3">
      <summary className={`w-max cursor-pointer rounded-[4px] py-1 text-[var(--ed-text-secondary)] ${focus}`}>Details</summary>
      <div className="mt-2 space-y-3">{children}</div>
    </details>
  );
}

export function CopyText({ text, label = "Copy message", className = primary, onCopied }: {
  text: string; label?: string; className?: string; onCopied?: () => void;
}) {
  const [copied, setCopied] = React.useState<string>();
  const [failed, setFailed] = React.useState<string>();
  if (failed === text) {
    return (
      <label className="block w-full text-xs">Your browser didn’t copy it. Select and copy it here.
        <textarea readOnly autoFocus rows={4} value={text} className={`${field} mt-1 min-w-64`} onFocus={(e) => e.currentTarget.select()} />
      </label>
    );
  }
  return (
    <button type="button" className={className} onClick={() =>
      void navigator.clipboard.writeText(text).then(() => { setCopied(text); onCopied?.(); }, () => setFailed(text))}>
      <span aria-live="polite">{copied === text ? "Copied" : label}</span>
    </button>
  );
}

type Target = Capture & { revision: number; fromFile?: boolean };

/** First question. The approved picture is exactly the one shown here. */
export function ApproveView({ projectId, direction, selection, previous, actualSize, onApproved }: {
  projectId: Project; direction: AgentDirection; selection: Selection; previous?: Approval;
  actualSize: boolean; onApproved: (approvalId: Id<"approvals">) => void;
}) {
  const { state } = useCanvas();
  const doc = useQuery(api.projects.loadCanvas, { projectId });
  const token = useAuthToken();
  const destination = useQuery(api.captures.destination, { projectId });
  const save = useAction(api.captures.save);
  const discard = useMutation(api.captures.remove);
  const approve = useMutation(api.approvals.approve);
  const item = state.items.find((i) => i.id === selection.option.artifactItemId);
  const [size, setSize] = React.useState({
    width: Math.max(320, Math.min(2560, Math.round(item?.width ?? 1440))), height: 900,
  });
  const [before, setBefore] = React.useState<Capture>();
  const [target, setTarget] = React.useState<Target>();
  const [seen, setSeen] = React.useState<ArrayBuffer>();
  const [drawn, setDrawn] = React.useState<{ key: string; target?: Target }>();
  const [attempt, setAttempt] = React.useState(0);
  const [steps, setSteps] = React.useState(false);
  const again = previous?.optionId === selection.option.id && previous.pickedOptionMessageId === selection.messageId;
  const notes = useDraft(JSON.stringify(["notes", projectId, direction.id, selection.messageId, selection.option.id]), () =>
    again ? previous.annotations : state.items.flatMap((i) =>
      i.kind === "note" && !i.resolved && (direction.commentIds?.includes(i.id) || (item && i.targetItemId === item.id))
        ? [i.text] : []).join("\n"));
  const annotations = notes.text;
  // Notes from comments or an earlier approval go to the agent, so they are never out of sight.
  const [notesInView] = React.useState(Boolean(annotations));
  const why = useDraft(JSON.stringify(["why", projectId, direction.id, selection.messageId, selection.option.id]), () =>
    again ? previous.reason ?? "" : "");
  const { busy, run, problem } = useOperation();
  const revision = doc?.revision;
  const saved = React.useMemo(
    () => Boolean(doc) && hashCanvasPersistState(computeMemoizedPersistInputs(state)) === hashStoredCanvasState(doc!.state),
    [doc, state],
  );
  const canDraw = Boolean(item && getNodeTree(item)) && (!before || (before.metadata.scrollX === 0 && before.metadata.scrollY === 0));
  const itemId = item?.id;
  const validSize = validViewport(size.width, size.height);
  const drawKey = canDraw && saved && !target?.fromFile && validSize
    ? JSON.stringify([itemId, revision, size, before?.metadata.stateKey, attempt]) : null;

  const draw = React.useEffectEvent(async (signal: AbortSignal): Promise<Target> => {
    const { width, height } = size;
    const response = await fetch("/api/approval-preview", {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ projectId, itemId, expectedRevision: revision, width, height }),
    });
    if (!response.ok) throw new Error();
    const { png: url } = await response.json();
    if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) throw new Error();
    const png = Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)).buffer;
    return {
      png, revision: revision!,
      metadata: {
        version: 1, scope: "viewport", width, height, dpr: 1, scrollX: 0, scrollY: 0,
        pixelWidth: width, pixelHeight: height, sha256: await sha256Hex(png),
        stateKey: before?.metadata.stateKey ?? crypto.randomUUID(),
      },
    };
  });
  React.useEffect(() => {
    if (!drawKey) return;
    const request = new AbortController();
    void draw(request.signal).then((next) => {
      if (request.signal.aborted) return;
      setDrawn({ key: drawKey, target: next });
      // A picture that changed while the owner was looking waits for them to ask for it.
      setTarget((shown) => !shown ? next
        : shown.metadata.sha256 === next.metadata.sha256 ? { ...next, png: shown.png } : shown);
    }, () => {
      if (!request.signal.aborted) setDrawn({ key: drawKey });
    });
    return () => request.abort();
  }, [drawKey]);

  if (!item || (item.kind !== "artboard" && item.kind !== "code")) {
    return <p>Ask your agent to put the final design or preview of this idea on the canvas first.</p>;
  }

  const stage: Stage = { width: target?.metadata.width ?? size.width, height: target?.metadata.height ?? size.height, actualSize };
  const latest = drawn?.key === drawKey ? drawn : undefined;
  const changed = Boolean(target && latest?.target && latest.target.metadata.sha256 !== target.metadata.sha256);
  const stale = Boolean(target && target.revision !== revision);
  const mismatch = Boolean(target && before && !sameCaptureState(before.metadata, target.metadata));
  const drawFailed = latest && !latest.target && (
    <>Studio couldn’t draw this design. <button type="button" className={small} onClick={() => setAttempt((n) => n + 1)}>Try again</button></>
  );

  async function submit() {
    if (!target || target.png !== seen || stale || changed || mismatch || !saved) throw new Error();
    const uploads: Id<"captures">[] = [];
    let approvalId: Id<"approvals">;
    try {
      const targetCaptureId = await save({ projectId, role: "target", png: target.png, metadata: target.metadata });
      uploads.push(targetCaptureId);
      const beforeCaptureId = before && await save({ projectId, role: "current-screen", ...before });
      if (beforeCaptureId) uploads.push(beforeCaptureId);
      approvalId = await approve({
        projectId, expectedRevision: target.revision, directionId: direction.id,
        pickedOptionMessageId: selection.messageId, optionId: selection.option.id, itemId: item!.id,
        targetCaptureId, beforeCaptureId, annotations, reason: why.text.trim() || undefined,
        previousApprovalId: previous?.approvalId,
      });
    } catch (err) {
      await Promise.allSettled(uploads.map((captureId) => discard({ projectId, captureId })));
      throw err;
    }
    notes.clear();
    why.clear();
    onApproved(approvalId);
  }

  // Studio draws its own picture again once there is no chosen one.
  const clearChosen = () => setTarget((shown) => shown?.fromFile ? undefined : shown);
  const readTarget = (files: File[]) => {
    clearChosen();
    if (!files.length) return;
    void run(async () => {
      if (revision == null || !saved) throw new Error("Wait for the canvas to save, then choose the files again.");
      setTarget({ ...await readCaptureFiles(files), revision, fromFile: true });
    }, fileProblem);
  };
  const takeTarget = () => run(async () => {
    if (revision == null || !saved) throw new Error("Wait for the canvas to save, then try again.");
    const wanted = before?.metadata ?? { ...size, scrollX: 0, scrollY: 0, stateKey: crypto.randomUUID() };
    try {
      setTarget({ ...await takePicture(projectId, wanted), revision, fromFile: true });
    } catch (error) {
      if (!(error instanceof HelperNotRunning) || !canDraw || steps) throw error;
      setSteps(true);
    }
  }, helperProblem, "", "taking");
  const openSteps = (
    <OpenYourApp projectId={projectId} metadata={before?.metadata ?? size} label="Picture to approve" idea={canDraw ? undefined : item}
      taking={busy === "taking"} onTake={() => void takeTarget()} onRead={readTarget} />
  );
  const words = (label: string, draft: typeof notes, maxLength: number) => (
    <label className="block min-w-0 flex-[1_1_280px]">
      <span className="mb-1 block text-[var(--ed-text-secondary)]">{label} (optional)</span>
      <textarea className={cn(field, "max-h-28 supports-[field-sizing:content]:resize-none supports-[field-sizing:content]:[field-sizing:content]")}
        dir="auto" rows={Math.min(4, draft.text.split("\n").length)} value={draft.text} maxLength={maxLength}
        onChange={(e) => draft.write(e.target.value)} />
    </label>
  );
  const notesField = words("Notes for your agent", notes, 16000);
  const sizeField = (name: "width" | "height", label: string, min: number, max: number) => (
    <label className="w-24">{label}
      <input type="number" className={field} min={min} max={max} disabled={Boolean(before)}
        key={size[name]} defaultValue={size[name]}
        onBlur={(e) => {
          const value = Number(e.target.value);
          if (value === size[name]) return;
          setSize({ ...size, [name]: value });
          setTarget(undefined);
        }} />
    </label>
  );

  return (
    <CaptureFieldset disabled={Boolean(busy) || !destination} className={cn("min-w-0", notesInView && "[--picture-room:356px]")}>
      <Taking busy={busy} />
      <PictureArea>
        {target ? <OnePicture png={target.png} alt="The design you are approving" stage={stage} onReady={() => setSeen(target.png)} /> : !canDraw ? (
          <div className="mx-auto max-w-lg space-y-3 py-4">
            <p>{item.kind === "code"
              ? "Studio can’t take this picture by itself."
              : "Your before picture is scrolled, so Studio needs a picture of this one at the same position."}</p>
            {openSteps}
          </div>
        ) : (
          <Placeholder stage={stage}>
            {!validSize ? "Choose a width from 320 to 2560 and a height from 240 to 2000."
              : drawFailed ? <p>{drawFailed}</p> : saved ? "Drawing your design…" : "Saving your latest changes…"}
          </Placeholder>
        )}
      </PictureArea>
      <Question title={previous ? "Approve this one instead?" : "Ready to build this?"}>
        {target && !saved ? "Saving your latest changes…"
          : target?.fromFile ? "Is this the idea you picked? Your agent will build exactly this."
          : previous ? "It replaces the version you approved before." : "Your agent will match this exact picture."}
      </Question>
      {notesInView && <div className="mt-3">{notesField}</div>}
      <div className="mt-3 flex flex-wrap items-end gap-x-1.5 gap-y-3">
        {words("Why this one?", why, 2000)}
        <button type="button" className={primary}
          disabled={!target || seen !== target.png || stale || changed || mismatch || !saved || annotations.length > 16000}
          onClick={() => void run(submit, "Approval failed. Check your connection and try again.")}>
          {busy === "saving" ? "Saving…" : "Approve"}
        </button>
      </div>
      {changed ? (
        <p role="alert" className="mt-3">
          This design just changed. <button type="button" className={small} onClick={() => setTarget(latest!.target)}>Show the latest</button>
        </p>
      ) : (
        <Problem>{target && drawFailed ? drawFailed
          : stale && target?.fromFile ? "The canvas changed. Choose the picture again."
          : mismatch ? "Both pictures need the same screen state, size and scroll position." : problem()}</Problem>
      )}
      <p className="mt-2 text-xs text-[var(--ed-text-muted)]">
        Saves this picture privately to <strong className="font-medium">{destination}</strong>. Your agents can read what you write, now and in later work.{" "}
        {target?.fromFile && (
          <>Check it for private data first. <button type="button" className={small} onClick={clearChosen}>Choose another picture</button></>
        )}
      </p>
      <Details>
        {canDraw && !target?.fromFile && (
          <div className="flex flex-wrap items-end gap-2">
            {sizeField("width", "Width", 320, 2560)}
            {sizeField("height", "Height", 240, 2000)}
          </div>
        )}
        {!notesInView && notesField}
        <div className="grid gap-3 sm:grid-cols-2">
          <RunningScreenImport label="Before (optional)" onRead={(files) => {
            setBefore(undefined);
            if (!files.length) return;
            void run(async () => {
              const capture = await readCaptureFiles(files);
              const { width, height, scrollX, scrollY } = capture.metadata;
              setBefore(capture);
              if (width === size.width && height === size.height && !scrollX && !scrollY) return;
              setSize({ width, height });
              setTarget((shown) => shown?.fromFile ? shown : undefined);
            }, fileProblem);
          }} />
          {canDraw && (
            <div>
              <RunningScreenImport label="Use a picture of the running page instead" onRead={readTarget} />
              <button type="button" className={small} onClick={() => void takeTarget()}>{busy === "taking" ? "Taking the picture…" : "Take a picture of the running page"}</button>
            </div>
          )}
        </div>
        {canDraw && steps && !target?.fromFile && openSteps}
        {before && <OnePicture png={before.png} alt="Before" stage={{ ...stage, actualSize: false }} />}
        <p className="text-xs text-[var(--ed-text-muted)]">Saved revision {revision ?? "pending"}.</p>
      </Details>
    </CaptureFieldset>
  );
}

/** Undefined while loading, null when unavailable. A picture this window just sent is not fetched again. */
function useSavedPicture(projectId: Project, captureId?: Id<"captures">, known?: { id: string; png: ArrayBuffer }) {
  const read = useAction(api.captures.read);
  const [loaded, setLoaded] = React.useState<{ id: string; png: ArrayBuffer | null }>();
  const skip = !captureId || known?.id === captureId;
  React.useEffect(() => {
    if (skip) return;
    let active = true;
    void read({ projectId, captureId }).catch(() => null)
      .then((png) => { if (active) setLoaded({ id: captureId, png }); });
    return () => { active = false; };
  }, [read, projectId, captureId, skip]);
  if (known && known.id === captureId) return known.png;
  return loaded && loaded.id === captureId ? loaded.png : undefined;
}

/** Studio can't reach the agent, so the owner shares the picture once and pastes a message. */
function SendToAgent({ projectId, approval, fix, pictureLoaded, later, onLater, taking, onResult }: {
  projectId: Project; approval: Approval; fix?: DirectionMessage; pictureLoaded: boolean;
  /** The owner said "Not now" to sharing. */
  later: boolean; onLater: () => void; taking: boolean; onResult: () => void;
}) {
  const { approvalId, approvalHash } = approval;
  const { access, failed, share } = useTargetAccess({ projectId, approvalId, approvalHash });
  const { busy, run, problem } = useOperation();
  const [shareWith, setShareWith] = React.useState("");
  const waiting = !fix && approval.acknowledgedAt != null;
  const connections = access?.connections ?? [];
  const connection = connections.length === 1 ? connections[0] : connections.find((c) => c.id === shareWith);
  const title = fix ? "You asked for a fix" : "Approved";

  if (!waiting && !access && !failed) return <Question title={title} done={!fix}>Checking what your agent can see…</Question>;
  if (!waiting && !later && access && !access.sharedWith && connections.length) {
    return (
      <>
        <Question title={title} done={!fix} actions={
          <>
            <button type="button" className={secondary} onClick={onLater}>Not now</button>
            <button type="button" className={primary} disabled={Boolean(busy) || !connection || !pictureLoaded} onClick={() => void run(
              () => share(connection!.id), "Could not share the picture. Check your connection and try again.",
            )}>{busy ? "Sharing…" : "Share picture"}</button>
          </>
        }>
          Your agent needs to see this picture to match it. Share it with{" "}
          {connections.length === 1 ? (
            // The label is "kind · name · identifier". One connection needs only its name.
            <strong className="font-medium">{connection!.label.split(" · ").slice(1, -1).join(" · ") || connection!.label}</strong>
          ) : (
            <select aria-label="Agent connection" className="editor-field min-h-7 max-w-full px-1.5 text-[13px]" value={shareWith} onChange={(e) => setShareWith(e.target.value)}>
              <option value="" disabled>Choose a connection</option>
              {connections.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          )}? Every tool using that connection can read it. You can take access back in Details.
        </Question>
        <Problem>{problem()}</Problem>
      </>
    );
  }
  const copy = <CopyText className={waiting ? secondary : primary}
    text={agentMessage(fix ? "fix" : "build", { projectId, approvalId, fix: fix?.text, openApp: openAppCommand(window.location.origin, projectId) })} />;
  const show = <button type="button" className={waiting ? primary : secondary} onClick={onResult}>{taking ? "Taking the picture…" : "Show the result"}</button>;
  return waiting ? (
    <Question title="Your agent is building this" actions={<>{copy}{show}</>}>When it’s running, show Studio the result.</Question>
  ) : (
    <Question title={title} done={!fix} actions={<>{show}{copy}</>}>
      {access && !connections.length ? "Connect your agent to Studio, then paste the message to it." : "Paste the message to your agent."}{" "}
      When it’s running, show Studio the result.
    </Question>
  );
}

/** After approval. Asks "Does this look right?" as soon as there is a result to look at. */
export function ResultView({ projectId, approval, direction, name, actualSize, onApproveAgain, onRemoved }: {
  projectId: Project; approval: Approval; direction?: AgentDirection | null; name: string;
  actualSize: boolean; onApproveAgain?: () => void; onRemoved: () => void;
}) {
  const { dispatch } = useCanvas();
  const { approvalId, approvalHash, metadata, implementationCaptureId, latestReview } = approval;
  const pendingId = approval.pendingImplementationCaptureId;
  const resultId = pendingId ?? implementationCaptureId;
  const reviews = useQuery(api.approvals.reviewHistory, { projectId, approvalId });
  const destination = useQuery(api.captures.destination, { projectId });
  const save = useAction(api.captures.save);
  const discard = useMutation(api.captures.remove);
  const accept = useMutation(api.approvals.acceptDifferences);
  const remove = useMutation(api.approvals.remove);
  // A new picture stays on this device until the owner says it looks right.
  // It replaces one saved result, and gives way as soon as the project has a newer one.
  const [local, setLocal] = React.useState<Capture & { replaces?: Id<"captures">; fromApp?: boolean }>();
  const [sent, setSent] = React.useState<{ id: string; png: ArrayBuffer }>();
  const [mode, setMode] = React.useState<"question" | "fixing" | "adding">("question");
  const [again, setAgain] = React.useState(false);
  const [shareLater, setShareLater] = React.useState(false);
  // What the owner says about one result never carries over to the next.
  const [remark, setRemark] = React.useState({ about: "", reason: "", separate: false });
  const [sentFix, setSentFix] = React.useState<DirectionMessage>();
  const [seen, setSeen] = React.useState<[ArrayBuffer, ArrayBuffer]>();
  const { busy, run, problem } = useOperation();
  const target = useSavedPicture(projectId, approval.targetCaptureId);
  const before = useSavedPicture(projectId, approval.beforeCaptureId);
  const savedResult = useSavedPicture(projectId, resultId, sent);
  const picked = local && (busy || local.replaces === resultId) ? local : undefined;
  const built = picked?.png ?? savedResult;

  // A thread can be gone while its approval stays. The request then lives in the message to copy.
  const messages = direction ? direction.messages : sentFix && [sentFix];
  const fix = openFix(approval, messages);
  const saved = approvalStep(approval, messages);
  // Without the request, the last result may still be waiting for an answer.
  const unanswered = approvalStep(approval) === "look";
  const step = approval.current && (picked || (saved === "building" && again && unanswered)) ? "look" : saved;
  const showsResult = step !== "building" && Boolean(picked ?? resultId);
  const stage: Stage = { width: metadata.width, height: metadata.height, actualSize };
  const mismatch = Boolean(picked && !sameCaptureState(metadata, picked.metadata));
  const compared = useDifference(target, built);
  // Studio asked for the same size and position. Only the page itself can end up somewhere else.
  const difference = mismatch && picked?.fromApp ? { sentence: "The built page doesn’t scroll as far as your pick.", areas: [] } : compared;
  const sameFile = Boolean(picked && !picked.fromApp && picked.metadata.sha256 === metadata.sha256);
  const bothSeen = Boolean(target && built && seen?.[0] === target && seen[1] === built);
  const about = picked?.metadata.sha256 ?? resultId ?? "";
  const request = useDraft(`fix:${approvalId}:${about}`, () => "");
  const question = `${step} ${mode}`;
  const { reason, separate } = remark.about === about ? remark : { reason: "", separate: false };

  const looksRight = () => run(async () => {
    const text = reason.trim() || undefined;
    if (picked) {
      const captureId = await save({
        projectId, approvalId, role: "implementation", handoffHash: approvalHash,
        expectedImplementationId: implementationCaptureId, png: picked.png, metadata: picked.metadata, answer: { reason: text },
      });
      setSent({ id: captureId, png: picked.png });
      setLocal(undefined);
    } else {
      await accept({ projectId, approvalId, approvalHash, implementationCaptureId: resultId!, reason: text });
    }
  }, "Could not save your answer. Check your connection and try again.", question);

  // The uploaded picture goes. The question comes back about the copy on this device.
  const undo = () => run(async () => {
    if (built) {
      const sha256 = await sha256Hex(built);
      setLocal({ png: built, metadata: { ...metadata, sha256 }, replaces: implementationCaptureId, fromApp: true });
      setRemark({ about: sha256, reason: approval.uncheckedAcceptance?.reason ?? "", separate: false });
    }
    await discard({ projectId, captureId: pendingId! });
  }, "Could not undo this. Check your connection and try again.", question);

  const sendFix = () => run(async () => {
    if (pendingId) await discard({ projectId, captureId: pendingId });
    const message = fixMessage({ approval, name, request: request.text, difference });
    if (direction) {
      dispatch({
        type: "APPEND_DIRECTION_MESSAGE", directionId: direction.id, message,
        ...(direction.status === "done" ? { status: "picked" } : {}),
      });
    }
    setSentFix(message);
    setAgain(false);
    request.clear();
    setLocal(undefined);
    setMode("question");
  }, "Could not send this. Check your connection and try again.", question);

  const canAdd = approval.current && !pendingId;
  const showResult = (capture: Capture, fromApp = false) => {
    setLocal({ ...capture, replaces: implementationCaptureId, fromApp });
    setMode("question");
  };

  // A new picture goes straight to the question. The steps show only when the app is not open for Studio yet.
  const takeResult = () => run(async () => {
    try {
      showResult(await takePicture(projectId, metadata), true);
    } catch (error) {
      if (!(error instanceof HelperNotRunning) || mode === "adding") throw error;
      setMode("adding");
    }
  }, helperProblem, question, "taking");

  if (mode === "adding" && canAdd) {
    return (
      <CaptureFieldset disabled={Boolean(busy)} className="min-w-0">
        <Taking busy={busy} />
        <Question title="Open your app for Studio" actions={
          <button type="button" className={secondary} onClick={() => setMode("question")}>Cancel</button>
        }>
          Do this once, then leave the window open. Use the same account and filters as in your pick.
        </Question>
        <div className="mt-4">
          <OpenYourApp projectId={projectId} metadata={metadata} label="Built result" taking={busy === "taking"} onTake={() => void takeResult()} onRead={(files) => {
            if (files.length) void run(async () => showResult(await readCaptureFiles(files)), fileProblem, question);
          }} />
        </div>
        <Problem>{problem(question)}</Problem>
      </CaptureFieldset>
    );
  }

  let asked: React.ReactNode;
  if (step === "replaced") {
    asked = <Question title="You approved a newer version">This one stays here as a record.</Question>;
  } else if (step === "matches") {
    asked = <Question done title="Done">The built screen matches your pick exactly.</Question>;
  } else if (step === "accepted") {
    asked = <Question done title="Done">You said it looks right.</Question>;
  } else if (step === "finishing") {
    asked = (
      <Question done title="You said it looks right" actions={
        <>
          {pendingId && (
            <button type="button" className={secondary} onClick={() => void undo()}>Undo</button>
          )}
          <CopyText text={agentMessage(pendingId ? "link" : "check", { projectId, approvalId })} />
        </>
      }>
        {pendingId
          ? "Tell your agent, so it can link its code. Studio deletes this picture after 24 hours if it doesn’t."
          : "Your agent still has to run the check."}
      </Question>
    );
  } else if (step === "look") {
    const ready = bothSeen && !mismatch && (!sameFile || separate) && (!picked || destination);
    asked = mode === "fixing" ? (
      <form className="mt-4 flex flex-wrap items-center gap-1.5"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          setMode("question");
        }}
        onSubmit={(e) => { e.preventDefault(); void sendFix(); }}>
        <input autoFocus aria-label="What should change?" className={`${field} min-h-9 w-auto min-w-0 flex-[1_1_280px]`} maxLength={2000}
          data-question value={request.text} onChange={(e) => request.write(e.target.value)} placeholder="Match my pick, or say what to change" />
        <button type="button" className={secondary} onClick={() => setMode("question")}>Cancel</button>
        <button type="submit" className={primary}>{busy ? "Sending…" : "Send"}</button>
      </form>
    ) : (
      <Question title="Does this look right?" actions={
        <>
          <button type="button" className={secondary} disabled={mismatch && !picked?.fromApp} onClick={() => setMode("fixing")}>Fix it</button>
          <button type="button" className={primary} disabled={!ready} onClick={() => void looksRight()}>{busy === "saving" ? "Saving…" : "Looks right"}</button>
        </>
      }>
        {mismatch && !picked?.fromApp ? "This picture shows a different size or state." : !target || !built ? "Both pictures have to load first."
          : difference === undefined ? "Comparing…" : difference?.sentence ?? "Studio couldn’t compare these pictures. Look closely."}
      </Question>
    );
  } else {
    asked = (
      <SendToAgent projectId={projectId} approval={approval} fix={fix} pictureLoaded={Boolean(target)}
        later={shareLater} onLater={() => setShareLater(true)} taking={busy === "taking"} onResult={() => void takeResult()} />
    );
  }

  return (
    <CaptureFieldset disabled={Boolean(busy)} className="min-w-0">
      <Taking busy={busy} />
      {target && built && showsResult ? (
        <ComparePicture target={target} built={built} areas={step === "look" ? difference?.areas ?? [] : []} stage={stage}
          onReady={() => setSeen([target, built])} />
      ) : (
        <PictureArea>
          {target === null || (showsResult && built === null)
            ? <Placeholder stage={stage}>{target === null ? "Your pick" : "The built screen"} is unavailable. Check your connection and open this again.</Placeholder>
            : !target || showsResult ? <Placeholder stage={stage}>Loading…</Placeholder>
              : <OnePicture png={target} alt="Your pick" stage={stage} />}
        </PictureArea>
      )}
      {asked}
      <Problem>{problem(question)}</Problem>
      {step === "look" && picked && mode !== "fixing" && (
        <div className="mt-3 space-y-2 text-xs text-[var(--ed-text-muted)]">
          {sameFile && !mismatch && (
            <label className="block text-[13px] text-[var(--ed-text)]">
              <input type="checkbox" checked={separate} onChange={(e) => setRemark({ about, reason, separate: e.target.checked })} /> This file is identical to your pick. I took it from the running page.
            </label>
          )}
          <p>
            <strong className="font-medium">Looks right</strong> saves this picture privately to <strong className="font-medium">{destination}</strong>. Check it for private data first.{" "}
            Wrong screen? Open the right one in your app’s window.{" "}
            <button type="button" className={small} onClick={() => void takeResult()}>{busy === "taking" ? "Taking the picture…" : "Take it again"}</button>
          </p>
        </div>
      )}
      {step === "building" && fix && unanswered && mode === "question" && (
        <button type="button" className={`${small} mt-3`} onClick={() => setAgain(true)}>Look at the last result again</button>
      )}
      <Details>
        {step === "look" && (
          <label className="block">Why is this fine? (optional, saved with your answer)
            <textarea className={field} rows={2} value={reason} maxLength={2000} onChange={(e) => setRemark({ about, separate, reason: e.target.value })} />
          </label>
        )}
        {target && (
          <div className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr">
            {([["Before", before], ["Your pick", target], ["Built", built]] as const).map(([label, png]) => png && (
              <figure key={label} className="min-w-0">
                <figcaption className="mb-1 text-xs">{label}</figcaption>
                <span className="relative block"><PngImage png={png} alt={label} className="w-full rounded-[4px]" /></span>
              </figure>
            ))}
          </div>
        )}
        {target && built && <ApprovalDiff target={target} implementation={built} />}
        <div className="space-y-1 break-words text-xs text-[var(--ed-text-secondary)]">
          <p>Project <strong>{destination}</strong> · Revision {approval.expectedRevision} · Approved {new Date(approval.approvedAt).toLocaleString()}</p>
          <p>Round <code>{approval.pickedOptionMessageId}</code> · Approval <code>{approvalId}</code> · Hash <code className="break-all">{approvalHash}</code></p>
          {approval.acknowledgedAt != null && <p>Agent acknowledged this version on {new Date(approval.acknowledgedAt).toLocaleString()}</p>}
          {approval.annotations && <p className="whitespace-pre-wrap">Notes · {approval.annotations}</p>}
          {approval.reason && <p className="whitespace-pre-wrap">Why · {approval.reason}</p>}
          {!!approval.choice?.over.length && <p>Chosen over · {approval.choice.over.map(({ title }) => title).join(", ")}</p>}
          {approval.codeRevision && <p>{pendingId ? "Previous code revision" : "Code revision"} · <code>{approval.codeRevision}</code></p>}
          {latestReview && <p>Check · {latestReview.verdict} · {latestReview.reason}</p>}
          {latestReview?.acceptance && <Accepted acceptance={latestReview.acceptance} />}
          {pendingId && <p>Capture ID for your agent · <code className="select-all break-all">{pendingId}</code></p>}
        </div>
        {!!reviews?.length && (
          <div className="text-xs">
            <p className="font-medium">Checks ({reviews.length})</p>
            <ol className="space-y-2 break-words py-1">
              {reviews.map((review) => (
                <li key={review._id}>
                  <code>{review.codeRevision}</code> · {new Date(review.reviewedAt).toLocaleString()}
                  <p>{review.verdict} · {review.reason}</p>
                  {review.acceptance && <Accepted acceptance={review.acceptance} />}
                </li>
              ))}
            </ol>
          </div>
        )}
        {approval.current && <ApprovalSharing targetAvailable={!!target} projectId={projectId} approvalId={approvalId} approvalHash={approvalHash} />}
        <div className="flex flex-wrap gap-2">
          {onApproveAgain && <button type="button" className={small} onClick={onApproveAgain}>Approve the current design instead</button>}
          {canAdd && step !== "building" && !picked && (
            <button type="button" className={small} onClick={() => void takeResult()}>Show a newer result</button>
          )}
          {step === "look" && !picked && pendingId && (
            <button type="button" className={small} onClick={() => void run(async () => {
              await discard({ projectId, captureId: pendingId });
            }, "Could not discard the picture.", question)}>Discard this result</button>
          )}
          <button type="button" className={cn(small, "text-error")} onClick={() => {
            const forgotten = `${approval.reason ? ", your reason" : ""} and the private pictures?`;
            if (window.confirm(approval.current
              ? `Delete this approval${forgotten} Your agents won’t be told about this choice again.${approval.previousApprovalId ? " Older versions stay." : ""} This cannot be undone.`
              : `Delete this older version${forgotten} This cannot be undone.`)) {
              void run(async () => {
                await remove({ projectId, approvalId });
                onRemoved();
              }, "Could not delete the approval.", question);
            }
          }}>Delete approval</button>
        </div>
      </Details>
    </CaptureFieldset>
  );
}

function Accepted({ acceptance }: { acceptance: { acceptedAt: number; reason?: string } }) {
  return <p className="whitespace-pre-wrap">You said it looks right on {new Date(acceptance.acceptedAt).toLocaleString()}{acceptance.reason && ` · ${acceptance.reason}`}</p>;
}
