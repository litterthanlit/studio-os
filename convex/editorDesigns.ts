import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertServiceSecret, getCurrentUser, getSessionProjectScope } from "./authHelpers";
import { authorizeCloud, chargeStart, cloudLink, linkOf } from "./cloudSessions";
import { isCapturedPageReference } from "../lib/canvas/reference-selection";
import { decodeStoredCanvasState } from "../lib/canvas/canvas-state-codec";
import type { CanvasItem } from "../lib/canvas/unified-canvas-state";
import { screenRoute } from "../lib/cloud/canvas";
import { sameApp, sameLink, type CloudLink } from "../lib/cloud/store";
import { PARTS_SEEN, savedRoute } from "../lib/editor/cloud/pages";
import { activeOf, covers, linesOf, rememberKept, type EditorDoc } from "../lib/editor/document";
import { MAX_LATER, PIECE } from "../lib/editor/workshop";

const access = { projectId: v.id("projects"), serviceSecret: v.string(), actingUserId: v.optional(v.id("users")) };
const mode = { ...access, cloud: v.optional(v.boolean()) };
const selection = v.union(v.null(), v.object({ id: v.string(), label: v.string() }));
const MAX_STATE = 700_000;
const MAX_DESIGNS = 100;
const MAX_PIECES = 24;
/** How much a design remembers of where its changes were seen, in characters. The oldest goes first. */
const MAX_SEEN = 30_000;
const bytes = (s: string) => new TextEncoder().encode(s).length;
type Access = { projectId: Id<"projects">; serviceSecret: string; actingUserId?: Id<"users"> };
type Key = { projectId: Id<"projects">; designId: string };

function fail(code: string): never {
  throw new ConvexError({ code });
}

// A sample token may never be used to reopen a real component. On every cloud call,
// even a poll or a single piece, check the current installation and the linked app.
// A design stays on the commit its owner opened. Newer code on GitHub takes it from nobody.
async function authorize(ctx: QueryCtx, args: Access & { cloud?: boolean }) {
  if (args.cloud) {
    const { ownerId, pinned } = await authorizeCloud(ctx, args);
    return ({ component }: Doc<"editorDesigns">) => component?.ownerId === ownerId && sameApp(component, pinned);
  }
  assertServiceSecret(args.serviceSecret);
  if (!args.actingUserId) fail("FORBIDDEN");
  const [project, user] = await Promise.all([ctx.db.get(args.projectId), ctx.db.get(args.actingUserId)]);
  if (!project || project.status !== "active" || project.ownerId !== args.actingUserId || !user || user.status === "disabled")
    fail("FORBIDDEN");
  return (row: Doc<"editorDesigns">) => row.kind === "matter" && !row.component;
}

async function headOf(ctx: QueryCtx, args: Access & Key & { cloud?: boolean }) {
  const allowed = await authorize(ctx, args);
  const row = await ctx.db.query("editorDesigns").withIndex("by_project_and_design", (q) =>
    q.eq("projectId", args.projectId).eq("designId", args.designId)).unique();
  if (row && !allowed(row)) fail(args.cloud && row.kind === "matter" ? "SAMPLE_DESIGN" : "LINK_CHANGED");
  return row;
}
const stateOf = (ctx: QueryCtx, { projectId, designId }: Key) =>
  ctx.db.query("editorDesignStates").withIndex("by_project_and_design", (q) => q.eq("projectId", projectId).eq("designId", designId)).unique();

/** Undoing everything leaves nothing to go back to. A second version, a saved moment or a named group is worth keeping, even before anything differs. */
function editStatus(doc: EditorDoc, pages?: NonNullable<Doc<"editorDesigns">["component"]>["pages"]) {
  const { variants, captures, groups } = doc;
  const changed = ({ edits }: EditorDoc["variants"][number]) => Object.keys(edits).filter(part => linesOf(edits[part]).length);
  const now = new Set(changed(activeOf(doc)));
  return {
    edited: variants.length > 1 || !!captures?.length || !!Object.keys(groups ?? {}).length || variants.some(it => changed(it).length),
    activeEdited: now.size > 0,
    ...(pages && { pages: pages.map(it => ({ ...it, edited: it.parts.some(part => now.has(part)) })) }),
  };
}

const summary = ({ designId, kind, revision, selection }: Doc<"editorDesigns">) => ({ designId, kind, revision, selection });
const byUpdated = (ctx: QueryCtx, projectId: Id<"projects">) =>
  ctx.db.query("editorDesigns").withIndex("by_project_and_updated", q =>
    q.eq("projectId", projectId)).order("desc").take(MAX_DESIGNS);

/** Each design has its own edits, even when the file and export match.
 * List only metadata. Reopening doesn't need the archive or another build. */
export const recent = query({
  args: access,
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    const allowed = await authorize(ctx, { ...args, cloud: true });
    const recent = [];
    for (const row of await byUpdated(ctx, args.projectId)) {
      if (!row.component || !allowed(row)) continue;
      const { file, name, edited, activeEdited, route, app, pages } = row.component;
      recent.push({ file, name, designId: row.designId, updatedAt: row.updatedAt, edited: edited ?? row.revision > 1,
        ...(edited && activeEdited === false ? { activeEdited } : {}), ...(route !== undefined ? { route } : {}), ...(app !== undefined ? { app } : {}),
        ...(pages ? { pages: pages.filter(it => it.edited).map(it => it.at) } : {}) });
    }
    return recent;
  },
});

/** What Home knows about each app of this account, in any browser: the page with their newest work, and when they last changed something. */
export const lastWork = query({
  args: {},
  returns: v.array(v.object({
    projectId: v.id("projects"),
    page: v.optional(v.object({ route: v.string(), at: v.number() })),
    editedAt: v.optional(v.number()),
  })),
  handler: async ctx => {
    const user = await getCurrentUser(ctx);
    if (!user || await getSessionProjectScope(ctx)) return [];
    const projects = await ctx.db.query("projects").withIndex("by_owner", q => q.eq("ownerId", user._id)).collect();
    return (await Promise.all(projects.map(async ({ _id: projectId, status, linkedRepo }) => {
      const app = status === "active" ? linkOf(linkedRepo) : undefined;
      let page: { route: string; at: number } | undefined, editedAt: number | undefined;
      for (const { component, updatedAt, revision } of app ? await byUpdated(ctx, projectId) : []) {
        if (!component || component.ownerId !== user._id || !sameApp(component, app!)) continue;
        const route = component.pages?.find(it => it.edited)?.at ?? savedRoute(component);
        if (route !== undefined) page ??= { route, at: updatedAt };
        if (component.activeEdited ?? component.edited ?? revision > 1) editedAt ??= updatedAt;
      }
      return page || editedAt ? [{ projectId, page, editedAt }] : [];
    }))).flat();
  },
});

/** Pictures of the app's own pages from the owner's canvas, so they can choose by sight.
 * Send nothing else from it. The canvas can hold private notes and designs. */
export const screens = query({
  args: access,
  returns: v.array(v.object({ route: v.string(), image: v.string() })),
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    await authorizeCloud(ctx, args);
    const canvas = await ctx.db.query("canvasDocuments").withIndex("by_project", q => q.eq("projectId", args.projectId)).unique();
    const items = (decodeStoredCanvasState(canvas?.state) as { items?: unknown } | null | undefined)?.items;
    const found = new Map<string, string>();
    for (const item of Array.isArray(items) ? items as CanvasItem[] : []) {
      if (item?.kind !== "reference" || !isCapturedPageReference(item)) continue;
      // Older canvases don't say what kind of picture this is.
      const route = screenRoute({ ...item, referenceKind: "current-screen" });
      if (route && !found.has(route) && typeof item.imageUrl === "string" && /^(?:https:\/\/|http:\/\/(?:127\.0\.0\.1|localhost):\d+\/|data:image\/(?:jpeg|png|webp);)/.test(item.imageUrl))
        found.set(route, item.imageUrl);
    }
    return [...found].slice(0, 60).map(([route, image]) => ({ route, image }));
  },
});

/** The panel polls this, so it never touches the large row. */
export const head = query({
  args: { ...mode, designId: v.optional(v.string()), file: v.optional(v.string()), name: v.optional(v.string()), drawn: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (args.designId) {
      const row = await headOf(ctx, { ...args, designId: args.designId });
      return row && summary(row);
    }
    const allowed = await authorize(ctx, args);
    const rows = await byUpdated(ctx, args.projectId);
    const matches = rows.filter(row => allowed(row) && (!args.file || args.file === row.component?.file)
      && (!args.name || args.name === row.component?.name)
      && (args.drawn === undefined || args.drawn === (row.component?.drawn ?? "")));
    // Only count designs visible to this caller.
    return matches.length ? { ...summary(matches[0]), ambiguous: matches.length > 1 } : null;
  },
});

export const read = query({
  args: { ...mode, designId: v.string() },
  handler: async (ctx, args) => {
    const row = await headOf(ctx, args);
    const body = row && await stateOf(ctx, args);
    return row && body && { ...summary(row), state: body.state };
  },
});

async function insert(ctx: MutationCtx, { projectId, designId }: Key, state: string,
  component?: Doc<"editorDesigns">["component"], reuse = false) {
  const existing = await byUpdated(ctx, projectId);
  // Two first opens can both see an empty list before either build finishes.
  // Make the second decision inside the same transaction as the insert.
  if (component && reuse) {
    const saved = existing.find(({ component: other }) => other && other.ownerId === component.ownerId
      && sameLink(other, component) && other.file === component.file && other.name === component.name
      && other.drawn === component.drawn);
    if (saved) return saved.designId;
  }
  if (bytes(state) > MAX_STATE) fail("DESIGN_LIMIT");
  if (existing.length >= MAX_DESIGNS) {
    // Make room with the oldest component nobody has edited. Running it again brings it back.
    const [unused] = existing.filter(row => row.component && row.revision === 1 && !row.component.kept).sort((a, b) => a.updatedAt - b.updatedAt);
    if (!unused) fail("DESIGN_LIMIT");
    const key = { projectId, designId: unused.designId };
    await dropPage(ctx, key, unused.component!.page);
    const body = await stateOf(ctx, key);
    if (body) await ctx.db.delete(body._id);
    await ctx.db.delete(unused._id);
  }
  if (existing.some(row => row.designId === designId)) fail("REVISION_CONFLICT");
  await ctx.db.insert("editorDesigns", { projectId, designId, kind: component ? "component" : "matter", revision: 1,
    selection: null, updatedAt: Date.now(), ...(component ? { component } : {}) });
  await ctx.db.insert("editorDesignStates", { projectId, designId, state });
}

// Keep can finish while an edit or reopen is in flight at this revision.
// Only the owner's Keep supplies these hashes. Merge them inside the transaction.
function withKeeps(next: object, keptFiles: unknown) {
  const state = JSON.stringify({ ...next, keptFiles });
  if (bytes(state) > MAX_STATE) fail("DESIGN_LIMIT");
  return state;
}

/** Saves only on top of the revision the caller read. Returns false when another save got there first. */
export const write = mutation({
  args: { ...mode, designId: v.string(), kind: v.string(), expected: v.number(), revision: v.number(), state: v.string() },
  handler: async (ctx, args) => {
    const row = await headOf(ctx, args);
    const { kind, revision } = args;
    let state = args.state;
    if ((row?.revision ?? 0) !== args.expected) return false;
    if (revision !== args.expected + 1) fail("REVISION_CONFLICT");
    if (!row) {
      if (args.cloud || kind !== "matter") fail("FORBIDDEN");
      await insert(ctx, args, state);
      return true;
    }
    if (kind !== row.kind) fail("FORBIDDEN");
    if (bytes(state) > MAX_STATE) fail("DESIGN_LIMIT");
    const body = await stateOf(ctx, args);
    if (!body) fail("DESIGN_MISSING");
    let component = row.component;
    if (component) {
      const saved = JSON.parse(body.state), next = JSON.parse(state);
      if (!covers(next.doc, saved.doc)) fail("LINK_CHANGED");
      state = withKeeps(next, saved.keptFiles);
      component = { ...component, ...editStatus(next.doc, component.pages) };
    }
    await ctx.db.patch(row._id, { revision, updatedAt: Date.now(), ...(component ? { component } : {}) });
    await ctx.db.patch(body._id, { state });
    return true;
  },
});

export const select = mutation({
  args: { ...mode, designId: v.string(), selection },
  handler: async (ctx, args) => {
    const row = await headOf(ctx, args);
    if (row) await ctx.db.patch(row._id, { selection: args.selection });
  },
});

/** The owner has these changed parts in front of them at this address. Any other design has only the one page that it draws. */
export const seen = mutation({
  args: { ...access, designId: v.string(), at: v.string(), parts: v.array(v.string()) },
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    const row = await headOf(ctx, { ...args, cloud: true });
    if (!row?.component?.app) return;
    const body = await stateOf(ctx, args);
    if (!body) fail("DESIGN_MISSING");
    const { at } = args, { pages = [] } = row.component;
    const known = pages.find(it => it.at === at)?.parts ?? [];
    const here = { at, parts: [...new Set([...args.parts, ...known])].slice(0, PARTS_SEEN), edited: false };
    let room = MAX_SEEN;
    const next = [here, ...pages.filter(it => it.at !== at)].filter(it => (room -= JSON.stringify(it).length) > 0);
    await ctx.db.patch(row._id, { component: { ...row.component, ...editStatus(JSON.parse(body.state).doc, next) } });
  },
});

export const link = query({
  args: access,
  handler: async (ctx, args) => (await authorizeCloud(ctx, args)).pinned,
});

/** What the owner let Studio run for this project, by the key it was shown under. */
export const allowed = query({
  args: access,
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    await authorizeCloud(ctx, args);
    return (await ctx.db.get(args.projectId))?.editorRuns ?? null;
  },
});

export const allow = mutation({
  args: { ...access, runs: v.string() },
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    await authorizeCloud(ctx, args);
    await ctx.db.patch(args.projectId, { editorRuns: args.runs });
  },
});

// Only a signed-in owner can start a build or commit its result. An agent's
// actingUserId is never a substitute for the owner's browser session.
export const start = mutation({
  args: { ...access, pin: cloudLink, keep: v.optional(v.object({
    designId: v.string(), revision: v.number(), attempt: v.string(), previous: v.optional(v.string()),
  })) },
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    const { ownerId, pinned } = await authorizeCloud(ctx, args);
    if (!sameApp(pinned, args.pin)) fail("LINK_CHANGED");
    // Reserve and charge a Keep together. A second request can reach a
    // different server while the first is building, before there's a draft.
    if (args.keep) {
      const { designId, revision, attempt, previous } = args.keep;
      const key = { ...args, designId, cloud: true };
      const row = await headOf(ctx, key);
      const body = row && await stateOf(ctx, key);
      if (!row?.component || !body) fail("DESIGN_MISSING");
      if (!sameLink(row.component, args.pin)) fail("LINK_CHANGED");
      const kept = row.component.kept;
      if (row.revision !== revision || previous !== (kept?.revision === revision ? kept.page : undefined))
        fail("REVISION_CONFLICT");
      const state = JSON.parse(body.state);
      if (state.buildingKeep?.until > Date.now()) return false;
      // The route ends after four minutes. A crash can't block Keep forever.
      state.buildingKeep = { attempt, until: Date.now() + 240_000 };
      await ctx.db.patch(body._id, { state: JSON.stringify(state) });
    }
    await chargeStart(ctx, ownerId);
    return true;
  },
});

/** A failed or cancelled build can be retried immediately. A newer edit,
 * reopen or replacement build already took over and must be left alone. */
export const releaseKeep = mutation({
  args: { ...access, designId: v.string(), attempt: v.string() },
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    const row = await headOf(ctx, { ...args, cloud: true });
    const body = row && await stateOf(ctx, args);
    if (!body) return;
    const state = JSON.parse(body.state);
    if (state.buildingKeep?.attempt !== args.attempt) return;
    delete state.buildingKeep;
    await ctx.db.patch(body._id, { state: JSON.stringify(state) });
  },
});

const pageRows = (ctx: QueryCtx, { projectId, designId }: Key, page: string) =>
  ctx.db.query("editorPages").withIndex("by_project_and_design", q =>
    q.eq("projectId", projectId).eq("designId", designId).eq("page", page));

const codeOf = (ctx: QueryCtx, { projectId, designId }: Key, page: string) =>
  ctx.db.query("editorCode").withIndex("by_project_and_design", q =>
    q.eq("projectId", projectId).eq("designId", designId).eq("page", page)).unique();
/** By the name a page asks for it: what identifies the piece, and where in the file it is. */
const piecesIn = (row: Doc<"editorCode"> | null) =>
  new Map(Object.entries(JSON.parse(row?.pieces ?? "{}") as Record<string, [key: string, from: number, to: number]>));

const saved = { page: v.string(), packed: v.string(), about: v.optional(v.string()), code: v.optional(v.bytes()), pieces: v.optional(v.string()) };
type Saved = { page: string; packed: string; about?: string; code?: ArrayBuffer; pieces?: string };

async function savePage(ctx: MutationCtx, { projectId, designId }: Key, { page, packed, about, code, pieces }: Saved) {
  if (!packed || packed.length > PIECE * MAX_PIECES) fail("DESIGN_LIMIT");
  for (let at = 0; at < packed.length; at += PIECE) {
    await ctx.db.insert("editorPages", { projectId, designId, page,
      part: at / PIECE, last: at + PIECE >= packed.length, text: packed.slice(at, at + PIECE) });
  }
  if (!about && !code) return;
  if ((about?.length ?? 0) + (pieces?.length ?? 0) > 900_000 || (code?.byteLength ?? 0) > MAX_LATER) fail("DESIGN_LIMIT");
  await ctx.db.insert("editorCode", { projectId, designId, page, about,
    ...(code && { storageId: await ctx.storage.store(new Blob([code])), pieces }) });
}

async function dropPage(ctx: MutationCtx, key: Key, page: string) {
  for (const part of await pageRows(ctx, key, page).take(MAX_PIECES + 1)) await ctx.db.delete(part._id);
  const code = await codeOf(ctx, key, page);
  if (!code) return;
  if (code.storageId && await ctx.db.system.get(code.storageId)) await ctx.storage.delete(code.storageId);
  await ctx.db.delete(code._id);
}

const build = { ...access, designId: v.string(), pin: cloudLink, state: v.string(), ...saved, drawn: v.string(), route: v.optional(v.string()) };
type Build = Access & Key & Saved & { pin: CloudLink; state: string; drawn: string; route?: string };

/** What a finished build is bound to. Someone can push while it runs, so it keeps its own commit. */
async function builtFrom(ctx: MutationCtx, args: Build) {
  if (args.actingUserId) fail("FORBIDDEN");
  const { ownerId, pinned } = await authorizeCloud(ctx, args);
  const { source } = JSON.parse(args.state).doc;
  if (!sameApp(pinned, args.pin) || source.repo !== args.pin.repoKey ||
      source.commit !== args.pin.baseSha || source.root !== args.pin.rootPath) fail("LINK_CHANGED");
  return { ownerId, ...args.pin, file: source.entry.file as string, name: source.entry.name as string, page: args.page, app: !!source.app,
    ...(args.drawn ? { drawn: args.drawn } : {}), ...(args.route !== undefined ? { route: args.route } : {}) };
}

export const create = mutation({
  args: { ...build, reuse: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const other = await insert(ctx, args, args.state, await builtFrom(ctx, args), args.reuse);
    if (other) return other;
    await savePage(ctx, args, args);
    return null;
  },
});

/** The same component on the code as it is now, with the edits made so far. Returns false when an edit got there first. */
export const reopen = mutation({
  // `unmoved` says it was built again from the code it already is on.
  args: { ...build, expected: v.number(), unmoved: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const component = await builtFrom(ctx, args);
    const row = await headOf(ctx, { ...args, cloud: true });
    const body = row && await stateOf(ctx, args);
    if (!row?.component || !body) fail("DESIGN_MISSING");
    if (row.component.file !== component.file || row.component.name !== component.name || row.component.drawn !== component.drawn) fail("FORBIDDEN");
    if (row.revision !== args.expected) return false;
    const state = withKeeps(JSON.parse(args.state), JSON.parse(body.state).keptFiles);
    const { page, kept, baseSha } = row.component;
    // With the same code and the same edits, what the owner kept is still this exact change.
    const still = args.unmoved && baseSha === component.baseSha && kept?.revision === row.revision ? kept : undefined;
    for (const old of [page, ...(kept && !still ? [kept.page] : [])]) await dropPage(ctx, args, old);
    await savePage(ctx, args, args);
    await ctx.db.patch(row._id, { component: { ...component, ...editStatus(JSON.parse(state).doc, component.app ? row.component.pages : undefined),
      ...(still && { kept: { ...still, revision: row.revision + 1 } }) },
      revision: row.revision + 1, updatedAt: Date.now() });
    await ctx.db.patch(body._id, { state });
    return true;
  },
});

/** One page at open, plus the latest Keep. No bundles in normal document reads. */
export const keep = mutation({
  args: { ...access, designId: v.string(), revision: v.number(), change: v.string(), ...saved, attempt: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    const row = await headOf(ctx, { ...args, cloud: true });
    if (!row?.component) fail("DESIGN_MISSING");
    const { projectId, designId, page, revision } = args;
    if (row.revision !== revision) fail("REVISION_CONFLICT");
    if (bytes(args.change) > MAX_STATE) fail("DESIGN_LIMIT");
    // The preview expires on the next edit. The proof of which exact file
    // Keep produced must survive, even when a different version is edited.
    const body = await stateOf(ctx, args);
    if (!body) fail("DESIGN_MISSING");
    const state = JSON.parse(body.state);
    if (state.buildingKeep?.attempt !== args.attempt || state.buildingKeep?.until <= Date.now()) fail("REVISION_CONFLICT");
    delete state.buildingKeep;
    const { keptFiles } = JSON.parse(args.change);
    const proofs = keptFiles ? rememberKept(state.doc, state.keptFiles, keptFiles) : state.keptFiles;
    await ctx.db.patch(body._id, { state: withKeeps(state, proofs) });
    if (row.component.kept) await dropPage(ctx, args, row.component.kept.page);
    await savePage(ctx, args, args);
    await ctx.db.insert("editorPages", { projectId, designId, page, part: -1, last: true, text: args.change });
    await ctx.db.patch(row._id, { component: { ...row.component, kept: { revision, page } } });
  },
});

export const draft = query({
  args: { ...access, designId: v.string() },
  handler: async (ctx, args) => {
    if (args.actingUserId) fail("FORBIDDEN");
    const row = await headOf(ctx, { ...args, cloud: true });
    if (!row?.component) fail("DESIGN_MISSING");
    const { kept } = row.component;
    if (!kept || kept.revision !== row.revision) return null;
    const change = await pageRows(ctx, args, kept.page).first();
    if (change?.part !== -1) fail("DESIGN_MISSING");
    return { ...kept, change: change.text };
  },
});

/** The page a caller may see. An agent never gets the one that shows a change the owner is still reviewing. */
async function shownPage(ctx: QueryCtx, args: Access & Key & { page?: string }) {
  const row = await headOf(ctx, { ...args, cloud: true });
  if (!row?.component) fail("DESIGN_MISSING");
  const { kept } = row.component;
  const page = args.page ?? row.component.page;
  if (page !== row.component.page && (args.actingUserId || page !== kept?.page || kept.revision !== row.revision))
    fail("DESIGN_MISSING");
  return { row, page };
}

/** Where the code a page asked for is, by the names it knows. A kept change shares what it left alone with the page it was made from. */
export const later = query({
  args: { ...access, designId: v.string(), page: v.optional(v.string()), names: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { row, page } = await shownPage(ctx, args);
    const own = row.component!.page;
    const found: { name: string; url: string; from: number; to: number }[] = [];
    const left = new Set(args.names);
    for (const at of page === own ? [own] : [page, own]) {
      const code = await codeOf(ctx, args, at), pieces = piecesIn(code);
      const url = code?.storageId && await ctx.storage.getUrl(code.storageId);
      if (url) for (const name of left) {
        const piece = pieces.get(name);
        if (!piece) continue;
        found.push({ name, url, from: piece[1], to: piece[2] });
        left.delete(name);
      }
    }
    return found;
  },
});

/** What the open page is made of: the files of the repo, and what identifies each piece of the code it starts without. */
export const about = query({
  args: { ...access, designId: v.string() },
  handler: async (ctx, args) => {
    const code = await codeOf(ctx, args, (await shownPage(ctx, args)).page);
    return { about: code?.about, keys: [...piecesIn(code)].map(([name, [key]]): [string, string] => [name, key]) };
  },
});

export const page = query({
  args: { ...access, designId: v.string(), page: v.optional(v.string()), at: v.number(), whole: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { row, page } = await shownPage(ctx, args);
    const { projectId, designId, at } = args;
    if (!Number.isSafeInteger(at) || at < 0 || at % PIECE) fail("DESIGN_MISSING");
    let piece: { page: string; text: string; next?: number };
    if (args.whole) {
      // The signed-in owner can read the entire bounded preview together
      // with the edit state. Part -1 is the Keep description, never HTML.
      if (args.actingUserId) fail("FORBIDDEN");
      if (at) fail("DESIGN_MISSING");
      const parts = await ctx.db.query("editorPages").withIndex("by_project_and_design", q =>
        q.eq("projectId", projectId).eq("designId", designId).eq("page", page).gte("part", 0)).take(MAX_PIECES + 1);
      if (!parts.length || parts.length > MAX_PIECES || parts.some((it, i) =>
        it.part !== i || it.last !== (i === parts.length - 1) || !it.text.length || it.text.length > PIECE ||
        (!it.last && it.text.length !== PIECE))) fail("DESIGN_MISSING");
      piece = { page, text: parts.map(it => it.text).join("") };
    } else {
      const part = await ctx.db.query("editorPages").withIndex("by_project_and_design", q =>
        q.eq("projectId", projectId).eq("designId", designId).eq("page", page).eq("part", at / PIECE)).unique();
      if (!part) fail("DESIGN_MISSING");
      piece = { page, text: part.text, ...(!part.last ? { next: at + PIECE } : {}) };
    }
    if (args.page) return piece;
    const body = await stateOf(ctx, args);
    if (!body) fail("DESIGN_MISSING");
    return { ...piece, ...summary(row), state: body.state };
  },
});
