import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudAction, CloudRequest, CloudResponse } from "@/lib/cloud/types";

export type EditorProps = {
  projectId: string;
  sessionId?: string;
  token?: string;
  initialRoute?: string;
  initialCompare?: boolean;
  initialIntent?: string;
  onExit?: () => void;
  onSession?: (data: CloudResponse) => void;
};
export type Send = (action: CloudAction, revision?: number) => Promise<boolean>;

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function request(body: CloudRequest, token: string | undefined, signal: AbortSignal, cached?: CloudResponse): Promise<CloudResponse> {
  const response = await fetch("/api/cloud", {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
  });
  if (response.status === 204 && cached && body.action === "status") return cached;
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.session) {
    throw new RequestError(response.status, typeof result?.error === "string" ? result.error : "Couldn’t open this preview.");
  }
  if (body.projectId !== result.session.projectId || (body.sessionId && result.session.sessionId !== body.sessionId)) {
    throw new RequestError(403, "The project changed. Open the session again.");
  }
  return result;
}

// Never replay a mutation on top of a newly read revision. A late poll can't
// replace a response from an edit, even if the request completes out of order.
export function useCloudSession({ projectId, sessionId, token, initialRoute, initialIntent, onExit, onSession }: EditorProps) {
  // Pin opening context for this mount. Canvas updates must never start new work.
  const [opening] = useState(() => ({
    route: initialRoute,
    intent: initialIntent?.trim() || "Explore this app",
    embedded: Boolean(onExit),
  }));
  const [data, setData] = useState<CloudResponse>();
  const [pending, setPending] = useState<CloudAction["action"] | undefined>("open");
  const [error, setError] = useState("");
  const task = useRef("");
  const latest = useRef<CloudResponse | undefined>(undefined);
  const foreground = useRef<AbortController | null>(null);
  const generation = useRef(0);

  const update = useCallback(async (action?: CloudAction, revision?: number, poll = false) => {
    if (foreground.current) {
      if (action?.action !== "cancel") return false;
      foreground.current.abort();
    }
    const controller = new AbortController();
    const cached = latest.current;
    const before = cached?.session;
    const id = before?.sessionId || sessionId;
    if (poll && !id) return false;
    if (!poll) {
      foreground.current = controller;
      generation.current++;
      setPending(action?.action ?? "open");
      setError("");
    }
    const turn = generation.current;
    const current = () => turn === generation.current;
    try {
      if (!id) task.current ||= crypto.randomUUID();
      const firstAction = action ?? (id ? { action: "resume" } : {
        action: "open", taskId: task.current, explicit: true, intent: opening.intent, route: opening.route,
      });
      const read = (command: CloudAction, key?: string, version?: number) =>
        request({ ...command, sessionId: key, projectId, revision: version }, token, controller.signal, poll ? cached : undefined);
      let result: CloudResponse;
      let conflict = "";
      try {
        if (firstAction.action === "cancel") {
          // A render may have finished, failed or never reached the server.
          // Only cancel a still-running attempt, with a matching revision.
          result = await read({ action: "status" }, id);
          if (current() && result.session.status === "rendering" && before &&
              result.session.revision === before.revision + (before.status === "rendering" ? 0 : 1)) {
            result = await read(firstAction, id, result.session.revision);
          }
        } else {
          const version = firstAction.action === "status" && !poll ? undefined : revision ?? before?.revision;
          result = await read(firstAction, id, version);
        }
      } catch (e) {
        if (!id || !current() || !(e instanceof RequestError) || e.status !== 409 || poll) throw e;
        result = await read({ action: "status" }, id);
        conflict = e.message;
      }
      if (!current()) return false;
      if (!action && !conflict && !result.session.plan && result.session.status === "new") {
        result = await read({ action: "plan" }, result.session.sessionId, result.session.revision);
      }
      if (!current() || (before && result.session.revision < before.revision)) return false;
      if (!id && !opening.embedded) {
        const url = new URL(location.href);
        url.searchParams.set("sessionId", result.session.sessionId);
        history.replaceState(history.state, "", url);
      }
      latest.current = result;
      setData(result);
      if (conflict) setError(conflict);
      return !conflict;
    } catch (e) {
      if (!current()) return false;
      if (e instanceof RequestError && [401, 403, 404].includes(e.status)) {
        latest.current = undefined;
        setData(undefined);
      }
      setError(e instanceof RequestError ? e.message : "The connection was interrupted. Check the saved version before trying again.");
      return false;
    } finally {
      if (!poll && current()) {
        foreground.current = null;
        setPending(undefined);
      }
    }
  }, [projectId, sessionId, token, opening]);

  // A single, explicit build request can render up to three missing previews.
  // Stop on any conflict, failed render, cancellation, or unmount. Polling never
  // launches a render. Each request uses its predecessor's committed revision.
  async function buildPreviews(ids: (string | null)[]) {
    let revision = data?.session.revision;
    for (const optionId of ids.slice(0, 3)) {
      if (revision === undefined || !await update({ action: "switch", optionId }, revision)) return;
      const session = latest.current?.session;
      if (!session || session.error || session.activeId !== optionId || session.status !== "ready") return;
      revision = session.revision;
    }
  }

  const notified = useRef<CloudResponse | undefined>(undefined);
  useEffect(() => {
    if (data && notified.current !== data) {
      notified.current = data;
      onSession?.(data);
    }
  }, [data, onSession]);

  const invalidate = useCallback(() => {
    generation.current++;
    foreground.current?.abort();
    foreground.current = null;
  }, []);

  useEffect(() => {
    const start = setTimeout(() => void update(), 0);
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    let delay = 1500;
    async function poll() {
      if (closed || document.hidden || polling) return;
      clearTimeout(timer);
      polling = true;
      const before = latest.current;
      if (before) await update({ action: "status" }, undefined, true);
      polling = false;
      const after = latest.current;
      // Check promptly while waiting for the agent, back off on idle canvases.
      delay = after !== before || after?.session.status === "rendering"
        ? 1500 : Math.min(delay * 1.5, after?.session.options.length ? 12000 : 3500);
      if (!closed && !document.hidden) timer = setTimeout(poll, delay);
    }
    function wake() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    timer = setTimeout(poll, delay);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      clearTimeout(timer);
      clearTimeout(start);
      invalidate();
    };
  }, [update, invalidate]);

  return { data, pending, busy: !!pending, error, buildPreviews, send: update, refresh: () => update(data ? { action: "status" } : undefined) };
}
