"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEventHandler, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft } from "lucide-react";
import { appIdentity, ProjectWave } from "@/components/new-project/ProjectWave";
import { projectAnchor } from "@/lib/editor/cloud/link";
import { pageTitle } from "@/lib/editor/cloud/pages";
import { EDITOR_THEME_STORAGE_KEY, readEditorThemePreference, resolveEditorEffectiveTheme } from "@/lib/editor-theme-preference";
import { getProjects } from "@/lib/project-store";
import { cn } from "@/lib/utils";
import { RAIL } from "@/prototypes/matter-editor/room.mjs";
import { canvasPath, visitIn, type Visit } from "./visit";
import styles from "./opening.module.css";

/** One wait, from the press to the page. Whichever part of Studio shows it goes by this clock and this picture.
 *  `alone` is for an app that has no picture of another page, as far as anyone knows at the press. */
let wait: { since: number; picture?: string; alone?: boolean } | undefined;
export function startWait(picture?: string, alone?: boolean) { wait = { since: Date.now(), picture, alone }; }
export function endWait() { wait = undefined; }
/** The time a question took them is no part of the wait. */
export function resumeWait() { if (wait) wait.since = Date.now(); }
function current() {
  if (wait) return wait;
  const shared = (window.frameElement as HTMLElement | null)?.dataset;
  wait = { since: Number(shared?.since) || Date.now(), picture: shared?.picture, alone: !!shared?.alone };
  delete shared?.since;
  delete shared?.picture;
  delete shared?.alone;
  return wait;
}
/** The canvas opens the editor in a frame. The wait goes on in there. */
export function shareWait(frame: HTMLElement) {
  const { since, picture, alone } = current();
  frame.dataset.since = String(since);
  if (picture) frame.dataset.picture = picture;
  if (alone) frame.dataset.alone = "true";
  if (introduced) frame.dataset.app = JSON.stringify(introduced);
}

/** What Home said about the app. A browser that didn't import it has nothing of its own to go by. */
type App = { id: string; name: string; path: string };
let introduced: App | undefined;
export function introduce(app: App) { introduced = app; }

/** The picture on the card, or the one they pressed, grows into the window that the page opens in.
 *  It ends at once if something takes the place of that window, so whoever wants to do that waits for it. */
export async function grow(change: () => void, pressed?: HTMLElement) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  const names = [...document.getElementsByClassName(styles.page)] as HTMLElement[];
  // Only one thing can be that picture. A window that is still waiting for another page gives way to it.
  if (pressed) for (const it of names) it.style.viewTransitionName = "none";
  pressed?.classList.add(styles.page);
  const movement = document.startViewTransition(() => {
    for (const it of names) it.style.viewTransitionName = "";
    pressed?.classList.remove(styles.page);
    flushSync(change);
  });
  // A second press or a hidden tab skips the movement. The change itself always happens.
  movement.ready.catch(() => {});
  await movement.finished;
}

const never = () => () => {};
/** False while the server draws. It knows nothing that only this browser keeps. */
const useBrowser = () => useSyncExternalStore(never, () => true, () => false);

const themeBeforePaint = `(function(){var p;try{p=localStorage.getItem(${JSON.stringify(EDITOR_THEME_STORAGE_KEY)})}catch(e){}
document.currentScript.parentElement.dataset.canvasTheme=p==="light"||p==="dark"?p:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"})()`;
/** The column beside the page is as wide as they made the controls. The editor reads the same number. */
const railBeforePaint = `(function(){var w=0;try{w=Math.round(localStorage.getItem(${JSON.stringify(RAIL.storageKey)}))}catch(e){}
if(w>0)document.currentScript.parentElement.style.setProperty("--rail",Math.min(${RAIL.maxWidth},Math.max(${RAIL.minWidth},w))+"px")})()`;
function railWidth() {
  let kept = 0;
  try { kept = Math.round(Number(localStorage.getItem(RAIL.storageKey))); } catch { /* It is as wide as it starts. */ }
  return (kept > 0 ? Math.min(RAIL.maxWidth, Math.max(RAIL.minWidth, kept)) : RAIL.defaultWidth) + "px";
}
/** Light or dark as the canvas has it. It has its own setting, and a flash between the two feels like leaving. */
export function CanvasTheme({ children }: { children: ReactNode }) {
  const ready = useBrowser();
  return <div className="contents" suppressHydrationWarning ref={node => {
    if (node) node.dataset.canvasTheme = resolveEditorEffectiveTheme(readEditorThemePreference(), matchMedia("(prefers-color-scheme: dark)").matches);
  }}>
    {!ready && <script dangerouslySetInnerHTML={{ __html: themeBeforePaint }} />}
    {children}
  </div>;
}

function appOf(projectId: string): { name?: string; path: string } {
  const app = getProjects().find(it => it.convexProjectId === projectId);
  if (app) return { name: app.name, path: appIdentity(app.linkedRepo) || projectId };
  introduced ??= JSON.parse((window.frameElement as HTMLElement | null)?.dataset.app ?? "null") as App | null ?? undefined;
  return introduced?.id === projectId ? introduced : { path: projectId };
}
/** What people call the app, once this browser has seen the project. */
export const useAppName = (projectId: string) => useBrowser() ? appOf(projectId).name : undefined;

/** The page as it was last seen, or the app's own wave. Never a drawing of a page that isn't theirs.
 *  `live` is where the page itself is about to be, so the picture is exactly as large as that. */
export function Picture({ image, identity, playing, live }: { image?: string; identity?: string; playing?: boolean; live?: boolean }) {
  return <div className={cn(styles.cover, live && image && styles.live)} aria-hidden>
    {/* Each step draws this picture anew. Decoded later, it would be blank for a moment every time. */}
    {/* eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size. */}
    {image ? <img src={image} alt="" decoding="sync" draggable={false} />
      : identity !== undefined && <div><ProjectWave identity={identity} playing={playing} /></div>}
    {/* A tall window shows more of the page than its picture has. */}
    {live && image && <i style={{ backgroundImage: `url(${JSON.stringify(image)})` }} />}
  </div>;
}
export function Cover({ projectId, ...picture }: { projectId: string; image?: string; playing?: boolean; live?: boolean }) {
  return <Picture {...picture} identity={useBrowser() ? appOf(projectId).path : undefined} />;
}

export function Back({ visit, onClick }: { visit: Visit; onClick?: MouseEventHandler<HTMLAnchorElement> }) {
  const words = visit.canvas ? "Back to canvas" : "Back to project";
  return <a href={visit.canvas ? canvasPath(visit) : "/home#" + projectAnchor(visit.projectId)} title={words} onClick={onClick}>
    <ArrowLeft size={16} aria-hidden /><span>{words}</span>
  </a>;
}

/** The row above everything that isn't the page yet: the way back, and whose app this is. */
export function Top({ visit, title, onBack, children }: { visit: Visit; title?: string; onBack?: MouseEventHandler<HTMLAnchorElement>; children?: ReactNode }) {
  return <header className={styles.top}>
    <Back visit={visit} onClick={onBack} />
    <strong>{useAppName(visit.projectId) ?? title}</strong>
    {children}
  </header>;
}

/** What to call the page a link leads to, before its code has been read. */
function wantedTitle(params: URLSearchParams) {
  const route = params.get("route") ?? params.get("screen"), name = params.get("name");
  return route ? pageTitle(route) : name && name !== "default" ? name : params.get("file")?.split("/").pop()!.replace(/\.\w+$/, "");
}

/** After this long, they want to hear that it is still going, and then that they can leave it. */
const LONG = [15_000, 60_000];
function Waiting({ page = "your page" }: { page?: string }) {
  const ready = useBrowser();
  const [patience, lose] = useState(() => ready ? LONG.filter(after => current().since + after <= Date.now()).length : 0);
  useEffect(() => {
    const { since } = current();
    const timers = LONG.map((after, i) => setTimeout(() => lose(i + 1), since + after - Date.now()));
    return () => timers.forEach(clearTimeout);
  }, []);
  return <>
    <i className={styles.line} aria-hidden />
    <p role="status">{[`Opening ${page}…`, `Still opening ${page}. The first time takes longest.`,
      "This is taking longer than usual. You can go back and open it again later."][patience]}</p>
  </>;
}

/** What stands where the page will be, from the press until it draws. Every step looks the same, so nothing jumps. */
export function Opening({ query, title, image, whole = new URLSearchParams(query).has("route"), done, onBack, pages, children: question }: {
  query: string; title?: string; image?: string; done?: boolean; onBack?: MouseEventHandler<HTMLAnchorElement>;
  /** A whole page has the window to itself. A part of one stands in the middle, and nobody can say yet how large. */
  whole?: boolean;
  /** The app's other pages. Their place is kept unless there are none. */
  pages?: ReactNode;
  /** What they have to answer first. The page waits behind it. */
  children?: ReactNode;
}) {
  const params = new URLSearchParams(query), visit = visitIn(params);
  const ready = useBrowser(), page = title ?? wantedTitle(params), app = useAppName(visit.projectId);
  const alone = pages === undefined ? ready && current().alone : pages === null;
  const root = useRef<HTMLElement>(null);
  // Several parts of Studio draw this in turn. Every animation counts from the press, so nobody sees them change over.
  useLayoutEffect(() => {
    root.current!.style.setProperty("--rail", railWidth());
    if (question) return;
    const start = Number(document.timeline.currentTime) - (Date.now() - current().since);
    for (const it of root.current!.getAnimations({ subtree: true }))
      if (it instanceof CSSAnimation && it.timeline === document.timeline) it.startTime = start;
  });
  return <main ref={root} className={styles.opening} data-whole={whole || undefined} data-alone={alone || undefined}
    data-asks={!!question || undefined} data-done={done || undefined} suppressHydrationWarning>
    {whole && !ready && <script dangerouslySetInnerHTML={{ __html: railBeforePaint }} />}
    <Top visit={visit} title={page} onBack={onBack}>
      {whole && app && <span className={styles.name}><span>{page}</span></span>}
      <span className={styles.state}><i aria-hidden />Starting</span>
    </Top>
    {whole && pages}
    <div className={styles.window}>
      <Cover projectId={visit.projectId} image={image ?? (ready ? current().picture : undefined)} playing={!done && !question} live={whole} />
      {question ?? <Waiting page={page} />}
    </div>
  </main>;
}
