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

export type Post = (input: object, signal?: AbortSignal) => Promise<object>;
/** `note` names the edits that no longer have a place in the code. */
export type Built = { designId: string; note?: string };
type Props = { projectId: string; post: Post };

export function Status({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return <main className={styles.stage}>
    <div className={styles.status} role={alert ? "alert" : "status"}>{children}</div>
  </main>;
}

function ProjectNav({ projectId, host }: { projectId: string; host?: ChatCodeHost }) {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  async function leave(event: MouseEvent<HTMLAnchorElement>) {
    if (!host || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (leaving) return;
    const target = event.currentTarget.href;
    setLeaving(true);
    setError("");
    try {
      const doc = host.current();
      if (doc) await host.settle(doc);
      location.assign(target);
    } catch {
      setLeaving(false);
      setError("Your edits haven’t saved yet. Check your connection and try again.");
    }
  }
  return <nav className={styles.nav} aria-label="Studio">
    <a href={"/home#" + projectAnchor(projectId)} onClick={leave}><ArrowLeft size={16} aria-hidden />Back to project</a>
    {host && <a href={editorPath(projectId)} onClick={leave}><Component size={16} aria-hidden />Components</a>}
    {leaving && <span role="status">Saving…</span>}
    {error && <span role="alert">{error}</span>}
  </nav>;
}

function Design({ projectId, designId, post, note }: Props & Built) {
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
      if (!closed) setView({ host, opened: note ? { ...opened, note } : opened });
    }).catch(err => {
      host.close();
      if (!closed) setError(err.message || "Try opening it again.");
    });
    return () => { closed = true; host.close(); };
  }, [projectId, designId, post, note]);

  if (error) return <Status alert>
    <h1>Couldn’t open this design</h1>
    <p>{error}</p>
    <a href={editorPath(projectId, { designId })}>Try again</a>
    <a href={editorPath(projectId)}>Choose a component</a>
    <ProjectNav projectId={projectId} />
  </Status>;
  if (!view) return <Status>Opening your saved design…<ProjectNav projectId={projectId} /></Status>;
  return <div className={styles.editor}>
    <ProjectNav projectId={projectId} host={view.host} />
    <div className={styles.frame} data-component-editor="">
      <div id="app" ref={setRoot}>
        {root && <CodeEditor {...view} root={root} />}
      </div>
    </div>
  </div>;
}

export function Workshop({ query, post }: { query: string; post: Post }) {
  const params = new URLSearchParams(query);
  const projectId = params.get("projectId")!;
  const [{ designId, note }, open] = useState<{ designId: string | null; note?: string }>({ designId: params.get("designId") });
  if (designId) return <Design {...{ projectId, designId, post, note }} />;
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
