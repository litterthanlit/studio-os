import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, History, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { StudioButton } from "@/components/ui/studio-button";
import { editorPath } from "@/lib/editor/cloud/link";
import { targets } from "@/lib/editor/cloud/search";
import type { Candidate, Catalog, Recent } from "@/lib/editor/cloud/session";
import { relativeProjectTime } from "@/lib/studio-projects";
import { Values, readValues, type Given } from "./Values";
import type { Built, Post } from "./Workshop";
import styles from "./workshop.module.css";

type Props = { projectId: string; post: Post; params: URLSearchParams; onBuilt(built: Built): void };

function title({ file, name, label }: Pick<Candidate, "file" | "name" | "label">) {
  return label ?? (name === "default" ? file.split("/").pop()!.replace(/\.[jt]sx$/, "") : name);
}

function reason(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : "Couldn’t connect to Studio. Check your connection and try again.";
}

/** The values in an agent's link. The owner sees them, and can change them, before anything runs. */
function suggested(text: string | null): Given {
  try {
    const it: unknown = JSON.parse(text ?? "{}");
    return it && typeof it === "object" && !Array.isArray(it) ? it as Given : {};
  } catch { return {}; }
}

const focus = (el: HTMLElement | null) => el?.focus();

export function OmittedFiles({ paths }: { paths: string[] }) {
  return <ul className={styles.files} aria-label="Files left out of the sandbox" tabIndex={0}>
    {paths.map(path => <li key={path}><bdi>{path}</bdi></li>)}
  </ul>;
}

function Confirm({ selected, catalog, back, post, projectId, onBuilt, params }: Props & {
  selected: Candidate; catalog: Catalog; back(): void;
}) {
  const { file, name, pin, props } = selected;
  const [given] = useState(() => file === params.get("file") && (!params.get("name") || name === params.get("name"))
    ? suggested(params.get("props")) : {});
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const building = useRef(false);

  async function run(form: HTMLFormElement) {
    if (busy || building.current) return;
    building.current = true;
    setBusy(true);
    report("");
    try {
      const result = await post({ action: "build", projectId, pin, entry: { file, name },
        props: readValues(form, props, given), ...(params.has("fresh") ? { fresh: true } : {}) }) as Built;
      onBuilt({ ...result, omitted: catalog.omitted });
    } catch (e) { report(reason(e)); setBusy(false); }
    finally { building.current = false; }
  }

  return <div className={styles.box}>
    <button className={styles.back} onClick={back} disabled={busy}><ChevronLeft size={16} aria-hidden />Components</button>
    <h1 tabIndex={-1} ref={focus}>{title(selected)}</h1>
    <p className={styles.file}>{file}</p>
    <p className={styles.repo}>{catalog.repo}{catalog.root && " / " + catalog.root} · {catalog.commit.slice(0, 8)}</p>
    <form onSubmit={event => { event.preventDefault(); void run(event.currentTarget); }}>
      <Values props={props} given={given} disabled={busy} />
      <p>Studio runs this app in an isolated sandbox. Agents with access to this project can see the running component, its bundled code and your edits.</p>
      {!!catalog.workspaces.length && <p>Included workspaces · {catalog.workspaces.join(", ")}</p>}
      {!!catalog.sharedFiles?.length && <p>Shared styles from outside the {catalog.root} folder · {catalog.sharedFiles.join(", ")}</p>}
      {!!catalog.prepare.length && <p>Preparation scripts · {catalog.prepare.map(script => "node " + script).join(", ")}</p>}
      {!!catalog.omitted?.length && <div className={styles.omitted}>
        <strong>Left out of the sandbox</strong>
        <p>These files may contain credentials. Check the rest of the app for secrets before running it.</p>
        <OmittedFiles paths={catalog.omitted} />
      </div>}
      <details><summary>What runs</summary><code>{catalog.install}</code>
        {catalog.next && <p>Studio installs its own pinned Vite and fonts separately with the same command. It builds just this component. The Next.js server, routes and sign-in services stay off.</p>}
        <code>vite build</code>
        <p>Studio turns off network access before adding the app files and running {catalog.prepare.length ? "the app’s own scripts and Vite" : "Vite"}. Keep rebuilds a copy for review. Your repository stays unchanged.</p>
      </details>
      {error && <p role="alert">{error}</p>}
      <StudioButton type="submit" className={styles.run} disabled={busy}>
        {busy ? <span role="status">Building your component…</span> : error ? "Retry build" : "Run & share in Studio"}
      </StudioButton>
    </form>
  </div>;
}

/** Load saved designs independently. Reopening one doesn't need GitHub or another build. */
function RecentList({ projectId, post, words, catalog, catalogFailed }: Pick<Props, "projectId" | "post"> & {
  words: string; catalog?: Catalog; catalogFailed: boolean;
}) {
  const [items, show] = useState<Recent[]>();
  const [error, report] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const { recent } = await post({ action: "recent", projectId }, signal) as { recent: Recent[] };
        if (!signal.aborted) show(recent);
      } catch {
        if (!signal.aborted) report("Couldn’t load your recent components.");
      }
    });
    return () => controller.abort();
  }, [projectId, post, attempt]);

  if (error) return <p role={catalogFailed ? undefined : "alert"}>
    {!catalogFailed && error} <StudioButton variant="secondary" aria-label={catalogFailed ? undefined : "Try again to load recent components"}
      onClick={() => { report(""); retry(attempt + 1); }}>{catalogFailed ? "Retry recent components" : "Try again"}</StudioButton>
  </p>;
  if (!items) return <p role="status">Looking for saved work…</p>;
  const matches = items.map(item => ({
    ...item, edited: new Date(item.updatedAt).toLocaleString(),
    label: catalog?.candidates.find(c => c.file === item.file && c.name === item.name)?.label,
  })).filter(item => targets(item, words));
  if (!matches.length) return null;
  return <section aria-labelledby="recent-title">
    <h2 id="recent-title">Recent</h2>
    <ul className={styles.list}>
      {matches.map(item => {
        const designs = matches.filter(other => other.file === item.file && other.name === item.name);
        const tied = designs.filter(other => other.edited === item.edited);
        const iso = new Date(item.updatedAt).toISOString();
        return <li key={item.designId}>
          <a className={styles.row} href={editorPath(projectId, { designId: item.designId })}>
            <History size={16} aria-hidden />
            <span>{title(item)}<small>{item.file}</small>
              {designs.length > 1 && <small>Edited <time dateTime={iso}>{item.edited}</time></small>}
            </span>
            <span className={styles.reopen}>Reopen
              {designs.length === 1 && <small>{relativeProjectTime(iso)}</small>}
              {tied.length > 1 && <small>{tied.indexOf(item) + 1} of {tied.length}</small>}
            </span>
          </a>
        </li>;
      })}
    </ul>
  </section>;
}

export function Picker(props: Props) {
  const { projectId, post, params } = props;
  const file = params.get("file");
  const name = params.get("name");
  const initial = params.get("words") ?? file?.slice(0, 200) ?? "";
  const [words, search] = useState(initial);
  const [request, find] = useState({ words: initial, fromLink: true });
  const [catalog, show] = useState<Catalog>();
  const [selected, choose] = useState<Candidate>();
  const returnTo = useRef<string | null>(null);
  const [error, report] = useState("");
  const [busy, wait] = useState(true);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const result = await post({ action: "catalog", projectId, words: request.words }, signal) as Catalog;
        if (signal.aborted) return;
        show(result);
        // Keep agent handoffs intact. Entering from the project always starts with the list.
        if (request.fromLink && initial) {
          const exact = result.candidates.filter(c => !file || (c.file === file && (!name || name === c.name)));
          if (exact.length === 1 && !exact[0].problem) choose(exact[0]);
        }
      } catch (e) {
        if (!signal.aborted) report(reason(e));
      } finally { if (!signal.aborted) wait(false); }
    });
    return () => controller.abort();
  }, [projectId, post, file, name, request, initial]);

  function submit(text: string) {
    report("");
    wait(true);
    show(undefined);
    find({ words: text, fromLink: false });
  }
  function clear() {
    search("");
    if (request.words || error) submit("");
    input.current?.focus();
  }

  if (selected && catalog) return <Confirm {...props} selected={selected} catalog={catalog} back={() => {
    returnTo.current = selected.pin;
    choose(undefined);
  }} />;

  const matches = catalog?.candidates.filter(c => targets(c, words))
    .sort((a, b) => Number(!!a.problem) - Number(!!b.problem)) ?? [];
  const partial = !!catalog && (catalog.more || !!request.words) && words !== request.words;
  return <section className={styles.box} aria-labelledby="component-title">
    <h1 id="component-title">Open a component</h1>
    {catalog && <p className={styles.repo}>{catalog.repo}{catalog.root && " / " + catalog.root} · {catalog.commit.slice(0, 8)}</p>}
    <form className={styles.search} role="search" onSubmit={event => { event.preventDefault(); submit(words); }}>
      <div>
        <Search size={16} aria-hidden />
        <Input ref={input} aria-label="Find a component by name or file path" value={words} placeholder="Name or file path" maxLength={200}
          onChange={event => event.target.value ? search(event.target.value) : clear()} />
        {!!words && <button type="button" aria-label="Clear search" onClick={clear}><X size={16} aria-hidden /></button>}
      </div>
      <StudioButton type="submit" disabled={busy}>Find</StudioButton>
    </form>
    {!params.has("fresh") && <RecentList {...{ projectId, post, words, catalog }} catalogFailed={!!error} />}
    <section aria-labelledby="repo-title">
      <h2 id="repo-title">All components</h2>
      {busy && <p role="status">Finding components…</p>}
      {error && <div role="alert">
        <p>{error}</p>
        <StudioButton variant="secondary" aria-label="Try again to load all components" onClick={() => submit(words)}>Try again</StudioButton>
      </div>}
      {catalog && <>
        <ul className={styles.list}>
          {matches.map(c => <li key={c.pin}>
            <button type="button" className={styles.row} ref={el => {
              if (el && returnTo.current === c.pin) {
                returnTo.current = null;
                el.focus();
              }
            }}
              aria-disabled={!!c.problem} onClick={() => { if (!c.problem) choose(c); }}>
              <span>{title(c)}<small>{c.file}</small>
                {c.problem && <small className={styles.problem}><CircleAlert size={14} aria-hidden />{c.problem}</small>}
              </span>
              {!c.problem && <ChevronRight size={16} aria-hidden />}
            </button>
          </li>)}
        </ul>
        {!busy && !error && <div role="status">
          {partial ? <p>Choose Find to search the whole project.</p> :
            matches.length === 0 ? words.trim()
              ? <p>No matching components. <button onClick={clear}>Clear search</button></p>
              : <p>No components found. Studio looks for exported React components in .jsx and .tsx files in this app folder.</p>
            : catalog.more ? <p>Showing the first 60. Search to narrow the list.</p>
            : <span className="sr-only">{matches.length} {matches.length === 1 ? "component" : "components"} found</span>}
        </div>}
      </>}
    </section>
  </section>;
}
