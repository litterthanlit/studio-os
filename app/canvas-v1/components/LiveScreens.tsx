"use client";

import { createContext, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import dynamic from "next/dynamic";
import { useAuthToken } from "@convex-dev/auth/react";
import { ScreenEditor, useScreenEditorOpen } from "./ScreenEditor";
import { usePagePictures } from "./use-page-pictures";
import { ProjectWave } from "@/components/new-project/ProjectWave";
import { Play, GripVertical, PanelsTopLeft, Pencil, Redo2, Undo2 } from "lucide-react";
import { OwnerRequestError, ownerRequest } from "@/app/cloud/editor/request";
import { playBlocked, PlayBlocked } from "@/app/cloud/PlayBlocked";
import { usePlayCheck } from "@/app/cloud/play-check";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { capturablePaths, needsRouteValues } from "@/lib/repo/capture-paths";
import { useRepoSnapshot } from "@/lib/repo/use-repo-snapshot";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { useCanvasSelector } from "@/lib/canvas/canvas-store";
import type { CanvasItem, ReferenceItem } from "@/lib/canvas/unified-canvas-state";
import { liveRoute, screenLaunch, screenRoute, screenStrip, type LiveEntry } from "@/lib/cloud/canvas";
import { browserDrafts, isBrowserDraft } from "@/lib/editor/cloud/draft";
import { editorPath } from "@/lib/editor/cloud/link";
import { captureRoutes, editable, editedPages, savedPageFor, savedRoute } from "@/lib/editor/cloud/pages";
import type { Recent as SavedDesign } from "@/lib/editor/cloud/session";
import { cn } from "@/lib/utils";
import type { CloudResponse, LayoutChange } from "@/lib/cloud/types";
import { openedPage } from "@/lib/project-store";
import type { LoadPage } from "./SavedScreen";

const SavedPage = dynamic(() => import("./SavedScreen"), {
  ssr: false,
  // Hide the imported picture from the moment the label says Edited.
  loading: () => <span aria-hidden className="pointer-events-none absolute inset-0 bg-card-bg" />,
});
const Editor = dynamic(() => import("@/app/cloud/Account").then((m) => m.Account));
type Launch = { sessionId?: string; initialRoute?: string; legacyCapture?: true; initialIntent?: string; initialCompare?: boolean };
type Recent = { sessionId: string; intent: string };
type ArrangeAction = { action: "arrange"; change: LayoutChange } | { action: "undo" | "redo" };
type Bridge = {
  projectId: string;
  name: string;
  checking: boolean;
  /** Why Play can't open this app, once that is known. */
  blocked?: string;
  screen: ReturnType<typeof screenLaunch>;
  recent: Recent[];
  latest?: CloudResponse;
  layoutBusy: boolean;
  layoutError: string;
  arrange: (action: ArrangeAction) => Promise<void>;
  start: (launch: Launch) => void;
  focus: () => void;
  /** The addresses of the app, its list of pages and one screen in the editor. Unset when this Studio can't build components. */
  appPath?: string;
  choosePage?: string;
  editPath?: (route: string, itemId: string, designId?: string) => string;
  leave: () => void;
  routes?: string[];
  returning?: { items: string[]; failed?: boolean };
  pictureAttempt: number;
  pictureFailed: (designId: string, updatedAt: number) => void;
  /** Pages of the app that Studio is taking a picture of, each in its place. */
  coming: ReferenceItem[];
  /** Pages with work saved in the editor, by path. `at` is for a design of the whole app, which can show any of them. */
  saved: { route: string; at?: string; edited: boolean; local: boolean; designId: string; updatedAt: number }[];
  /** A saved page, as it was built and with its edits. Never runs a build. */
  page: (designId: string, ...args: Parameters<LoadPage>) => Promise<object>;
};
const Context = createContext<Bridge | undefined>(undefined);
const Setup = createContext<string | undefined>(undefined);

export function LiveScreens({ projectId, editorEnabled, overlay, children }: { projectId: string; editorEnabled?: boolean; overlay?: boolean; children: ReactNode }) {
  const { signedIn, projects, ownerId, loading } = useStudioProjects();
  const project = projects.find((p) => p.id === projectId || p.convexProjectId === projectId);
  const token = useAuthToken();
  const id = signedIn && token && project?.cloudEligible && project.source === "convex"
    ? project.convexProjectId : undefined;
  const setup = !id && signedIn && token && project?.source === "convex" && project.linkedRepo?.source === "github"
    ? project.convexProjectId : undefined;
  const { snapshot } = useRepoSnapshot(projectId);
  const routes = useMemo(() => captureRoutes(snapshot), [snapshot]);
  // The editor runs React apps. Any other kind keeps the action it had.
  const opens = editorEnabled && (!snapshot || !("framework" in snapshot) || editable(snapshot.framework));
  // Resolving eligibility must not remount the canvas underneath a local edit.
  return (
    <BridgeProvider routes={routes} key={projectId} id={id ?? ""} ownerId={ownerId} canvas={opens ? projectId : undefined} name={project?.name ?? ""} token={token ?? ""}
      version={project?.linkedRepo?.lastSyncedRef}>
      <Setup.Provider value={setup}>
        {/* The server knows nobody while an expired sign-in renews, but the token is still here then. */}
        {overlay && editorEnabled && <ScreenEditor projectId={opens ? id : undefined} settled={!loading && (signedIn || !token)} routes={routes} />}
        {children}
      </Setup.Provider>
    </BridgeProvider>
  );
}

function BridgeProvider({ id, ownerId, canvas, name, token, version, routes, children }: { routes?: string[]; id: string; ownerId?: string; canvas?: string; name: string; token: string; version?: string; children: ReactNode }) {
  const { state, dispatch, flushLocalDraft, savedCanvasLoaded } = useCanvas();
  const [launch, setLaunch] = useState<Launch | undefined>(() => {
    if (typeof window === "undefined") return;
    const sessionId = new URLSearchParams(location.search).get("live");
    if (sessionId && /^[a-zA-Z0-9_-]{1,96}$/.test(sessionId)) return { sessionId };
  });
  const [checking, setChecking] = useState(true);
  const [latest, setLatest] = useState<CloudResponse>();
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [layoutError, setLayoutError] = useState("");
  const [recent, setRecent] = useState<Recent[]>([]);
  const { saved, failed, returning } = useSavedPages(canvas ? id : "", token, ownerId);
  const coming = usePagePictures(id, canvas, token);
  const [unavailable, setUnavailable] = useState<Record<string, number>>({});
  const [pictureAttempt, tryPictures] = useState(0);
  const pictureFailed = useCallback((designId: string, updatedAt: number) =>
    setUnavailable(previous => ({ ...previous, [designId]: updatedAt })), []);
  const missed = saved.some(it => !it.local && it.edited && unavailable[it.designId] === it.updatedAt);
  function retryPictures() {
    if (failed) dispatchEvent(new Event("studio:refresh-pages"));
    if (missed) {
      setUnavailable({});
      tryPictures(n => n + 1);
    }
  }
  const blocked = usePlayCheck(id, version, token);
  const page = useCallback<Bridge["page"]>((designId, signal, more) => ownerRequest({ action: "page", projectId: id, designId, ...more }, token, signal), [id, token]);
  const [boundId, setBoundId] = useState(id);
  if (boundId !== id) {
    setBoundId(id);
    setLatest(undefined);
    setRecent([]);
    setChecking(true);
    setLayoutError("");
    if (boundId) setLaunch(undefined);
  }

  const [canvasKey, setCanvasKey] = useState(() =>
    typeof window !== "undefined" ? new URLSearchParams(location.search).get("screenSession") : undefined,
  );
  const initialFocus = useRef(Boolean(canvasKey));
  const { activeItemId, selectedItemIds } = state.selection;
  const selectedId = activeItemId ?? (selectedItemIds.length === 1 ? selectedItemIds[0] : null);
  const selected = state.items.find((item) => item.id === selectedId);
  const screen = screenLaunch(selected);
  const request = useCallback(
    async (body: object, signal?: AbortSignal) =>
      fetch("/api/cloud", {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ projectId: id, ...body }),
      }),
    [id, token],
  );
  useEffect(() => {
    if (!id || launch) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
    async function read(body: object) {
      const result = await request(body, signal);
      if (!result.ok) throw new Error("Session unavailable");
      return result.json();
    }
    async function load() {
      const { recent = [] } = await read({ action: "discover", taskId: crypto.randomUUID(), resume: true });
      if (abort.signal.aborted) return;
      setRecent(recent);
      const key = canvasKey ?? recent[0]?.sessionId;
      if (!key) return;
      const saved = await read({ action: "status", sessionId: key });
      if (!abort.signal.aborted && saved.session.projectId === id && saved.session.sessionId === key)
        setLatest((previous) =>
          previous && previous.session.sessionId === key && previous.session.revision > saved.session.revision
            ? previous
            : saved,
        );
    }
    void load().catch(() => {
      if (!abort.signal.aborted) {
        setRecent([]);
        setLatest(undefined);
      }
    }).finally(() => {
      if (!abort.signal.aborted) setChecking(false);
    });
    return () => abort.abort();
  }, [launch, id, request, canvasKey]);

  async function arrange(action: ArrangeAction) {
    if (!latest || layoutBusy) return;
    const { sessionId, revision } = latest.session;
    setLayoutBusy(true);
    setLayoutError("");
    try {
      let result = await request({ ...action, sessionId, revision });
      if (result.status === 409) {
        setLayoutError("The design changed. Review it and move again.");
        result = await request({ action: "status", sessionId });
      }
      if ([401, 403, 404].includes(result.status)) {
        setLatest(undefined);
        setRecent([]);
        return;
      }
      if (!result.ok) throw new Error();
      const saved: CloudResponse = await result.json();
      if (saved.session.projectId !== id || saved.session.sessionId !== sessionId) throw new Error();
      setLatest((previous) =>
        previous?.session.sessionId === sessionId && previous.session.revision <= saved.session.revision
          ? saved
          : previous,
      );
    } catch {
      setLayoutError("Couldn’t save the layout. Reopen this session to check it.");
    } finally {
      setLayoutBusy(false);
    }
  }

  const focus = useCallback(() => {
    const row = latest && screenStrip(latest, state.items);
    if (!row) return;
    const zoom = Math.min(1, (window.innerWidth - 64) / row.width, (window.innerHeight - 128) / row.height);
    dispatch({
      type: "SET_VIEWPORT",
      zoom,
      pan: {
        x: window.innerWidth / 2 - (row.x + row.width / 2) * zoom,
        y: window.innerHeight / 2 - (row.y + row.height / 2) * zoom,
      },
    });
  }, [dispatch, latest, state.items]);
  // The host may link to an older session. Fit that exact row once, after
  // hydration, without overriding subsequent manual pan and zoom.
  useEffect(() => {
    if (
      !initialFocus.current ||
      launch ||
      !savedCanvasLoaded ||
      !latest ||
      latest.session.sessionId !== canvasKey
    )
      return;
    const frame = requestAnimationFrame(() => {
      initialFocus.current = false;
      focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [launch, savedCanvasLoaded, latest, canvasKey, focus]);
  const onSession = useCallback(
    (data: CloudResponse) => {
      if (data.session.projectId !== id) return;
      setLatest(data);
      const url = new URL(location.href);
      if (url.searchParams.get("live") !== data.session.sessionId) {
        url.searchParams.delete("screenSession");
        url.searchParams.set("live", data.session.sessionId);
        history.replaceState(history.state, "", url);
      }
    },
    [id],
  );
  function exit() {
    const url = new URL(location.href);
    url.searchParams.delete("live");
    if (latest) url.searchParams.set("screenSession", latest.session.sessionId);
    history.replaceState(history.state, "", url);
    setCanvasKey(latest?.session.sessionId);
    setLaunch(undefined);
    focus();
  }
  // Keep the project provider alive and remove canvas keyboard handlers during editing.
  if (id && launch) return <Editor {...launch} projectId={id} onExit={exit} onSession={onSession} />;
  return (
    <Context.Provider
      value={!id ? undefined : {
        projectId: id,
        name,
        checking,
        blocked,
        latest,
        arrange,
        layoutBusy,
        layoutError,
        screen,
        recent,
        focus,
        routes,
        returning,
        pictureAttempt,
        pictureFailed,
        coming,
        saved,
        page,
        appPath: canvas ? editorPath(id, { canvas, route: "/" }) : undefined,
        choosePage: canvas ? editorPath(id, { canvas }) : undefined,
        editPath: canvas ? (route, item, designId) => editorPath(id, { route, canvas, item, ...(designId ? { designId } : {}) }) : undefined,
        leave() { flushLocalDraft?.(); },
        start(request) {
          flushLocalDraft?.();
          setLayoutError("");
          setLaunch(request);
        },
      }}
    >
      {children}
      {(failed || missed) && <div role="status" className="absolute left-1/2 top-16 z-40 w-max max-w-[90%] -translate-x-1/2 rounded-panel border border-[var(--border-control)] bg-[var(--card-bg)] px-3 py-2 text-[13px] text-text-primary shadow-sm">
        {missed ? "Studio couldn’t show some saved edits." : "These pictures may be out of date."}{" "}
        <button type="button" className="underline underline-offset-2 focus-visible:outline-2" onClick={retryPictures}>
          Retry pictures
        </button>
      </div>}
    </Context.Provider>
  );
}

const startButton = "mt-1 flex min-h-11 items-center gap-2 rounded-[8px] bg-[var(--ed-ink)] px-4 text-[13px] font-medium text-[var(--ed-ink-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const quietButton = "flex min-h-11 items-center px-2 text-[13px] text-text-secondary underline-offset-2 hover:text-text-primary hover:underline focus-visible:outline-2 focus-visible:outline-accent";

/** What to do with an empty canvas. A project with an app has one answer, and its own tools stay in the bars around it.
 * A saved live screen takes precedence. `children` are for a canvas that has no app. */
export function LiveCanvasStart({ children, localHint }: { children: ReactNode; localHint?: ReactNode }) {
  const live = useContext(Context);
  const setup = useContext(Setup);
  if (!live && setup) return <>
    <p className="text-[13px] text-text-secondary">
      Connect your personal GitHub repository to try this app in Play. No public deployment needed.
    </p>
    <a className={startButton} href={"/cloud?projectId=" + encodeURIComponent(setup)}>
      <Play size={14} aria-hidden="true" /> Set up Play
    </a>
  </>;
  if (!live) return <>{localHint}{children}</>;
  if (live.latest && screenStrip(live.latest, [])) return null;
  const session = live.latest?.session;
  const resume = session && session.status !== "cancelled" && !session.dismissed;
  const play = () => live.start(resume ? { sessionId: session.sessionId } : { initialRoute: "/", initialIntent: "Explore this app" });
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <div className="w-44"><ProjectWave identity={live.name} /></div>
      <h2 className="max-w-full truncate text-[20px] font-medium text-text-primary">{live.name}</h2>
      {live.appPath ? <>
        <p className="text-[13px] leading-relaxed text-text-secondary">Open your app, and its pages appear here.</p>
        <a data-screen-editor data-alone href={live.appPath} onClick={live.leave} className={startButton}>Open my app</a>
        <div className="flex gap-2">
          <a data-screen-editor data-alone href={live.choosePage} onClick={live.leave} className={quietButton}>Choose another page</a>
          {resume && <button type="button" data-testid="canvas-open-preview" className={quietButton} onClick={play}>Resume preview</button>}
        </div>
      </> : live.checking ? <p role="status" className="text-[13px] text-text-muted">Checking for a saved preview…</p>
      : live.blocked && !resume ? <div className="flex max-w-[320px] flex-col items-center gap-2 text-[13px] leading-relaxed text-text-secondary" data-testid="play-blocked">
        <p className="font-medium text-text-primary">{playBlocked}</p>
        <PlayBlocked projectId={live.projectId} reason={live.blocked} button={startButton} />
      </div> : <>
        <p className="max-w-[280px] text-[13px] leading-relaxed text-text-secondary">
          {resume ? "Continue where you left off." : "Preview your app in a private workspace. You’ll review the commands before it runs."}
        </p>
        <button type="button" data-testid="canvas-open-preview" className={startButton} onClick={play}>
          <Play size={14} aria-hidden="true" />{resume ? "Resume preview" : "Open live preview"}
        </button>
      </>}
    </div>
  );
}

const noPages: ReferenceItem[] = [];
/** The pages whose picture is on its way, as if they were on the canvas already. */
export const useComingPages = () => useContext(Context)?.coming ?? noPages;

/** Each of them has its card and its name from the start, so nothing moves when the picture comes. */
export function ComingPages() {
  const pages = useComingPages(), zoom = useCanvasSelector(it => it.viewport.zoom), scale = 1 / Math.max(zoom, 0.25);
  if (!pages.length) return null;
  return <div role="status" aria-label="Studio is taking pictures of your pages">
    {pages.map(it => <div key={it.id} className="pointer-events-none absolute" style={{ left: it.x, top: it.y }}>
      <div className="absolute bottom-full left-0 origin-bottom-left select-none text-[12px] font-medium text-[var(--text-secondary)]"
        style={{ marginBottom: 8 * scale, transform: `scale(${scale})` }}>{it.title}</div>
      <div className="animate-pulse rounded-[4px] border border-[var(--border-control)] bg-[var(--card-bg)] motion-reduce:animate-none" style={{ width: it.width, height: it.height }} />
    </div>)}
  </div>;
}

export function RedesignScreen({ route, legacyCapture }: { route?: string; legacyCapture?: true }) {
  const live = useContext(Context);
  // Where a screen has Edit, a second way in would only ask which one to use. Live still has it.
  if (!live || !route || live.editPath || live.blocked) return null;
  return (
    <button
      type="button"
      className="flex items-center gap-1.5 rounded-md bg-[var(--ed-group)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
      data-testid="redesign-selected-screen"
      onClick={(event) => {
        event.stopPropagation();
        live.start({ initialRoute: route, legacyCapture, initialIntent: "Redesign " + route });
      }}
    >
      <PanelsTopLeft size={14} />
      Redesign screen
    </button>
  );
}

/** The picture is of the published app, so work saved in the editor has to be told apart from it. */
function useSavedPages(id: string, token: string, ownerId?: string) {
  const scope = JSON.stringify([ownerId, id]);
  const editing = useScreenEditorOpen();
  const showingCanvas = useEffectEvent(() => !editing && document.visibilityState === "visible");
  const [latest, setLatest] = useState<{ scope: string; saved: Bridge["saved"]; failed?: boolean; returning?: Bridge["returning"] }>();
  const pending = useRef<{ scope: string; items: Set<string> } | undefined>(undefined);
  useEffect(() => {
    // Renewing access starts a new request for the same project. Only a
    // different project or a successful lookup retires its pending screens.
    if (pending.current?.scope !== scope) pending.current = { scope, items: new Set() };
    if (!id || !token) return;
    let active: AbortController | undefined;
    let drafts = new Set<string>();
    const { items } = pending.current;
    function look(event?: Event) {
      if (event instanceof CustomEvent && Array.isArray(event.detail)) {
        for (const item of event.detail) if (typeof item === "string") items.add(item);
      }
      if (items.size) {
        const returning = { items: [...items] };
        setLatest(old => ({ scope, saved: old?.scope === scope ? old.saved : [], returning }));
      }
      // A cold read may finish after a quick trip through Edit. Never
      // let it put back the old picture, badge, or link to a stale design.
      active?.abort();
      active = new AbortController();
      const { signal } = active;
      void ownerRequest({ action: "recent", projectId: id }, token, signal).then(({ recent }: { recent: SavedDesign[] }) => {
        if (signal.aborted) return;
        drafts = browserDrafts(ownerId, id, recent);
        const saved = recent.flatMap(it => {
          const first = savedRoute(it), edited = editedPages(it), { designId, updatedAt } = it;
          if (!first) return [];
          // What only this browser has was most likely made on the page that they opened last.
          const unsaved = !drafts.has(designId) ? undefined : (it.app && openedPage(id)?.route) || first;
          return [...new Set([first, ...edited, unsaved ?? first])].map(route => ({
            route, ...(it.app && { at: route }), edited: edited.includes(route), local: route === unsaved, designId, updatedAt }));
        });
        // A second version at the same address must not hide a local
        // edit. Keep the server's newest-first order within each group.
        if (drafts.size) saved.sort((a, b) => Number(b.local) - Number(a.local));
        items.clear();
        setLatest({ scope, saved });
      }).catch(error => {
        if (signal.aborted) return;
        // Going offline doesn't mean Undo all. Keep the last confirmed
        // pictures except for screens just visited, or if access was refused.
        const transient = error instanceof OwnerRequestError &&
          (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500);
        const returning = { items: [...items], failed: true };
        if (!transient) drafts.clear();
        setLatest(old => ({ scope, saved: transient && old?.scope === scope ? old.saved : [], failed: true, returning }));
      });
    }
    look();
    const again = (event: PageTransitionEvent) => { if (event.persisted) look(); };
    const visible = () => { if (document.visibilityState === "visible") look(); };
    // Two windows can stay visible side by side. Check on the first edit
    // and after saving, never for every keystroke or our own open editor.
    let update: number | undefined;
    const savedElsewhere = (event: StorageEvent) => {
      if (!ownerId || !showingCanvas() || (event.oldValue !== null && event.newValue !== null)) return;
      if (event.key === null ? !drafts.size : !isBrowserDraft(event.key, ownerId, id)) return;
      clearTimeout(update);
      update = window.setTimeout(() => { if (showingCanvas()) look(); }, 120);
    };
    addEventListener("studio:refresh-pages", look);
    addEventListener("storage", savedElsewhere);
    addEventListener("pageshow", again);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active?.abort();
      clearTimeout(update);
      removeEventListener("pageshow", again);
      removeEventListener("storage", savedElsewhere);
      removeEventListener("studio:refresh-pages", look);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, token, ownerId, scope]);
  return latest?.scope === scope ? latest : { saved: [], failed: false, returning: undefined };
}
const useSavedScreen = (item: CanvasItem) => {
  const live = useContext(Context);
  const route = screenRoute(item);
  const returning = live?.returning;
  if (returning?.items.includes(item.id)) return { waiting: returning.failed ? "Picture unavailable" : "Checking saved edits…" };
  const saved = live && route ? savedPageFor(live.saved, route, live.routes) : undefined;
  if (saved?.local) return { local: saved.designId, waiting: "Edits in this browser. Check other tabs or reopen this page." };
  return { edited: saved?.edited ? saved : undefined };
};

/** Shows the edits where they were made, so coming back never looks as if they were lost. */
export function SavedScreen({ item }: { item: CanvasItem }) {
  const { state } = useCanvas();
  const { page, pictureAttempt, pictureFailed } = useContext(Context) ?? {};
  const { edited, waiting } = useSavedScreen(item);
  const { designId, updatedAt, at } = edited ?? {};
  const load = useCallback<LoadPage>((...args) => page!(designId!, ...args), [page, designId]);
  const onFailure = useCallback(() => pictureFailed?.(designId!, updatedAt!), [pictureFailed, designId, updatedAt]);
  if (waiting) return <span role="status" className="pointer-events-none absolute inset-0 grid place-items-center bg-card-bg text-center text-text-secondary"
    style={{ fontSize: 13 / Math.max(state.viewport.zoom, 0.1) }}>{waiting}</span>;
  return page && designId ? <SavedPage key={[designId, updatedAt, pictureAttempt].join(":")} at={at}
    width={item.width} height={item.height} zoom={state.viewport.zoom} load={load} onFailure={onFailure} /> : null;
}

export function ScreenEdits({ item }: { item: CanvasItem }) {
  return useSavedScreen(item).edited ? <span className="text-[var(--accent-text)]"> · Edited in Studio, not in your code yet</span> : null;
}

/** Opens the page that draws this screen in the component editor. Shows nothing for a screen it can't open. */
export function EditScreen({ item, className, ref }: { item: CanvasItem; className?: string; ref?: Ref<HTMLAnchorElement> }) {
  const live = useContext(Context);
  const { state } = useCanvas();
  const route = screenRoute(item);
  const { edited, waiting, local } = useSavedScreen(item);
  if (!live?.editPath || !route) return null;
  // Saved work opens by its own id, so the editor needn't read the repository to find it. Only the repository can tell
  // whether /orders/new has a page of its own or is drawn by a saved /orders/[id], so the editor looks for that one.
  // Check edits goes to the same design the route list confirmed above,
  // even when a dynamic page has more than one saved version.
  const designId = waiting ? local : live.saved.find((it) => it.route === route)?.designId;
  const label = local ? "Check edits" : edited ? "Continue editing" : "Edit";
  const alone = !state.items.some(it => it.kind === "reference" && it.imageUrl && (screenRoute(it) ?? route) !== route);
  // Load the editor as a document so its frame-src policy is in effect.
  return <a ref={ref} data-screen-editor data-picture={item.kind === "reference" ? item.imageUrl : undefined} data-alone={alone || undefined}
    href={live.editPath(route, item.id, designId)} data-testid="edit-selected-screen" aria-label={label + " " + route}
    onClick={event => {
      if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      live.leave();
    }}
    className={cn("editor-ink-button inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap px-3 text-[13px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:px-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent", className)}>
    <Pencil size={14} aria-hidden /> {label}
  </a>;
}

const entries = {
  screen: { name: "App screen", label: "Path in this app", sample: "/shop" },
  html: { name: "Standalone HTML", label: "File in the app folder", sample: "art/Poster v2.html" },
  scene: { name: "Shader preset", label: "GradientConfig export name", sample: "halo" },
};

function ScreenPaths({ projectId }: { projectId: string }) {
  const { snapshot } = useRepoSnapshot(projectId);
  const routes = snapshot?.projectId === projectId ? snapshot.routes : [];
  return (
    <datalist id="live-screen-paths">
      {capturablePaths(routes, routes.length).filter(path => liveRoute("screen", path)).map(path =>
        <option key={path} value={path} />)}
    </datalist>
  );
}

function OpenPath({ projectId, start }: Pick<Bridge, "projectId" | "start">) {
  const [expanded, setExpanded] = useState(false);
  const [kind, setKind] = useState<LiveEntry>("screen");
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const field = "w-full rounded-md bg-[var(--ed-group)] p-2 text-[13px]";
  return (
    <details className="p-2 text-[13px]" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer">Open a screen or artwork</summary>
      <form
        className="grid gap-2 pt-2"
        onSubmit={(event) => {
          event.preventDefault();
          const route = liveRoute(kind, value);
          if (!route) return setInvalid(true);
          start({ initialRoute: route, initialIntent: "Explore " + value.trim() });
        }}
      >
        <select
          className={field}
          aria-label="Preview type"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as LiveEntry);
            setValue("");
            setInvalid(false);
          }}
        >
          {Object.entries(entries).map(([id, entry]) => (
            <option key={id} value={id}>
              {entry.name}
            </option>
          ))}
        </select>
        <label>
          {entries[kind].label}
          <input
            className={field}
            value={value}
            aria-invalid={invalid}
            placeholder={entries[kind].sample}
            list={kind === "screen" ? "live-screen-paths" : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setValue(event.target.value);
              setInvalid(false);
            }}
          />
        </label>
        {expanded && kind === "screen" && <ScreenPaths projectId={projectId} />}
        {invalid && (
          <span role="alert">
            {kind === "screen" && needsRouteValues(value)
              ? "Replace each placeholder with a real value, like /invoice/42."
              : `Use a project ${kind === "scene" ? "preset name" : "path"} like ${entries[kind].sample}.`}
          </span>
        )}
        <button type="submit" className={field}>
          Review launch
        </button>
      </form>
    </details>
  );
}

export function ScreenMenu() {
  const live = useContext(Context);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function close(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  if (!live) return null;
  const button =
    "block w-full truncate rounded-md px-2 py-2 text-left text-[13px] hover:bg-[var(--ed-group)]";
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <button
        className="editor-chip flex h-8 items-center gap-1 px-2 text-[12px]"
        data-testid="canvas-live"
        title="Redesign a screen"
        aria-label="Redesign a screen"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <PanelsTopLeft size={15} />
        <span className="hidden lg:inline">Live</span>
      </button>
      {open && (
        <div className="editor-dialog fixed left-3 top-14 z-50 w-64 max-w-[calc(100vw-24px)] max-h-[calc(100dvh-72px)] overflow-y-auto p-1.5 text-[var(--text-primary)]">
          {live.blocked ? <div className="grid gap-2 p-2 text-[13px] leading-relaxed text-[var(--ed-text-secondary)]">
            <p className="font-medium text-[var(--text-primary)]">{playBlocked}</p>
            <PlayBlocked projectId={live.projectId} reason={live.blocked}
              button="min-h-8 rounded-md bg-[var(--ed-group)] px-2 py-2 text-left font-medium text-[var(--text-primary)]" />
          </div> : <button
            className={button}
            data-testid="canvas-live-new"
            onClick={() =>
              live.start({
                initialRoute: live.screen?.route,
                legacyCapture: live.screen?.legacyCapture,
                initialIntent: live.screen ? "Redesign " + live.screen.route : "Redesign this screen",
              })
            }
          >
            Redesign {live.screen?.route || "a screen"}
          </button>}
          <OpenPath projectId={live.projectId} start={live.start} />
          {live.latest?.previews?.length ? (
            <button
              className={button}
              onClick={() => {
                live.focus();
                setOpen(false);
              }}
            >
              Show ideas on canvas
            </button>
          ) : null}
          {live.recent.length > 0 && (
            <div className="px-2 pt-2 text-[11px] text-[var(--text-muted)]">Resume</div>
          )}
          {live.recent.map((item) => (
            <button
              key={item.sessionId}
              className={button}
              onClick={() => live.start({ sessionId: item.sessionId })}
            >
              {item.intent}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function LiveScreenRow() {
  const live = useContext(Context);
  const { state } = useCanvas();
  const [drag, setDrag] = useState<{
    id: string | null;
    pointer: number;
    revision: number;
    originX: number;
    originY: number;
    dx: number;
    dy: number;
    zoom: number;
  }>();
  const data = live?.latest;
  const row = data && screenStrip(data, state.items);
  const [nudge, setNudge] = useState<{
    id: string | null; session: string; revision: number; dx: number; dy: number;
  }>();
  const keys = nudge && nudge.session === data?.session.sessionId && nudge.revision === data.session.revision
    ? nudge : undefined;
  // Preview key repeats immediately and persist the burst as one undoable move.
  const commitNudge = useEffectEvent(() => {
    if (!keys || !live || live.layoutBusy) return;
    const card = row?.cards.find(c => c.id === keys.id);
    if (!card) return;
    void live.arrange({ action: "arrange", change: { position: {
      optionId: card.id, x: Math.round(card.x + keys.dx), y: Math.round(card.y + keys.dy),
    } } }).finally(() => setNudge(undefined));
  });
  useEffect(() => {
    if (!keys) return;
    const timer = setTimeout(() => commitNudge(), 160);
    return () => clearTimeout(timer);
  }, [keys]);
  if (!data || !row || !live) return null;
  const locked = live.layoutBusy || data.session.status === "rendering";
  const editable = !data.session.draft && !data.session.approval;
  const move = (optionId: string | null, x: number, y: number) =>
    live.arrange({
      action: "arrange",
      change: { position: { optionId, x: Math.round(x), y: Math.round(y) } },
    });
  return (
    <section
      aria-label="Live screen ideas"
      data-testid="canvas-screen-row"
      className="pointer-events-none absolute text-[var(--text-primary)]"
      style={{ left: row.x, top: row.y, width: row.width }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="pointer-events-auto flex w-fit max-w-full items-center gap-3">
        <button
          className="min-w-0 truncate text-left text-[18px] font-medium"
          disabled={locked}
          onClick={() => live.start({ sessionId: data.session.sessionId })}
        >
          {data.session.route} · {data.session.intent} ↗
        </button>
        {editable && data.layoutUndo && (
          <button
            type="button"
            aria-label="Undo live layout"
            disabled={locked}
            onClick={() => live.arrange({ action: "undo" })}
          >
            <Undo2 size={20} />
          </button>
        )}
        {editable && data.layoutRedo && (
          <button
            type="button"
            aria-label="Redo live layout"
            disabled={locked}
            onClick={() => live.arrange({ action: "redo" })}
          >
            <Redo2 size={20} />
          </button>
        )}
        {editable && !!data.session.layout?.positions?.length && (
          <button
            type="button"
            className="shrink-0 text-[15px]"
            disabled={locked}
            onClick={() => live.arrange({ action: "arrange", change: { reset: true } })}
          >
            Tidy up
          </button>
        )}
        {live.layoutError && <span role="alert">{live.layoutError}</span>}
      </div>
      {row.cards.map((card) => {
        const moving = drag?.id === card.id && drag.revision === data.session.revision ? drag : undefined;
        const offset = moving ?? (keys?.id === card.id ? keys : undefined);
        return (
          <div
            key={card.id ? "idea-" + card.id : "original"}
            className="pointer-events-auto absolute w-[480px]"
            style={{
              left: card.x - row.x + (offset?.dx ?? 0),
              top: card.y - row.y + (offset?.dy ?? 0),
              zIndex: moving ? 2 : undefined,
            }}
          >
            <button
              className="w-[480px] shrink-0 text-left"
              aria-label={"Open live design · " + card.title}
              disabled={locked}
              onClick={() =>
                live.start({
                  sessionId: data.session.sessionId,
                  initialCompare: card.id !== data.session.activeId,
                })
              }
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- Session thumbnails never leave the authenticated view. */}
              <img
                className="rounded-panel shadow-sm"
                width={480}
                height={300}
                draggable={false}
                src={card.image}
                alt=""
              />
              <span className="mt-2 block truncate pl-9 text-[15px]">
                {card.title}
                {card.id === data.session.activeId && (data.session.draft ? " · Kept" : " · Current")}
              </span>
            </button>
            {editable && (
              <button
                type="button"
                aria-label={"Move " + card.title + " on canvas"}
                title="Drag to move, or use the arrow keys"
                aria-disabled={locked}
                className="absolute bottom-0 left-0 flex size-8 touch-none cursor-grab items-center justify-center active:cursor-grabbing"
                onKeyDown={(event) => {
                  const distance = event.shiftKey ? 64 : 8;
                  const dx =
                    event.key === "ArrowLeft" ? -distance : event.key === "ArrowRight" ? distance : 0;
                  const dy = event.key === "ArrowUp" ? -distance : event.key === "ArrowDown" ? distance : 0;
                  if (!dx && !dy) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (locked || drag || (keys && keys.id !== card.id)) return;
                  setNudge({ id: card.id, session: data.session.sessionId, revision: data.session.revision,
                    dx: (keys?.dx ?? 0) + dx, dy: (keys?.dy ?? 0) + dy });
                }}
                onPointerDown={(event) => {
                  if (locked || keys || !event.isPrimary || event.button !== 0 || drag) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setDrag({
                    id: card.id,
                    revision: data.session.revision,
                    pointer: event.pointerId,
                    originX: event.clientX,
                    originY: event.clientY,
                    dx: 0,
                    dy: 0,
                    zoom: state.viewport.zoom,
                  });
                }}
                onPointerMove={(event) => {
                  if (moving?.pointer !== event.pointerId) return;
                  setDrag({
                    ...moving,
                    dx: (event.clientX - moving.originX) / moving.zoom,
                    dy: (event.clientY - moving.originY) / moving.zoom,
                  });
                }}
                onPointerCancel={() => setDrag(undefined)}
                onPointerUp={(event) => {
                  if (drag?.pointer !== event.pointerId) return;
                  if (!locked && moving && (moving.dx || moving.dy)) {
                    void move(card.id, card.x + moving.dx, card.y + moving.dy).finally(() =>
                      setDrag(undefined),
                    );
                  } else setDrag(undefined);
                }}
              >
                <GripVertical size={22} />
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
