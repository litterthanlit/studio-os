import { combineSections, rememberFrame } from "./screen";
import { visibleSiblings } from "./scope";
import { randomUUID } from "node:crypto";
import { CloudError, applyEdits, digest, editable, exactEdits, parseCloudRequest } from "./edits";
import {
  sameLink,
  type Checkpoint,
  type CloudLink,
  type CloudRecord,
  type CloudStore,
  type Write,
} from "./store";
import type { CloudFrame, CloudOption, CloudResponse, CloudRunner, CloudSession, RenderInput } from "./types";
import { pastChoices, type ApprovedChoice } from "../verify/choice";

type Files = RenderInput["files"];
export type CloudServices = {
  projectId: string;
  role: "owner" | "agent";
  origin: string;
  store: CloudStore;
  source: (link: CloudLink, route: string) => Promise<Files>;
  plan: (files: Files, rootPath: string, route: string) => NonNullable<CloudSession["plan"]> & { editablePaths?: string[] };
  runner: CloudRunner;
  head: (link: CloudLink) => Promise<string>;
  publish?: (link: CloudLink, draft: NonNullable<CloudSession["draft"]>, files: Files) => Promise<string>;
  signal?: AbortSignal;
};

function stale(message = "The design changed. Review the latest version and try again."): never {
  throw new CloudError(message, 409);
}
function active(s: CloudSession) {
  return s.options.find((o) => o.id === s.activeId);
}
function checkpoint(s: CloudSession): Checkpoint {
  return { activeId: s.activeId, draft: s.draft, values: active(s)?.controls.map((c) => c.value) };
}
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

function validateOptions(session: CloudSession, options: CloudOption[], files: Files) {
  const ids = new Set(session.options.map((o) => o.id));
  const fingerprint = (edits: ReturnType<typeof exactEdits>) =>
    digest(
      edits
        .map(({ path, find, replace }) => [path, find, replace])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
  const content = new Set(session.options.map((o) => fingerprint(exactEdits(o))));
  if (options.length + ids.size > 24) throw new CloudError("Start a new direction for more alternatives.");
  for (const option of options) {
    if (session.scope === "screen" && option.controls.some((c) => c.unit === "scale"))
      throw new CloudError("Press controls require a selected element.");
    const edits = exactEdits(option);
    if (ids.has(option.id) || content.has(fingerprint(edits)))
      stale("Each idea needs a new ID and a distinct edit.");
    applyEdits(files, session, edits);
    ids.add(option.id);
    content.add(fingerprint(edits));
  }
}

function choice(s: CloudSession, picked: CloudOption, reason?: string): ApprovedChoice {
  const describe = (option: CloudOption) => ({ title: option.title, summary: option.summary });
  return {
    directionId: s.sessionId,
    pickedOptionMessageId: s.draft!.digest,
    optionId: picked.id,
    approvedAt: Date.now(),
    annotations: "",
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
  "cancel",
  "screen",
  "source",
]);
const readOnly = new Set(["status", "resume"]);
export async function cloudSession(services: CloudServices, body: unknown) {
  const req = parseCloudRequest(body);
  const agent = services.role === "agent";
  if (req.projectId !== services.projectId || (agent && !agentAllowed.has(req.action)))
    throw new CloudError("Owner access required.", 403);
  const { store } = services;
  const byTask = req.action === "open" || req.action === "discover";
  const key = byTask ? req.taskId : req.sessionId;
  if (!key) throw new CloudError("Session ID required.");
  const snapshot = await store.read(key, byTask, req.action === "screen");
  const { link, preference } = snapshot;
  const saved = snapshot.record;
  if (saved && (!sameLink(saved.link, link) || saved.session.projectId !== req.projectId))
    stale("The connected repo changed. Compare with the new revision before continuing.");
  if (req.action === "discover")
    return {
      preference,
      ...(req.resume ? { recent: (await store.recent?.()) ?? [] } : {}),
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
          publicationEnabled: !!services.publish,
          status: "new",
        },
      };
  const s = record.session;
  s.preference = preference;
  const sessionUrl = new URL("/cloud", services.origin);
  sessionUrl.searchParams.set("projectId", req.projectId);
  sessionUrl.searchParams.set("sessionId", s.sessionId);
  const result = (frame = snapshot.frame): CloudResponse => ({
    session: s,
    sessionUrl: sessionUrl.href,
    ...(record.memory ? { pastChoices: pastChoices([record.memory]) } : {}),
    ...(!agent && record.previews ? { previews: record.previews } : {}),
    ...(!agent && frame ? { frame } : {}),
  });
  async function save(extra: Omit<Write, "expected" | "record"> = {}) {
    const expected = s.revision;
    s.revision++;
    s.canUndo = record.undo.length > 0;
    s.canRedo = record.redo.length > 0;
    while (record.previews?.length && Buffer.byteLength(JSON.stringify(record)) > 720000) {
      record.previews.shift();
    }
    if (Buffer.byteLength(JSON.stringify(record)) > 730000)
      throw new CloudError("Session full. Start another direction.", 413);
    await store.write({ expected, record, ...extra });
    return result(extra.frame === null ? undefined : extra.frame);
  }
  if (req.action === "open") {
    const requested = req.route;
    function checkRoute(existing: string) {
      if (requested && requested !== existing && [requested, existing].some(r => r.startsWith("/_studio/")))
        stale("This task already opened a different preview. Inspect a new task before opening this route.");
    }
    if (!saved) {
      try {
        return await save();
      } catch (error) {
        // A duplicate invocation that raced this one must reuse the winner.
        const winner = (await store.read(key, true)).record;
        if (!winner || !sameLink(winner.link, link)) throw error;
        checkRoute(winner.session.route);
        return {
          ...result(),
          session: winner.session,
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
    if (req.action === "resume" && !agent && s.dismissed) {
      s.dismissed = false;
      return save();
    }
    if (record.job && record.job.expiresAt <= Date.now()) {
      s.status = "ready";
      s.error = "The preview timed out. Retry to rebuild it.";
    }
    return result();
  }
  if (req.action === "approve" && s.approval?.digest === req.digest && s.approval.verified) return result();
  if (req.revision !== s.revision) stale();
  if (req.action === "source" || req.action === "screen") {
    if (
      !agent ||
      !s.consented ||
      !s.selection ||
      !s.paths.length ||
      s.status === "cancelled" ||
      s.dismissed ||
      record.job ||
      s.approval
    )
      throw new CloudError("A confirmed active selection is required.", 403);
    const pin = { revision: s.revision, baseSha: s.baseSha };
    if (req.action === "screen") {
      const frame = snapshot.frame;
      if (s.scope !== "screen" || !frame || captureDigest(frame) !== record.frameDigest)
        throw new CloudError("Confirm the entire screen before sharing its preview.", 403);
      return {
        ...pin,
        image: frame.image,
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
    const latest = await store.read(s.sessionId);
    if (!sameLink(link, latest.link) || latest.record?.session.revision !== s.revision) stale();
    if (!Object.hasOwn(files, req.path)) stale("Missing confirmed file.");
    const bytes = files[req.path];
    const source = Buffer.from(bytes).toString("utf8");
    if (source.includes("\0") || !Buffer.from(source).equals(bytes))
      throw new CloudError("Expected UTF-8 source.");
    const offset = req.offset ?? 0;
    if (offset > source.length) throw new CloudError("Invalid source offset.");
    let end = offset + 12000;
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
    return {
      ...pin,
      path: req.path,
      content: source.slice(offset, end),
      ...(end < source.length ? { nextOffset: end } : {}),
    };
  }
  if (req.action === "cancel") {
    delete record.worker;
    if (s.approval) stale("This decision is frozen.");
    if (agent && (record.job || s.status !== "waiting_for_agent"))
      throw new CloudError("Only the owner can stop this preview.", 403);
    if (record.job?.kind === "approve") stale("Verification is in progress.");
    delete record.job;
    s.status = "cancelled";
    return save();
  }
  if (record.job && record.job.expiresAt > Date.now()) stale("A preview is already running.");
  if (record.job) {
    delete record.job;
    s.status = s.draft ? "kept" : "ready";
  }
  if (req.action === "dismiss") {
    s.dismissed = true;
    return save();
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
    const { editablePaths, ...plan } = services.plan(files, s.rootPath, s.route);
    if (s.plan?.digest !== plan.digest) s.consented = false;
    s.plan = plan;
    s.availablePaths = (editablePaths ?? Object.keys(files))
      .filter((p) => Object.hasOwn(files, p) && editable(p, s.rootPath))
      .sort()
      .slice(0, 2000);
    if (!s.consented) s.status = "consent";
    return save();
  }
  if (!s.plan) stale("Review the launch plan first.");
  if (req.action === "consent") {
    if (req.digest !== s.plan.digest) stale("Review the updated launch plan.");
    s.consented = true;
  }
  if (!s.consented) throw new CloudError("Approve the launch plan first.", 403);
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
    if (req.intent && !s.options.length) s.intent = req.intent;
    if (!s.options.length && snapshot.frame) {
      delete record.previews;
      await rememberFrame(record, snapshot.frame);
    }
    s.status = "waiting_for_agent";
    return save();
  }
  if (req.action === "submit") {
    if (!agent) throw new CloudError("Use your connected coding agent to submit ideas.", 403);
    if (s.draft) stale("The owner kept this direction.");
    if (!s.selection || !s.paths.length || s.status === "cancelled")
      stale("Wait for the owner to confirm the selection.");
    const files = await services.source(link, s.route);
    validateOptions(s, req.options, files);
    delete record.worker;
    s.options.push(...req.options);
    s.status = s.draft ? "kept" : "ready";
    return save();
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
    if (edits.every((e) => e.find === e.replace)) stale("No source change to keep.");
    record.undo.push(checkpoint(s));
    record.undo = record.undo.slice(-20);
    record.redo = [];
    s.publicationEnabled = !!services.publish;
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
        s.publicationEnabled,
      ]),
    };
    s.status = "kept";
    return save();
  }

  const next = structuredClone(record);
  const candidate = next.session;
  const isApproval = req.action === "approve";
  if (
    isApproval &&
    (!s.draft || req.digest !== s.draft.digest || s.publicationEnabled !== !!services.publish)
  )
    stale("Review the current draft and publishing mode.");
  if (req.action === "switch" || req.action === "tune" || req.action === "mix") {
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
    } else if (req.action === "switch") {
      candidate.activeId = req.optionId;
      if (req.optionId !== null && !active(candidate)) stale("Unknown option.");
    } else {
      const control = active(candidate)?.controls.find((c) => c.id === req.controlId);
      if (!control) stale("Unknown control.");
      control.value = req.value;
    }
    delete candidate.draft;
  } else if (req.action === "undo" || req.action === "redo") {
    const prev = next[req.action].pop();
    if (!prev) stale("No history in that direction.");
    next[req.action === "undo" ? "redo" : "undo"].push(checkpoint(s));
    candidate.activeId = prev.activeId;
    active(candidate)?.controls.forEach((c, i) => {
      c.value = prev.values![i];
    });
    candidate.draft = prev.draft;
  } else if (req.action === "view") {
    if (s.draft) stale("Undo Keep before changing the view.");
    if (req.route !== undefined && req.route !== candidate.route) {
      if (candidate.options.length || [req.route, candidate.route].some(r => r.startsWith("/_studio/")))
        stale("Start a new direction to switch routes.");
      candidate.route = req.route;
      delete candidate.scrollY;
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
  const edits = picked ? exactEdits(picked) : [];
  // A durable lease covers one bounded attempt. No polling path starts a job.
  const job = {
    id: randomUUID(),
    expiresAt: Date.now() + 240000,
    kind: isApproval ? ("approve" as const) : ("render" as const),
  };
  const rollback = structuredClone(record);
  record.job = job;
  s.status = "rendering";
  delete s.error;
  await save({ start: true });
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
  try {
    const original = await services.source(link, s.route);
    const fresh = services.plan(original, s.rootPath, s.route);
    if (fresh.digest !== s.plan.digest) stale("Startup plan changed. Review it again.");
    const files = applyEdits(original, candidate, edits);
    if (services.plan(files, s.rootPath, s.route).digest !== s.plan.digest)
      stale("The edit changes the startup plan. Choose another change.");
    if (
      isApproval &&
      (digest(edits) !== digest(s.draft!.edits) || (await services.head(link)) !== link.baseSha)
    )
      stale("The branch or patch changed. Compare and reapprove.");
    await checkLease();
    const frame = await services.runner.render({
      files,
      route: candidate.route,
      scrollY: candidate.scrollY,
      rootPath: s.rootPath,
      theme: candidate.theme,
      reducedMotion: candidate.reducedMotion,
      pressSelector: candidate.scope === "screen" ? undefined : candidate.selection?.selector,
      signal: services.signal,
    });
    await checkLease();
    if (Buffer.byteLength(JSON.stringify(frame)) > 940000)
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
    await rememberFrame(next, frame);
    candidate.status = candidate.draft ? "kept" : "ready";
    delete candidate.error;
    if (candidate.draft) {
      if (next.frameDigest !== candidate.draft.capture)
        stale("The rebuilt preview changed. Compare it before approving.");
    }
    if (isApproval) {
      await checkLease();
      if ((await services.head(link)) !== link.baseSha) stale("The branch moved. Compare and reapprove.");
      const reason = req.reason?.trim();
      const prUrl = await services.publish?.(link, s.draft!, files);
      candidate.approval = {
        digest: req.digest,
        ...(reason ? { reason } : {}),
        verified: true,
        dryRun: !services.publish,
        ...(prUrl ? { prUrl } : {}),
      };
      candidate.status = prUrl ? "published" : "verified";
      next.memory = choice(candidate, picked!, reason);
    }
    delete record.previews;
    Object.assign(record, next);
    delete record.job;
    Object.assign(s, candidate, { revision: s.revision });
    record.session = s;
    return await save({ frame });
  } catch (error) {
    const message =
      error instanceof CloudError
        ? error.message
        : "Could not start this app. Check the runtime, lockfile and test environment.";
    rollback.session.error = message;
    rollback.session.revision = saved!.session.revision + 2;
    await store.write({ expected: rollback.session.revision - 1, record: rollback });
    throw error instanceof CloudError ? error : new CloudError(message, 422);
  }
}
