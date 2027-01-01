"use client";

import { SendFeedback } from "@/components/modals/send-feedback";

import { navigateEditor, reportEditor } from "./CanvasBridge";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowLeft, Component } from "lucide-react";
import { chatHost, type SyncReply } from "@/lib/editor/chat";
import { chatCodeHost, type ChatCodeHost } from "@/lib/editor/chat-code";
import { activeOf, knowing, type EditorDoc, type Facts } from "@/lib/editor/document";
import type { EditorLoad } from "@/lib/editor/host";
import { ownerDraft, type DraftWarning } from "@/lib/editor/cloud/draft";
import { hostedDocument } from "@/lib/editor/cloud/known";
import { projectAnchor } from "@/lib/editor/cloud/link";
import type { ReopenConflict, Screen, SharedConsent } from "@/lib/editor/cloud/session";
import { CodeEditor } from "@/prototypes/matter-editor/CodeEditor";
import { OmittedFiles, Picker } from "./Picker";
import type { Pictures } from "./Pages";
import { SharedStyles } from "./SharedStyles";
import { ownerReason, OwnerRequestError, signIn } from "./request";
import { canvasPath, hasStopped, noteStopped, pathFrom, visitIn, type Visit } from "./visit";
import styles from "./workshop.module.css";

export type Post = (input: { action: string; [key: string]: unknown }, signal?: AbortSignal) => Promise<object>;
type DesignInfo = { designId: string; shared?: string; conflict?: ReopenConflict; omitted?: string[]; /** Its page was just built. */ fresh?: boolean };
export type Built = DesignInfo & { initial?: object };
type Props = { ownerId: string; visit: Visit; post: Post };
type Session = { onOpened?(): void; notice?: "signin" | "account" | "retry"; checking?: boolean };
/** How long an open page goes before coming back to it asks GitHub about newer code again. */
const LOOK_AGAIN = 300_000;
const loadParts = () => import("@/prototypes/matter-editor/parts");
const loadInspector = async () => (await import("@/prototypes/matter-editor/FullInspector")).FullInspector;

export function Status({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return <main className={styles.stage}>
    <div className={styles.status} role={alert ? "alert" : "status"}>{children}</div>
  </main>;
}

function BackupNotice({ warning }: { warning: DraftWarning }) {
  return <div>
    {warning.message}
    {warning.pending && <details><summary>Unsaved values</summary><pre tabIndex={0}>{warning.pending}</pre></details>}
  </div>;
}

function ProjectNav({ visit, host, notice, problem, conflict, warning, checking, noBackup }: {
  visit: Visit; host?: ChatCodeHost; notice?: Session["notice"]; problem?: string;
  conflict?: boolean; warning?: DraftWarning; checking?: boolean; noBackup?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => host?.onStatus(status => {
    if (status === "saved") setError("");
  }), [host]);
  async function save(target?: string) {
    if (!host || saving) return;
    setSaving(true);
    setError("");
    try {
      if (target) {
        const doc = host.current();
        // A confirmed edit is safe to leave even if the network has just
        // dropped. Keep and Write still check the latest revision.
        if (doc && host.hasUnsavedEdits()) await host.settle(doc);
        navigateEditor(target);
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
  const back = visit.canvas ? "Back to canvas" : "Back to project";
  return <nav className={styles.nav} aria-label="Studio">
    <a href={visit.canvas ? canvasPath(visit) : "/home#" + projectAnchor(visit.projectId)} title={back} onClick={leave}><ArrowLeft size={16} aria-hidden /><span>{back}</span></a>
    {host && <a href={pathFrom(visit)} title="Components" onClick={leave}><Component size={16} aria-hidden /><span>Components</span></a>}
    <SendFeedback screen="editor" compact={!!host} />
    {saving && <span role="status">Saving…</span>}
    {notice === "signin" || problem === signIn ? <span role="alert" className={styles.notice}>
      Keep this tab open while you sign in.
      <a href="/auth/login?next=/home" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">Sign in</a>
    </span> : conflict && checking ? <span role="status">Checking your account…</span> :
    conflict ? <div role="alert" className={styles.notice}>
      <div>
        {noBackup ? "Studio couldn’t save this edit. Copy your changes before leaving this tab." : host?.saved()}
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

function Design({ ownerId, visit, designId, post, conflict, shared: agreedPlan, initial, fresh = false, omitted = [], onOpened, notice, checking }:
  Props & DesignInfo & Session & { initial: RefObject<object | undefined> }) {
  const { projectId } = visit;
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<{ host: ChatCodeHost; opened: EditorLoad<EditorDoc> & { conflict?: ReopenConflict; reviewHint?: string } }>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [problem, report] = useState("");
  const [warning, warn] = useState<DraftWarning>();
  const [saveConflict, setSaveConflict] = useState(false);
  useEffect(() => view?.host.onStatus(status => setSaveConflict(status === "conflict")), [view]);
  const [paths, exclude] = useState(omitted);
  /** The commit on screen, once GitHub has newer code for this page. */
  const [behind, outdate] = useState<string>();
  const newest = useRef(fresh);
  /** A saved page can come from a Studio that couldn't show it yet. That is worth one new build, with every edit kept. */
  const mend = () => {
    const worth = !newest.current && !hasStopped(designId);
    newest.current = true;
    if (!worth) noteStopped(designId);
    return worth;
  };
  const [asking, ask] = useState<SharedConsent & { omitted?: string[]; answer(agreed: boolean): void }>();
  const [recovery, showRecovery] = useState<{ answer(restore: boolean): void }>();
  const question = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (recovery) question.current?.focus(); }, [recovery]);
  useEffect(() => {
    let closed = false;
    let openedByOwner = onOpened;
    const controller = new AbortController();
    const chooseRecovery = () => new Promise<boolean>(resolve => {
      // The authorized page has arrived. Keep it private if another tab
      // signs out or changes accounts while the question is open.
      openedByOwner?.();
      openedByOwner = undefined;
      const answer = (restore: boolean) => {
        controller.signal.removeEventListener("abort", stop);
        showRecovery(undefined);
        resolve(restore);
      };
      const stop = () => answer(false);
      controller.signal.addEventListener("abort", stop);
      showRecovery({ answer });
    });
    // Kept for this tab, so a second choice about lost edits doesn't ask about the same files again.
    let shared = agreedPlan;
    const agree = (consent: SharedConsent, omitted?: string[]) => new Promise<boolean>(resolve => {
      const answer = (agreed: boolean) => {
        controller.signal.removeEventListener("abort", stop);
        ask(undefined);
        resolve(agreed);
      };
      const stop = () => answer(false);
      controller.signal.addEventListener("abort", stop);
      ask({ ...consent, omitted, answer });
    });
    const call = async (action: string, args: object) => {
      try {
        const send = () => post({ ...args, ...("again" in args && shared && { shared }), projectId, designId, action }, controller.signal)
          .catch(error => {
            if (controller.signal.aborted || error instanceof OwnerRequestError) throw error;
            throw new OwnerRequestError(0, ownerReason(error, action));
          });
        let reply = await send();
        // The code can move again while the list is open. Show each new list.
        while (!closed && action === "page" && "consent" in reply) {
          const consent = reply.consent as SharedConsent;
          const omitted = "omitted" in reply && Array.isArray(reply.omitted) ? reply.omitted : undefined;
          if (!await agree(consent, omitted)) throw new Error("Studio didn’t open the newer code. Your design and edits are unchanged.");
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
        if (!closed && action === "sync") report(ownerReason(e, action));
        throw e;
      }
    };
    const draft = ownerDraft(ownerId, projectId, designId, issue => { if (!closed) warn(issue); });
    const design = hostedDocument(designId, "Component");
    const host: ChatCodeHost = chatCodeHost(chatHost<EditorDoc>({
      document: design,
      draft,
      dark: () => (document.querySelector<HTMLElement>("[data-canvas-theme]")?.dataset.canvasTheme ?? document.documentElement.dataset.theme) === "dark",
      link: {
        sync: args => call("sync", args) as Promise<SyncReply>,
        ask: async () => false,
        tell() {},
      },
    }), async (tool, args) => {
      const first = tool === "app_load_design" && !host.current() && !Object.keys(args).length;
      let reply = first && initial.current ? initial.current : await call(tool === "app_load_design" ? "page" : "keep", args);
      if (!closed && first && "doc" in reply && "revision" in reply && typeof reply.revision === "number") {
        const { revision } = reply;
        let doc = reply.doc as EditorDoc;
        // An edit that never reached Studio can be on code this page starts without.
        const unknown = draft.parts().filter(id => !Object.hasOwn(doc.parts, id)).slice(0, 400);
        if (unknown.length) {
          doc = knowing(doc, (await call("page", { about: unknown }) as { facts: Facts }).facts);
          reply = { ...reply, doc };
        }
        await draft.confirmRecovery(doc, revision, chooseRecovery);
        controller.signal.throwIfAborted();
      }
      return reply;
    }, { reviewOnly: true, around: call }, design.learn);

    let looked = fresh ? Date.now() : 0;
    // It only ever adds an offer to what is on screen, so a failure stays quiet.
    const look = async () => {
      const commit = host.current()?.source.commit;
      if (!commit || document.hidden || Date.now() - looked < LOOK_AGAIN) return;
      looked = Date.now();
      const { newer } = await post({ action: "newer", projectId, designId }, controller.signal).catch(() => ({})) as { newer?: boolean };
      if (!closed && newer) outdate(commit);
    };
    document.addEventListener("visibilitychange", () => void look(), { signal: controller.signal });

    // Removing an iframe with browser Back does not fire beforeunload.
    // Check both exits synchronously, including any edit still under the pointer.
    const check = (event: Event) => {
      host.flushDraft();
      if (draft.atRisk()) event.preventDefault();
    };
    window.addEventListener("beforeunload", check, { signal: controller.signal });
    document.addEventListener("studio:check-close", check, { signal: controller.signal });

    void draft.reserve(controller.signal).then(() => closed ? undefined : host.load()).then(opened => {
      if (closed || !opened) return;
      initial.current = undefined;
      openedByOwner?.();
      // The edits survive a reload. Review needs a fresh check of the
      // source, so the button goes back to Keep until that check succeeds.
      const restored = !conflict && !host.hasUnsavedEdits() && Object.keys(activeOf(opened.doc).edits).length > 0;
      const reviewHint = restored ? "Your saved edits are here. Use Keep to review the code." : undefined;
      setView({ host, opened: { ...opened, reviewHint, conflict } });
      void look();
    }).catch(err => {
      host.close();
      controller.abort();
      if (!closed) {
        initial.current = undefined;
        setError(ownerReason(err, "page"));
      }
    });
    return () => { closed = true; controller.abort(); host.close(); };
  }, [ownerId, projectId, designId, post, conflict, agreedPlan, initial, fresh, onOpened, attempt]);

  if (error) return <Status alert>
    <h1>Couldn’t open this design</h1>
    <p>{error}</p>
    <button onClick={() => { setError(""); retry(n => n + 1); }}>Retry opening</button>
    <a href={pathFrom(visit)}>Choose a component</a>
    <ProjectNav visit={visit} />
  </Status>;
  if (recovery) return <Status>
    <h1 ref={question} tabIndex={-1}>Restore edits from this tab?</h1>
    <p>Studio found unsaved edits. If you copied another tab, you may have undone them there.</p>
    <p>Use the saved version to review the unsaved values without applying them.</p>
    <button onClick={() => recovery.answer(false)}>Use saved version</button>{" "}
    <button onClick={() => recovery.answer(true)}>Restore edits</button>
  </Status>;
  if (!view) return <Status>Opening your saved design…<ProjectNav visit={visit} /></Status>;
  return <div className={styles.editor}>
    {/* Owner supplies a separate sign-in screen while the editor is private. */}
    <div className={styles.frame} data-component-editor="" hidden={notice === "account"}>
      {/* A rejected sign-in can hide the private backup values. It cannot
          make a reload safe if the live editor still holds the only copy. */}
      <div id="app" ref={setRoot}>
        {root && <CodeEditor {...view} root={root} loadInspector={loadInspector} loadParts={loadParts} mend={mend} behind={behind}
          nav={notice === "account" ? undefined : <ProjectNav visit={visit} host={view.host} notice={notice} problem={problem}
            conflict={saveConflict} checking={checking} noBackup={warning?.unavailable}
            warning={!checking && !notice ? warning : undefined} />} />}
      </div>
    </div>
    {!checking && !notice && !problem && !saveConflict && (warning ? <div role="alert" className={styles.warning}>
      <BackupNotice warning={warning} />
    </div> : !!paths.length && <div className={styles.warning} role="status">
      <details>
        <summary>Left out of the copy ({paths.length})</summary>
        <OmittedFiles paths={paths} />
        <button onClick={() => exclude([])}>Dismiss</button>
      </details>
    </div>)}
    {asking && !checking && notice !== "account" && <SharedStyles key={asking.confirmation} {...asking} />}
  </div>;
}

const none: Pictures = new Map();

/** The pages as they look today. Choosing still works without them, so a failure stays quiet. */
function usePictures(projectId: string, post: Post, wanted: boolean) {
  const [pictures, show] = useState(none);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      const { screens } = await post({ action: "screens", projectId }, signal).catch(() => ({ screens: [] })) as { screens: Screen[] };
      if (!signal.aborted) show(new Map(screens.map(it => [it.route, it.image])));
    });
    return () => controller.abort();
  }, [projectId, post, wanted]);
  return pictures;
}

export function Workshop({ ownerId, query, post, ...session }: { ownerId: string; query: string; post: Post } & Session) {
  const params = new URLSearchParams(query);
  const [visit, go] = useState(() => visitIn(params));
  const { projectId } = visit;
  const designId = params.get("designId");
  const [design, open] = useState<DesignInfo | undefined>(designId ? { designId } : undefined);
  const initial = useRef<object | undefined>(undefined);
  const pictures = usePictures(projectId, post, !design);
  if (design) return <Design {...design} {...session} {...{ ownerId, visit, post, initial }} />;
  return <main className={styles.stage}>
    <div className={styles.picker}>
      <ProjectNav visit={visit} />
      <Picker {...{ ownerId, projectId, post, params, pictures }} onBuilt={({ initial: saved, ...built }, from) => {
        // Replace the consent link so reload always returns to the saved design.
        window.history.replaceState(null, "", pathFrom(from, { designId: built.designId }));
        reportEditor();
        go(from);
        initial.current = saved;
        // Without its page, this is the design they saved earlier.
        open({ ...built, fresh: !!saved });
      }} />
    </div>
  </main>;
}
