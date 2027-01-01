import { navigateEditor } from "./CanvasBridge";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, History, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { StudioButton } from "@/components/ui/studio-button";
import { changedSelection } from "@/lib/editor/cloud/owner-errors";
import { pageFor, pagePath, pageRoute, pageTitle } from "@/lib/editor/cloud/pages";
import { targets } from "@/lib/editor/cloud/search";
import type { Candidate, Catalog, Recent } from "@/lib/editor/cloud/session";
import { relativeProjectTime } from "@/lib/studio-projects";
import { Opening, Picture, type Pictures } from "./Pages";
import { ownerReason } from "./request";
import { Values, readValues, type Given } from "./Values";
import { agree, hasAgreed, hasStopped, pathFrom, takeEdit, visitIn, visitTo, type Visit } from "./visit";
import type { Built, Post } from "./Workshop";
import styles from "./workshop.module.css";

type Props = { ownerId: string; projectId: string; post: Post; params: URLSearchParams; pictures: Pictures; onBuilt(built: Built, from: Visit): void };

function title({ file, name, label, route }: Pick<Candidate, "file" | "name" | "label" | "route">) {
  return route ? pageTitle(route) : label ?? (name === "default" ? file.split("/").pop()!.replace(/\.[jt]sx$/, "") : name);
}

/** The values in an agent's link. The owner sees them, and can change them, before anything runs. */
function suggested(text: string | null): Given {
  try {
    const it: unknown = JSON.parse(text ?? "{}");
    return it && typeof it === "object" && !Array.isArray(it) ? it as Given : {};
  } catch { return {}; }
}

/** Resolve the original match once. A later search might omit the static
 * page that won, leaving only a dynamic route matching the same path. */
type Destination = { returnToPage(route?: string): Visit };

const focus = (el: HTMLElement | null) => el?.focus();
const toView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });
const previewLimits = "Pages behind sign-in open signed out. Live data may be missing.";

export function OmittedFiles({ paths }: { paths: string[] }) {
  return <ul className={styles.files} aria-label="Files left out" tabIndex={0}>
    {paths.map(path => <li key={path}><bdi>{path}</bdi></li>)}
  </ul>;
}

export function OmissionWarning({ paths }: { paths?: string[] }) {
  if (!paths?.length) return null;
  return <div className={styles.omitted}>
    <strong>Left out of the copy</strong>
    <p>These files may contain credentials. Check the rest of the app for secrets before running it.</p>
    <OmittedFiles paths={paths} />
  </div>;
}

function BuildWait({ page, canvas }: { page: boolean; canvas: boolean }) {
  const [slow, show] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => show(true), 15_000);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return <p role="status">
    Still waiting for the preview. You can choose {canvas ? "Back to canvas" : "Back to project"} now.{" "}
    {page ? "To check on it later, open this page again." : "If the preview finishes, you’ll find it in Recent."}
  </p>;
}

function Confirm({ chosen, listed, back, post, ownerId, projectId, onBuilt, params, pictures, pressed, returnToPage }: Props & Destination & {
  chosen: Candidate; listed: Catalog; back(refresh: boolean): void; pressed: boolean;
}) {
  const [{ catalog, selected }, show] = useState({ catalog: listed, selected: chosen });
  const { file, name, pin, props, route } = selected;
  const [given] = useState(() => file === params.get("file") && (!params.get("name") || name === params.get("name"))
    ? suggested(params.get("props")) : {});
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const [notice, tell] = useState("");
  const changed = error === changedSelection;
  const building = useRef(false);
  const form = useRef<HTMLFormElement>(null);

  async function run() {
    if (busy || building.current || !form.current || changed) return;
    building.current = true;
    setBusy(true);
    report("");
    tell("");
    try {
      const result = await post({ action: "build", projectId, pin, entry: { file, name },
        props: readValues(form.current, props, given), ...(params.has("fresh") ? { fresh: true } : {}) }) as Built | { moved: Catalog };
      if ("moved" in result) {
        show({ catalog: result.moved, selected: result.moved.candidates[0] });
        tell("This project has newer code. Check what runs, then open it.");
        return setBusy(false);
      }
      agree(ownerId, projectId, catalog);
      onBuilt({ ...result, omitted: catalog.omitted }, returnToPage(route));
    } catch (e) { report(ownerReason(e, "build")); setBusy(false); }
    finally { building.current = false; }
  }

  // They already agreed to run this exact code, and just asked for this page. Nothing is left to ask.
  const start = useEffectEvent(() => {
    if (pressed && !Object.keys(given).length && !props.some(prop => prop.required) && hasAgreed(ownerId, projectId, catalog)) void run();
  });
  useEffect(() => queueMicrotask(() => start()), []);

  return <div className={styles.box + " " + styles.confirm}>
    <button className={styles.back} onClick={() => back(changed || catalog !== listed)} disabled={busy}><ChevronLeft size={16} aria-hidden />Components</button>
    <div className={route ? styles.pageIntro : undefined}>
      {route && <Picture route={route} pictures={pictures} className={busy ? styles.working : undefined} />}
      <div>
        <h1 tabIndex={-1} ref={focus}>{title(selected)}</h1>
        <p className={styles.file}>{file}</p>
        <p className={styles.repo}>{catalog.repo}{catalog.root && " / " + catalog.root} · {catalog.commit.slice(0, 8)}</p>
      </div>
    </div>
    <form ref={form} onSubmit={event => { event.preventDefault(); void run(); }}>
      <Values props={props} given={given} disabled={busy} />
      <p>Studio runs a private copy of this app. Agents connected to this project can see {route ? "this page" : "this component"}, its code and your edits.</p>
      <p>Keep rebuilds a copy for review and saves a draft in Studio. Your repository stays unchanged.</p>
      <p>{previewLimits}{" "}<a href="/project-data" target="_blank" rel="noopener noreferrer">What Studio reads, runs and stores</a></p>
      {!!catalog.workspaces.length && <p>Included workspaces · {catalog.workspaces.join(", ")}</p>}
      {!!catalog.sharedFiles?.length && <p>Shared styles from outside the {catalog.root} folder · {catalog.sharedFiles.join(", ")}</p>}
      {!!catalog.prepare.length && <p>Preparation scripts · {catalog.prepare.map(script => "node " + script).join(", ")}</p>}
      <OmissionWarning paths={catalog.omitted} />
      <details><summary>What runs</summary><code>{catalog.install}</code>
        {catalog.next && <p>Studio installs its own pinned Vite and fonts separately with the same command. {route ? "It builds this page inside the app’s own layouts." : "It builds just this component, inside the app’s own providers."} The Next.js server, other routes and sign-in services stay off.</p>}
        <code>vite build</code>
        <p>Studio turns off network access before adding the app files and running {catalog.prepare.length ? "the app’s own scripts and Vite" : "Vite"}.</p>
      </details>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <BuildWait page={!!route} canvas={!!params.get("canvas")} />}
      {changed ? <StudioButton type="button" className={styles.run} onClick={() => back(true)}>Refresh components</StudioButton> :
      <StudioButton type="submit" className={styles.run} disabled={busy}>
        {busy ? <span role="status">Building {route ? title(selected) : "your component"}…</span> : error ? "Try again" : "Run and open"}
      </StudioButton>}
    </form>
  </div>;
}

/** Load saved designs independently. Reopening one doesn't need GitHub or another build. */
function useRecent(projectId: string, post: Post, fresh: boolean) {
  const [items, show] = useState<Recent[]>();
  const [error, report] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (fresh) return;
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
  }, [projectId, post, attempt, fresh]);
  return { items, error, again: () => { report(""); retry(attempt + 1); } };
}

function RecentList({ returnToPage, words, catalog, catalogFailed, shown, recent: { items, error, again } }: Destination & {
  words: string; catalog?: Catalog; catalogFailed: boolean; recent: ReturnType<typeof useRecent>;
  /** Designs a page picture above already opens. */
  shown: string[];
}) {
  if (error) return <p role={catalogFailed ? undefined : "alert"}>
    {error} <StudioButton variant="secondary" aria-label={catalogFailed ? undefined : "Try again to load recent components"}
      onClick={again}>{catalogFailed ? "Retry recent components" : "Try again"}</StudioButton>
  </p>;
  if (!items) return <p role="status">Looking for saved work…</p>;
  const matches = items.map(item => {
    const { label, route } = catalog?.candidates.find(c => c.file === item.file && c.name === item.name) ?? {};
    return { ...item, edited: new Date(item.updatedAt).toLocaleString(), label, route: route ?? item.route };
  }).filter(item => !shown.includes(item.designId) && targets(item, words));
  if (!matches.length) return null;
  return <section aria-labelledby="recent-title">
    <h2 id="recent-title">Recent</h2>
    <ul className={styles.list}>
      {matches.map(item => {
        const designs = matches.filter(other => other.file === item.file && other.name === item.name);
        const tied = designs.filter(other => other.edited === item.edited);
        const iso = new Date(item.updatedAt).toISOString();
        return <li key={item.designId}>
          <a className={styles.row} href={pathFrom(returnToPage(item.route ?? pageRoute(item.file)), { designId: item.designId })}>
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
  const { projectId, post, params, pictures } = props;
  const fresh = params.has("fresh");
  // The path of the screen they pressed Edit on. The code decides which page file that is.
  const [route, wanted] = useState(params.get("route"));
  const [original, remember] = useState(params.get("route"));
  const returnToPage = (page?: string) => visitTo(visitIn(params), page === original ? undefined : page);
  const [pressed, press] = useState(() => takeEdit(projectId, params.get("route")));
  const [missing, miss] = useState("");
  const [told, tell] = useState(0);
  const [partOf, wantedPart] = useState<Candidate>();
  const recent = useRecent(projectId, post, fresh);
  const file = params.get("file");
  const name = params.get("name");
  const initial = params.get("words") ?? file?.slice(0, 200) ?? "";
  const [words, search] = useState(initial);
  const [request, find] = useState<{ words: string; fromLink: boolean; route?: string }>({ words: initial, fromLink: true, route: route ?? undefined });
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
        const result = await post({ action: "catalog", projectId, words: request.words, ...(request.route ? { route: request.route } : {}) }, signal) as Catalog;
        if (signal.aborted) return;
        show(result);
        // Keep agent handoffs intact. Entering from the project always starts with the list.
        if (request.fromLink && initial && !request.route) {
          const exact = result.candidates.filter(c => !file || (c.file === file && (!name || name === c.name)));
          if (exact.length === 1 && !exact[0].problem) choose(exact[0]);
        }
      } catch (e) {
        if (!signal.aborted) report(ownerReason(e, "catalog"));
      } finally { if (!signal.aborted) wait(false); }
    });
    return () => controller.abort();
  }, [projectId, post, file, name, request, initial]);

  function requestCatalog(next: typeof request) {
    miss("");
    wantedPart(undefined);
    report("");
    wait(true);
    show(undefined);
    find(next);
  }
  function submit(text: string) {
    wanted(null);
    press(false);
    requestCatalog({ words: text, fromLink: false });
  }
  function clear() {
    search("");
    if (request.words || error) submit("");
    input.current?.focus();
  }

  /** Work already saved on a page comes back as it was. */
  const savedOn = (page: Candidate) => fresh ? undefined : recent.items?.find(it => it.file === page.file && it.name === page.name);
  /** What to expect of a page, in the few words a card has room for. */
  function about(route: string, page?: Candidate) {
    const saved = page && savedOn(page);
    return saved && hasStopped(saved.designId) ? "Didn’t open last time" : saved?.edited ? "Continue editing" : page?.note ?? pagePath(route);
  }
  /** A page that can't open leads to the parts of it that can. */
  function explain(route: string, page?: Candidate) {
    wantedPart(page);
    tell(told + 1);
    miss(page?.problem ? partsOf(page).length ? pageTitle(route) + " gets its content from your server, so Studio can’t show all of it yet. You can edit these parts of it."
      : pageTitle(route) + " can’t open here yet. " + page.problem + " Choose another page or component."
      : "Studio couldn’t find the code that draws " + pagePath(route) + ". Choose another page or a part of one.");
  }
  function open(it: Candidate) {
    const saved = it.route && savedOn(it);
    if (saved) return navigateEditor(pathFrom(returnToPage(it.route), { designId: saved.designId }));
    press(true);
    // Until the saved work is known, a page waits for it like one opened from the canvas.
    if (it.route && !fresh && !recent.items) {
      miss("");
      if (recent.error) recent.again();
      return wanted(it.route);
    }
    choose(it);
  }
  const pages = catalog?.candidates.filter(c => c.route) ?? [];
  const partsOf = (page?: Candidate) => catalog?.candidates.filter(c => !c.problem && page?.parts?.includes(c.pin)) ?? [];
  const arrive = useEffectEvent(() => {
    if (!route || !catalog || (!fresh && !recent.items)) return;
    // The full index can know about a closer page than the visible list does.
    const pin = route === request.route ? catalog.requestedPage : undefined;
    if (pin === null) {
      miss("Studio can’t open " + pagePath(route) + " here yet. Choose another page or component.");
      return wanted(null);
    }
    const page = pin === undefined ? pageFor(pages, route) : pages.find(page => page.pin === pin);
    if (!page || page.problem) {
      explain(route, page);
      return wanted(null);
    }
    const fromCanvas = route === params.get("route");
    if (fromCanvas) remember(page.route!);
    const saved = savedOn(page);
    if (saved) return location.replace(pathFrom(fromCanvas ? visitIn(params) : returnToPage(page.route), { designId: saved.designId }));
    choose(page);
    wanted(null);
  });
  useEffect(() => queueMicrotask(() => arrive()), [catalog, recent.items]);

  // Without the list of saved work, opening the page could hide edits already made to it. They can load it again below.
  if (route && !error && !recent.error) return <Opening route={route} pictures={pictures}>Finding this page in your code…</Opening>;
  if (selected && catalog) return <Confirm {...props} returnToPage={returnToPage} chosen={selected} listed={catalog} pressed={pressed} back={refresh => {
    returnTo.current = selected.pin;
    choose(undefined);
    if (refresh) submit(words);
  }} />;

  const matches = catalog?.candidates.filter(c => targets(c, words))
    .sort((a, b) => Number(!!a.problem) - Number(!!b.problem)) ?? [];
  const partial = !!catalog && (catalog.more || !!request.words) && words !== request.words;
  const shown = matches.filter(c => c.route && !c.problem);
  // The pictures come before the code is read, so there is something to choose from at once.
  const cards: { route: string; page?: Candidate }[] = catalog ? shown.map(page => ({ route: page.route!, page }))
    : error ? [] : [...pictures.keys()].filter(path => (pageTitle(path) + path).toLowerCase().includes(words.trim().toLowerCase())).map(route => ({ route }));
  const closed = matches.filter(c => c.route && c.problem);
  const parts = matches.filter(c => !c.route);
  const design = (page: Candidate) => {
    const saved = savedOn(page);
    return saved && !hasStopped(saved.designId) ? { projectId, post, design: saved } : undefined;
  };
  const refocus = (c: Candidate) => (el: HTMLElement | null) => {
    if (el && returnTo.current === c.pin) {
      returnTo.current = null;
      el.focus();
    }
  };
  return <section className={styles.box} aria-labelledby="component-title">
    <h1 id="component-title">What do you want to edit?</h1>
    <p>{previewLimits}</p>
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
    {missing && <p key={told} ref={toView} role="alert" className={styles.missing} data-parts={!!partsOf(partOf).length || undefined}><CircleAlert size={16} aria-hidden />{missing}</p>}
    {missing && !!partsOf(partOf).length && <ul className={styles.list} aria-label={"Parts of " + pageTitle(partOf!.route!)}>
      {partsOf(partOf).map(c => <li key={c.pin}>
        <button type="button" className={styles.row} ref={refocus(c)} onClick={() => open(c)}>
          <span>{title(c)}<small>{c.file}</small></span><ChevronRight size={16} aria-hidden />
        </button>
      </li>)}
    </ul>}
    {!!(cards.length + closed.length) && <section aria-labelledby="pages-title">
      <h2 id="pages-title">Pages</h2>
      <ul className={styles.pages}>
        {cards.map(({ route, page }) => <li key={route}>
          <button type="button" ref={page && refocus(page)} onClick={() => {
            if (page) return open(page);
            miss("");
            press(true);
            wanted(route);
            // The first results may contain only a broader dynamic
            // match. Ask for the clicked path before deciding what to run.
            requestCatalog({ words: "", fromLink: false, route });
          }}>
            <Picture route={route} pictures={pictures} saved={page && design(page)} />
            <span>{pageTitle(route)}<small>{about(route, page)}</small></span>
          </button>
        </li>)}
        {closed.map(page => {
          const available = !!partsOf(page).length;
          const body = <>
            <Picture route={page.route!} pictures={pictures} />
            <span>{pageTitle(page.route!)}<small>{page.problem}{available ? " You can edit parts of it." : " Choose another page or component."}</small></span>
          </>;
          return <li key={page.pin} className={styles.shut}>
            {available ? <button type="button" onClick={() => explain(page.route!, page)}>{body}</button> : <div>{body}</div>}
          </li>;
        })}
      </ul>
    </section>}
    {!fresh && <RecentList {...{ returnToPage, words, catalog, recent }} catalogFailed={!!error}
      shown={cards.flatMap(({ page }) => (page && savedOn(page)?.designId) || [])} />}
    <section aria-labelledby="repo-title">
      <h2 id="repo-title">All components</h2>
      {busy && <p role="status">Finding components…</p>}
      {error && <div role="alert">
        <p>{error}</p>
        <StudioButton variant="secondary" aria-label="Try again to load all components" onClick={() => route ? requestCatalog({ ...request, route, fromLink: false }) : submit(words)}>Try again</StudioButton>
      </div>}
      {catalog && <>
        <ul className={styles.list}>
          {parts.map(c => <li key={c.pin}>
            <button type="button" className={styles.row} ref={refocus(c)}
              aria-disabled={!!c.problem} onClick={() => { if (!c.problem) open(c); }}>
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
              : <p>No components found. Check the app folder in your project or choose another app.</p>
            : catalog.more ? <p>Showing the first 60. Search to narrow the list.</p>
            : <span className="sr-only">{matches.length} {matches.length === 1 ? "component" : "components"} found</span>}
        </div>}
      </>}
    </section>
  </section>;
}
