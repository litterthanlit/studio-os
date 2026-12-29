"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { LoaderCircle, Component, Check, ChevronRight } from "lucide-react";
import { chatHost, type SyncReply } from "@/lib/editor/chat";
import { chatCodeHost, type ChatCodeHost } from "@/lib/editor/chat-code";
import { component } from "@/lib/editor/component";
import type { EditorDoc } from "@/lib/editor/document";
import type { EditorLoad } from "@/lib/editor/host";
import type { Candidate, Catalog } from "@/lib/editor/cloud/session";
import { CodeEditor } from "@/prototypes/matter-editor/CodeEditor";
import { Values, readValues, type Given } from "./Values";
import styles from "./workshop.module.css";

type Post = (input: object) => Promise<object>;
/** `note` names the edits that no longer have a place in the code. */
type Built = { designId: string; note?: string; initial?: object };
type Props = { projectId: string; post: Post };
// The signed-in page can fetch this on demand. The single-file chat already includes it.
const loadInspector = async () => (await import("@/prototypes/matter-editor/FullInspector")).FullInspector;
const reason = (error: unknown) => error instanceof Error ? error.message : "Couldn’t open this component.";

export function Status({ children }: { children: ReactNode }) {
  return <div className={styles.stage}><div className={styles.status} role="status">{children}</div></div>;
}

function Design({ projectId, designId, post, note, initial }: Props & { designId: string; note?: string; initial: RefObject<object | undefined> }) {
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
    }), (tool, args) => {
      if (tool === "app_load_design" && initial.current && !Object.keys(args).length) return Promise.resolve(initial.current);
      return call(tool === "app_load_design" ? "page" : "keep", args);
    }, { reviewOnly: true });

    void host.load().then(opened => {
      if (!closed) {
        initial.current = undefined;
        setView({ host, opened: note ? { ...opened, note } : opened });
      }
    }).catch(err => {
      host.close();
      if (!closed) setError(reason(err));
    });
    return () => { closed = true; host.close(); };
  }, [projectId, designId, post, note, initial]);

  if (error) return <Status>{error} <a href={"?projectId=" + encodeURIComponent(projectId)}>Choose a component</a></Status>;
  if (!view) return <Status>Opening your saved design…</Status>;
  return <div className={styles.editor} data-component-editor="">
    <div id="app" ref={setRoot}>
      {root && <CodeEditor {...view} root={root} loadInspector={loadInspector} />}
    </div>
  </div>;
}

/** The values in an agent's link. The owner sees them, and can change them, before anything runs. */
function suggested(text: string | null): Given {
  try {
    const it: unknown = JSON.parse(text ?? "{}");
    return it && typeof it === "object" && !Array.isArray(it) ? it as Given : {};
  } catch { return {}; }
}

export function Workshop({ query, post }: { query: string; post: Post }) {
  const params = new URLSearchParams(query);
  const projectId = params.get("projectId")!;
  const [{ designId, note }, open] = useState<{ designId: string | null; note?: string }>({ designId: params.get("designId") });
  const initial = useRef<object | undefined>(undefined);
  if (designId) return <Design {...{ projectId, designId, post, note, initial }} />;
  return <Chooser projectId={projectId} post={post} params={params} onBuilt={built => {
    // Replace the consent link so reload always returns to the saved design.
    window.history.replaceState(null, "", "/cloud/editor?" + new URLSearchParams({ projectId, designId: built.designId }));
    initial.current = built.initial;
    open({ designId: built.designId, note: built.note });
  }} />;
}

function Chooser({ projectId, post, params, onBuilt }: Props & { params: URLSearchParams; onBuilt(built: Built): void }) {
  const file = params.get("file");
  const name = params.get("name");
  const [given] = useState(() => suggested(params.get("props")));
  const givenTo = (it: Candidate) => it.file === file && (!name || name === it.name) ? given : {};
  const [words, search] = useState(params.get("words") ?? file ?? "");
  const [catalog, show] = useState<Catalog>();
  const [selected, choose] = useState<Candidate>();
  const [error, report] = useState("");
  const [busy, wait] = useState<"search" | "build" | null>("search");
  const find = useCallback(async (words: string, signal?: AbortSignal) => {
    try {
      const result = await post({ action: "catalog", projectId, words }) as Catalog;
      if (signal?.aborted) return;
      show(result);
      const exact = result.candidates.filter(c => c.file === file && (!name || name === c.name));
      if (exact.length === 1) choose(exact[0]);
      else if (!file && result.candidates.length === 1) choose(result.candidates[0]);
    } catch (e) {
      if (!signal?.aborted) { show(undefined); report(reason(e)); }
    } finally { if (!signal?.aborted) wait(null); }
  }, [projectId, post, file, name]);
  const initial = params.get("words") ?? file ?? "";
  useEffect(() => {
    const controller = new AbortController();
    // A strict-mode remount can cancel the first search before it reads the repository.
    queueMicrotask(() => { if (!controller.signal.aborted) void find(initial, controller.signal); });
    return () => controller.abort();
  }, [find, initial]);

  async function run(form: HTMLFormElement) {
    if (!selected || busy) return;
    wait("build");
    report("");
    try {
      const { pin, file, name, props } = selected;
      const result = await post({ action: "build", projectId, pin, entry: { file, name },
        props: readValues(form, props, givenTo(selected)), ...(params.has("fresh") ? { fresh: true } : {}) }) as Built;
      onBuilt(result);
    } catch (e) { report(reason(e)); wait(null); }
  }

  return <div className={styles.stage}>
    <section className={styles.box} aria-labelledby="component-title">
      <header><Component size={18} aria-hidden /> Studio OS</header>
      <h1 id="component-title">Open a component</h1>
      {catalog && <p className={styles.repo}>{catalog.repo}{catalog.root && " / " + catalog.root} · {catalog.commit.slice(0, 8)}</p>}
      <form className={styles.search} onSubmit={event => {
        event.preventDefault();
        if (busy) return;
        report("");
        wait("search");
        choose(undefined);
        void find(words);
      }}>
        <input aria-label="Find a component" value={words} placeholder="Search by name" maxLength={200} disabled={!!busy}
          onChange={event => { search(event.target.value); choose(undefined); show(undefined); report(""); }} />
        <button disabled={!!busy}>Find</button>
      </form>
      {busy === "search" ? <p role="status">Finding components…</p> : catalog && <>
        {!catalog.candidates.length ? <p>No matching JSX or TSX exports. Clear the search to see other components.</p> :
          <div className={styles.list}>
            {catalog.candidates.map(c => <button key={c.pin} aria-pressed={selected?.pin === c.pin}
              disabled={!!busy} onClick={() => choose(c)}>
              <span>{c.name === "default" ? c.file.split("/").pop()?.replace(/\.[jt]sx$/, "") : c.name}
                <small>{c.file} · {c.name}</small></span>
              {selected?.pin === c.pin ? <Check size={18} /> : <ChevronRight size={16} />}
            </button>)}
          </div>}
        {catalog.more && <p>Showing the first 60. Search to narrow the list.</p>}
        {selected?.problem && <p role="alert">{selected.problem}</p>}
        {selected && !selected.problem && <form key={selected.pin} className={styles.chosen} onSubmit={event => { event.preventDefault(); void run(event.currentTarget); }}>
          <Values props={selected.props} given={givenTo(selected)} disabled={!!busy} />
          <p>Studio runs this app in an isolated sandbox. Agents with access to this project can see the running component, its bundled code and your edits.</p>
          {!!catalog.workspaces.length && <p>Included workspaces · {catalog.workspaces.join(", ")}</p>}
          <details><summary>What runs</summary><code>{catalog.install}</code>
            {catalog.next && <p>Studio installs its own pinned Vite and fonts separately with the same command. It builds just this component. The Next.js server, routes and sign-in services stay off.</p>}
            {catalog.prepare.map(script => <code key={script}>node {script}</code>)}
            <code>vite build</code>
            <p>Studio turns off network access before adding the app files and running {catalog.prepare.length ? "the app’s own scripts and Vite" : "Vite"}. Keep rebuilds a copy for review. Your repository stays unchanged.</p>
          </details>
          <button className={styles.run} disabled={!!busy}>
            {busy === "build" ? <><LoaderCircle size={16} /> Building your component…</> : "Run & share in Studio"}
          </button>
        </form>}
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
  </div>;
}
