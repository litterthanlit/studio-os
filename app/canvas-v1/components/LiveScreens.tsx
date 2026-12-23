"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useAuthToken } from "@convex-dev/auth/react";
import { PanelsTopLeft } from "lucide-react";
import { useStudioProjects } from "@/hooks/use-studio-projects";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { screenRoute, screenStrip } from "@/lib/cloud/canvas";
import type { CloudResponse } from "@/lib/cloud/types";

const Editor = dynamic(() => import("@/app/cloud/Account").then((m) => m.Account));
type Launch = { sessionId?: string; initialRoute?: string; initialIntent?: string; initialCompare?: boolean };
type Recent = { sessionId: string; intent: string };
type Bridge = {
  route?: string;
  recent: Recent[];
  latest?: CloudResponse;
  start: (launch: Launch) => void;
  focus: () => void;
};
const Context = createContext<Bridge | undefined>(undefined);

export function LiveScreens({ projectId, children }: { projectId: string; children: ReactNode }) {
  const { signedIn, projects } = useStudioProjects();
  const project = projects.find((p) => p.id === projectId || p.convexProjectId === projectId);
  const token = useAuthToken();
  if (
    !signedIn ||
    !token ||
    !project?.cloudEligible ||
    !project.convexProjectId ||
    project.source !== "convex"
  )
    return children;
  return (
    <BridgeProvider key={project.convexProjectId} id={project.convexProjectId} token={token}>
      {children}
    </BridgeProvider>
  );
}

function BridgeProvider({ id, token, children }: { id: string; token: string; children: ReactNode }) {
  const { state, dispatch, flushLocalDraft, savedCanvasLoaded } = useCanvas();
  const [launch, setLaunch] = useState<Launch | undefined>(() => {
    if (typeof window === "undefined") return;
    const sessionId = new URLSearchParams(location.search).get("live");
    if (sessionId && /^[a-zA-Z0-9_-]{1,96}$/.test(sessionId)) return { sessionId };
  });
  const [latest, setLatest] = useState<CloudResponse>();
  const [recent, setRecent] = useState<Recent[]>([]);

  const [canvasKey, setCanvasKey] = useState(() =>
    typeof window !== "undefined" ? new URLSearchParams(location.search).get("screenSession") : undefined,
  );
  const initialFocus = useRef(Boolean(canvasKey));
  const selected = state.items.find((item) => item.id === state.selection.activeItemId);
  const route = screenRoute(selected);
  useEffect(() => {
    if (launch) return;
    const abort = new AbortController();
    async function read(body: object) {
      const result = await fetch("/api/cloud", {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: abort.signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ projectId: id, ...body }),
      });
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
        setLatest(saved);
    }
    void load().catch(() => {
      if (!abort.signal.aborted) {
        setRecent([]);
        setLatest(undefined);
      }
    });
    return () => abort.abort();
  }, [launch, id, token, canvasKey]);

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
  if (launch) return <Editor {...launch} projectId={id} onExit={exit} onSession={onSession} />;
  return (
    <Context.Provider
      value={{
        latest,
        route,
        recent,
        focus,
        start(request) {
          flushLocalDraft?.();
          setLaunch(request);
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function RedesignScreen({ route }: { route?: string }) {
  const live = useContext(Context);
  if (!live || !route) return null;
  return (
    <button
      type="button"
      className="flex items-center gap-1.5 rounded-md bg-[var(--ed-group)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
      data-testid="redesign-selected-screen"
      onClick={(event) => {
        event.stopPropagation();
        live.start({ initialRoute: route, initialIntent: "Redesign " + route });
      }}
    >
      <PanelsTopLeft size={14} />
      Redesign screen
    </button>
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
        <div className="editor-dialog fixed left-3 top-14 z-50 w-64 max-w-[calc(100vw-24px)] p-1.5 text-[var(--text-primary)]">
          <button
            className={button}
            data-testid="canvas-live-new"
            onClick={() =>
              live.start({
                initialRoute: live.route,
                initialIntent: live.route ? "Redesign " + live.route : "Redesign this screen",
              })
            }
          >
            Redesign {live.route || "a screen"}
          </button>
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
  const data = live?.latest;
  const row = data && screenStrip(data, state.items);
  if (!data || !row || !live) return null;
  return (
    <section
      aria-label="Live screen ideas"
      data-testid="canvas-screen-row"
      className="absolute text-[var(--text-primary)]"
      style={{ left: row.x, top: row.y, width: row.width }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        className="mb-4 block max-w-full truncate text-left text-[18px] font-medium"
        onClick={() => live.start({ sessionId: data.session.sessionId })}
      >
        {data.session.route} · {data.session.intent} ↗
      </button>
      <div className="flex gap-6">
        {row.cards.map((card) => (
          <button
            key={card.id ? "idea-" + card.id : "original"}
            className="w-[480px] shrink-0 text-left"
            aria-label={"Open live design · " + card.title}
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
            <span className="mt-2 block truncate text-[15px]">
              {card.title}
              {card.id === data.session.activeId && (data.session.draft ? " · Kept" : " · Current")}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
