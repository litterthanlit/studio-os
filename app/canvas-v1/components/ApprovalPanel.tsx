"use client";

import * as React from "react";
import { CaptureFieldset, RunningScreenImport, RunningScreenProvider } from "./RunningScreenImport";
import { ApprovalSharing } from "./ApprovalSharing";
import { ApprovalDiff } from "./ApprovalDiff";
import { useAuthToken } from "@convex-dev/auth/react";
import { useAction, useMutation, useQueries, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { computeMemoizedPersistInputs, useCanvas } from "@/lib/canvas/canvas-context";
import { hashCanvasPersistState, hashStoredCanvasState } from "@/lib/canvas/canvas-content-hash";
import { getNodeTree } from "@/lib/canvas/canvas-item-conversion";
import type { AgentDirection, BrainstormOption } from "@/lib/canvas/unified-canvas-state";
import { readCaptureFiles, sameCaptureState, sha256Hex, validViewport, type CaptureMetadata } from "@/lib/verify/approval";

type Project = Id<"projects">;
type Approval = FunctionReturnType<typeof api.approvals.history>[number];
type Selection = { messageId: string; option: BrainstormOption };
type Capture = { png: ArrayBuffer; metadata: CaptureMetadata };
const control = "min-h-7 cursor-pointer px-2 py-1 text-xs focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50";
const primary = `editor-ink-button ${control}`;
const secondary = `editor-field ${control}`;
const field = "editor-field block w-full px-2 py-1 text-[13px] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]";

function ApprovalDialog({ title, onClose, children }: {
  title: string; onClose: () => void; children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  React.useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={onClose} onKeyDown={(e) => e.stopPropagation()}
      className="editor-dialog m-auto max-h-[90dvh] w-[min(94vw,960px)] space-y-3 overflow-y-auto p-4 text-[13px] backdrop:bg-black/40">
      <header className="flex items-center justify-between gap-3">
        <h3 className="min-w-0 break-words text-sm font-medium">{title}</h3>
        <button type="button" className={secondary} onClick={onClose}>Close</button>
      </header>
      {children}
    </dialog>
  );
}

// Display the original bytes locally. Never send private captures to the image optimizer.
function Picture({ png, label, onReady }: { png: ArrayBuffer; label: string; onReady?: () => void }) {
  const ref = React.useRef<HTMLImageElement>(null);
  const [zoom, setZoom] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
    ref.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [png]);
  return (
    <figure className="editor-group min-w-0 p-2">
      <figcaption className="mb-1 flex items-center justify-between gap-2 text-xs">
        {label}
        <button className={secondary} type="button" onClick={() => setZoom(!zoom)}>{zoom ? "Fit" : "Actual size"}</button>
      </figcaption>
      <div className="max-h-[45dvh] overflow-auto">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={ref} alt={label} onLoad={onReady} onError={() => setFailed(true)}
          className={zoom ? "max-w-none" : "mx-auto max-h-[44dvh] max-w-full object-contain"} />
        {failed && <p role="alert">This image could not be displayed. Choose another PNG.</p>}
      </div>
    </figure>
  );
}

function useOperation() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  async function run(work: () => Promise<void>, message: string) {
    setBusy(true);
    setError("");
    try { await work(); }
    catch { setError(message); }
    finally { setBusy(false); }
  }
  return { busy, run, error };
}

function DraftApproval({ projectId, direction, selection, previous }: {
  projectId: Project; direction: AgentDirection; selection: Selection; previous?: Approval;
}) {
  const { state } = useCanvas();
  const doc = useQuery(api.projects.loadCanvas, { projectId });
  const token = useAuthToken();
  const destination = useQuery(api.captures.destination, { projectId });
  const save = useAction(api.captures.save);
  const discard = useMutation(api.captures.remove);
  const approve = useMutation(api.approvals.approve);
  const item = state.items.find((i) => i.id === selection.option.artifactItemId);
  const [width, setWidth] = React.useState(Math.max(320, Math.min(2560, Math.round(item?.width ?? 1440))));
  const [height, setHeight] = React.useState(900);
  const [before, setBefore] = React.useState<Capture>();
  const [target, setTarget] = React.useState<(Capture & { revision: number })>();
  const [seen, setSeen] = React.useState<Capture>();
  const [annotations, setAnnotations] = React.useState(() => state.items.flatMap((i) =>
    i.kind === "note" && !i.resolved && (direction.commentIds?.includes(i.id) || (item && i.targetItemId === item.id))
      ? [i.text] : []).join("\n"));
  const [reason, setReason] = React.useState("");
  const { busy, run, error } = useOperation();
  if (!item || (item.kind !== "artboard" && item.kind !== "code")) {
    return <p>Ask your agent to attach the final artboard or code preview to this option before approval.</p>;
  }
  const itemId = item.id;
  const revision = doc?.revision;
  const stale = target && target.revision !== revision;
  const canRender = Boolean(getNodeTree(item)) && (!before || (
    before.metadata.dpr === 1 && before.metadata.scrollX === 0 && before.metadata.scrollY === 0
  ));
  const mismatch = target && before && !sameCaptureState(before.metadata, target.metadata);

  // Only fingerprint at explicit review boundaries, never on every canvas edit.
  function matchesSavedCanvas() {
    return doc && hashCanvasPersistState(computeMemoizedPersistInputs(state)) === hashStoredCanvasState(doc.state);
  }

  async function render() {
    if (revision == null || !matchesSavedCanvas()) throw new Error();
    const response = await fetch("/api/approval-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ projectId, itemId, expectedRevision: revision, width, height }),
    });
    if (!response.ok) throw new Error();
    const { png: url } = await response.json();
    if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) throw new Error();
    const png = Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)).buffer;
    const metadata: CaptureMetadata = {
      version: 1, scope: "viewport", width, height, dpr: 1, scrollX: 0, scrollY: 0,
      pixelWidth: width, pixelHeight: height, sha256: await sha256Hex(png),
      stateKey: before?.metadata.stateKey ?? crypto.randomUUID(),
    };
    setTarget({ png, metadata, revision });
  }

  async function submit() {
    if (!target || target !== seen || stale || mismatch || !matchesSavedCanvas()) throw new Error();
    const uploads: Id<"captures">[] = [];
    try {
      const targetCaptureId = await save({ projectId, role: "target", png: target.png, metadata: target.metadata });
      uploads.push(targetCaptureId);
      const beforeCaptureId = before && await save({ projectId, role: "current-screen", ...before });
      if (beforeCaptureId) uploads.push(beforeCaptureId);
      await approve({
        projectId, expectedRevision: target.revision, directionId: direction.id,
        pickedOptionMessageId: selection.messageId, optionId: selection.option.id, itemId,
        targetCaptureId, beforeCaptureId, annotations, reason: reason.trim() || undefined,
        previousApprovalId: previous?.approvalId,
      });
    } catch (err) {
      await Promise.allSettled(uploads.map((captureId) => discard({ projectId, captureId })));
      throw err;
    }
  }

  return (
    <CaptureFieldset disabled={busy || revision == null || !destination} className="min-w-0 space-y-3">
      <p>Project <strong>{destination}</strong> · Saved revision {revision ?? "pending"} · Review the final composition. Approval saves these images privately to this project and shares your notes with its agent.</p>
      <p className="text-xs text-text-secondary">For live screens, run <code>studio-os capture</code>. Export both files together and check for sensitive data. Use the same session for each image.</p>
      <div className="editor-group grid gap-2 p-3 sm:grid-cols-2">
        <RunningScreenImport label="Before (optional)" onRead={(files) => {
          setBefore(undefined);
          setTarget(undefined);
          if (!files.length) return;
          void run(async () => {
            const capture = await readCaptureFiles(files);
            setBefore(capture);
            setWidth(capture.metadata.width);
            setHeight(capture.metadata.height);
          }, "Select the original PNG and its matching JSON together.");
        }} />
        <RunningScreenImport label="Final target" onRead={(files) => {
          setTarget(undefined);
          if (!files.length) return;
          void run(async () => {
            if (revision == null || !matchesSavedCanvas()) throw new Error();
            setTarget({ ...await readCaptureFiles(files), revision });
          }, "Wait for the canvas to save, then select the target PNG and its matching JSON together.");
        }} />
        {canRender && (
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
            <label className="w-24">Width<input type="number" className={field} min={320} max={2560} disabled={!!before}
              value={width || ""} onChange={(e) => { setWidth(Number(e.target.value)); setTarget(undefined); }} /></label>
            <label className="w-24">Height<input type="number" className={field} min={240} max={2000} disabled={!!before}
              value={height || ""} onChange={(e) => { setHeight(Number(e.target.value)); setTarget(undefined); }} /></label>
            <button type="button" className={secondary} disabled={!validViewport(width, height)}
              onClick={() => { setTarget(undefined); void run(render, "Could not render this version. Wait for save or use a local target."); }}>
              Render saved design
            </button>
          </div>
        )}
      </div>
      {(before || target) && (
        <div className="grid gap-2 sm:grid-flow-col sm:auto-cols-fr">
          {before && <Picture png={before.png} label="Before" />}
          {target && <Picture png={target.png} label={`Target · ${target.metadata.pixelWidth} × ${target.metadata.pixelHeight}`} onReady={() => setSeen(target)} />}
        </div>
      )}
      <div className="editor-group grid gap-2 p-3 sm:grid-cols-2">
        <label>Annotations<textarea className={field} value={annotations} maxLength={16000}
          onChange={(e) => setAnnotations(e.target.value)} placeholder="What should the agent preserve?" /></label>
        <label>Reason (optional)<textarea className={field} value={reason} maxLength={2000}
          onChange={(e) => setReason(e.target.value)} /></label>
      </div>
      {(stale || mismatch || error) && <p role="alert" className="text-error">{stale
        ? "The canvas changed. Review the latest saved version again."
        : mismatch ? "Use the same screen state, viewport and scroll for both captures." : error}</p>}
      <button type="button" className={primary} disabled={!target || seen !== target || stale || mismatch || annotations.length > 16000}
        onClick={() => void run(submit, "Approval failed. Check your connection and reopen the saved version.")}>
        {busy ? "Working…" : previous ? "Approve and replace previous version" : "Approve this version"}
      </button>
    </CaptureFieldset>
  );
}

function useSavedPicture(projectId: Project, captureId?: Id<"captures">) {
  const read = useAction(api.captures.read);
  const [png, setPng] = React.useState<ArrayBuffer | null>();
  React.useEffect(() => {
    if (!captureId) return;
    let active = true;
    void read({ projectId, captureId })
      .then((bytes) => { if (active) setPng(bytes); })
      .catch(() => { if (active) setPng(null); });
    return () => { active = false; };
  }, [read, projectId, captureId]);
  return png;
}

function SavedPicture({ png, label, onReady }: {
  png: ArrayBuffer | null | undefined; label: string; onReady?: () => void;
}) {
  if (!png) return <p role="status">{label} {png === null ? "unavailable" : "loading…"}</p>;
  return <Picture png={png} label={label} onReady={onReady} />;
}

type Review = NonNullable<Approval["latestReview"]>;

function Accepted({ acceptance }: { acceptance: NonNullable<Review["acceptance"]> }) {
  return <p className="whitespace-pre-wrap">You accepted the differences on {new Date(acceptance.acceptedAt).toLocaleString()}{acceptance.reason && ` · ${acceptance.reason}`}</p>;
}

function DifferenceDecision({ projectId, approval, implementationCaptureId, acceptance, shown }: {
  projectId: Project; approval: Approval; implementationCaptureId: Id<"captures">;
  acceptance: Review["acceptance"]; shown: boolean;
}) {
  const accept = useMutation(api.approvals.acceptDifferences);
  const [reason, setReason] = React.useState("");
  const { busy, run, error } = useOperation();
  const hint = React.useId();
  // The form is replaced by the saved answer, so keep focus on the heading they share.
  const heading = React.useRef<HTMLHeadingElement>(null);
  return (
    <fieldset disabled={busy} className="editor-group min-w-0 space-y-2 break-words p-3">
      <h4 ref={heading} tabIndex={-1} className="font-medium">
        {acceptance ? "Accepted with differences" : "Is this close enough?"}
      </h4>
      {acceptance ? <Accepted acceptance={acceptance} /> : (
        <>
          <p id={hint}>{shown
            ? "The running result is not an exact match. Accept the differences if they look right to you, or ask your agent for a fix and upload a new result."
            : "Both images must load before you can accept the differences."}</p>
          <label className="block">Reason (optional)<textarea className={field} value={reason} maxLength={2000}
            onChange={(e) => setReason(e.target.value)} placeholder="Why is this fine?" /></label>
          <button type="button" className={primary} disabled={!shown} aria-describedby={hint}
            onClick={() => void run(async () => {
              await accept({
                projectId, approvalId: approval.approvalId, approvalHash: approval.approvalHash,
                implementationCaptureId, reason: reason.trim() || undefined,
              });
              heading.current?.focus();
            }, "Could not save your decision. Check your connection and reopen this approval.")}>
            {busy ? "Saving…" : "Accept the differences"}
          </button>
        </>
      )}
      {error && <p role="alert" className="text-error">{error}</p>}
    </fieldset>
  );
}

function SavedApproval({ projectId, approval }: { projectId: Project; approval: Approval }) {
  const { approvalId, beforeCaptureId, targetCaptureId, implementationCaptureId, metadata } = approval;
  const reviews = useQuery(api.approvals.reviewHistory, { projectId, approvalId });
  const remove = useMutation(api.approvals.remove);
  const save = useAction(api.captures.save);
  const discard = useMutation(api.captures.remove);
  const [result, setResult] = React.useState<Capture>();
  const [seen, setSeen] = React.useState<Capture>();
  const destination = useQuery(api.captures.destination, { projectId });
  const uploaded = approval.pendingImplementationCaptureId;
  const before = useSavedPicture(projectId, beforeCaptureId);
  const target = useSavedPicture(projectId, targetCaptureId);
  const running = useSavedPicture(projectId, uploaded ?? implementationCaptureId);
  const [targetShown, setTargetShown] = React.useState(false);
  const [runningShown, setRunningShown] = React.useState(false);
  const { latestReview } = approval;
  const [confirmed, setConfirmed] = React.useState(false);
  const needsConfirmation = result?.metadata.sha256 === metadata.sha256;
  const { busy, run, error } = useOperation();
  const mismatch = result && !sameCaptureState(metadata, result.metadata);
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <div className="grid gap-2 sm:grid-flow-col sm:auto-cols-fr">
        {beforeCaptureId && <SavedPicture png={before} label="Before" />}
        <SavedPicture png={target} label="Approved target" onReady={() => setTargetShown(true)} />
        {result ? <Picture png={result.png} label="Running result" onReady={() => setSeen(result)} />
          : (uploaded || implementationCaptureId) && <SavedPicture png={running} label={uploaded ? "Awaiting agent" : "Implementation"} onReady={() => setRunningShown(true)} />}
      </div>
      {target && running && !result && <ApprovalDiff target={target} implementation={running} />}
      {!result && implementationCaptureId && latestReview && latestReview.verdict !== "pass" && (approval.current || latestReview.acceptance) && (
        <DifferenceDecision projectId={projectId} approval={approval} implementationCaptureId={implementationCaptureId}
          acceptance={latestReview.acceptance} shown={targetShown && runningShown} />
      )}
      <div className="space-y-1 break-words text-xs text-text-secondary">
        <p>Project <strong>{destination}</strong> · Revision {approval.expectedRevision} · {new Date(approval.approvedAt).toLocaleString()} · {result ? "Preview · awaiting upload" : progress(approval)}</p>
        <p>Round <code>{approval.pickedOptionMessageId}</code> · Approval <code>{approvalId}</code> · Hash <code className="break-all">{approval.approvalHash}</code></p>
        {approval.acknowledgedAt != null && <p>Agent acknowledged this version on {new Date(approval.acknowledgedAt).toLocaleString()}</p>}
        {approval.annotations && <p className="whitespace-pre-wrap">Annotations · {approval.annotations}</p>}
        {approval.reason && <p>Reason · {approval.reason}</p>}
        {approval.codeRevision && <p>{uploaded || result ? "Previous code revision" : "Code revision"} · <code>{approval.codeRevision}</code></p>}
        {latestReview && <p>{uploaded || result ? "Previous review" : "Visual review"} · {latestReview.verdict} · {latestReview.reason}</p>}
      </div>
      {!!reviews?.length && (
        <details className="text-xs">
          <summary className="cursor-pointer">Review history ({reviews.length})</summary>
          <ol className="space-y-2 break-words py-2">
            {reviews.map(review => (
              <li key={review._id}>
                <code>{review.codeRevision}</code> · {new Date(review.reviewedAt).toLocaleString()}
                <p>{review.verdict} · {review.reason}</p>
                {review.acceptance && <Accepted acceptance={review.acceptance} />}
              </li>
            ))}
          </ol>
        </details>
      )}
      {approval.current && (
        <ApprovalSharing targetAvailable={!!target} projectId={projectId} approvalId={approvalId} approvalHash={approval.approvalHash} />
      )}
      {approval.current && (
        <div className="editor-group space-y-2 p-3">
          {uploaded ? (
            <>
              <p role="status">Ask your agent to run get_directions and link the code revision within 24 hours. Only the capture ID is available to agents.</p>
              <details><summary>Manual capture ID</summary><code className="select-all break-all">{uploaded}</code></details>
              <button type="button" className={secondary} onClick={() => void run(async () => {
                await discard({ projectId, captureId: uploaded });
                setResult(undefined);
              }, "Could not discard the upload.")}>Discard upload</button>
            </>
          ) : (
            <>
              <p>Type <code>recapture</code> in the open capture session or start a fresh one below. Restage the same account, filters and scroll ({metadata.scrollX}, {metadata.scrollY}). Check the image for sensitive data before uploading.</p>
              <code className="block select-all break-words text-xs">studio-os capture --state-key {metadata.stateKey} --viewport {metadata.width}x{metadata.height}</code>
              <RunningScreenImport label="Running result" onRead={(files) => {
                setResult(undefined);
                setConfirmed(false);
                if (!files.length) return;
                void run(async () => setResult(await readCaptureFiles(files)), "Select the implementation PNG and its matching JSON together.");
              }} />
              {result && <button type="button" className={secondary} onClick={() => {
                setResult(undefined);
                setSeen(undefined);
                setConfirmed(false);
              }}>Discard preview</button>}
              {mismatch && <p role="alert" className="text-error">State or viewport changed. Recapture this screen.</p>}
              {needsConfirmation && !mismatch && (
                <label className="block">
                  <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> The file matches the target exactly. I captured the running implementation separately.
                </label>
              )}
              <p>Upload privately to <strong>{destination}</strong> and let project agents retrieve its ID for verification.</p>
              <button type="button" disabled={!destination || !result || mismatch || seen !== result || (needsConfirmation && !confirmed)} className={primary}
                onClick={() => void run(async () => {
                  if (!result || mismatch || seen !== result) return;
                  await save({
                    projectId, approvalId, role: "implementation", handoffHash: approval.approvalHash,
                    expectedImplementationId: implementationCaptureId, ...result,
                  });
                }, "Could not upload this capture. Check the approval and try again.")}>Upload running result</button>
            </>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-error">{error}</p>}
      <button type="button" className={`${secondary} text-error`} onClick={() => {
        if (window.confirm("Delete this approval and its private captures? This cannot be undone.")) {
          void run(async () => { await remove({ projectId, approvalId }); }, "Could not delete the approval.");
        }
      }}>Delete approval</button>
    </fieldset>
  );
}

function progress(a: Approval) {
  if (!a.current) return "Superseded";
  if (a.pendingImplementationCaptureId) return "Running result awaiting agent";
  if (a.verifiedAt != null) return "Visually verified";
  if (a.latestReview?.acceptance) return "Accepted with differences";
  if (a.latestReview) return a.latestReview.verdict === "fail" ? "Visual differences found" : "Inconclusive";
  if (a.implementationCaptureId) return "Implemented · awaiting verification";
  if (a.acknowledgedAt != null) return "Agent acknowledged";
  return "Approved · awaiting agent";
}

const noQueries = {};

export function ApprovalPanel({ projectId, direction, selection }: {
  projectId: Project; direction: AgentDirection | null; selection: Selection | null;
}) {
  const scope = useQuery(api.embedSessions.currentScope, {});
  // A read-only viewer may open the canvas without access to the owner's private history.
  // useQueries returns the authorization error as a value, keeping the thread usable.
  // Convex subscribes by request identity, including when there are no queries.
  const unscoped = scope === null;
  const history = React.useMemo(
    () => ({ history: { query: api.approvals.history, args: { projectId } } }),
    [projectId],
  );
  const approvals: Approval[] | Error | undefined = useQueries(unscoped ? history : noQueries).history;
  const [view, setView] = React.useState<{ draft: boolean; id?: Id<"approvals"> }>();
  if (scope || approvals instanceof Error) {
    return selection ? <p className="text-xs">Open Studio directly as the project owner to approve this version.</p> : null;
  }
  if (!approvals) return null;
  // New thread also exposes approvals after the original message or thread has been trimmed.
  const visible = direction ? approvals.filter((a) => a.directionId === direction.id) : approvals;
  const current = visible.find((a) => a.current);
  if (!selection && !visible.length) return null;
  const saved = visible.find((a) => a.approvalId === view?.id);
  const close = () => setView(undefined);

  return (
    <RunningScreenProvider projectId={projectId}>
      <section aria-label="Visual approvals" className="editor-group space-y-2 p-2 text-xs text-text-secondary">
        {visible.map((a) => (
          <div key={a.approvalId} className="flex flex-wrap items-center justify-between gap-2">
            <span role="status" className="min-w-0 break-words">{a.optionId} · {a.approvalHash.slice(0, 8)} · {progress(a)}</span>
            <button type="button" className={secondary} onClick={() => setView({ draft: false, id: a.approvalId })}>View approval</button>
          </div>
        ))}
        {selection && (
          <button type="button" className={primary} onClick={() => setView({ draft: true, id: current?.approvalId })}>
            Review {selection.option.label} for {current ? "reapproval" : "approval"}
          </button>
        )}
        {view?.draft && direction && selection && view.id === current?.approvalId && (
          <ApprovalDialog title={`Review ${selection.option.label} · ${selection.option.title}`} onClose={close}>
            <DraftApproval projectId={projectId} direction={direction} selection={selection} previous={current} />
          </ApprovalDialog>
        )}
        {view && !view.draft && saved && (
          <ApprovalDialog title={`Approved version · ${saved.optionId}`} onClose={close}>
            <SavedApproval key={JSON.stringify([saved.approvalId, saved.current, saved.implementationCaptureId, saved.pendingImplementationCaptureId])} projectId={projectId} approval={saved} />
          </ApprovalDialog>
        )}
      </section>
    </RunningScreenProvider>
  );
}
