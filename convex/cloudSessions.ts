import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertServiceSecret, requireUnscopedUser } from "./authHelpers";
import { installationBlock } from "../lib/repo/installation-access";
import { recordApproval } from "./approvals";
import { cloudTarget } from "../lib/cloud/approval-target";
import { joinFrame, maxFrameParts, splitFrame } from "../lib/cloud/frame-parts";
import { sha256Hex } from "../lib/verify/approval";
import { pastChoices } from "../lib/verify/choice";
import type { CloudFrame } from "../lib/cloud/types";
import { sameLink, sharesSelection, type CloudRecord } from "../lib/cloud/store";

const access = {
  projectId: v.id("projects"),
  serviceSecret: v.string(),
  actingUserId: v.optional(v.id("users")),
};
const preference = v.union(v.literal("visual"), v.literal("always"), v.literal("manual"));
const link = v.object({
  repoKey: v.string(),
  baseSha: v.string(),
  installationId: v.number(),
  rootPath: v.string(),
  branch: v.string(),
  repoId: v.number(),
});
function fail(code: string): never {
  throw new ConvexError({ code });
}

/** The app that a project is linked to. Its designs and sessions belong to exactly this one. */
export function linkOf(source: Doc<"projects">["linkedRepo"]) {
  if (
    source?.source !== "github" ||
    !source.installationId ||
    !source.githubRepoId ||
    !source.lastSyncedRef ||
    !/^[0-9a-f]{40}$/.test(source.lastSyncedRef) ||
    !source.defaultBranch
  )
    return;
  return {
    repoKey: source.fullName.toLowerCase(),
    baseSha: source.lastSyncedRef,
    rootPath: source.rootPath || "",
    installationId: source.installationId,
    branch: source.defaultBranch,
    repoId: source.githubRepoId,
  };
}

// The web server is the sole writer. Browser requests also carry the signed-in,
// unscoped owner identity. OAuth/MCP can never act as that browser.
async function authorize(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; serviceSecret: string; actingUserId?: Id<"users"> },
) {
  assertServiceSecret(args.serviceSecret);
  const ownerId = args.actingUserId ?? (await requireUnscopedUser(ctx))._id;
  const project = await ctx.db.get(args.projectId);
  const user = await ctx.db.get(ownerId);
  if (
    !project ||
    project.status !== "active" ||
    project.ownerId !== ownerId ||
    !user ||
    user.status === "disabled"
  )
    fail("FORBIDDEN");
  const pinned = linkOf(project.linkedRepo);
  if (!pinned) fail("SYNC_REQUIRED");
  // The same installation can be linked independently by multiple Studio accounts.
  const [installation, duplicate] = await ctx.db
    .query("githubInstallations")
    .withIndex("by_user_installation", (q) => q.eq("userId", ownerId).eq("installationId", pinned.installationId))
    .take(2);
  if (
    !installation || duplicate ||
    installation.userId !== ownerId ||
    installationBlock(installation) ||
    pinned.repoKey.split("/")[0] !== installation.accountLogin.toLowerCase()
  )
    fail("RECONNECT_REQUIRED");
  return { ownerId, pinned };
}

export { authorize as authorizeCloud, link as cloudLink };

// All cloud workspaces share one per-owner budget, including component builds.
export async function chargeStart(ctx: MutationCtx, ownerId: Id<"users">) {
  const hour = Math.floor(Date.now() / 3600000);
  const usage = await ctx.db
    .query("cloudUsage")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .unique();
  const starts = (usage?.hour === hour ? usage.starts : 0) + 1;
  if (starts > 20) fail("START_LIMIT");
  if (usage) await ctx.db.patch(usage._id, { hour, starts });
  else await ctx.db.insert("cloudUsage", { ownerId, hour, starts });
}

// Do the same access and installation checks as a full read, even for an
// unchanged revision. Sessions created before this index fall back to read.
export const unchanged = query({
  args: { ...access, sessionId: v.string(), revision: v.number(), observedError: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const head = await ctx.db.query("cloudSessionHeads")
      .withIndex("by_project_and_session", q => q.eq("projectId", args.projectId).eq("sessionId", args.sessionId))
      .unique();
    if (!head || ownerId !== head.ownerId || !sameLink(head, pinned) || head.revision !== args.revision)
      return false;
    // Expiration can become visible without a revision bump. Return the error
    // once, then leave the already displayed, possibly multi-MB image in place.
    const failed = head.failed || (head.expiresAt !== undefined && head.expiresAt <= Date.now());
    return !failed || args.observedError === true;
  },
});

// An absent digest addresses only the current frame, including legacy rows.
// Historical pixels are fetched only on explicit owner request, never in polls.
async function frameRows(ctx: QueryCtx, projectId: Id<"projects">, sessionId: string, capture?: string) {
  const rows = await ctx.db.query("cloudFrames")
    .withIndex("by_frame", q => q.eq("projectId", projectId).eq("sessionId", sessionId).eq("capture", capture))
    .take(maxFrameParts + 1);
  if (rows.length > maxFrameParts) fail("SESSION_LIMIT");
  return rows;
}

export const read = query({
  args: { ...access, key: v.string(), byTask: v.boolean(), includeFrame: v.boolean(), includeChoices: v.optional(v.boolean()),
    captureId: v.optional(v.string()) },
  returns: v.object({ link, preference, choices: v.optional(v.string()), state: v.optional(v.string()), frame: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const { projectId, key } = args;
    const prefs = await ctx.db
      .query("cloudPreferences")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .unique();
    const row = args.byTask
      ? await ctx.db
          .query("cloudSessions")
          .withIndex("by_project_and_task", (q) => q.eq("projectId", projectId).eq("taskId", key))
          .unique()
      : await ctx.db
          .query("cloudSessions")
          .withIndex("by_project_and_session", (q) => q.eq("projectId", projectId).eq("sessionId", key))
          .unique();
    if (row && row.ownerId !== ownerId) fail("FORBIDDEN");
    let capture: string | undefined;
    if (args.captureId !== undefined) {
      if (args.actingUserId || args.byTask || !args.includeFrame) fail("FORBIDDEN");
      const saved = row && JSON.parse(row.state) as CloudRecord;
      if (saved && !sameLink(saved.link, pinned)) fail("LINK_CHANGED");
      const item = saved?.captures?.find(m => m.id === args.captureId);
      if (!item?.fullSize || !item.capture || !saved?.session.consented ||
          saved.session.dismissed || saved.session.status === "cancelled") fail("CAPTURE_UNAVAILABLE");
      capture = item.capture;
    }
    const frame = row && args.includeFrame
      ? joinFrame(await frameRows(ctx, projectId, row.sessionId, capture)) : undefined;
    const decisions = args.includeChoices ? await ctx.db.query("approvals")
      .withIndex("by_project_current", q => q.eq("projectId", projectId).eq("current", true))
      .order("desc").take(11) : undefined;
    return {
      link: pinned,
      ...(decisions ? { choices: JSON.stringify(pastChoices(decisions) ?? null) } : {}),
      preference: prefs?.ownerId === ownerId ? prefs.preference : ("visual" as const),
      ...(row ? { state: row.state } : {}),
      ...(frame !== undefined ? { frame } : {}),
    };
  },
});

export const commit = mutation({
  args: {
    ...access,
    expected: v.number(),
    state: v.string(),
    frame: v.optional(v.union(v.null(), v.string())),
    preference: v.optional(preference),
    start: v.optional(v.boolean()),
    targetCaptureId: v.optional(v.id("captures")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const { projectId, expected, targetCaptureId } = args;
    let state = args.state;
    const record = JSON.parse(state) as CloudRecord;
    const { sessionId, taskId, revision } = record.session;
    if (record.session.projectId !== projectId || !sameLink(record.link, pinned)) fail("LINK_CHANGED");
    const parts = args.frame ? splitFrame(args.frame) : [];
    if (!parts || new TextEncoder().encode(state).length > 750000) fail("SESSION_LIMIT");
    const prev = await ctx.db
      .query("cloudSessions")
      .withIndex("by_project_and_task", (q) => q.eq("projectId", projectId).eq("taskId", taskId))
      .unique();
    if (
      (prev?.revision ?? 0) !== expected ||
      revision !== expected + 1 ||
      (prev && (prev.ownerId !== ownerId || prev.sessionId !== sessionId))
    )
      fail("REVISION_CONFLICT");
    const saved = prev ? JSON.parse(prev.state) as CloudRecord : undefined;
    if (args.actingUserId) {
      // Only a user session can initiate execution or freeze a decision.
      const prior = saved;
      if (
        args.start ||
        args.frame !== undefined ||
        args.preference ||
        JSON.stringify(record.session.approval) !== JSON.stringify(prior?.session.approval) ||
        JSON.stringify(record.memory) !== JSON.stringify(prior?.memory) ||
        JSON.stringify(record.session.draft) !== JSON.stringify(prior?.session.draft) ||
        JSON.stringify(record.captures) !== JSON.stringify(prior?.captures) ||
        JSON.stringify(record.instrument) !== JSON.stringify(prior?.instrument) ||
        record.renderDigest !== prior?.renderDigest ||
        record.session.playPath !== prior?.session.playPath ||
        JSON.stringify(record.session.runtime) !== JSON.stringify(prior?.session.runtime) ||
        record.session.consented !== (prior?.session.consented ?? false)
      )
        fail("FORBIDDEN");
    }
    const decision = record.session.approval;
    const priorDecision = saved?.session.approval;
    const publishing = record.job?.kind === "publish";
    if (publishing && (!decision || decision.dryRun || decision.prUrl || args.actingUserId))
      fail("FORBIDDEN");
    if (decision && !saved?.session.approval) {
      // The submitted decision may supply a reason, never an invented pick.
      // Resolve the option against the persisted, owner-kept revision.
      const kept = saved?.session;
      const draft = kept?.draft;
      const option = kept?.options.find(o => o.id === kept.activeId);
      if (args.actingUserId || !targetCaptureId || !args.frame || !kept || !draft || !option ||
          saved?.job?.kind !== "approve" || saved.job.expiresAt <= Date.now() ||
          decision.prUrl !== undefined || record.session.status !== "verified" ||
          publishing !== !!kept.publicationEnabled || decision.dryRun !== !publishing ||
          !kept.consented || !decision.verified || decision.digest !== draft.digest ||
          draft.capture !== saved.frameDigest || record.frameDigest !== saved.frameDigest ||
          !draft.capture || draft.optionId !== option.id || record.session.activeId !== option.id ||
          JSON.stringify(record.session.draft) !== JSON.stringify(draft) ||
          JSON.stringify(record.session.runtime) !== JSON.stringify(kept.runtime))
        fail("INVALID_SELECTION");
      const frame = JSON.parse(args.frame) as CloudFrame;
      const digest = await sha256Hex(JSON.stringify([frame.image, frame.pressImage ?? null,
        frame.width, frame.height, frame.pressedScale ?? null, ...(frame.scrollY ? [frame.scrollY] : [])]));
      const target = await ctx.db.get(targetCaptureId);
      const { metadata } = await cloudTarget(sessionId, frame);
      if (digest !== draft.capture || !target || target.role !== "target" || target.claimed || target.approvalId ||
          target.projectId !== projectId || Object.entries(metadata).some(([k,v]) =>
            target.metadata[k as keyof typeof metadata] !== v)) fail("CAPTURE_STATE_MISMATCH");
      const directionId = "cloud:" + sessionId;
      const duplicate = await ctx.db.query("approvals")
        .withIndex("by_project_direction_current", q =>
          q.eq("projectId", projectId).eq("directionId", directionId).eq("current", true)).first();
      if (duplicate) fail("REVISION_CONFLICT");
      const describe = ({title, summary}: typeof option) => ({title, summary});
      const reason = decision.reason?.trim();
      const annotations = record.memory?.annotations ?? "";
      if ((reason?.length ?? 0) > 2000 || annotations.length > 16000) fail("SESSION_LIMIT");
      await recordApproval(ctx, {
        version: 1, projectId, directionId, pickedOptionMessageId: draft.digest,
        optionId: option.id, itemId: directionId + ":" + option.id,
        expectedRevision: kept.revision - 1, targetCaptureId, metadata, annotations,
        approvedBy: ownerId, approvedAt: Date.now(), ...(reason ? {reason} : {}),
        choice: {
          asked: kept.intent, ...(kept.selection ? {screen: kept.selection.label} : {}),
          picked: {label: option.id, ...describe(option)},
          over: kept.options.filter(o => o.id !== option.id).map(describe),
        },
      });
      // Only the canonical row supplies past choices. Forgetting it removes the
      // choice from future briefs, even when the session is resumed.
      delete record.memory;
      state = JSON.stringify(record);
    } else if (saved && priorDecision && decision && (publishing || (decision.prUrl && !priorDecision.prUrl))) {
      // Claim a retry, or attach a receipt to the exact approved revision.
      // Neither operation can mint another target, change the pick or turn
      // a dry run into a publishable decision.
      if (args.actingUserId || args.frame !== undefined || targetCaptureId || record.memory ||
          args.start || args.preference || !priorDecision.verified || priorDecision.dryRun ||
          priorDecision.prUrl || !saved.session.publicationEnabled || !sameLink(saved.link, pinned) ||
          saved.session.draft?.digest !== priorDecision.digest ||
          JSON.stringify(record.session.draft) !== JSON.stringify(saved.session.draft) ||
          record.renderDigest !== saved.renderDigest || record.frameDigest !== saved.frameDigest)
        fail("FORBIDDEN");
      if (publishing) {
        if (saved.job && saved.job.expiresAt > Date.now()) fail("REVISION_CONFLICT");
        if (record.session.status !== "verified" || JSON.stringify(decision) !== JSON.stringify(priorDecision))
          fail("FORBIDDEN");
        const approval = await ctx.db.query("approvals")
          .withIndex("by_project_direction_current", q => q.eq("projectId", projectId)
            .eq("directionId", "cloud:" + sessionId).eq("current", true)).first();
        if (approval?.pickedOptionMessageId !== priorDecision.digest || approval.approvedBy !== ownerId)
          fail("APPROVAL_UNAVAILABLE");
      } else {
        // A slow GitHub response is still valid after lease expiry if no
        // other tab has claimed the work (the revision CAS above).
        const prefix = "https://github.com/" + pinned.repoKey + "/pull/";
        const prUrl = decision.prUrl!;
        const number = Number(prUrl.slice(prefix.length));
        if (saved.job?.kind !== "publish" || record.job || record.session.status !== "published" ||
            !Number.isSafeInteger(number) || number < 1 || prUrl.toLowerCase() !== prefix + number ||
            JSON.stringify(decision) !== JSON.stringify({ ...priorDecision, prUrl }))
          fail("FORBIDDEN");
      }
    } else if (targetCaptureId || JSON.stringify(priorDecision) !== JSON.stringify(decision) ||
               JSON.stringify(saved?.memory) !== JSON.stringify(record.memory)) fail("FORBIDDEN");
    if (args.start) await chargeStart(ctx, ownerId);
    if (args.preference) {
      const old = await ctx.db
        .query("cloudPreferences")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .unique();
      const values = { projectId, ownerId, preference: args.preference };
      if (old) await ctx.db.replace(old._id, values);
      else await ctx.db.insert("cloudPreferences", values);
    }
    // Archive and remove pixels atomically with the recipe. A second named
    // capture of the same pixels references the original copy. Deleting the
    // last reference removes it. No archive ever enters the approval ledger.
    const digests = (r?: CloudRecord) => new Set(r?.captures?.filter(m => m.fullSize).map(m => m.capture));
    const before = digests(saved);
    const after = digests(record);
    const added = [...after].filter(key => !before.has(key));
    const removed = [...before].filter(key => !after.has(key));
    if (added.length + removed.length > 1 || (record.captures?.length ?? 0) > 12) fail("SESSION_LIMIT");
    if (added.length) {
      const capture = added[0];
      if (args.actingUserId || !capture || capture !== record.frameDigest || !record.session.consented ||
          args.frame === null || (args.frame === undefined && saved?.frameDigest !== capture)) fail("INVALID_SELECTION");
      const archived = args.frame === undefined ? await frameRows(ctx, projectId, sessionId) : parts;
      if (!archived.length) fail("INVALID_SELECTION");
      for (const { frame, part, parts: count } of archived) {
        await ctx.db.insert("cloudFrames", {
          projectId, sessionId, capture, frame, ...(part !== undefined ? { part, parts: count } : {}),
        });
      }
    } else if (removed.length) {
      for (const row of await frameRows(ctx, projectId, sessionId, removed[0])) await ctx.db.delete(row._id);
    }
    if (args.frame !== undefined) {
      // Readers see all parts from the same commit, including transitions
      // between dense artwork and a single small frame. Polls use only heads.
      const old = await frameRows(ctx, projectId, sessionId);
      for (const row of old) await ctx.db.delete(row._id);
      for (const part of parts) await ctx.db.insert("cloudFrames", { projectId, sessionId, ...part });
    }
    const head = await ctx.db.query("cloudSessionHeads")
      .withIndex("by_project_and_session", q => q.eq("projectId", projectId).eq("sessionId", sessionId))
      .unique();
    const marker = {
      projectId, ownerId, sessionId, revision, ...pinned, failed: !!record.session.error,
      ...(record.job ? { expiresAt: record.job.expiresAt } : {}),
    };
    if (head) await ctx.db.replace(head._id, marker);
    else await ctx.db.insert("cloudSessionHeads", marker);
    if (prev) await ctx.db.patch(prev._id, { revision, state, updatedAt: Date.now() });
    else
      await ctx.db.insert("cloudSessions", {
        projectId,
        ownerId,
        sessionId,
        taskId,
        revision,
        state,
        updatedAt: Date.now(),
      });
    return null;
  },
});

const summary = v.object({ sessionId: v.string(), revision: v.number(), intent: v.string() });

// Only an explicit route or capture lookup reads beyond the recent list.
// Each state can be 750 KB. Bound each read and keep private state inside Convex.
export const matching = query({
  args: { ...access, link, cursor: v.union(v.string(), v.null()),
    route: v.optional(v.string()), captureName: v.optional(v.string()) },
  returns: v.object({ matches: v.array(summary), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    if (!sameLink(args.link, pinned)) fail("LINK_CHANGED");
    const name = args.captureName?.toLowerCase();
    if (!args.route && !name) return { matches: [], cursor: null };
    const page = await ctx.db.query("cloudSessions")
      .withIndex("by_project_and_updated", q => q.eq("projectId", args.projectId))
      .order("desc").paginate({ cursor: args.cursor, numItems: 8 });
    const matches = page.page.flatMap(row => {
      if (row.ownerId !== ownerId) return [];
      const { session, link, captures } = JSON.parse(row.state) as CloudRecord;
      if (!sameLink(link, pinned) || session.dismissed || session.projectId !== args.projectId ||
          session.sessionId !== row.sessionId || (args.route && session.route !== args.route)) return [];
      if (name && (!sharesSelection(session) || !captures?.some(c => c.name.toLowerCase() === name))) return [];
      return [{ sessionId: row.sessionId, revision: row.revision, intent: session.intent }];
    });
    return { matches, cursor: page.isDone ? null : page.continueCursor };
  },
});

export const recent = query({
  args: access,
  returns: v.array(summary),
  handler: async (ctx, args) => {
    const { ownerId, pinned } = await authorize(ctx, args);
    const rows = await ctx.db
      .query("cloudSessions")
      .withIndex("by_project_and_updated", (q) => q.eq("projectId", args.projectId))
      .order("desc")
      .take(4);
    return rows.flatMap((row) => {
      const record = JSON.parse(row.state) as CloudRecord;
      return row.ownerId === ownerId && sameLink(record.link, pinned) && !record.session.dismissed
        ? [{ sessionId: row.sessionId, revision: row.revision, intent: record.session.intent }]
        : [];
    });
  },
});
