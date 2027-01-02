import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import dynamic from "next/dynamic";
import type { LoadPage } from "@/app/canvas-v1/components/SavedScreen";
import { pageFor, pageTitle, savedPageFor, savedRoute } from "@/lib/editor/cloud/pages";
import type { Catalog, Recent, Screen } from "@/lib/editor/cloud/session";
import { hasStopped, pathFrom, plain, visitTo, type Visit } from "./visit";
import type { Post } from "./Workshop";
import others from "./others.module.css";
import styles from "./workshop.module.css";

const SavedScreen = dynamic(() => import("@/app/canvas-v1/components/SavedScreen"), { ssr: false });

/** Pictures of the app's pages, by path. */
export type Pictures = ReadonlyMap<string, string>;

/** The page as they left it, for one that has no picture or has changed since. */
export type Saved = { projectId: string; post: Post; design: Recent };
function Latest({ projectId, post, design: { designId } }: Saved) {
  const [width, measure] = useState(0);
  const card = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([it]) => measure(it.contentRect.width));
    watch.observe(card.current!);
    return () => watch.disconnect();
  }, []);
  const load = useCallback<LoadPage>((signal, more) => post({ action: "page", projectId, designId, ...more }, signal), [post, projectId, designId]);
  return <span className={styles.latest} ref={card}>
    {!!width && <SavedScreen width={width} height={width * 10 / 16} load={load} />}
  </span>;
}

/** The captured page, and the work saved on it when that looks different by now. */
export function Picture({ image, saved }: { image?: string; saved?: Saved }) {
  return <span className={styles.picture} aria-hidden>
    {/* eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size. */}
    {image && <img src={image} alt="" decoding="async" draggable={false} />}
    {saved && (saved.design.edited || !image) && <Latest key={saved.design.designId + saved.design.updatedAt} {...saved} />}
  </span>;
}

/** How the app's pages look today, and the work that is saved on them. */
export type AppPages = { pictures: Pictures; recent: Recent[] };
const unknown: AppPages = { pictures: new Map(), recent: [] };

/** Nothing until it is known. Studio works without it too, so a failure stays quiet and keeps what was there.
 *  It is read again for every `place`, because the page they just left can have new work on it. */
export function useAppPages(projectId: string, post: Post, place: string | undefined, withWork: boolean): AppPages | undefined {
  const [pages, show] = useState<AppPages>();
  useEffect(() => {
    if (place === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      const ask = (action: string) => post({ action, projectId }, signal).catch(() => undefined);
      const [screens, saved] = await Promise.all([ask("screens"), withWork ? ask("recent") : undefined]) as [{ screens: Screen[] }?, { recent: Recent[] }?];
      if (!signal.aborted) show((was = unknown) => ({
        pictures: screens ? new Map(screens.screens.map(it => [it.route, it.image])) : was.pictures,
        recent: saved?.recent ?? was.recent,
      }));
    });
    return () => controller.abort();
  }, [projectId, post, place, withWork]);
  return pages;
}

/** What the app's code has, read once. It takes a moment, so it waits for a page to be on screen. */
export function useCode(projectId: string, post: Post, wanted: boolean) {
  const [code, show] = useState<Catalog>();
  const ask = wanted && !code;
  useEffect(() => {
    if (!ask) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      const found = await post({ action: "catalog", projectId }, signal).catch(() => undefined) as Catalog | undefined;
      if (found && !signal.aborted) show(found);
    });
    return () => controller.abort();
  }, [projectId, post, ask]);
  return code;
}

/** The pages to choose from beside the one that is open. */
export const besides = (pages: AppPages, here?: string | null) => [...pages.pictures].filter(([route]) => route !== here);

/** What to expect of a page, when that isn't simply the page. A link to one that can't open leads nowhere, so there is none. */
function outlook(route: string, code: Catalog | undefined, saved?: { designId: string; edited?: boolean }) {
  if (saved) return { note: hasStopped(saved.designId) ? "Didn’t open last time" : saved.edited ? "Edited" : undefined };
  // The whole app draws pages that no file is named after.
  if (!code || code.candidates.some(it => it.app)) return {};
  const listed = code.candidates.filter(it => it.route), page = pageFor(listed, route);
  // Pages come first in the list. With nothing else on it, it can have ended before this one.
  if (!page) return code.more && listed.length === code.candidates.length ? {} : { note: "Can’t open yet", closed: true };
  return page.parts?.length ? { note: "In parts" } : page.problem ? { note: "Can’t open yet", closed: true } : {};
}

/** How far down the list they are, and when it came. The cover draws it before the editor does, and nobody sees them change over. */
let scrolled = 0, came = 0;
const FADE = 200;

/** The app's other pages, beside the open one. One press puts any of them in its place. */
export function OtherPages({ visit, here, pages, code, onOpen, onLeave }: {
  visit: Visit; here?: string | null; pages: AppPages; code?: Catalog;
  /** `own` is for a page with saved work of its own. */
  onOpen(route: string, image: string, event: MouseEvent<HTMLAnchorElement>, own: boolean): void;
  onLeave?(event: MouseEvent<HTMLAnchorElement>): void;
}) {
  const saved = pages.recent.flatMap(it => {
    const route = savedRoute(it);
    return route === undefined ? [] : { ...it, route };
  });
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    list.current!.scrollTop = scrolled;
    const since = Date.now() - (came ||= Date.now());
    if (since < FADE) list.current!.animate({ opacity: [0, 1] }, { duration: FADE, easing: "ease-out" }).currentTime = since;
  }, []);
  return <nav className={others.pages} aria-label="Pages" ref={list} onScroll={event => { scrolled = event.currentTarget.scrollTop; }}>
    <ul>
      {besides(pages, here).map(([route, image]) => {
        const own = savedPageFor(saved, route), { note, closed } = outlook(route, code, own);
        return <li key={route}>
          <a href={closed ? undefined : pathFrom(visitTo(visit, route), { route })} onClick={event => {
            if (closed || !plain(event)) return;
            event.preventDefault();
            onOpen(route, image, event, !!own);
          }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size. */}
            <span className={others.picture}><img src={image} alt="" decoding="sync" draggable={false} /></span>
            <span>{pageTitle(route)}{note && <small>{note}</small>}</span>
          </a>
        </li>;
      })}
    </ul>
    <a className={others.all} href={pathFrom(visit)} onClick={onLeave}>All pages and parts</a>
  </nav>;
}
