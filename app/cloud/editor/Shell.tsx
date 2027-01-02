import { useEffect, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Component } from "lucide-react";
import { SendFeedback } from "@/components/modals/send-feedback";
import type { ChatCodeHost } from "@/lib/editor/chat-code";
import type { DraftWarning } from "@/lib/editor/cloud/draft";
import { navigateEditor } from "./CanvasBridge";
import { Back, Top } from "./Opening";
import { signIn } from "./request";
import { pathFrom, plain, type Visit } from "./visit";
import styles from "./workshop.module.css";

/** What the editor says about the sign-in it was opened with. */
export type Notice = "signin" | "account" | "retry";

/** One thing to know and what to do about it. With a visit it also has the way back, and a way to tell us. */
export function Status({ children, alert, visit }: { children: ReactNode; alert?: boolean; visit?: Visit }) {
  return <main className={styles.stage}>
    {visit && <Top visit={visit} />}
    <div className={styles.status}>
      <div role={alert ? "alert" : "status"}>{children}</div>
      {visit && <SendFeedback screen="editor" />}
    </div>
  </main>;
}

export function BackupNotice({ warning }: { warning: DraftWarning }) {
  return <div>
    {warning.message}
    {warning.pending && <details><summary>Unsaved values</summary><pre tabIndex={0}>{warning.pending}</pre></details>}
  </div>;
}

/** Whatever leads away from an open design waits until its edits are saved, and until Studio knows which pages show them. */
export function useLeaving(host?: ChatCodeHost, telling?: RefObject<Promise<unknown> | undefined>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => host?.onStatus(status => {
    if (status === "saved") setError("");
  }), [host]);
  async function settled() {
    const doc = host?.current();
    // A confirmed edit is safe to leave even if the network has just
    // dropped. Keep and Write still check the latest revision.
    if (doc && host!.hasUnsavedEdits()) await host!.settle(doc);
    await telling?.current;
  }
  /** Without somewhere to go, it only tries to save again. */
  async function save(then?: () => void) {
    if (saving) return;
    if (!host) return then?.();
    setSaving(true);
    setError("");
    try {
      if (then) {
        await settled();
        then();
      } else await host.retry();
    } catch {
      setError("Your edits haven’t saved yet. Check your connection and try again.");
    } finally { setSaving(false); }
  }
  function leave(event: MouseEvent<HTMLAnchorElement>) {
    if (!plain(event)) return;
    const target = event.currentTarget.href;
    event.preventDefault();
    void save(() => navigateEditor(target));
  }
  return { saving, error, settled, save, leave };
}

export function ProjectNav({ visit, alone, leaving: { saving, error, save, leave }, host, notice, problem, conflict, warning, checking, noBackup }: {
  visit: Visit; leaving: ReturnType<typeof useLeaving>; host: ChatCodeHost; notice?: Notice; problem?: string;
  conflict?: boolean; warning?: DraftWarning; checking?: boolean; noBackup?: boolean;
  /** Only the way back. The rest is in the menu. */
  alone?: boolean;
}) {
  return <nav className={styles.nav} aria-label="Studio">
    <Back visit={visit} onClick={leave} />
    {!alone && <>
      <a href={pathFrom(visit)} title="Components" onClick={leave}><Component size={16} aria-hidden /><span>Components</span></a>
      <SendFeedback screen="editor" compact />
    </>}
    {saving && <span role="status">Saving…</span>}
    {notice === "signin" || problem === signIn ? <span role="alert" className={styles.notice}>
      Keep this tab open while you sign in.
      <a href="/auth/login?next=/home" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">Sign in</a>
    </span> : conflict && checking ? <span role="status">Checking your account…</span> :
    conflict ? <div role="alert" className={styles.notice}>
      <div>
        {noBackup ? "Studio couldn’t save this edit. Copy your changes before leaving this tab." : host.saved()}
        {warning && <BackupNotice warning={warning} />}
      </div>
      {!noBackup && <button onClick={() => location.reload()}>Reload to review</button>}
    </div> :
    (notice === "retry" || error || problem) && <div role="alert" className={styles.notice}>
      <div>
        {error || (notice === "retry" ? "Studio couldn’t confirm access." : "Not saved yet. " + problem)}
        {warning && <BackupNotice warning={warning} />}
      </div>
      <button disabled={saving} onClick={() => void save()}>{notice === "retry" ? "Try again" : "Retry saving"}</button>
    </div>}
  </nav>;
}
