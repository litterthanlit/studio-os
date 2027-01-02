import { navigateEditor } from "./CanvasBridge";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronRight, CircleAlert, History, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { StudioButton } from "@/components/ui/studio-button";
import { COMPONENT_ONLY, editedPages, pageFor, pagePath, pageRoute, pageTitle, savedRoute } from "@/lib/editor/cloud/pages";
import { targets } from "@/lib/editor/cloud/search";
import type { Candidate, Catalog, Recent } from "@/lib/editor/cloud/session";
import { relativeProjectTime } from "@/lib/studio-projects";
import { title, type Choice, type Listed } from "./Opener";
import { Picture, type Pictures } from "./Pages";
import { ownerReason } from "./request";
import { hasStopped, pathFrom, visitTo, type Visit, type Wanted } from "./visit";
import type { Post } from "./Workshop";
import styles from "./workshop.module.css";

type Props = { visit: Visit; params: URLSearchParams; post: Post; pictures: Pictures;
  words: string; search(words: string): void;
  /** The list when it was just read. */
  listed?: Listed;
  /** Whether they have been further than the list, and the row they took, if it was one. */
  from?: string;
  onOpen(wanted: Wanted, chosen?: Choice): void };

const toView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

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

function RecentList({ returnToPage, words, catalog, catalogFailed, shown, recent: { items, error, again } }: {
  returnToPage(route?: string): Visit; words: string; catalog?: Catalog; catalogFailed: boolean; recent: ReturnType<typeof useRecent>;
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
        const page = savedRoute(item);
        return <li key={item.designId}>
          <a className={styles.row} href={pathFrom(returnToPage(item.route ?? pageRoute(item.file)), { ...(page && { route: page }), designId: item.designId })}>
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

export function Picker({ visit, params, post, pictures, words, search, listed, from, onOpen }: Props) {
  const { projectId } = visit;
  const fresh = params.has("fresh"), file = params.get("file");
  const returnToPage = (route?: string) => visitTo(visit, route === params.get("route") ? undefined : route);
  const recent = useRecent(projectId, post, fresh);
  const [request, find] = useState({ words, fromLink: from === undefined });
  const [catalog, show] = useState<Catalog | undefined>(listed?.catalog);
  /** A page that can't open, and how often they asked for it, so a screen reader hears why each time. */
  const [closed, explain] = useState(listed?.route === undefined ? undefined : { route: listed.route, page: listed.page, asked: 0 });
  const returnTo = useRef(from);
  const [error, report] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const busy = !catalog && !error;

  const arrive = useEffectEvent((found: Catalog) => {
    show(found);
    // An agent can name a file or some words. When one thing fits, there is nothing to choose.
    if (!request.fromLink || !request.words) return;
    const exact = found.candidates.filter(c => !file || c.file === file);
    if (exact.length === 1 && !exact[0].problem) open(exact[0], found, true);
  });
  useEffect(() => {
    if (catalog) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const found = await post({ action: "catalog", projectId, words: request.words }, signal) as Catalog;
        if (!signal.aborted) arrive(found);
      } catch (e) {
        if (!signal.aborted) report(ownerReason(e, "catalog"));
      }
    });
    return () => controller.abort();
  }, [projectId, post, request, catalog]);

  function submit(text: string) {
    explain(undefined);
    report("");
    show(undefined);
    find({ words: text, fromLink: false });
  }
  function clear() {
    search("");
    if (request.words || error) submit("");
    input.current?.focus();
  }

  /** Work already saved on a page comes back as it was. */
  const savedOn = (page: Candidate) => fresh ? undefined : recent.items?.find(it => it.file === page.file && it.name === page.name && it.route !== COMPONENT_ONLY);
  const app = catalog?.candidates.find(it => it.app), whole = app && savedOn(app), stops = hasStopped(whole?.designId ?? "");
  function open(it: Candidate, catalog: Catalog, only?: boolean) {
    const saved = it.route && savedOn(it);
    if (saved) return navigateEditor(pathFrom(returnToPage(it.route), { route: it.route!, designId: saved.designId }));
    // Without the Next.js router, a file's name only hints at its path. The whole app is asked for the paths that it has a picture of.
    const page = it.route && (catalog.next || (app && pictures.has(it.route) && !stops)) ? it.route : undefined;
    onOpen(page ? { route: page } : { file: it.file, name: it.name }, { catalog, it, only });
  }
  /** What to expect of a page, in the few words a card has room for. */
  function about(route: string, page?: Candidate) {
    const saved = page && savedOn(page);
    return saved && hasStopped(saved.designId) ? "Didn’t open last time" : design(route, page)?.edited ? "Continue editing" : page?.note ?? pagePath(route);
  }
  /** A page that can't open leads to the parts of it that can. */
  const partsOf = (page?: Candidate) => catalog?.candidates.filter(c => !c.problem && page?.parts?.includes(c.id)) ?? [];
  const why = closed && (!closed.page?.problem
    ? (catalog?.requestedPage === null ? "Studio can’t open " + pagePath(closed.route) + " here yet." : "Studio couldn’t find the code that draws " + pagePath(closed.route) + ".") + " Choose another page or component."
    : partsOf(closed.page).length ? pageTitle(closed.route) + " gets its content from your server, so Studio can’t show all of it yet. You can edit these parts of it."
    : pageTitle(closed.route) + " can’t open here yet. " + closed.page.problem + " Choose another page or component.");

  const matches = catalog?.candidates.filter(c => targets(c, words))
    .sort((a, b) => Number(!!a.problem) - Number(!!b.problem)) ?? [];
  const partial = !!catalog && (catalog.more || !!request.words) && words !== request.words;
  // The pictures come before the code is read, so there is something to choose from at once.
  const pictured = [...pictures.keys()].filter(path => (pageTitle(path) + path).toLowerCase().includes(words.trim().toLowerCase())).map(route => ({ route }));
  const pages: { route: string; page?: Candidate }[] = catalog ? [
    ...matches.filter(c => c.route && !c.problem).map(page => ({ route: page.route!, page })),
    // A whole app has a router, which knows pages that no file is named after.
    ...(app ? pictured.filter(({ route }) => !pageFor(catalog.candidates, route)) : []),
  ] : error ? [] : pictured;
  const parts = matches.filter(c => !c.route);
  /** What is saved of this page. The design of the whole app draws every page, and shows its changes on some. */
  function design(route: string, page?: Candidate) {
    const saved = page ? savedOn(page) : whole;
    if (!saved || hasStopped(saved.designId)) return;
    return { projectId, post, design: saved, ...(saved.app ? { at: route, edited: editedPages(saved).includes(route) } : { edited: !!saved.edited }) };
  }
  const refocus = (id?: string) => (el: HTMLElement | null) => {
    if (!el || !id || returnTo.current !== id) return;
    returnTo.current = undefined;
    el.focus();
  };
  const choose = (route: string, page?: Candidate) => page ? open(page, catalog!) : onOpen({ route });
  const row = (c: Candidate, small: string) => <li key={c.id}>
    <button type="button" className={styles.row} ref={refocus(c.id)} aria-disabled={!!c.problem && !partsOf(c).length} onClick={() => {
      if (!c.problem) open(c, catalog!);
      else if (partsOf(c).length) explain({ route: c.route!, page: c, asked: (closed?.asked ?? 0) + 1 });
    }}>
      <span>{title(c)}<small>{small}</small>
        {c.problem && <small className={styles.problem}><CircleAlert size={14} aria-hidden />{c.problem}{!!partsOf(c).length && " You can edit parts of it."}</small>}
      </span>
      {(!c.problem || !!partsOf(c).length) && <ChevronRight size={16} aria-hidden />}
    </button>
  </li>;
  // A page nobody has a picture of is a name in a list, never an empty frame.
  const seen = pages.filter(({ route, page }) => pictures.has(route) || design(route, page));
  const named = [...pages.filter(it => !seen.includes(it)).flatMap(({ page }) => page ?? []), ...matches.filter(c => c.route && c.problem)];

  return <section className={styles.box} aria-labelledby="component-title">
    <h1 id="component-title">What do you want to edit?</h1>
    <form className={styles.search} role="search" onSubmit={event => { event.preventDefault(); submit(words); }}>
      <div>
        <Search size={16} aria-hidden />
        <Input ref={input} aria-label="Find a page or component" value={words} placeholder="Find a page or component" maxLength={200}
          onChange={event => event.target.value ? search(event.target.value) : clear()} />
        {!!words && <button type="button" aria-label="Clear search" onClick={clear}><X size={16} aria-hidden /></button>}
      </div>
      {partial && <StudioButton type="submit">Find</StudioButton>}
    </form>
    {why && <p key={closed.asked} ref={toView} role="alert" className={styles.missing} data-parts={!!partsOf(closed.page).length || undefined}><CircleAlert size={16} aria-hidden />{why}</p>}
    {!!partsOf(closed?.page).length && <ul className={styles.list} aria-label={"Parts of " + pageTitle(closed!.route)}>
      {partsOf(closed!.page).map(c => row(c, c.file))}
    </ul>}
    {!!(pages.length + named.length) && <section aria-labelledby="pages-title">
      <h2 id="pages-title">Pages</h2>
      {!!seen.length && <ul className={styles.pages}>
        {seen.map(({ route, page }) => <li key={route}>
          <button type="button" ref={refocus(page?.id)} onClick={() => choose(route, page)}>
            <Picture image={pictures.get(route)} saved={design(route, page)} />
            <span>{pageTitle(route)}<small>{about(route, page)}</small></span>
          </button>
        </li>)}
      </ul>}
      {!!named.length && <ul className={styles.list}>{named.map(c => row(c, about(c.route!, c)))}</ul>}
    </section>}
    {!fresh && <RecentList {...{ returnToPage, words, catalog, recent }} catalogFailed={!!error}
      shown={pages.flatMap(({ page }) => (page && savedOn(page)?.designId) || [])} />}
    <section aria-labelledby="repo-title">
      <h2 id="repo-title">All components</h2>
      {busy && <p role="status">Finding components…</p>}
      {error && <div role="alert">
        <p>{error}</p>
        <StudioButton variant="secondary" aria-label="Try again to load all components" onClick={() => submit(words)}>Try again</StudioButton>
      </div>}
      {catalog && <>
        <ul className={styles.list}>{parts.map(c => row(c, c.file))}</ul>
        <div role="status">
          {partial ? <p>Choose Find to search the whole project.</p> :
            matches.length === 0 ? words.trim()
              ? <p>No matching components. <button onClick={clear}>Clear search</button></p>
              : <p>No components found. Check the app folder in your project or choose another app.</p>
            : catalog.more ? <p>Showing the first 60. Search to narrow the list.</p>
            : <span className="sr-only">{matches.length} {matches.length === 1 ? "component" : "components"} found</span>}
        </div>
      </>}
    </section>
  </section>;
}
