import { combineSections, rememberFrame } from "./screen";
import { reviewContext } from "./review-context";
import { maxCloudFrameBytes } from "./frame-parts";
import { composeOption, guideVariation } from "./composition";
import { changeLayout } from "./layout";
import { visibleSiblings } from "./scope";
import { runsVite } from "./launch";
import {
  addPin, currentRequests, markedScreen, pinNotes, pointedBindings, resolveSubmittedPins, validatePin,
  withSharedPins, withoutRecipes,
} from "./annotations";
import { validPlayFocus } from "./mark";
import { suggestDrawing } from "./adaptive/suggest";
import { staticEntry } from "./runner/static";
import { createAdaptiveOption } from "./adaptive";
import type { LiveSurface } from "./live";
import { createHash, randomUUID } from "node:crypto";
import { CloudError, applyEdits, digest, editable, exactEdits, parseCloudRequest } from "./edits";
import { captureLimit, capturedMoments, restoreMoment, saveMoment, setRuntime, setValues } from "./moments";
import { cloudOptionSchema } from "./schema";
import { liveRoute } from "./canvas";
import {
  sameLink,
  sharesSelection,
  type SessionSummary,
  type Checkpoint,
  type CloudLink,
  type CloudRecord,
  type CloudStore,
  type Write,
} from "./store";
import type { CloudFrame, CloudOption, CloudResponse, CloudRunner, CloudSession, PlayAnnotation, RenderInput } from "./types";
import { pastChoices, type ApprovedChoice } from "../verify/choice";

type Files = RenderInput["files"];
export type CloudServices = {
  projectId: string;
  role: "owner" | "agent";
  origin: string;
  store: CloudStore;
  source: (link: CloudLink, route: string) => Promise<Files>;
  plan: (files: Files, rootPath: string, route: string) => NonNullable<CloudSession["plan"]> & { editablePaths?: string[]; basePath?: string };
  runner: CloudRunner;
  suggestInstrument?: (files: Files, session: CloudSession) => CloudOption | null | Promise<CloudOption | null>;
  head: (link: CloudLink) => Promise<string>;
  publish?: (link: CloudLink, draft: NonNullable<CloudSession["draft"]>, files: Files) => Promise<string>;
  publisherFor?: (link: CloudLink) => CloudServices["publish"];
  signal?: AbortSignal;
};

function stale(message = "The design changed. Review the latest version and try again."): never {
  throw new CloudError(message, 409);
}
function active(s: CloudSession) {
  return s.options.find((o) => o.id === s.activeId);
}

// Only comparison thumbnails can be dropped to make room. Saved captures,
// the kept draft and the full choice must fit together on the approval write.
function prepareWrite(record: CloudRecord, revision: number) {
  const { session } = record;
  session.revision = revision;
  session.canUndo = record.undo.length > 0;
  session.canRedo = record.redo.length > 0;
  while (record.previews?.length && Buffer.byteLength(JSON.stringify(record)) > 720000) {
    record.previews.shift();
  }
  if (Buffer.byteLength(JSON.stringify(record)) > 730000)
    throw new CloudError("Session full. Start another direction.", 413);
}

function checkpoint(s: CloudSession, otherId?: string | null): Checkpoint {
  const { activeId, draft, theme, reducedMotion, scrollY, runtime, playView, playFocus } = s;
  const other = otherId && otherId !== activeId && s.options.find(o => o.id === otherId);
  return {
    activeId, draft, values: active(s)?.controls.map(c => c.value),
    view: { theme, reducedMotion, scrollY, runtime, playView, playFocus },
    ...(other ? { other: { optionId: other.id, values: other.controls.map(c => c.value) } } : {}),
  };
}
const pressVersion = "two-axis-v1";
function captureDigest(frame: CloudFrame) {
  return digest([
    frame.image,
    frame.pressImage ?? null,
    frame.width,
    frame.height,
    frame.pressedScale ?? null,
    ...(frame.scrollY ? [frame.scrollY] : []),
  ]);
}

// Bump whenever a warm runner or its last frame can no longer satisfy the
// current capture contract. Expiring tickets still get their normal teardown.
const captureVersion = "adaptive-frame-v5";

// Hash file bytes, not an option name, formatted selector or mutable control.
// The first untouched starter and its original produce the same digest. Keep
// the approved app, launch recipe, view and any saved time in this identity.
function renderDigest(input: RenderInput, link: CloudLink, planDigest: string) {
  const hash = createHash("sha256").update(JSON.stringify([
    captureVersion, link, planDigest, input.rootPath, input.route, input.theme, input.reducedMotion,
    input.scrollY ?? 0, input.runtime ?? null, input.pressSelector ? [pressVersion, input.pressSelector] : null,
  ]));
  for (const path of Object.keys(input.files).sort()) {
    const bytes = input.files[path];
    hash.update(JSON.stringify([path, bytes.byteLength])).update(bytes);
  }
  return hash.digest("hex");
}

function fingerprint(edits: ReturnType<typeof exactEdits>) {
  return digest(
    edits
      .map(({ path, find, replace }) => [path, find, replace])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}
function untouched(record: CloudRecord) {
  const option = active(record.session);
  return !!record.instrument && !!option && record.instrument.digest === fingerprint(exactEdits(option));
}
function validateOptions(session: CloudSession, options: CloudOption[], files: Files, refining = false) {
  const ids = new Set(session.options.map((o) => o.id));
  // A refinement can add a slider, narrow its range or name a discovered
  // control without changing pixels. A new option title alone isn't enough.
  const identity = (option: CloudOption) => {
    const source = fingerprint(exactEdits(option));
    if (!refining) return source;
    return digest([source, option.controls.map(c => [c.min, c.max, c.step, c.unit,
      ...(option.adaptive ? [c.id, c.label.toLowerCase()] : [])]).sort()]);
  };
  const content = new Set(session.options.map(identity));
  if (options.length + ids.size > 24) throw new CloudError("Start a new direction for more alternatives.");
  for (const option of options) {
    if (session.scope === "screen" && option.controls.some((c) => c.unit === "scale"))
      throw new CloudError("Press controls require a selected element.");
    const edits = exactEdits(option);
    if (ids.has(option.id) || content.has(identity(option)))
      stale("Each idea needs a new ID and a distinct edit.");
    applyEdits(files, session, edits);
    ids.add(option.id);
    content.add(identity(option));
  }
}

function choice(s: CloudSession, picked: CloudOption, reason?: string): ApprovedChoice {
  const describe = (option: CloudOption) => ({ title: option.title, summary: option.summary });
  return {
    directionId: s.sessionId,
    pickedOptionMessageId: s.draft!.digest,
    optionId: picked.id,
    approvedAt: Date.now(),
    annotations: pinNotes(s),
    ...(reason ? { reason } : {}),
    choice: {
      asked: s.intent,
      screen: s.selection?.label,
      picked: { ...describe(picked), label: picked.id },
      over: s.options.filter((o) => o.id !== picked.id).map(describe),
    },
  };
}

const agentAllowed = new Set([
  "open",
  "discover",
  "status",
  "resume",
  "submit",
  "compose",
  "cancel",
  "screen",
  "source",
]);
const readOnly = new Set(["status", "resume"]);
// Each matching query reads up to eight large session records. Bound the
// total work for a resume request, including searches that never match.
const resumePageLimit = 6;
export async function cloudSession(services: CloudServices, body: unknown) {
  const req = parseCloudRequest(body);
  const agent = services.role === "agent";
  if (req.projectId !== services.projectId || (agent && !agentAllowed.has(req.action)))
    throw new CloudError("Owner access required.", 403);
  const { store } = services;
  const byTask = req.action === "open" || req.action === "discover" || req.action === "check";
  const key = byTask ? req.taskId : req.sessionId;
  if (!key) throw new CloudError("Session ID required.");
  const snapshot = await store.read(key, byTask, (!agent && req.action !== "review_context") || req.action === "screen",
    ["open", "resume", "status"].includes(req.action), req.action === "capture_image" ? req.id : undefined);
  const { link, preference } = snapshot;
  const saved = snapshot.record;
  if (saved && (!sameLink(saved.link, link) || saved.session.projectId !== req.projectId))
    stale("The connected repo changed. Compare with the new revision before continuing.");
  if (req.action === "check") {
    try {
      services.plan(await services.source(link, "/"), link.rootPath, "/");
      return { playable: true };
    } catch (error) {
      if (error instanceof CloudError && error.status === 422) return { playable: false, reason: error.message };
      throw error;
    }
  }
  // Resolve the operator's publishing policy on this same authorized snapshot.
  const publish = agent ? undefined : services.publisherFor ? services.publisherFor(link) : services.publish;
  if (req.action === "discover" && req.pointed) {
    // A reference to a mark can cross hosts. Search this owner's small recent
    // list only on that signal. Never fetch pixels or return notes in search.
    if (preference === "manual" || saved?.session.dismissed) return { preference, points: [] };
    const { route, pinNumber } = req.pointed;
    const recent = await store.recent?.() ?? [];
    const matches = await Promise.all(recent.map(async ({ sessionId }) => {
      const latest = await store.read(sessionId);
      const entry = latest.record;
      if (!entry || latest.preference === "manual" || !sameLink(latest.link, link) ||
          !sameLink(entry.link, link) || entry.session.projectId !== req.projectId ||
          entry.session.sessionId !== sessionId || (route && entry.session.route !== route)) return [];
      const { session, frameDigest } = entry;
      return currentRequests(session, frameDigest)
        .filter(p => !pinNumber || p.number === pinNumber)
        .map(p => ({ sessionId, revision: session.revision, intent: session.intent, route: session.route,
          pinNumber: p.number, pinId: p.id }));
    }));
    return { preference, points: matches.flat() };
  }
  if (req.action === "discover") {
    let recent: SessionSummary[] | undefined;
    let historyLimited = false;
    if (req.resume && (req.route || req.captureName) && store.matching) {
      recent = [];
      let cursor: string | null = null;
      for (let pages = 0; pages < resumePageLimit; pages++) {
        services.signal?.throwIfAborted();
        const page = await store.matching({ route: req.route, captureName: req.captureName, cursor, link });
        recent.push(...page.matches.slice(0, 4 - recent.length));
        cursor = page.cursor;
        if (cursor === null || recent.length === 4) break;
      }
      historyLimited = cursor !== null;
    } else if (req.resume) recent = await store.recent?.() ?? [];
    return {
      preference,
      ...(recent ? { recent } : {}),
      ...(historyLimited ? { historyLimited } : {}),
      ...(saved
        ? {
            session: {
              sessionId: saved.session.sessionId,
              dismissed: saved.session.dismissed,
              revision: saved.session.revision,
            },
          }
        : {}),
    };
  }
  if (
    req.action === "open" &&
    agent &&
    !req.explicit &&
    (preference === "manual" || (!req.visual && preference !== "always") || saved?.session.dismissed)
  ) {
    return { skipped: true, reason: saved?.session.dismissed ? "dismissed" : "preference" };
  }
  if (!saved && req.action !== "open") throw new CloudError("Session unavailable.", 404);
  const record: CloudRecord = saved
    ? structuredClone(saved)
    : {
        link,
        ...(req.action === "open" && req.legacyCapture && !agent ? { legacyCapture: true as const } : {}),
        undo: [],
        redo: [],
        session: {
          projectId: req.projectId,
          sessionId: randomUUID(),
          taskId: key,
          revision: 0,
          repoKey: link.repoKey,
          baseSha: link.baseSha,
          rootPath: link.rootPath,
          installationId: link.installationId,
          intent: req.action === "open" ? req.intent : "",
          preference,
          dismissed: false,
          route: req.action === "open" ? (req.route ?? "/") : "/",
          theme: "light",
          reducedMotion: false,
          scope: "instance",
          paths: [],
          options: [],
          activeId: null,
          consented: false,
          canUndo: false,
          canRedo: false,
          notes: [],
          availablePaths: [],
          publicationEnabled: !!publish,
          status: "new",
        },
      };
  let s = record.session;
  s.preference = preference;
  const sessionUrl = new URL("/cloud", services.origin);
  sessionUrl.searchParams.set("projectId", req.projectId);
  sessionUrl.searchParams.set("sessionId", s.sessionId);
  if (req.action === "capture_image") {
    const item = record.captures?.find(m => m.id === req.id);
    const frame = snapshot.frame;
    if (!item?.fullSize || !frame || !s.consented || s.dismissed || s.status === "cancelled" ||
        item.capture !== captureDigest(frame))
      throw new CloudError("Original image unavailable.", 404);
    // This is a private read. A historical picture must never become the
    // current editable or approvable frame, even if a later render drifted.
    return {
      session: withoutRecipes(s), sessionUrl: sessionUrl.href,
      savedImage: { id: req.id, capture: item.capture, image: frame.image,
        ...(frame.pressImage ? { pressImage: frame.pressImage } : {}) },
    } as CloudResponse;
  }
  const result = (frame = snapshot.frame): CloudResponse => ({
    session: agent ? withSharedPins(s) : withoutRecipes(s),
    ...(!agent && record.lastPlaySaveId ? { lastPlaySaveId: record.lastPlaySaveId } : {}),
    ...(record.job?.kind === "publish" && record.job.expiresAt > Date.now() ? { publishing: true } : {}),
    ...(!agent || sharesSelection(s) ? {
      ...(s.options.some(o => o.adaptive) ? { adaptiveOptions: s.options.filter(o => o.adaptive).map(o => o.id) } : {}),
      capture: record.frameDigest,
      ...(record.captures?.length ? { captures: capturedMoments(record, agent) } : {}),
    } : {}),
    ...(!agent && untouched(record) ? { untouchedInstrument: true } : {}),
    sessionUrl: sessionUrl.href,
    ...(snapshot.choices !== undefined ? {pastChoices: snapshot.choices ?? undefined}
      : record.memory ? { pastChoices: pastChoices([record.memory]) } : {}),
    ...(!agent && record.previews ? { previews: record.previews } : {}),
    ...(!agent && record.undo.at(-1)?.layout ? { layoutUndo: true } : {}),
    ...(!agent && record.redo.at(-1)?.layout ? { layoutRedo: true } : {}),
    ...(!agent && frame ? { frame } : {}),
  });
  async function save(extra: Omit<Write, "expected" | "record"> = {}) {
    const expected = s.revision;
    prepareWrite(record, expected + 1);
    try {
      await store.write({ expected, record, ...extra });
    } catch (error) {
      if (req.action !== "approve" || !s.approval?.verified) throw error;
      // The mutation can commit before its reply is lost. Confirm our exact
      // revision, decision and unique reservation on the authorized session.
      // Convex moves memory into the approvals ledger in the same transaction.
      const observed = await store.read(s.sessionId).catch(() => undefined);
      if (!observed || !sameLink(observed.link, link) ||
          JSON.stringify(observed.record) !== JSON.stringify({ ...record, memory: undefined }) ||
          (record.job && record.job.expiresAt <= Date.now())) throw error;
    }
    return result(extra.frame === null ? undefined : extra.frame);
  }
  if (req.action === "open") {
    const requested = req.route;
    function checkRoute(existing: string) {
      if (requested && requested !== existing && (agent || [requested, existing].some(r => r.startsWith("/_studio/"))))
        stale("This task already opened a different preview. Inspect a new task before opening this route.");
    }
    if (!saved) {
      try {
        return await save();
      } catch (error) {
        // A duplicate invocation that raced this one must reuse the winner.
        const latest = await store.read(key, true);
        const winner = latest.record;
        if (!winner || winner.session.projectId !== req.projectId || !sameLink(latest.link, link) ||
            !sameLink(winner.link, link)) throw error;
        if (agent && !req.explicit && (winner.session.dismissed || latest.preference === "manual" ||
            (!req.visual && latest.preference !== "always")))
          return { skipped: true, reason: winner.session.dismissed ? "dismissed" : "preference" };
        checkRoute(winner.session.route);
        return {
          ...result(),
          session: agent ? withSharedPins(winner.session) : withoutRecipes(winner.session),
          ...(!agent || sharesSelection(winner.session) ? { capture: winner.frameDigest } : {}),
          sessionUrl: new URL(
            "/cloud?" +
              new URLSearchParams({ projectId: req.projectId, sessionId: winner.session.sessionId }),
            services.origin,
          ).href,
        };
      }
    }
    checkRoute(s.route);
    if (req.explicit && s.dismissed) {
      s.dismissed = false;
      return save();
    }
    return result();
  }
  if (readOnly.has(req.action)) {
    if (req.action === "resume" && req.pinId) {
      if (preference === "manual" || s.dismissed)
        return { skipped: true, reason: s.dismissed ? "dismissed" : "preference" };
      if (req.revision !== s.revision || !currentRequests(s, record.frameDigest).some(p => p.id === req.pinId))
        return { skipped: true, reason: "point_changed" };
    }
    if (req.action === "resume" && !agent && s.dismissed) {
      s.dismissed = false;
      return save();
    }
    if (record.job && record.job.expiresAt <= Date.now()) {
      if (record.job.kind === "publish") {
        s.error = "Approval saved. The draft PR could not be confirmed.";
      } else {
        s.status = "ready";
        s.error = "The preview timed out. Retry to rebuild it.";
      }
    }
    return result();
  }
  // Publication has its own recoverable reservation. Only a committed owner
  // decision can reach GitHub. Losing a receipt must never roll back that pick.
  function publicationJob() {
    return { kind: "publish" as const, id: randomUUID(), expiresAt: Date.now() + 240000 };
  }
  async function publishApproved(files: Files, frame?: CloudFrame) {
    const choice = record.memory;
    delete record.memory; // The decision already lives in approvals.
    delete record.job;
    try {
      services.signal?.throwIfAborted();
      const url = await publish!(link, s.draft!, files);
      s.approval!.prUrl = url;
      s.status = "published";
    } catch (error) {
      s.error = error instanceof CloudError ? "Approval saved. " + error.message
        : "Approval saved. GitHub may have received the draft. Retry to confirm it.";
    }
    try {
      await save();
    } catch {
      throw new CloudError("Approval saved. Refresh to check the draft PR before retrying.", 409);
    }
    return { ...result(frame), ...(choice ? { pastChoices: pastChoices([choice]) } : {}) };
  }
  if (req.action === "approve" && s.approval?.digest === req.digest && s.approval.verified) {
    if (s.approval.dryRun || s.approval.prUrl) return result();
    if (req.revision !== s.revision || !s.publicationEnabled || !publish ||
        !s.draft || s.draft.digest !== req.digest || !s.plan)
      stale("Refresh to check the approved draft and publishing mode.");
    if (record.job && record.job.expiresAt > Date.now()) stale("The draft PR is already being opened.");
    // Reconstruct only the frozen patch from the pinned revision. The
    // publisher verifies the branch and reuses an existing matching draft.
    const files = applyEdits(await services.source(link, s.route), s, s.draft.edits);
    if (renderDigest({ files, route: s.route, rootPath: s.rootPath, theme: s.theme,
      reducedMotion: s.reducedMotion, scrollY: s.scrollY, runtime: s.runtime,
      pressSelector: s.scope === "screen" ? undefined : s.selection?.selector }, link, s.plan.digest) !== record.renderDigest)
      stale("The code changed. Compare the new version before publishing.");
    delete s.error;
    record.job = publicationJob();
    await save();
    return publishApproved(files);
  }
  if (req.revision !== s.revision) stale();
  if (req.action === "review_context") {
    const option = active(s);
    if (!option || !s.draft || s.draft.optionId !== option.id || s.approval || record.job || !sharesSelection(s))
      stale("Open the current draft to review its changes.");
    const files = await services.source(link, s.route);
    const latest = await store.read(s.sessionId);
    if (!sameLink(link, latest.link) || latest.record?.session.revision !== s.revision) stale();
    return { session: withoutRecipes(s), sessionUrl: sessionUrl.href, reviewContext: reviewContext(files, s, option) };
  }
  if (req.action === "source" || req.action === "screen") {
    if (!agent || !sharesSelection(s) || record.job || s.approval)
      throw new CloudError("A confirmed active selection is required.", 403);
    async function recheckAccess() {
      const latest = await store.read(s.sessionId);
      if (!sameLink(link, latest.link) || latest.record?.session.revision !== s.revision ||
          !sharesSelection(latest.record.session)) stale();
    }
    const pin = { revision: s.revision, baseSha: s.baseSha };
    if (req.action === "screen") {
      const frame = snapshot.frame;
      if (s.scope !== "screen" || !frame || captureDigest(frame) !== record.frameDigest)
        throw new CloudError("Confirm the entire screen before sharing its preview.", 403);
      const image = req.markup ? await markedScreen(s, frame, record.frameDigest!) : frame.image;
      if (req.markup) await recheckAccess();
      return {
        ...pin,
        image,
        markup: !!req.markup,
        width: frame.width,
        height: frame.height,
        scrollY: frame.scrollY,
        scrollHeight: frame.scrollHeight,
        route: s.route,
      };
    }
    if (!s.paths.includes(req.path) || !editable(req.path, s.rootPath))
      throw new CloudError("Only confirmed files are available.", 403);
    const files = await services.source(link, s.route);
    await recheckAccess();
    if (!Object.hasOwn(files, req.path)) stale("Missing confirmed file.");
    const bytes = files[req.path];
    const source = Buffer.from(bytes).toString("utf8");
    if (source.includes("\0") || !Buffer.from(source).equals(bytes))
      throw new CloudError("Expected UTF-8 source.");
    const offset = req.offset ?? 0;
    if (offset > source.length) throw new CloudError("Invalid source offset.");
    let end = offset + 12000;
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
    const bindings = pointedBindings(s, record.frameDigest, req.path, source);
    return {
      ...pin,
      path: req.path,
      content: source.slice(offset, end),
      ...(bindings.length ? { bindings } : {}),
      ...(end < source.length ? { nextOffset: end } : {}),
    };
  }
  async function release(ticket?: string) {
    // A provider outage cannot undo a saved dismissal. Every VM also has
    // a non-renewable provider timeout and no public ingress or egress.
    if (ticket) await services.runner.release?.(ticket).catch(() => undefined);
  }
  async function endPreview() {
    const ticket = record.previewTicket;
    delete record.previewTicket;
    const response = await save();
    await release(ticket);
    return response;
  }
  if (req.action === "cancel") {
    delete record.worker;
    if (s.approval) stale("This decision is frozen.");
    if (agent && (record.job || s.status !== "waiting_for_agent"))
      throw new CloudError("Only the owner can stop this preview.", 403);
    if (record.job?.kind === "approve" && record.job.expiresAt > Date.now()) stale("Verification is in progress.");
    delete record.job;
    s.status = "cancelled";
    return endPreview();
  }
  if (record.job && record.job.expiresAt > Date.now()) stale("A preview is already running.");
  if (record.job) {
    delete record.job;
    if (!s.approval) s.status = s.draft ? "kept" : "ready";
  }
  if (req.action === "dismiss") {
    s.dismissed = true;
    return endPreview();
  }
  if (req.action === "preference") {
    s.preference = req.preference;
    return save({ preference: req.preference });
  }
  if (s.approval) stale("This decision is frozen. Start a new direction.");
  if (req.action === "note") {
    s.notes = [...s.notes, req.text].slice(-32);
    s.status = "waiting_for_agent";
    return save();
  }
  if (req.action === "plan") {
    const files = await services.source(link, s.route);
    const { editablePaths, basePath, ...plan } = services.plan(files, s.rootPath, s.route);
    // Only the URL fallback on old captures includes the deployment prefix.
    // Normalize once so replanning, rendering and approval all use the same route.
    if (record.legacyCapture) {
      if (basePath && (s.route === basePath || s.route.startsWith(basePath + "/"))) {
        const relative = s.route.slice(basePath.length) || "/";
        if (!liveRoute("screen", relative)) throw new CloudError("Choose a local app route.");
        s.route = relative;
      }
      delete record.legacyCapture;
    }
    if (s.plan?.digest !== plan.digest) {
      s.consented = false;
      if (plan.fixedFrame) s.reducedMotion = true;
    }
    s.plan = plan;
    s.availablePaths = (editablePaths ?? Object.keys(files))
      .filter((p) => Object.hasOwn(files, p) && editable(p, s.rootPath))
      .sort()
      .slice(0, 2000);
    if (!s.selection) delete s.suggestedDrawing;
    if (!s.selection && !s.paths.length && !s.options.length && !s.playPath && !s.runtime) {
      const path = suggestDrawing(files, s);
      if (path) s.suggestedDrawing = path;
    }
    if (!s.consented) {
      s.status = "consent";
      return endPreview();
    }
    return save();
  }
  if (!s.plan) stale("Review the launch plan first.");
  if (req.action === "consent") {
    if (req.digest !== s.plan.digest) stale("Review the updated launch plan.");
    s.consented = true;
  }
  if (!s.consented) throw new CloudError("Approve the launch plan first.", 403);
  const direct = req.action === "play" ? req.confirmPath : undefined;
  if (direct && (agent || direct !== s.playPath || !s.availablePaths.includes(direct) ||
      s.selection || s.paths.length || s.options.length || s.status !== "ready"))
    stale("Review the artwork and its source file before playing.");
  const discovering = req.action === "discover_controls";
  const adaptivePlay = discovering || (req.action === "play" && !!active(s)?.adaptive);
  if (discovering || req.action === "play" || req.action === "capture" || req.action === "restore_capture" ||
      req.action === "remove_capture" || req.action === "tune_many") {
    if ((!direct && (!s.selection || !s.paths.length)) || s.dismissed || s.draft ||
        (s.status !== "ready" && s.status !== "waiting_for_agent") ||
        (record.worker && record.worker.expiresAt > Date.now()))
      stale("Open a confirmed, editable idea first.");
    if (req.action === "play" && !direct && s.scope !== "screen") stale("Select the whole screen to play.");
    if (adaptivePlay) {
      const standalone = staticEntry(s.rootPath, s.route);
      const supported = standalone
        ? s.paths.length === 1 && s.paths[0] === standalone && s.plan.command.startsWith("node static.mjs\n")
        : !s.route.startsWith("/_studio/") && runsVite(s.plan);
      if (s.scope !== "screen" || s.selection?.selector !== ":screen" || s.scrollY || s.runtime ||
          !supported || !services.runner.adaptive)
        throw new CloudError("Start at the top of a drawing or Vite screen and confirm its source first.", 422);
      if (discovering && (s.activeId || s.options.some(o => o.adaptive) || s.options.length >= 24))
        stale("Play the existing controls or return to Original to discover new ones.");
    }
    if (req.action === "remove_capture") {
      if (!record.captures?.some(item => item.id === req.id)) stale("That capture is unavailable.");
      record.captures = record.captures.filter(item => item.id !== req.id);
      return save();
    }
    if (req.action === "capture" && (record.captures?.length ?? 0) >= captureLimit)
      throw new CloudError("Remove a capture before saving another.", 413);
    if (!snapshot.frame || !record.frameDigest || captureDigest(snapshot.frame) !== record.frameDigest)
      stale("Refresh the screen before continuing.");
  }
  function annotate(input: PlayAnnotation & { section?: string; play?: true }) {
    if (!snapshot.frame || !record.frameDigest || captureDigest(snapshot.frame) !== record.frameDigest)
      stale("Refresh the screen before marking it.");
    addPin(s, snapshot.frame, record.frameDigest, input);
    // A prior Keep checkpoint binds its exact pins. Never redo a stale draft
    // after the owner edits a note or an agent links a new answer.
    record.redo = record.redo.filter(item => !item.draft);
    delete record.worker;
  }
  if (req.action === "annotate") {
    annotate(req);
    return save();
  }
  if (req.action === "pin_status") {
    const pin = s.annotations?.find(p => p.id === req.id);
    if (!pin || s.draft || s.dismissed || s.status === "cancelled") stale("Refresh the pins on this screen.");
    if (req.state === "remove") s.annotations = s.annotations!.filter(p => p.id !== req.id);
    else if (req.state === "resolved") pin.resolved = { by: "owner", optionId: pin.optionId };
    else {
      delete pin.resolved;
      s.status = "waiting_for_agent";
    }
    record.redo = record.redo.filter(item => !item.draft);
    delete record.worker;
    return save();
  }
  if (req.action === "select") {
    const target =
      req.scope === "screen"
        ? req.selector === ":screen" && snapshot.frame && captureDigest(snapshot.frame) === record.frameDigest
          ? {
              selector: ":screen",
              label: "Screen " + s.route,
              x: 0,
              y: 0,
              width: snapshot.frame.width,
              height: snapshot.frame.height,
            }
          : undefined
        : snapshot.frame?.targets.find((t) => t.selector === req.selector);
    if (!target || !req.paths.every((p) => s.availablePaths.includes(p)))
      stale("Confirm an element and its source files.");
    if (
      s.options.length &&
      (target.selector !== s.selection?.selector ||
        s.scope !== req.scope ||
        digest(req.paths) !== digest(s.paths))
    )
      stale("Start another direction to change the selection without losing ideas.");
    if (!s.options.length && req.scope === "instance" && snapshot.frame) {
      record.siblings = {
        theme: s.theme,
        reducedMotion: s.reducedMotion,
        digest: await visibleSiblings(snapshot.frame, target),
      };
    }
    s.selection = target;
    s.paths = req.paths;
    s.scope = req.scope;
    if (req.mark) annotate({ mark: req.mark, text: req.intent ?? "" });
    if (req.intent && !s.options.length) s.intent = req.intent;
    if (!s.options.length && snapshot.frame) {
      delete record.previews;
      await rememberFrame(record, snapshot.frame);
    }
    s.status = "waiting_for_agent";
    return save();
  }
  if (req.action === "submit" || req.action === "compose") {
    if (!agent) throw new CloudError("Use your connected coding agent to submit ideas.", 403);
    if (s.draft) stale("The owner kept this direction.");
    if (!s.selection || !s.paths.length || s.dismissed || s.status === "cancelled")
      stale("Wait for the owner to confirm the selection.");
    const compose = (spec: import("./types").CloudComposition) => {
      if (!spec.variation) return composeOption(s, spec);
      // Revalidate the capture against the pinned source on a private copy.
      // Changing an agent's starting point must never switch the owner's view.
      const copy = structuredClone(record);
      const { captureId, values } = spec.variation;
      if (captureId && restoreMoment(copy, captureId).optionId !== spec.baseId)
        stale("Choose a capture of this option.");
      const base = copy.session.options.find(o => o.id === spec.baseId);
      if (!base) stale("Choose an existing option.");
      const composing = spec.edits || spec.controls || spec.take;
      if (base.adaptive && composing)
        throw new CloudError("Adjust the existing controls separately from source edits.");
      if (!base.adaptive && (!captureId || spec.variation.guides))
        throw new CloudError("For an agent idea, name its saved capture and omit guides.");
      const changed = setValues(base, values);
      if (composing) return composeOption(copy.session, spec);
      if (!changed && !spec.variation.guides)
        throw new CloudError("Change a control or suggest a guide for the variation.");
      guideVariation(base, spec.variation.guides);
      return { ...base, id: spec.id, title: spec.title, summary: spec.summary };
    };
    const options = req.action === "compose" ? [compose(req.composition)] : req.options;
    const files = await services.source(link, s.route);
    validateOptions(s, options, files, req.action === "compose");
    resolveSubmittedPins(s, req.resolvePins, options, record.frameDigest);
    if (req.resolvePins?.length) record.redo = record.redo.filter(item => !item.draft);
    delete record.worker;
    s.options.push(...options);
    s.status = "ready";
    return save();
  }
  // A layout-only checkpoint never triggers execution, including on Undo.
  if (req.action === "arrange") {
    if (s.scope !== "screen" || !s.selection || s.draft || s.dismissed || s.status === "cancelled")
      stale("Open an editable screen to arrange these ideas.");
    const layout = changeLayout(s, req.change);
    if (!layout) stale("Arrange the latest set of ideas.");
    if (digest(layout) === digest(s.layout ?? {})) return result();
    record.undo.push({ activeId: s.activeId, layout: s.layout ?? {} });
    record.undo = record.undo.slice(-20);
    record.redo = [];
    s.layout = layout;
    return save();
  }
  if (req.action === "undo" || req.action === "redo") {
    const history = record[req.action];
    const layout = history.at(-1)?.layout;
    if (layout) {
      history.pop();
      record[req.action === "undo" ? "redo" : "undo"].push({ activeId: s.activeId, layout: s.layout ?? {} });
      s.layout = layout;
      return save();
    }
  }
  if (req.action === "keep") {
    const option = active(s);
    if (
      !option ||
      !snapshot.frame ||
      !record.frameDigest ||
      captureDigest(snapshot.frame) !== record.frameDigest
    )
      stale("Refresh the preview before keeping it.");
    if (s.draft) return result();
    const edits = exactEdits(option);
    if (untouched(record) || edits.every((e) => e.find === e.replace)) stale("No source change to keep.");
    record.undo.push(checkpoint(s));
    record.undo = record.undo.slice(-20);
    record.redo = [];
    s.publicationEnabled = !!publish;
    s.draft = {
      optionId: option.id,
      edits,
      capture: record.frameDigest,
      digest: digest([
        s.sessionId,
        s.revision,
        link,
        s.selection,
        s.scope,
        s.paths,
        option.id,
        edits,
        record.frameDigest,
        ...(s.runtime ? [s.runtime] : []),
        ...(s.annotations?.length ? [s.annotations] : []),
        s.publicationEnabled,
      ]),
    };
    s.status = "kept";
    return save();
  }

  const next = structuredClone(record);
  const candidate = next.session;
  let preloaded: Files | undefined;
  let restoredDigest: string | undefined;
  const isApproval = req.action === "approve";
  if (
    isApproval &&
    (!s.draft || req.digest !== s.draft.digest || s.publicationEnabled !== !!publish)
  )
    stale("Review the current draft and publishing mode.");
  if (req.action === "play" && !s.activeId) {
    if (s.options.length) stale("Choose an existing idea to play.");
    if (!services.suggestInstrument) throw new CloudError("Live controls are unavailable for this screen.", 422);
    // One explicit confirmation, one transaction. Never enqueue an agent job
    // or share the selection if playback cannot start.
    if (direct && snapshot.frame) {
      candidate.scope = "screen";
      candidate.paths = [direct];
      candidate.selection = {
        selector: ":screen", label: "Screen " + s.route, x: 0, y: 0,
        width: snapshot.frame.width, height: snapshot.frame.height,
      };
      await rememberFrame(next, snapshot.frame);
    }
    preloaded = await services.source(link, s.route);
    const suggested = cloudOptionSchema.safeParse(await services.suggestInstrument(preloaded, structuredClone(candidate)));
    if (!suggested.success || !suggested.data.controls.length)
      throw new CloudError("Ask your agent for an idea with controls for this screen.", 422);
    const starter = suggested.data;
    validateOptions(candidate, [starter], preloaded);
    // A numeric literal can have a different spelling at exactly the same
    // value. This baseline also covers renamed forks of an untouched starter.
    next.instrument = { optionId: starter.id, digest: fingerprint(exactEdits(starter)) };
    next.undo = [...record.undo, checkpoint(s)].slice(-20);
    next.redo = [];
    candidate.options.push(starter);
    candidate.activeId = starter.id;
  } else if (req.action === "capture" || req.action === "tune_many") {
    const option = active(candidate);
    if (!option) stale("Choose an idea before changing its controls.");
    if (req.view && !option.adaptive) stale("This idea cannot restore a Play view.");
    if (req.view) candidate.playView = req.view;
    if (req.focus !== undefined) {
      if (req.focus && (candidate.scope !== "screen" || !validPlayFocus(req.focus, option, snapshot.frame)))
        stale("Choose a point and axes from this Play idea.");
      candidate.playFocus = req.focus ?? undefined;
    }
    const pin = req.action === "tune_many" ? req.annotation : undefined;
    // Reject invalid marks before leasing a runner. A changed idea is
    // annotated only after its new pixels and edit have both been validated.
    if (pin) validatePin(candidate, snapshot.frame!, pin);
    const changed = setValues(option, req.values ?? []);
    const moved = setRuntime(candidate, req.runtime);
    if (!changed && !moved) {
      // Framing alone never needs a render or an adjustment checkpoint.
      // A capture with the same controls can reuse the exact saved pixels.
      if (req.action === "tune_many" && !pin &&
          digest([candidate.playView, candidate.playFocus]) === digest([s.playView, s.playFocus])) return result();
      s.playView = candidate.playView;
      s.playFocus = candidate.playFocus;
      if (pin) annotate({ ...pin, play: true });
      if (req.action === "capture") await saveMoment(record, snapshot.frame!, req.name, s.revision + 1);
      if (req.saveId) record.lastPlaySaveId = req.saveId;
      return save();
    }
    next.undo = [...record.undo, checkpoint(s)].slice(-20);
    next.redo = [];
  } else if (req.action === "restore_capture") {
    const item = restoreMoment(next, req.id, req.fork);
    restoredDigest = item.capture;
    next.undo = [...record.undo, checkpoint(s, candidate.activeId)].slice(-20);
    next.redo = [];
  } else if (req.action === "switch" || req.action === "tune" || req.action === "mix") {
    if (s.draft) stale("Undo Keep before continuing to edit.");
    next.undo.push(checkpoint(s));
    next.undo = next.undo.slice(-20);
    next.redo = [];
    if (req.action === "mix") {
      const base = active(s);
      const donor = s.options.find((o) => o.id === req.optionId);
      if (s.scope !== "screen" || !base || !donor) stale("Choose two screen ideas to combine.");
      const mixed = combineSections(base, donor, req.section);
      validateOptions(s, [mixed], await services.source(link, s.route));
      candidate.options.push(mixed);
      candidate.activeId = mixed.id;
      delete candidate.runtime;
      delete candidate.playView;
      delete candidate.playFocus;
    } else if (req.action === "switch") {
      candidate.activeId = req.optionId;
      if (req.optionId !== null && !active(candidate)) stale("Unknown option.");
      if (req.optionId !== s.activeId) {
        delete candidate.runtime;
        delete candidate.playView;
        delete candidate.playFocus;
      }
    } else {
      const control = active(candidate)?.controls.find((c) => c.id === req.controlId);
      if (!control) stale("Unknown control.");
      control.value = req.value;
    }
    delete candidate.draft;
  } else if (req.action === "undo" || req.action === "redo") {
    const prev = next[req.action].pop();
    if (!prev) stale("No history in that direction.");
    next[req.action === "undo" ? "redo" : "undo"].push(checkpoint(s, prev.activeId));
    candidate.activeId = prev.activeId;
    active(candidate)?.controls.forEach((c, i) => {
      c.value = prev.values![i];
    });
    if (prev.other) {
      const { optionId, values } = prev.other;
      candidate.options.find(o => o.id === optionId)?.controls.forEach((c, i) => { c.value = values[i]; });
    }
    if (prev.view) {
      candidate.theme = prev.view.theme;
      candidate.reducedMotion = prev.view.reducedMotion;
      candidate.scrollY = prev.view.scrollY;
      candidate.playView = prev.view.playView;
      candidate.playFocus = prev.view.playFocus;
      setRuntime(candidate, prev.view.runtime ?? null);
    }
    candidate.draft = prev.draft;
  } else if (req.action === "view") {
    if (s.draft) stale("Undo Keep before changing the view.");
    if (req.route !== undefined && req.route !== candidate.route) {
      if (candidate.options.length || [req.route, candidate.route].some(r => r.startsWith("/_studio/")))
        stale("Start a new direction to switch routes.");
      candidate.route = req.route;
      delete candidate.playPath;
      delete candidate.suggestedDrawing;
      delete candidate.scrollY;
      delete candidate.runtime;
      delete candidate.selection;
      candidate.paths = [];
    }
    if (req.scrollY !== undefined) {
      if (candidate.selection && candidate.scope !== "screen")
        stale("Return to the screen before moving the viewport.");
      candidate.scrollY = req.scrollY;
    }
    delete next.previews;
    candidate.reducedMotion = req.reducedMotion ?? s.reducedMotion;
    candidate.theme = req.theme ?? s.theme;
    delete candidate.draft;
    if (
      candidate.route !== s.route ||
      candidate.theme !== s.theme ||
      candidate.reducedMotion !== s.reducedMotion
    ) {
      next.undo = [];
      next.redo = [];
    }
  }
  const picked = active(candidate);
  if (candidate.runtime && (!services.runner.supportsRuntime || !picked))
    throw new CloudError("This artwork cannot replay a saved moment.", 422);
  if (candidate.theme !== s.theme || candidate.reducedMotion !== s.reducedMotion ||
      candidate.scrollY !== s.scrollY) delete next.previews;
  const edits = picked ? exactEdits(picked) : [];
  const planDigest = s.plan.digest;
  async function prepareRender(): Promise<RenderInput> {
    const original = preloaded ?? await services.source(link, s.route);
    const fresh = services.plan(original, s.rootPath, s.route);
    if (fresh.digest !== planDigest) stale("Startup plan changed. Review it again.");
    const files = applyEdits(original, candidate, edits);
    if (services.plan(files, s.rootPath, s.route).digest !== planDigest)
      stale("The edit changes the startup plan. Choose another change.");
    const input: RenderInput = {
      files,
      ...(req.action === "play" || discovering ? { before: original } : {}),
      route: candidate.route,
      scrollY: candidate.scrollY,
      rootPath: s.rootPath,
      theme: candidate.theme,
      reducedMotion: candidate.reducedMotion,
      pressSelector: candidate.scope === "screen" ? undefined : candidate.selection?.selector,
      ...(picked ? { option: picked } : {}),
      ...(candidate.runtime ? { runtime: candidate.runtime } : {}),
      signal: services.signal,
    };
    if (candidate.runtime && !services.runner.supportsRuntime?.(input, picked!))
      throw new CloudError("This artwork cannot replay a saved moment.", 422);
    return input;
  }
  // Reject unsupported playheads before reserving quota or releasing a warm
  // runner. The same revision check still protects the actual launch below.
  const reconnect = !adaptivePlay && req.action === "play" && record.renderDigest && snapshot.frame &&
    services.runner.attachArtwork && (candidate.route.startsWith("/_studio/") ||
      candidate.paths.some(path => /(?:^|\/)studio\.live\.js$/.test(path)));
  const prepared = candidate.runtime || reconnect ? await prepareRender() : undefined;
  if (reconnect && prepared && snapshot.frame && record.renderDigest === renderDigest(prepared, link, planDigest) &&
      services.runner.attachArtwork?.(prepared, snapshot.frame)) {
    // The usual store commit still verifies link, owner and revision. If it
    // loses that race no program is returned. Keep the warm ticket untouched.
    candidate.status = "ready";
    delete candidate.error;
    await rememberFrame(next, snapshot.frame);
    services.signal?.throwIfAborted();
    delete record.previews;
    Object.assign(record, next);
    s = record.session;
    return save();
  }
  // A durable lease covers one bounded attempt. No polling path starts a job.
  const job = {
    id: randomUUID(),
    expiresAt: Date.now() + 240000,
    kind: isApproval ? ("approve" as const) : ("render" as const),
  };
  // The ticket stays server-side, bound to this exact app and consent.
  // Take it out of circulation before reattaching. Racing requests must win
  // the revision CAS below before they may even contact the sandbox.
  const warm = !adaptivePlay && !isApproval && !candidate.draft && services.runner.canReuse;
  const scope = digest([captureVersion, pressVersion, s.projectId, s.sessionId, link, s.plan.digest]);
  const previous = record.previewTicket;
  const ticket = previous && warm && warm(previous, scope) ? previous : undefined;
  delete record.previewTicket;
  delete next.previewTicket;
  const rollback = structuredClone(record);
  record.job = job;
  s.status = "rendering";
  delete s.error;
  await save({ start: !ticket });
  if (!ticket) await release(previous);
  async function checkLease() {
    const latest = await store.read(s.sessionId);
    if (
      latest.record?.job?.id !== job.id ||
      latest.record.session.revision !== s.revision ||
      job.expiresAt < Date.now() ||
      !sameLink(link, latest.link)
    )
      stale("The preview was cancelled or the repository changed.");
    services.signal?.throwIfAborted();
  }
  let publication: { files: Files; frame: CloudFrame };
  try {
    const input = prepared ?? await prepareRender();
    if (
      isApproval &&
      (digest(edits) !== digest(s.draft!.edits) || (await services.head(link)) !== link.baseSha)
    )
      stale("The branch or patch changed. Compare and reapprove.");
    await checkLease();
    if (adaptivePlay) {
      // Rebuild the *original* instrumented page. The client applies the
      // selected values once. Rewriting the tuned files again would compound
      // the edit and lose the meaning of the original position on each drag.
      if (!input.before || !snapshot.frame || !services.runner.adaptive ||
          record.renderDigest !== renderDigest(input, link, planDigest))
        stale("Refresh this preview from the pinned source before playing.");
      const { before, option, ...base } = input;
      const build = await services.runner.adaptive({ ...base, files: before }, candidate.paths, option?.adaptive);
      await checkLease();
      const id = option?.id ?? randomUUID();
      const context = digest([input.route, input.theme, input.reducedMotion]);
      const starter = createAdaptiveOption({
        id, files: before, rootPath: candidate.rootPath, paths: candidate.paths,
        sheet: build.sheet, cells: build.cells,
        hits: discovering && build.hitMap ? { context, hitMap: build.hitMap } : option?.adaptive?.hits,
      });
      if (!starter.adaptive || exactEdits(starter).some(change => change.find !== change.replace))
        stale("These controls would change the starting artwork.");
      if (discovering) {
        validateOptions(candidate, [starter], before);
        next.undo = [...record.undo, checkpoint(s)].slice(-20);
        next.redo = [];
        candidate.options.push(starter);
        candidate.activeId = starter.id;
        await rememberFrame(next, snapshot.frame);
      } else if (digest(starter.adaptive) !== digest(option?.adaptive)) {
        stale("The saved controls no longer match the source. Your capture is still saved.");
      }
      const live: LiveSurface = {
        kind: "adaptive", html: build.html, key: build.key,
        sheet: starter.adaptive.sheet, cells: starter.adaptive.cells,
        ...(starter.adaptive.hits?.context === context ? { hitMap: starter.adaptive.hits.hitMap } : {}),
      };
      candidate.status = "ready";
      delete candidate.error;
      candidate.revision = s.revision;
      delete record.previews;
      Object.assign(record, next);
      delete record.job;
      s = record.session;
      // No frame write. Opening a live player cannot replace a saved source
      // image with pixels from the discovery build, even on a fresh resume.
      return { ...await save(), live };
    }
    const frame = await services.runner.render(input, warm ? {
      scope, ticket,
      paths: [...new Set(edits.map(e => e.path))],
      retain: value => { next.previewTicket = value; },
    } : undefined);
    await checkLease();
    if (!candidate.selection) delete candidate.suggestedDrawing;
    if (!candidate.selection && !candidate.options.length && !agent && services.suggestInstrument) {
      delete candidate.playPath;
      // Discovery reads only pinned, static declarations. A suggestion carries
      // no code or controls, and is never itself authority to run the program.
      if (!frame.scrollY && frame.targets.some(t => t.x === 0 && t.y === 0 &&
          t.width === frame.width && t.height === frame.height)) {
        const probe = { ...candidate, paths: candidate.availablePaths };
        const suggestion = await services.suggestInstrument(input.files, probe);
        const path = suggestion?.edits[0]?.path;
        if (path && suggestion?.edits.every(edit => edit.path === path) && candidate.availablePaths.includes(path))
          candidate.playPath = path;
      }
    }
    if (!candidate.selection && !candidate.options.length && !agent && !candidate.playPath) {
      const path = suggestDrawing(input.files, candidate);
      if (path) candidate.suggestedDrawing = path;
    }
    if (Buffer.byteLength(JSON.stringify(frame)) > maxCloudFrameBytes)
      throw new CloudError("Preview is too large for this session.", 413);
    if (
      candidate.scope !== "screen" &&
      candidate.selection &&
      !frame.targets.some((t) => t.selector === candidate.selection!.selector)
    )
      stale("The selected instance changed.");
    const scale = picked?.controls.find((c) => c.unit === "scale");
    if (scale && (frame.pressedScale === undefined || Math.abs(frame.pressedScale - scale.value) > 0.003))
      stale("The running app did not match the press setting.");
    if (candidate.selection && candidate.scope === "instance") {
      const currentTarget = frame.targets.find((t) => t.selector === candidate.selection!.selector)!;
      const signature = await visibleSiblings(frame, currentTarget);
      if (!picked)
        next.siblings = { theme: candidate.theme, reducedMotion: candidate.reducedMotion, digest: signature };
      else if (
        record.siblings?.theme === candidate.theme &&
        record.siblings.reducedMotion === candidate.reducedMotion
      ) {
        if (signature !== record.siblings.digest)
          stale("Another element changed. Refine the edit or confirm a shared scope.");
      } else if (isApproval) {
        stale("View Original in this theme first to check the other elements.");
      }
    }
    next.frameDigest = captureDigest(frame);
    next.renderDigest = renderDigest(input, link, planDigest);
    if (restoredDigest && next.frameDigest !== restoredDigest)
      stale("The render no longer matches. Your capture and last preview are still saved.");
    if (req.action === "capture") await saveMoment(next, frame, req.name, s.revision + 1);
    if ((req.action === "capture" || req.action === "tune_many") && req.saveId) next.lastPlaySaveId = req.saveId;
    await rememberFrame(next, frame);
    candidate.status = candidate.draft ? "kept" : "ready";
    if (req.action === "tune_many" && req.annotation) {
      addPin(candidate, frame, next.frameDigest, { ...req.annotation, play: true });
      delete next.worker;
    }
    delete candidate.error;
    if (candidate.draft) {
      if (next.frameDigest !== candidate.draft.capture)
        stale("The rebuilt preview changed. Compare it before approving.");
    }
    if (isApproval) {
      await checkLease();
      if ((await services.head(link)) !== link.baseSha) stale("The branch moved. Compare and reapprove.");
      const reason = req.reason?.trim();
      candidate.approval = {
        digest: req.digest,
        ...(reason ? { reason } : {}),
        verified: true,
        dryRun: !publish,
      };
      candidate.status = "verified";
      next.memory = choice(candidate, picked!, reason);
      if (publish) {
        // Check the final write before GitHub can create a branch. The
        // publisher validates this exact URL and a positive safe PR number.
        const prUrl = "https://github.com/" + link.repoKey + "/pull/" + Number.MAX_SAFE_INTEGER;
        const session = { ...candidate, status: "published" as const, approval: { ...candidate.approval, prUrl } };
        prepareWrite({ ...next, session }, s.revision + 2);
      }
    }
    const revision = s.revision;
    delete record.previews;
    Object.assign(record, next);
    delete record.job;
    // Replace the whole session so a cleared playhead or selection cannot
    // survive through an optional property on the old object.
    s = record.session;
    s.revision = revision;
    if (!isApproval || !publish) return await save({ frame });
    record.job = publicationJob();
    // The target, frozen decision and publication reservation commit together.
    await save({ frame });
    publication = { files: input.files, frame };
  } catch (error) {
    await release(next.previewTicket ?? ticket);
    const message =
      error instanceof CloudError
        ? error.message
        : isApproval ? "Could not record this approval. Refresh the draft and try again."
          : "Could not start this app. Check the runtime, lockfile and test environment.";
    rollback.session.error = message;
    rollback.session.revision = saved!.session.revision + 2;
    // A cancellation or newer commit wins the revision check. Preserve the
    // original failure instead of replacing it with a rollback conflict.
    try {
      await store.write({ expected: rollback.session.revision - 1, record: rollback });
    } catch {
      if (error instanceof CloudError) throw error;
      stale(isApproval ? "Refresh to check whether the approval was saved." : "Refresh to check the latest preview.");
    }
    throw error instanceof CloudError ? error : new CloudError(message, 422);
  }
  return publishApproved(publication.files, publication.frame);
}
