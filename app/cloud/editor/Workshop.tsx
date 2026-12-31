"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowLeft, Component } from "lucide-react";
import { chatHost, type SyncReply } from "@/lib/editor/chat";
import { chatCodeHost, type ChatCodeHost } from "@/lib/editor/chat-code";
import { component } from "@/lib/editor/component";
import type { EditorDoc } from "@/lib/editor/document";
import { tidied } from "@/lib/editor/groups";
import type { EditorLoad } from "@/lib/editor/host";
import { ownerDraft, type DraftWarning } from "@/lib/editor/cloud/draft";
import { editorPath, projectAnchor } from "@/lib/editor/cloud/link";
import type { ReopenConflict, SharedConsent } from "@/lib/editor/cloud/session";
import { CodeEditor } from "@/prototypes/matter-editor/CodeEditor";
import { OmittedFiles, Picker } from "./Picker";
import { SharedStyles } from "./SharedStyles";
import { signIn } from "./request";
import styles from "./workshop.module.css";

export type Post = (input: { action: string; [key: string]: unknown }, signal?: AbortSignal) => Promise<object>;
type DesignInfo = { designId: string; shared?: string; conflict?: ReopenConflict; omitted?: string[] };
export type Built = DesignInfo & { initial?: object };
type Props = { ownerId: string; projectId: string; post: Post };
type Session = { onOpened?(): void; notice?: "signin" | "account" | "retry"; checking?: boolean };
const loadParts = () => import("@/prototypes/matter-editor/parts");
const loadInspector = async () => (await import("@/prototypes/matter-editor/FullInspector")).FullInspector;
const reason = (error: unknown) => error instanceof Error ? error.message : "Couldn’t open this component.";

export function Status({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return <main className={styles.stage}>
    <div className={styles.status} role={alert ? "alert" : "status"}>{children}</div>
  </main>;
}

function ProjectNav({ projectId, host, notice, problem }: {
  projectId: string; host?: ChatCodeHost; notice?: Session["notice"]; problem?: string;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  useEffect(() => host?.onStatus(status => {
    setConflict(status === "conflict");
    if (status === "saved") setError("");
  }), [host]);
  async function save(target?: string) {
    if (!host || saving) return;
    setSaving(true);
    setError("");
    try {
      if (target) {
        const doc = host.current();
        if (doc) await host.settle(doc);
        location.assign(target);
      } else await host.retry();
    } catch {
      setError("Your edits haven’t saved yet. Check your connection and try again.");
    } finally { setSaving(false); }
  }
  function leave(event: MouseEvent<HTMLAnchorElement>) {
    if (!host || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void save(event.currentTarget.href);
  }
  return <nav className={styles.nav} aria-label="Studio">
    <a href={"/home#" + projectAnchor(projectId)} title="Back to project" onClick={leave}><ArrowLeft size={16} aria-hidden /><span>Back to project</span></a>
    {host && <a href={editorPath(projectId)} title="Components" onClick={leave}><Component size={16} aria-hidden /><span>Components</span></a>}
    {saving && <span role="status">Saving…</span>}
    {notice === "signin" || notice === "account" || problem === signIn ? <span role="alert" className={styles.notice}>
      {notice === "account" ? "Use the account that opened this design." : "Keep this tab open while you sign in."}
      <a href="/auth/login?next=/home" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">Sign in</a>
    </span> : conflict ? <span role="alert" className={styles.notice}>{host?.saved()}</span> :
    (notice === "retry" || error || problem) && <span role="alert" className={styles.notice}>
      {error || (notice === "retry" ? "Studio couldn’t confirm access." : "Not saved yet. " + problem)}
      <button disabled={saving} onClick={() => void save()}>{notice === "retry" ? "Try again" : "Retry saving"}</button>
    </span>}
  </nav>;
}

function Design({ ownerId, projectId, designId, post, conflict, shared: agreedPlan, initial, omitted = [], onOpened, notice, checking }:
  Props & DesignInfo & Session & { initial: RefObject<object | undefined> }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<{ host: ChatCodeHost; opened: EditorLoad<EditorDoc> & { conflict?: ReopenConflict } }>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [problem, report] = useState("");
  const [warning, warn] = useState<DraftWarning>();
  const [paths, exclude] = useState(omitted);
  const [asking, ask] = useState<SharedConsent & { answer(agreed: boolean): void }>();
  useEffect(() => {
    let closed = false;
    const controller = new AbortController();
    // Kept for this tab, so a second choice about lost edits doesn't ask about the same files again.
    let shared = agreedPlan;
    const agree = (consent: SharedConsent) => new Promise<boolean>(resolve => {
      const answer = (agreed: boolean) => {
        controller.signal.removeEventListener("abort", stop);
        ask(undefined);
        resolve(agreed);
      };
      const stop = () => answer(false);
      controller.signal.addEventListener("abort", stop);
      ask({ ...consent, answer });
    });
    const call = async (action: string, args: object) => {
      try {
        const send = () => post({ ...args, ...("again" in args && shared && { shared }), projectId, designId, action }, controller.signal);
        let reply = await send();
        // The code can move again while the list is open. Show each new list.
        while (!closed && action === "page" && "consent" in reply) {
          const consent = reply.consent as SharedConsent;
          if (!await agree(consent)) throw new Error("Studio didn’t open the newer code. Your design and edits are unchanged.");
          shared = consent.confirmation;
          reply = await send();
        }
        if (!closed && action === "sync") report("");
        if (!closed && "omitted" in reply && Array.isArray(reply.omitted)) exclude(reply.omitted);
        if (action === "page" && "conflict" in reply) {
          const issue = reply.conflict as ReopenConflict;
          throw Object.assign(new Error(issue.message), { conflict: issue });
        }
        return reply;
      } catch (e) {
        if (!closed && action === "sync") report(reason(e));
        throw e;
      }
    };
    const host = chatCodeHost(chatHost<EditorDoc>({
      document: { designId, title: "Component", changes: component.changes, property: component.property, strip: d => d, fill: tidied },
      draft: ownerDraft(ownerId, projectId, designId, issue => { if (!closed) warn(issue); }),
      dark: () => document.documentElement.dataset.theme === "dark",
      link: {
        sync: args => call("sync", args) as Promise<SyncReply>,
        ask: async () => false,
        tell() {},
      },
    }), (tool, args) => {
      if (tool === "app_load_design" && initial.current && !Object.keys(args).length) return Promise.resolve(initial.current);
      return call(tool === "app_load_design" ? "page" : "keep", args);
    }, { reviewOnly: true, around: call });

    void host.load().then(opened => {
      if (closed) return;
      initial.current = undefined;
      onOpened?.();
      setView({ host, opened: { ...opened, conflict } });
    }).catch(err => {
      host.close();
      if (!closed) {
        initial.current = undefined;
        setError(reason(err));
      }
    });
    return () => { closed = true; controller.abort(); host.close(); };
  }, [ownerId, projectId, designId, post, conflict, agreedPlan, initial, onOpened, attempt]);

  if (error) return <Status alert>
    <h1>Couldn’t open this design</h1>
    <p>{error}</p>
    <button onClick={() => { setError(""); retry(n => n + 1); }}>Retry opening</button>
    <a href={editorPath(projectId)}>Choose a component</a>
    <ProjectNav projectId={projectId} />
  </Status>;
  if (!view) return <Status>Opening your saved design…<ProjectNav projectId={projectId} /></Status>;
  return <div className={styles.editor}>
    {/* The editor holds the way back in its own top row. It is hidden while another account is signed in. */}
    {notice === "account" && <ProjectNav projectId={projectId} host={view.host} notice={notice} problem={problem} />}
    <div className={styles.frame} data-component-editor="" hidden={notice === "account"}>
      <div id="app" ref={setRoot}>
        {root && <CodeEditor {...view} root={root} loadInspector={loadInspector} loadParts={loadParts}
          nav={notice === "account" ? undefined : <ProjectNav projectId={projectId} host={view.host} notice={notice} problem={problem} />} />}
      </div>
    </div>
    {!checking && !notice && !problem && (warning ? <div role="alert" className={styles.warning}>
      {warning.message}
      {warning.pending && <details><summary>Unsaved values</summary><pre>{warning.pending}</pre></details>}
    </div> : !!paths.length && <div className={styles.warning} role="status">
      <details>
        <summary>Left out of the sandbox ({paths.length})</summary>
        <OmittedFiles paths={paths} />
        <button onClick={() => exclude([])}>Dismiss</button>
      </details>
    </div>)}
    {asking && notice !== "account" && <SharedStyles key={asking.confirmation} {...asking} />}
  </div>;
}

export function Workshop({ ownerId, query, post, ...session }: { ownerId: string; query: string; post: Post } & Session) {
  const params = new URLSearchParams(query);
  const projectId = params.get("projectId")!;
  const designId = params.get("designId");
  const [design, open] = useState<DesignInfo | undefined>(designId ? { designId } : undefined);
  const initial = useRef<object | undefined>(undefined);
  if (design) return <Design {...design} {...session} {...{ ownerId, projectId, post, initial }} />;
  return <main className={styles.stage}>
    <div className={styles.picker}>
      <ProjectNav projectId={projectId} />
      <Picker projectId={projectId} post={post} params={params} onBuilt={({ initial: saved, ...built }) => {
        // Replace the consent link so reload always returns to the saved design.
        window.history.replaceState(null, "", editorPath(projectId, { designId: built.designId }));
        initial.current = saved;
        open(built);
      }} />
    </div>
  </main>;
}
