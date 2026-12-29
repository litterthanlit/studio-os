"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { LoaderCircle, Component, Check, ChevronRight } from "lucide-react";
import { chatHost, type SyncReply } from "@/lib/editor/chat";
import { chatCodeHost, type ChatCodeHost } from "@/lib/editor/chat-code";
import { component } from "@/lib/editor/component";
import type { EditorDoc } from "@/lib/editor/document";
import type { EditorLoad } from "@/lib/editor/host";
import type { Candidate, Catalog, ReopenConflict } from "@/lib/editor/cloud/session";
import { ownerDraft, type DraftWarning } from "@/lib/editor/cloud/draft";
import { CodeEditor } from "@/prototypes/matter-editor/CodeEditor";
import { Values, readValues, type Given } from "./Values";
import { signIn } from "./request";
import styles from "./workshop.module.css";

type Post = (input: object) => Promise<object>;
type Built = { designId: string; conflict?: ReopenConflict; initial?: object };
type Props = { projectId: string; post: Post };
// The signed-in page can fetch this on demand. The single-file chat already includes it.
const loadInspector = async () => (await import("@/prototypes/matter-editor/FullInspector")).FullInspector;
const reason = (error: unknown) => error instanceof Error ? error.message : "Couldn’t open this component.";

export function Status({ children }: { children: ReactNode }) {
  return <div className={styles.stage}><div className={styles.status} role="status">{children}</div></div>;
}

function SignIn() {
  return <a href={"/auth/login?next=" + encodeURIComponent("/cloud/editor" + window.location.search)}>Sign in again</a>;
}

function OmittedFiles({ paths }: { paths: string[] }) {
  return <ul className={styles.files} aria-label="Files left out of the sandbox" tabIndex={0}>
    {paths.map(path => <li key={path}><bdi>{path}</bdi></li>)}
  </ul>;
}

function Design({ ownerId, projectId, designId, post, conflict, initial }: Props & {
  ownerId: string; designId: string; conflict?: ReopenConflict; initial: RefObject<object | undefined>;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<{ host: ChatCodeHost; opened: EditorLoad<EditorDoc> & { conflict?: ReopenConflict } }>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [problem, report] = useState("");
  const [warning, warn] = useState<DraftWarning>();
  const [omitted, exclude] = useState<string[]>([]);
  const [saving, wait] = useState(false);
  useEffect(() => {
    let closed = false;
    const call = async (action: string, args: object) => {
      try {
        const reply = await post({ ...args, projectId, designId, action });
        if (!closed && action === "sync") report("");
        if (!closed && "omitted" in reply && Array.isArray(reply.omitted)) exclude(reply.omitted);
        if (action === "page" && "conflict" in reply) {
          const issue = reply.conflict as ReopenConflict;
          throw Object.assign(new Error(issue.message), { conflict: issue });
        }
        return reply;
      } catch (e) {
        if (!closed && (action === "sync" || reason(e) === signIn)) report(reason(e));
        throw e;
      }
    };
    const host = chatCodeHost(chatHost<EditorDoc>({
      document: { designId, title: "Component", changes: component.changes, property: component.property, strip: d => d, fill: d => d },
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
    }, { reviewOnly: true });

    void host.load().then(opened => {
      if (!closed) {
        initial.current = undefined;
        setView({ host, opened: { ...opened, conflict } });
      }
    }).catch(err => {
      host.close();
      if (!closed) {
        initial.current = undefined;
        setError(reason(err));
      }
    });
    return () => { closed = true; host.close(); };
  }, [ownerId, projectId, designId, post, conflict, initial, attempt]);

  if (error) return <Status><p role="alert">{error}</p>
    {error === signIn && <SignIn />}{" "}
    <button onClick={() => { setError(""); retry(n => n + 1); }}>Retry opening</button>{" "}
    <a href={"?projectId=" + encodeURIComponent(projectId)}>Choose a component</a>
  </Status>;
  if (!view) return <Status>Opening your saved design…</Status>;
  return <div className={styles.editor} data-component-editor="">
    <div id="app" ref={setRoot}>
      {root && <CodeEditor {...view} root={root} loadInspector={loadInspector} />}
    </div>
    {(problem || warning) && <div role="alert" className={styles.warning}>
      {problem && <div>Not saved yet. {problem} {problem === signIn && <SignIn />}{" "}
        <button disabled={saving} onClick={async () => {
          wait(true);
          try { await view.host.retry(); } finally { wait(false); }
        }}>{saving ? "Retrying…" : "Retry saving"}</button>
      </div>}
      {warning && <div>{warning.message}
        {warning.pending && <details><summary>Unsaved values</summary><pre>{warning.pending}</pre></details>}
      </div>}
    </div>}
    {!!omitted.length && !problem && !warning && <div className={styles.warning} role="status">
      <details>
        <summary>Left out of the sandbox ({omitted.length})</summary>
        <OmittedFiles paths={omitted} />
        <button onClick={() => exclude([])}>Dismiss</button>
      </details>
    </div>}
  </div>;
}

/** The values in an agent's link. The owner sees them, and can change them, before anything runs. */
function suggested(text: string | null): Given {
  try {
    const it: unknown = JSON.parse(text ?? "{}");
    return it && typeof it === "object" && !Array.isArray(it) ? it as Given : {};
  } catch { return {}; }
}

export function Workshop({ ownerId, query, post }: { ownerId: string; query: string; post: Post }) {
  const params = new URLSearchParams(query);
  const projectId = params.get("projectId")!;
  const [{ designId, conflict }, open] = useState<{ designId: string | null; conflict?: ReopenConflict }>({ designId: params.get("designId") });
  const initial = useRef<object | undefined>(undefined);
  if (designId) return <Design {...{ ownerId, projectId, designId, post, conflict, initial }} />;
  return <Chooser projectId={projectId} post={post} params={params} onBuilt={built => {
    // Replace the consent link so reload always returns to the saved design.
    window.history.replaceState(null, "", "/cloud/editor?" + new URLSearchParams({ projectId, designId: built.designId }));
    initial.current = built.initial;
    open({ designId: built.designId, conflict: built.conflict });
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
  const building = useRef(false);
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
    if (!selected || busy || building.current) return;
    building.current = true;
    wait("build");
    report("");
    try {
      const { pin, file, name, props } = selected;
      const result = await post({ action: "build", projectId, pin, entry: { file, name },
        props: readValues(form, props, givenTo(selected)), ...(params.has("fresh") ? { fresh: true } : {}) }) as Built;
      onBuilt(result);
    } catch (e) { report(reason(e)); wait(null); }
    finally { building.current = false; }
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
        <button disabled={!!busy}>{error && !catalog ? "Retry search" : "Find"}</button>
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
        {!!catalog.omitted?.length && <div className={styles.omitted}>
          <strong>Left out of the sandbox</strong>
          <p>These files may contain credentials. Check the rest of the app for secrets before running it.</p>
          <OmittedFiles paths={catalog.omitted} />
        </div>}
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
            {busy === "build" ? <><LoaderCircle size={16} /> Building your component…</> : error ? "Retry build" : "Run & share in Studio"}
          </button>
        </form>}
      </>}
      {error && <p role="alert">{error} {error === signIn && <SignIn />}</p>}
    </section>
  </div>;
}
