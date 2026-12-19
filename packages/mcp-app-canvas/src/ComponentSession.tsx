import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import {
  parseEmbedTicket,
  resolveComponent,
  studioOrigin,
  trackDecision,
  type ComponentTarget,
} from "./component-session";
import type { HostTheme } from "./types";

type Props = {
  app: App;
  result: unknown;
  theme: HostTheme;
  sessionSignal: AbortSignal;
};

/** A session belongs to exactly one tool result. The host remounts it on replacement. */
export function ComponentSession({ app, result, theme, sessionSignal }: Props) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const themeRef = useRef(theme);
  const noteSave = useRef<ReturnType<typeof trackDecision> | null>(null);
  const [origin] = useState(studioOrigin);
  const [target, setTarget] = useState<ComponentTarget | null>(null);
  const [frame, setFrame] = useState<ReturnType<typeof parseEmbedTicket>>(null);
  const [ready, setReady] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  const [progress, setProgress] = useState("Opening the component…");

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, sessionSignal]);
    const timeout = setTimeout(() => {
      controller.abort();
      setStopped(true);
    }, 240_000);
    // Let a cancelled mount exit before spending a single-use ticket.
    void Promise.resolve().then(async () => {
      if (result === null) return; // Waiting for the host’s tool result.
      const bridge = app.getHostCapabilities()?.serverTools === undefined ? null : app;
      const decision = await resolveComponent(result, origin, bridge, signal, setProgress);
      signal.throwIfAborted();
      setTarget(decision);
      if (decision) noteSave.current = trackDecision(app, decision);
      if (!decision || !bridge) {
        setStopped(true);
        return;
      }
      setProgress("Connecting to Studio OS…");
      const { projectId, decisionId } = decision;
      const response = await app.callServerTool({
        name: "app_create_embed_ticket", arguments: { projectId, decisionId },
      }, { signal, timeout: 15_000 });
      signal.throwIfAborted();
      const session = parseEmbedTicket(response, origin, projectId, decisionId);
      if (session) setFrame(session);
      else setStopped(true);
    }).catch(() => {
      if (!signal.aborted) setStopped(true);
    }).finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [app, result, origin, sessionSignal]);

  useLayoutEffect(() => {
    themeRef.current = theme;
    if (ready) iframe.current?.contentWindow?.postMessage({ type: "studio-os:theme-change", theme }, origin);
  }, [theme, ready, origin]);

  useLayoutEffect(() => {
    if (!frame || !target) return;
    let sent = false;
    let active = false;
    let closed = false;
    function stop() {
      closed = true;
      setFrame(null);
      setReady(false);
      setStopped(true);
    }
    const timer = setTimeout(stop, 15_000);
    const receive = (event: MessageEvent) => {
      const child = iframe.current?.contentWindow;
      if (closed || sessionSignal.aborted || !child || event.source !== child || event.origin !== origin) return;
      const message = event.data;
      if (active && message?.type === "studio-os:component-saved") {
        noteSave.current?.(message);
        return;
      }
      if (message?.type === "studio-os:embed-error") return stop();
      if (message?.type !== "studio-os:embed-ready" && message?.type !== "studio-os:canvas-ready") return;
      if (message.projectId !== frame.project || message.decisionId !== target.decisionId) return stop();
      if (message.type === "studio-os:embed-ready" && !sent) {
        sent = true;
        child.postMessage({
          type: "studio-os:embed-init",
          hostKind: "mcp-app",
          theme: themeRef.current,
          ...(frame.ticket ? { ticket: frame.ticket } : {}),
        }, origin);
      } else if (message.type === "studio-os:canvas-ready" && sent) {
        clearTimeout(timer);
        active = true;
        setReady(true);
      }
    };
    window.addEventListener("message", receive);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
  }, [frame, origin, target, sessionSignal]);

  return (
    <div className="sos-app-shell">
      <header className="sos-toolbar">
        <div className="sos-toolbar-group">
          <span className="sos-brand-dot" aria-hidden="true" />
          <strong className="sos-project-name">{target?.name || "Studio OS"}</strong>
        </div>
        {target && (
          <a
            className="sos-btn"
            href={target.resumeUrl}
            rel="noopener noreferrer"
            target="_blank"
            onClick={(event) => {
              if (!app.getHostCapabilities()?.openLinks) return;
              event.preventDefault();
              void app.openLink({ url: target.resumeUrl }).then((response) => {
                if (response.isError) setShowUrl(true);
              }).catch(() => setShowUrl(true));
            }}
          >Open in Studio OS</a>
        )}
      </header>
      {target && (showUrl || (stopped && !app.getHostCapabilities()?.openLinks)) && (
        <p className="sos-session-link">Copy this link to resume in your browser. {target.resumeUrl}</p>
      )}
      <div className="sos-component-stage">
        {!ready && (
          <div className="sos-session-note" role="status">
            {stopped ? (
              <>
                <strong>{target ? "Inline editing is unavailable" : "Component preparation paused"}</strong>
                {target ? (
                  <p>Resume this decision in Studio OS.</p>
                ) : (
                  <p>Ask your agent to check the original component request and resume it with open_component.</p>
                )}
              </>
            ) : <><span className="sos-brand-dot" aria-hidden="true" />{progress}</>}
          </div>
        )}
        {frame && (
          <iframe
            ref={iframe}
            className="sos-live-frame"
            data-ready={ready}
            title="Studio OS live component"
            src={frame.embedUrl}
            allow="clipboard-read; clipboard-write"
          />
        )}
      </div>
    </div>
  );
}
