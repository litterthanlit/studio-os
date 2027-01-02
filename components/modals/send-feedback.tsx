"use client";

import { MessageSquarePlus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { currentIssue, errors, reasons, screens, type Issue, type Screen } from "@/lib/feedback";

/** For a button that isn't there any more once the dialog is open, such as one in a menu. */
export function useFeedback(screen: Screen) {
  const [issue, open] = useState<Issue | null>(null);
  function show() {
    // Check for a visible alert without reading the contents of the document.
    const alert = [...document.querySelectorAll('[role="alert"]')].some(el => el.getClientRects().length);
    open({ ...currentIssue(screen, alert) });
  }
  return { show, dialog: issue && createPortal(<Report screen={screen} issue={issue} close={() => open(null)} />, document.body) };
}

export function SendFeedback({ screen, compact = false, icon }: {
  screen: Screen; compact?: boolean | "phone"; icon?: ReactNode;
}) {
  const { show, dialog } = useFeedback(screen);
  return <>
    <button type="button" className="shell-focus inline-flex min-h-9 min-w-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-panel px-2 text-[13px] font-medium hover:underline"
      aria-label="Send feedback" title="Send feedback" aria-haspopup="dialog" onClick={show}>
      {icon ?? <MessageSquarePlus aria-hidden size={16} strokeWidth={1.6} />}
      {compact !== true && <span className={compact === "phone" ? "hidden sm:inline" : undefined}>Send feedback</span>}
    </button>
    {dialog}
  </>;
}

function Report({ screen, issue, close }: { screen: Screen; issue: Issue; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const title = useId();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const [receipt, setReceipt] = useState("");
  // Every press brings an issue of its own, also while the browser hasn't said yet that the last dialog closed.
  useEffect(() => dialog.current?.showModal(), [issue]);
  useEffect(() => () => request.current?.abort(), []);
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const reason = new FormData(event.currentTarget).get("reason");
    const controller = new AbortController();
    request.current = controller;
    setSending(true);
    setProblem("");
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const result = await fetch("/api/feedback", {
        method: "POST", mode: "same-origin", credentials: "omit", redirect: "error", referrerPolicy: "origin",
        headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ screen, reason, error: issue.error, trace: issue.trace }),
      });
      if (result.status === 429) {
        setProblem("Studio received too many reports. Try again next hour.");
        return;
      }
      if (!result.ok) throw new Error();
      const { id } = await result.json();
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Error();
      setReceipt(id);
    } catch {
      setProblem("Studio couldn’t confirm delivery. Check your connection and try again.");
    } finally {
      clearTimeout(timeout);
      request.current = null;
      setSending(false);
    }
  }

  return <dialog data-report ref={dialog} role="dialog" aria-modal="true" aria-labelledby={title}
    onKeyDown={event => event.stopPropagation()} onClose={event => { if (!event.currentTarget.open) close(); }}
    className="m-auto w-[min(380px,calc(100%-32px))] rounded-sheet bg-bg-primary p-6 text-[14px] leading-relaxed text-text-primary shadow-shell-panel backdrop:bg-black/40">
    <h2 id={title} className="text-[20px] font-medium">Send feedback</h2>
    {receipt ? <div role="status" className="mt-4 space-y-3">
      <p>Thank you. Studio received your report. Save this number for follow-up.</p>
      <code className="block select-all break-all text-[13px]">{receipt}</code>
      <button type="button" className="shell-focus min-h-11 cursor-pointer rounded-panel px-3 font-medium underline"
        onClick={() => dialog.current?.close()}>Done</button>
    </div> : <form onSubmit={send} className="mt-4 space-y-4">
      <label className="block font-medium">What happened?
        <select name="reason" className="shell-focus mt-1 block min-h-11 w-full rounded-panel border border-border-hover bg-bg-primary px-2 text-[16px] font-normal" disabled={sending}>
          {Object.entries(reasons).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
      </label>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-text-secondary">Screen</dt><dd>{screens[screen]}</dd>
        <dt className="text-text-secondary">Recent error</dt><dd>{errors[issue.error]}</dd>
      </dl>
      <p className="text-[13px] text-text-secondary">Studio receives your choice, the screen name and error category{issue.trace ? " with its reference number" : ""}. No screenshots, page addresses, source code or credentials are included.</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="flex items-center justify-end gap-3">
        <button type="button" className="shell-focus min-h-11 cursor-pointer rounded-panel px-3"
          onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="submit" className="shell-focus min-h-11 cursor-pointer rounded-panel bg-text-primary px-4 font-medium text-bg-primary" disabled={sending}>
          {sending ? "Sending…" : problem ? "Try again" : "Send report"}
        </button>
      </div>
    </form>}
  </dialog>;
}
