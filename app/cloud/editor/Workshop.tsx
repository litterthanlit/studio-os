"use client";

import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowLeft, Component } from "lucide-react";
import { chatHost, type SyncReply } from "@/lib/editor/chat";
import { chatCodeHost, type ChatCodeHost } from "@/lib/editor/chat-code";
import { component } from "@/lib/editor/component";
import type { EditorDoc } from "@/lib/editor/document";
import type { EditorLoad } from "@/lib/editor/host";
import { editorPath, projectAnchor } from "@/lib/editor/cloud/link";
import { CodeEditor } from "@/prototypes/matter-editor/CodeEditor";
import { Picker } from "./Picker";
import styles from "./workshop.module.css";

export type Post = (input: { action: string; [key: string]: unknown }, signal?: AbortSignal) => Promise<object>;
/** `note` names the edits that no longer have a place in the code. */
export type Built = { designId: string; note?: string };
type Props = { projectId: string; post: Post };
type Session = { onOpened?(): void; notice?: "signin" | "account" | "retry" };

export function Status({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return <main className={styles.stage}>
    <div className={styles.status} role={alert ? "alert" : "status"}>{children}</div>
  </main>;
}

function ProjectNav({ projectId, host, notice }: { projectId: string; host?: ChatCodeHost; notice?: Session["notice"] }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  useEffect(() => host?.onStatus(status => {
    setOffline(status === "offline");
    if (status === "saved") setError("");
  }), [host]);
  async function save(target?: string) {
    if (!host || saving) return;
    setSaving(true);
    setError("");
    try {
      const doc = host.current();
      if (doc) await host.settle(doc);
      if (target) location.assign(target);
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
    <a href={"/home#" + projectAnchor(projectId)} onClick={leave}><ArrowLeft size={16} aria-hidden />Back to project</a>
    {host && <a href={editorPath(projectId)} onClick={leave}><Component size={16} aria-hidden />Components</a>}
    {saving && <span role="status">Saving…</span>}
    {notice === "signin" || notice === "account" ? <span role="alert" className={styles.notice}>
      {notice === "account" ? "Use the account that opened this design." : "Keep this tab open while you sign in."}
      <a href="/auth/login?next=/home" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">Sign in</a>
    </span> : notice === "retry" || offline ? <span role="alert" className={styles.notice}>
      {error || (notice === "retry" ? "Studio couldn’t confirm access." : "Studio is trying to save your edits.")}
      <button disabled={saving} onClick={() => void save()}>Try again</button>
    </span> : error && <span role="alert">{error}</span>}
  </nav>;
}

function Design({ projectId, designId, post, note, onOpened, notice }: Props & Built & Session) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<{ host: ChatCodeHost; opened: EditorLoad<EditorDoc> }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let closed = false;
    const call = (action: string, args: object) => post({ ...args, projectId, designId, action });
    const host = chatCodeHost(chatHost<EditorDoc>({
      document: { designId, title: "Component", changes: component.changes, property: component.property, strip: d => d, fill: d => d },
      dark: () => document.documentElement.dataset.theme === "dark",
      link: {
        sync: args => call("sync", args) as Promise<SyncReply>,
        ask: async () => false,
        tell() {},
      },
    }), (tool, args) => call(tool === "app_load_design" ? "page" : "keep", args), { reviewOnly: true });

    void host.load().then(opened => {
      if (closed) return;
      onOpened?.();
      setView({ host, opened: note ? { ...opened, note } : opened });
    }).catch(err => {
      host.close();
      if (!closed) setError(err.message || "Try opening it again.");
    });
    return () => { closed = true; host.close(); };
  }, [projectId, designId, post, note, onOpened]);

  if (error) return <Status alert>
    <h1>Couldn’t open this design</h1>
    <p>{error}</p>
    <a href={editorPath(projectId, { designId })}>Try again</a>
    <a href={editorPath(projectId)}>Choose a component</a>
    <ProjectNav projectId={projectId} />
  </Status>;
  if (!view) return <Status>Opening your saved design…<ProjectNav projectId={projectId} /></Status>;
  return <div className={styles.editor}>
    <ProjectNav projectId={projectId} host={view.host} notice={notice} />
    <div className={styles.frame} data-component-editor="" hidden={notice === "account"}>
      <div id="app" ref={setRoot}>
        {root && <CodeEditor {...view} root={root} />}
      </div>
    </div>
  </div>;
}

export function Workshop({ query, post, onOpened, notice }: { query: string; post: Post } & Session) {
  const params = new URLSearchParams(query);
  const projectId = params.get("projectId")!;
  const [{ designId, note }, open] = useState<{ designId: string | null; note?: string }>({ designId: params.get("designId") });
  if (designId) return <Design {...{ projectId, designId, post, note, onOpened, notice }} />;
  return <main className={styles.stage}>
    <div className={styles.picker}>
      <ProjectNav projectId={projectId} />
      <Picker projectId={projectId} post={post} params={params} onBuilt={built => {
        // Replace the consent link so reload always returns to the saved design.
        window.history.replaceState(null, "", editorPath(projectId, { designId: built.designId }));
        open(built);
      }} />
    </div>
  </main>;
}
