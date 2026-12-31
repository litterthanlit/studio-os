import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LiveSurface, PlayResponse } from "@/lib/cloud/live";
import { runsVite } from "@/lib/cloud/launch";
import type { CloudAction, CloudRequest, CloudResponse, CloudSession } from "@/lib/cloud/types";

export type EditorProps = {
  projectId: string;
  sessionId?: string;
  token?: string;
  initialRoute?: string;
  legacyCapture?: true;
  initialCompare?: boolean;
  initialIntent?: string;
  onExit?: () => void;
  onSession?: (data: CloudResponse) => void;
};
export type Send = (action: CloudAction, revision?: number) => Promise<boolean>;

export function supportsDiscovery(s: CloudSession) {
  if (s.route.startsWith("/_studio/static/"))
    return !s.scrollY && !s.runtime && !!s.suggestedDrawing && !!s.plan?.command.startsWith("node static.mjs\n");
  return !s.scrollY && !s.runtime && !s.route.startsWith("/_studio/") &&
    runsVite(s.plan);
}

function sameAdaptiveScreen(before: CloudSession, after: CloudSession) {
  const identity = (s: CloudSession) => JSON.stringify([s.projectId, s.sessionId, s.repoKey, s.baseSha,
    s.rootPath, s.installationId, s.plan?.digest, s.route, s.paths, s.selection?.selector, s.scope, s.theme, s.reducedMotion]);
  return before.consented && before.scope === "screen" && before.selection?.selector === ":screen" &&
    before.paths.length && supportsDiscovery(before) && supportsDiscovery(after) && identity(before) === identity(after);
}

/** Project drawing code always needs its own, revision-specific user gesture.
 * The ordinary layout path must never be able to boot a project program. */
export function mayUseDrawingCode(session: CloudSession) {
  return /^\/_studio\/(scene|static)\//.test(session.route) ||
    session.paths.some(path => /(?:^|\/)studio\.live\.js$/.test(path));
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function request(body: CloudRequest, token: string | undefined, signal: AbortSignal, cached?: CloudResponse): Promise<PlayResponse> {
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

// Never pass an archived frame through update(), which replaces the editor's
// current revision. Opening a capture can finish after the next adjustment.
export async function savedPicture(token: string | undefined, projectId: string, sessionId: string,
  id: string, capture: string, signal: AbortSignal) {
  const { savedImage } = await request({ action: "capture_image", projectId, sessionId, id }, token, signal);
  if (savedImage?.id !== id || savedImage.capture !== capture || !savedImage.image.startsWith("data:image/png;base64,"))
    throw new Error("Missing image");
  return savedImage;
}

export async function readReview(s: CloudSession, token: string | undefined, signal: AbortSignal) {
  const { sessionId, projectId, revision } = s;
  const result = await request({ action: "review_context", sessionId, projectId, revision }, token, signal);
  if (result.session.revision === revision && result.session.draft?.digest === s.draft?.digest)
    return result.reviewContext;
}

// Never replay a mutation on top of a newly read revision. A late poll can't
// replace a response from an edit, even if the request completes out of order.
export function useCloudSession({ projectId, sessionId, token, initialRoute, legacyCapture, initialIntent, onExit, onSession }: EditorProps) {
  // Pin opening context for this mount. Canvas updates must never start new work.
  const [opening] = useState(() => ({
    route: initialRoute,
    legacyCapture,
    intent: initialIntent?.trim() || "Explore this app",
    embedded: Boolean(onExit),
  }));
  const [data, setData] = useState<CloudResponse>();
  const [player, setPlayer] = useState<{ live: LiveSurface; initial: CloudSession; branchId?: string }>();
  const [pending, setPending] = useState<CloudAction["action"] | undefined>("open");
  const [error, setError] = useState("");
  // This version of the app can't start in Play, so opening it again would fail the same way.
  const [blocked, setBlocked] = useState(false);
  const [pollError, setPollError] = useState("");
  // Keep the draft in this mount only. A refreshed credential must pass a
  // server-side owner check for this exact session before the UI can resume.
  const [verified, setVerified] = useState<{ token?: string }>();
  const credential = useRef(token);
  useLayoutEffect(() => { credential.current = token; }, [token]);
  const task = useRef("");
  const checkNow = useRef<(() => void) | undefined>(undefined);
  const pendingSave = useRef<string | undefined>(undefined);
  const latest = useRef<CloudResponse | undefined>(undefined);
  const foreground = useRef<AbortController | null>(null);
  const generation = useRef(0);

  const update = useCallback(async (action?: CloudAction, revision?: number,
    { poll = false, onExpired, drawing }: { poll?: boolean; onExpired?: () => void; drawing?: string } = {}) => {
    // Pin each operation to the credential it began with. Refreshing a JWT
    // must not tear down polling, abort Play or replay a foreground write.
    const bearer = credential.current;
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
      setBlocked(false);
      setPollError("");
    }
    const turn = generation.current;
    const current = () => turn === generation.current && (!poll || bearer === credential.current);
    try {
      if (!id) task.current ||= crypto.randomUUID();
      const firstAction = action ?? (before ? { action: "status" } : id ? { action: "resume" } : {
        action: "open", taskId: task.current, explicit: true, intent: opening.intent, route: opening.route,
        legacyCapture: opening.legacyCapture,
      });
      const saveId = firstAction.action === "capture" || firstAction.action === "tune_many"
        ? firstAction.saveId : undefined;
      if (saveId) pendingSave.current = saveId;
      const read = (command: CloudAction, key?: string, version?: number) =>
        request({ ...command, sessionId: key, projectId, revision: version }, bearer, controller.signal, poll ? cached : undefined);
      let result: PlayResponse;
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
        // A failed render may have rolled the session forward by two revisions.
        // Refresh its head once, never replay a capture or edit automatically.
        const render = ["capture", "play", "discover_controls", "restore_capture", "tune_many"].includes(firstAction.action);
        const checkStatus = e instanceof RequestError
          ? e.status === 409 || (render && [422, 503].includes(e.status)) || (saveId && e.status >= 500)
          : !!saveId;
        if (!id || !current() || poll || !checkStatus) throw e;
        result = await read({ action: "status" }, id);
        if (!saveId || result.lastPlaySaveId !== saveId) {
          conflict = e instanceof RequestError ? e.message : "Save unconfirmed. Your adjustments are still here.";
        }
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
      // A 204 also confirms the connection is back. Do not clear an explicit
      // save error until the owner acts, even when the background read succeeds.
      if (pendingSave.current && result.lastPlaySaveId === pendingSave.current) {
        pendingSave.current = undefined;
        setError("");
      }
      if (!cached || credential.current === bearer)
        setVerified(previous => previous && previous.token === bearer ? previous : { token: bearer });
      if (poll) setPollError("");
      if (poll && result === cached) return true;
      // Runtime bytes are ephemeral. Even owner canvas callbacks only see
      // stored session fields. A failed or delayed request cannot open Play.
      const { live, ...stored } = result;
      if ((firstAction.action === "play" || firstAction.action === "discover_controls") && !conflict) {
        const discover = firstAction.action === "discover_controls";
        const direct = !discover && firstAction.confirmPath && firstAction.confirmPath === before?.playPath &&
          stored.session.paths.length === 1 && stored.session.paths[0] === firstAction.confirmPath;
        const adaptive = !!before?.activeId && cached?.adaptiveOptions?.includes(before.activeId);
        const allowed = live?.kind === "adaptive"
          ? before && sameAdaptiveScreen(before, stored.session) &&
            (!drawing || (stored.session.revision === before.revision + 2 && stored.session.suggestedDrawing === drawing)) &&
            (discover ? !before.activeId && !cached?.adaptiveOptions?.length : adaptive && stored.session.activeId === before.activeId) &&
            !!stored.session.activeId && stored.adaptiveOptions?.includes(stored.session.activeId) &&
            live.sheet.controls.length > 0 && stored.session.options.some(o => o.id === stored.session.activeId &&
              o.controls.length === live.sheet.controls.length && o.controls.every((c, i) => c.id === live.sheet.controls[i].id))
          : !discover && !adaptive && (live?.kind === "layout" || direct || (before && mayUseDrawingCode(before)));
        if (live && before && allowed &&
            stored.session.activeId && stored.session.consented && !stored.session.draft)
          setPlayer({ live, initial: stored.session });
        else conflict = discover ? "Studio couldn’t find controls for these files. You can still ask your agent for ideas."
          : "Live controls are unavailable for this idea. Try the regular sliders.";
      }
      // Only our successful fork can move the running player to a different
      // option. A status refresh (including a failed fork) never retargets it.
      if (!conflict && firstAction.action === "restore_capture" && firstAction.fork) {
        const branchId = stored.session.activeId;
        if (branchId) setPlayer(p => p && { ...p, branchId });
      }
      if (!stored.session.consented || stored.session.dismissed || stored.session.status === "cancelled")
        setPlayer(undefined);
      latest.current = stored;
      setData(stored);
      if (conflict) setError(conflict);
      return !conflict;
    } catch (e) {
      if (!current()) return false;
      if (cached && e instanceof RequestError && (e.status === 401 || (poll && [409, 422].includes(e.status)))) {
        if (e.status === 401) onExpired?.();
        setVerified(undefined);
        setPollError(e.status === 401 ? "Reconnecting to Studio. Your edits are still here." : e.message);
        return false;
      }
      const lostSession = e instanceof RequestError && [403, 404].includes(e.status);
      if (lostSession) {
        setPlayer(undefined);
        latest.current = undefined;
        setData(undefined);
      }
      if (!cached) setBlocked(e instanceof RequestError && e.status === 422);
      const report = poll && !lostSession ? setPollError : setError;
      report(e instanceof RequestError ? e.message : "The connection was interrupted. Check the saved version before trying again.");
      return false;
    } finally {
      if (!poll && current()) {
        foreground.current = null;
        setPending(undefined);
      }
    }
  }, [projectId, sessionId, opening]);

  // One owner gesture for one disclosed file. Never follow a changed hint,
  // account, revision or startup plan into a selection or a local frame.
  const start = data?.session;
  const path = start?.suggestedDrawing;
  const openInPlay = start && path && start.status === "consent" && !start.consented && !start.selection &&
    !start.paths.length && !start.options.length && !start.playPath && !start.dismissed && !start.draft &&
    start.availablePaths.includes(path) && supportsDiscovery(start) ? async () => {
    if (!start.plan || latest.current !== data || credential.current !== token) return;
    const matches = (s: CloudSession | undefined, revision: number): s is CloudSession =>
      !!s && credential.current === token && s.revision === revision && s.consented && !s.dismissed && !s.error &&
      s.sessionId === start.sessionId && s.projectId === start.projectId && s.baseSha === start.baseSha &&
      s.rootPath === start.rootPath && s.repoKey === start.repoKey && s.installationId === start.installationId &&
      s.route === start.route && s.plan?.digest === start.plan?.digest && supportsDiscovery(s) &&
      !s.playPath && !s.options.length && s.suggestedDrawing === path && s.availablePaths.includes(path);
    if (!await update({ action: "consent", digest: start.plan.digest }, start.revision)) return;
    const preview = latest.current?.session;
    if (!matches(preview, start.revision + 2) || preview.status !== "ready" || preview.selection || preview.paths.length) return;
    if (!await update({ action: "select", selector: ":screen", scope: "screen", paths: [path] }, preview.revision)) return;
    const selected = latest.current?.session;
    if (!matches(selected, preview.revision + 1) || selected.status !== "waiting_for_agent" ||
        selected.scope !== "screen" || selected.selection?.selector !== ":screen" ||
        selected.paths.length !== 1 || selected.paths[0] !== path) return;
    await update({ action: "discover_controls" }, selected.revision, { drawing: path });
  } : undefined;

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

  const refreshing = !!data && !!verified && verified.token !== token;
  const reconnecting = !!data && !verified;
  const notified = useRef<CloudResponse | undefined>(undefined);
  useEffect(() => {
    if (data && !refreshing && !reconnecting && notified.current !== data) {
      notified.current = data;
      onSession?.(data);
    }
  }, [data, onSession, refreshing, reconnecting]);

  const wasPlaying = useRef(false);
  const waiting = data?.session.status === "waiting_for_agent";
  useEffect(() => {
    // Don't wait out an idle poll when we leave Play or send a request.
    if ((wasPlaying.current && !player) || waiting) checkNow.current?.();
    wasPlaying.current = !!player;
  }, [player, waiting]);

  const invalidate = useCallback(() => {
    generation.current++;
    foreground.current?.abort();
    foreground.current = null;
  }, []);

  useEffect(() => {
    // Check access independently, even during a long render. A 204 verifies
    // this owner and revision. Never replace the editor or replay the action.
    const cached = latest.current;
    if (!refreshing || !cached) return;
    const controller = new AbortController();
    const { sessionId, revision } = cached.session;
    void request({ action: "status", projectId, sessionId, revision }, token, controller.signal, cached)
      .then(() => {
        if (!controller.signal.aborted) setVerified({ token });
      })
      .catch(e => {
        if (controller.signal.aborted) return;
        if (e instanceof RequestError && [403, 404].includes(e.status)) {
          invalidate();
          setPending(undefined);
          setPlayer(undefined);
          latest.current = undefined;
          setData(undefined);
          setError(e.message);
        } else {
          setVerified(undefined);
          setPollError("Reconnecting to Studio. Your edits are still here.");
        }
      });
    return () => controller.abort();
  }, [refreshing, projectId, token, invalidate]);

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
      const ok = before && await update({ action: "status", ...(before.session.error ? { observedError: true } : {}) }, undefined, { poll: true });
      polling = false;
      const after = latest.current;
      // Check promptly while waiting for the agent, back off on idle canvases.
      delay = !ok || after !== before || after?.session.status === "rendering"
        ? 1500 : Math.min(delay * 1.5, after?.session.options.length && after.session.status !== "waiting_for_agent" ? 12000 : 3500);
      if (!closed && !document.hidden) timer = setTimeout(poll, delay);
    }
    function wake() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    checkNow.current = wake;
    timer = setTimeout(poll, delay);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      closed = true;
      checkNow.current = undefined;
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      clearTimeout(timer);
      clearTimeout(start);
      invalidate();
    };
  }, [update, invalidate]);

  return { data, openInPlay, player, closePlayer: () => setPlayer(undefined), pending, busy: !!pending, reconnecting, refreshing,
    error: error || pollError, blocked, buildPreviews, send: update, refresh: () => update(data ? { action: "status" } : undefined) };
}
