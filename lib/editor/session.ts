import { createHash } from "node:crypto";
import { z } from "zod";
import { component, hasEditTargets } from "./component";
import { afterWrite, carry, covers, type EditorDoc } from "./document";
import { MAX_PART, opSchema, type DocumentKind } from "./kind";
import { matter } from "./matter";
import { diff, patch, reach, touches, type Json, type Step } from "./patch";
import { HAND_CHANGED, SOURCE_CHANGED, TARGET_CHANGED, type EditorSelection, type HandHistory } from "./host";
import { MOST_PIECES } from "./page/protocol";
import type { FileChanges, Kept } from "./source/change";
import { PIECE_NAME } from "./source/pieces";
import type { PagePiece, Pages, Workshop } from "./workshop";

/**
 * One design, edited by a person in the panel and by their agent in the chat.
 * The server holds the only copy that both sides trust. It remembers which
 * properties each side set and when, so an agent working from an older read
 * cannot undo the person's work.
 */
const kinds = { matter, component };
export type KindName = keyof typeof kinds;
const kindOf = (name: KindName) => kinds[name] as unknown as DocumentKind<Json>;
function checked(kind: DocumentKind<Json>, doc: Json, current: Json) {
  try { return kind.parse(kind.seal?.(doc, current) ?? doc); } catch (error) { throw new DesignError((error as Error).message, 422); }
}

export type DesignHead = { designId: string; kind: KindName; revision: number; selection: EditorSelection | null };
export type DesignState = {
  /** Kept separately from the editable document and any approval. */
  keptFiles?: FileChanges;
  doc: Json;
  /** First revision of this component's current source and part table. */
  sourceRevision?: number;
  /** A path the person set, as JSON, and the revision it was saved in. */
  hand: Record<string, number>;
  /** Opaque acknowledgments for the owner, indexed by retained hand revision. */
  handSaves?: Record<number, string>;
  /** The same for the agent, so a hand edit made before seeing it still wins. */
  agent: Record<string, number>;
  /** The agent's latest changes, newest last. */
  notes: { revision: number; note: string }[];
};
export type DesignRecord = DesignHead & DesignState;

export interface DesignStore {
  /** The design worked on last. A store that can look inside its designs finds the last one about this component. */
  latest(about?: EditorDoc["source"]["entry"]): Promise<string | undefined>;
  head(designId: string): Promise<DesignHead | undefined>;
  read(designId: string): Promise<DesignRecord | undefined>;
  /** Resolves false when someone else saved first. `expected` is 0 for a new design. */
  write(record: DesignRecord, expected: number): Promise<boolean>;
  /** A local Keep records the file identities without advancing the reviewed revision. */
  rememberKeep?(designId: string, revision: number, files: FileChanges): Promise<boolean>;
  select(designId: string, selection: EditorSelection | null): Promise<void>;
}

export class DesignError extends Error {
  constructor(message: string, readonly status: number,
    readonly conflict?: { message: string; values: string; confirmation: string }) { super(message); }
}

const designId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const revision = z.number().int().nonnegative();
const json: z.ZodType<Json> = z.json() as z.ZodType<Json>;
const editPath = z.array(z.string().max(MAX_PART)).min(1).max(12);
const stepSchema = z.object({ path: editPath, value: json.optional() }).strict();
const selection = z.object({ id: z.string().max(MAX_PART), label: z.string().max(120) }).strict().nullable();

/** Plain values only. They become part of the code that draws the component. */
export const propValues = z.record(z.string().regex(/^[A-Za-z_$][\w$-]{0,79}$/), json)
  .refine((props) => JSON.stringify(props).length <= 20_000, "Choose fewer or shorter values.");
const wanted = z.object({
  file: z.string().min(1).max(260), name: z.string().max(80).optional(),
  props: propValues.optional(), example: z.string().max(20_000).optional(),
}).strict();
export const pageRequest = z.object({
  action: z.literal("page"), projectId: z.string(), designId, again: z.boolean().optional().describe("Build from the code as it is now."),
  page: z.string().max(64).optional(), at: z.number().int().nonnegative().default(0),
  later: z.array(z.string().regex(PIECE_NAME)).min(1).max(MOST_PIECES).optional().describe("Code the running page asked for, by name."),
  about: z.array(z.string().max(MAX_PART)).min(1).max(400).optional().describe("Parts to say what the build knows of."),
}).strict();

const lost = z.array(z.object({ part: z.string().max(MAX_PART), property: z.string().max(80) }).strict()).max(400);
export const designRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), projectId: z.string(), designId: designId.optional(), fresh: z.boolean().optional(), component: wanted.optional(), words: z.string().trim().min(1).max(200).optional() }).strict(),
  z.object({ action: z.literal("find"), projectId: z.string(), words: z.string().max(200).default("") }).strict(),
  z.object({ action: z.literal("read"), projectId: z.string(), designId: designId.optional() }).strict(),
  z.object({
    action: z.literal("edit"), projectId: z.string(), designId, revision,
    ops: z.array(opSchema).min(1).max(40), note: z.string().trim().min(1).max(120),
  }).strict(),
  z.object({
    action: z.literal("sync"), projectId: z.string(), designId, revision,
    steps: z.array(stepSchema).max(400).optional(), selection: selection.optional(),
    saveId: z.string().uuid().optional(),
    fence: z.array(editPath).max(400).optional(),
  }).strict(),
  // The rest is for the panel, on a design that is a real component.
  pageRequest.extend({ without: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.object({
    action: z.literal("keep"), projectId: z.string(), designId, revision,
    lost: lost.default([]),
  }).strict(),
  z.object({ action: z.literal("approve"), projectId: z.string(), designId, change: z.string().max(128), reason: z.string().max(2000).default("") }).strict(),
  z.object({ action: z.literal("write"), projectId: z.string(), designId, change: z.string().max(128), lost: lost.optional() }).strict(),
  z.object({ action: z.literal("undo"), projectId: z.string(), designId, receipt: z.string().max(128).optional() }).strict(),
  z.object({ action: z.literal("reach"), projectId: z.string(), designId, parts: z.array(z.string().max(MAX_PART)).max(400) }).strict(),
  z.object({
    action: z.literal("draw"), projectId: z.string(), designId, change: z.string().max(128).optional().describe("Build them with this kept change."),
    places: z.array(z.object({ file: z.string().min(1).max(260), name: z.string().max(80) }).strict()).min(1).max(12),
  }).strict(),
]);
export type DesignRequest = z.infer<typeof designRequest>;

const ATTEMPTS = 5;
const MAX_PATHS = 800;

/** `code` is where real components are opened. Without it, only the sample can be. */
export type Bench = { workshop: Workshop; pages: Pages };

export async function designSession(store: DesignStore, input: DesignRequest, { id = () => crypto.randomUUID(), code }: { id?: () => string; code?: Bench } = {}) {
  if (input.action === "find") {
    const { workshop } = bench(code);
    const components = await workshop.find(input.words);
    if (components.length || (input.words && (await workshop.find("")).length)) return { components };
    return { components, note: "This app has no React components to open. Studio’s editor needs .jsx or .tsx files that export one. An artwork drawn with plain JavaScript or a canvas has none." };
  }
  if (input.action === "undo") return bench(code).workshop.undo?.(input.designId, input.receipt) ?? { ok: false, why: "This Studio can’t take a change back." };
  if (input.action === "reach" || input.action === "draw") return elsewhere(store, input, bench(code));
  if (input.action === "page" || input.action === "keep" || input.action === "approve" || input.action === "write") return onCode(store, input, bench(code));
  if (input.action === "open" && (input.component || code)) return openCode(store, input, id, bench(code));
  if (input.action === "open") {
    const wanted = input.designId ?? (input.fresh ? undefined : await store.latest());
    const found = wanted ? await store.read(wanted) : undefined;
    if (input.designId && !found) throw new DesignError("That design no longer exists. Open a new one.", 404);
    if (found) return snapshot(found);
    const record: DesignRecord = {
      designId: id(), kind: "matter", revision: 1, selection: null, doc: matter.create() as unknown as Json, hand: {}, agent: {}, notes: [],
    };
    if (!await store.write(record, 0)) throw new DesignError("Couldn’t save the new design. Try again.", 409);
    return snapshot(record);
  }

  if (input.action === "read") {
    const wanted = input.designId ?? await store.latest();
    const record = wanted ? await store.read(wanted) : undefined;
    if (!record) throw new DesignError("No design is open yet. Use open_design_editor first.", 404);
    // An agent in a chat may have no other way to see the values it is about to change.
    const source = record.kind === "component" && code ? short(await code.workshop.code(record.doc as unknown as EditorDoc)) : undefined;
    return { ...identity(record), design: kindOf(record.kind).describe(record.doc, record.selection), ...(source ? { code: source } : {}) };
  }

  if (input.action === "edit") {
    const { record, kept, refused, changed } = await save(store, input.designId, (current) => {
      if (input.revision > current.revision) throw new DesignError("That revision doesn’t exist. Use read_open_design again.", 409);
      if (current.kind === "component" && input.revision < (current.sourceRevision ?? 1))
        throw new DesignError("The code changed. Use read_open_design again before editing.", 409);
      const kind = kindOf(current.kind);
      const result = kind.applyOps(current.doc, input.ops);
      // Hand edits made after the agent's last read win, property by property.
      const unseen = handSince(current.hand, input.revision).map(kind.property);
      const steps = diff(current.doc, result.doc);
      const held = steps.filter((step) =>
        reach(current.doc, step).map(kind.property).some((path) => unseen.some((mine) => touches(mine, path))));
      const used = steps.filter((step) => !held.includes(step));
      return {
        doc: checked(kind, patch(current.doc, used), current.doc), hand: current.hand,
        agent: mark(current.agent, used, current.revision + 1),
        notes: [...current.notes, { revision: current.revision + 1, note: input.note }].slice(-8),
        extra: { refused: result.refused, kept: [...new Set(held.map((step) => kind.name(current.doc, step.path)))] },
      };
    });
    return {
      ...identity(record), changed,
      ...(kept.length ? { keptHandEdits: kept, tellThePerson: "They changed these by hand after your last read, so their values stayed." } : {}),
      ...(refused.length ? { refused } : {}),
      design: kindOf(record.kind).describe(record.doc, record.selection),
    };
  }

  // The panel. Most calls find nothing new, so they read only the small head row.
  if (!input.steps?.length && !input.fence?.length) {
    const head = await store.head(input.designId);
    if (!head) throw new DesignError("That design no longer exists. Open a new one.", 404);
    if (head.revision === input.revision) {
      if (input.selection !== undefined) await store.select(input.designId, input.selection);
      return { designId: head.designId, kind: head.kind, revision: head.revision };
    }
  }
  const steps = input.steps ?? [];
  const { record, changed, hand, confirmed } = await save(store, input.designId, (current) => {
    // Check inside each compare-and-swap attempt. A rebuild can win the race
    // after our first read and reuse the exact same part IDs.
    if ((steps.length || input.fence?.length) && current.kind === "component" &&
        (input.revision < (current.sourceRevision ?? 1) || input.revision > current.revision))
      throw new DesignError(SOURCE_CHANGED, 409);
    const kind = kindOf(current.kind);
    // The person had not seen these, and they would cover what the person just set.
    const recent = since(current.agent, input.revision);
    const covering = steps.filter((step) => step.value !== undefined).flatMap((step) => kind.hiding(step.path))
      .filter((path) => recent.some((theirs) => touches(path, theirs))).map((path) => ({ path }));
    const doc = steps.length ? checked(kind, patch(current.doc, [...covering, ...steps] as Step[]), current.doc) : current.doc;
    // A replay of an acknowledged write is harmless. A different value
    // from a stale tab must not overwrite a hand edit it never saw.
    // Include these same paths on a late poll. The person can start a
    // gesture before the reply arrives, even when no steps were sent.
    const newer = current.kind === "component" && input.revision < current.revision
      ? handSince(current.hand, input.revision) : [];
    // When two requests set the same value, only the first changed it.
    // Applying a different field in this batch must not take over its receipt.
    const written = steps.length && newer.length ? diff(current.doc, doc) : steps;
    if (newer.length && written.some(step => newer.some(path => touches(path, step.path))))
      throw new DesignError(HAND_CHANGED, 409);
    if (steps.length && current.kind === "component" && !hasEditTargets(doc as EditorDoc, steps as Step[]))
      throw new DesignError(TARGET_CHANGED, 409);
    // Undo can return a field to its original value while a timed-out save
    // is still on the way. A read alone cannot rule that save out. Record
    // these paths in the same compare-and-swap used by the delayed write.
    // A retry after a lost reply needs no second revision.
    const fence = current.kind === "component" ? (input.fence ?? [])
      .filter(path => !newer.some(old => old.length <= path.length && touches(old, path)))
      .map(path => ({ path })) : [];
    // Tell the sender which individual fields still have its receipt.
    // Never return another tab’s ID, or treat a history cutoff as proof.
    const confirmed = input.saveId ? newer.filter(path =>
      path.length && current.handSaves?.[current.hand[JSON.stringify(path)]] === input.saveId) : [];
    const hand = mark(current.hand, [...written, ...fence], current.revision + 1, true);
    // A receipt distinguishes "my write landed" from a later hand edit
    // with an identical value. It never authorizes or bypasses a write.
    const handSaves = current.handSaves || input.saveId ? Object.fromEntries([...new Set(Object.values(hand))].flatMap(at => {
      const id = at === current.revision + 1 ? input.saveId : current.handSaves?.[at];
      return id ? [[at, id]] : [];
    })) : undefined;
    return {
      doc, hand, ...(handSaves && { handSaves }), agent: current.agent, notes: current.notes,
      extra: { refused: [], kept: [], fenced: !!fence.length, ...(newer.length && { hand: newer }),
        ...(confirmed.length && { confirmed }) },
    };
  });
  if (input.selection !== undefined && input.revision >= (record.sourceRevision ?? 1) && input.revision <= record.revision)
    await store.select(input.designId, input.selection);
  // Send the document only when it holds something this panel has not seen.
  const behind = record.revision - (changed ? 1 : 0) > input.revision;
  const news = record.notes.filter((n) => n.revision > input.revision).at(-1);
  return { ...identity(record), ...(behind ? { doc: record.doc } : {}), ...(hand && { hand }),
    ...(confirmed && { confirmed }), ...(news ? { note: news.note } : {}) };
}

/* Real components */

function bench(code: Bench | undefined): Bench {
  if (!code) throw new DesignError("This copy of Studio can’t open a project’s own components in a chat yet. Run Studio on the computer that has the code.", 422);
  return code;
}
const said = <T>(work: Promise<T>) => work.catch((error: Error) => { throw new DesignError(error.message, 422); });
const partsOf = (record: DesignRecord) => {
  if (record.kind !== "component") throw new DesignError("This design is a sample. It has no code.", 422);
  return record.doc as unknown as EditorDoc;
};

const isSame = (a: EditorDoc["source"], b: EditorDoc["source"]) => a.entry.file === b.entry.file && a.entry.name === b.entry.name;

/** Rebuilding identical code leaves same-source writers free to merge. */
export function sourceRevisionFor(record: DesignRecord, fresh: EditorDoc) {
  const saved = partsOf(record);
  return covers(saved, fresh) || covers(fresh, saved) ? record.sourceRevision : record.revision + 1;
}

async function openCode(store: DesignStore, input: Extract<DesignRequest, { action: "open" }>, id: () => string, { workshop, pages }: Bench) {
  const asked = input.component;
  let built = asked && await said(workshop.open(asked));
  const last = input.designId ?? (input.fresh ? undefined : await store.latest(built?.doc.source.entry));
  const found = last ? await store.read(last) : undefined;
  if (input.designId && !found) throw new DesignError("That design no longer exists. Open a new one.", 404);
  const saved = found?.kind === "component" ? partsOf(found).source : undefined;
  if (!built && !saved) throw new DesignError("Say which component to open. find_component lists them.", 422);
  // Asking for it by name alone means the way it was drawn before.
  if (!built || (saved?.drawn && isSame(saved, built.doc.source) && !built.doc.source.drawn)) built = await said(workshop.open({ ...saved!.entry, ...saved!.drawn }));
  // The same component keeps the work already done on it. Another one starts its own design.
  if (found && saved && isSame(saved, built.doc.source)) {
    try {
      const { record, left } = await refresh(store, found.designId, built.doc);
      await pages.show(found.designId, { ...built, doc: partsOf(record) });
      return { ...snapshot(record), ...(left.length ? { noLongerInTheCode: left } : {}) };
    } catch (error) {
      if (!(error instanceof DesignError && error.conflict)) throw error;
      // Let the person review the saved edits before mounting any new page.
      pages.forget(found.designId);
      return { ...snapshot(found), needsReview: true };
    }
  }
  if (input.designId) throw new DesignError("That design is about another component. Open this one without a designId.", 409);
  const record: DesignRecord = {
    designId: id(), kind: "component", revision: 1, selection: null, doc: built.doc as unknown as Json, hand: {}, agent: {}, notes: [],
  };
  if (!await store.write(record, 0)) throw new DesignError("Couldn’t save the new design. Try again.", 409);
  await pages.show(record.designId, built);
  return snapshot(record);
}

const lostNote = (left: string[]) => (left.length ? `The code changed. Edits to ${left.join(", ")} no longer have a place in it.` : undefined);
/** A saved design on a fresh build of its component. */
export function refreshed(record: DesignRecord, fresh: EditorDoc) {
  const { doc, left } = carry(fresh, partsOf(record), record.keptFiles);
  return { doc, left: lostNote(left) };
}

/** Puts the saved edits on the code as it is now. */
async function refresh(store: DesignStore, designId: string, fresh: EditorDoc, without?: string) {
  let left: string[] = [];
  const { record } = await save(store, designId, (current) => {
    const moved = carry(fresh, partsOf(current), current.keptFiles);
    if (moved.conflict) {
      const confirmation = createHash("sha256").update(JSON.stringify([
        designId, current.revision, fresh.source, fresh.parts, moved.values,
      ])).digest("hex");
      if (without !== confirmation) throw new DesignError(moved.conflict, 409, {
        message: moved.message, values: moved.values, confirmation,
      });
    }
    left = moved.left;
    return { doc: moved.doc as unknown as Json, sourceRevision: sourceRevisionFor(current, fresh),
      hand: current.hand, agent: current.agent, notes: current.notes, extra: { refused: [], kept: [] } };
  });
  return { record, left };
}

async function onCode(store: DesignStore, input: Extract<DesignRequest, { action: "page" | "keep" | "approve" | "write" }>, { workshop, pages }: Bench) {
  if (input.action === "page" && input.page) {
    const piece = pages.piece(input.page, input.at);
    if (!piece) throw new DesignError("That page is gone. Load it again.", 410);
    return piece;
  }
  let record = await store.read(input.designId);
  if (!record) throw new DesignError("That design no longer exists. Open a new one.", 404);
  const doc = partsOf(record);

  if (input.action === "page") {
    let left: string[] = [];
    if (input.again || !pages.shown(record.designId, doc)) {
      const built = await said(workshop.open({ ...doc.source.entry, ...doc.source.drawn }));
      ({ record, left } = await refresh(store, record.designId, built.doc, input.without));
      await pages.show(record.designId, { ...built, doc: partsOf(record) });
    }
    return {
      ...identity(record), doc: record.doc, ...pages.piece(pages.shown(record.designId, partsOf(record))!)!,
      ...(left.length ? { note: lostNote(left) } : {}),
    };
  }
  const review = { designId: record.designId, revision: record.revision };
  if (input.action === "keep") {
    // What is built has to be what the person was looking at when they pressed Keep.
    if (record.revision !== input.revision) return { kept: { ok: false, why: "This just changed. Look at it, then keep it again." } };
    const kept: Kept = await said(workshop.keep(doc, input.lost, review));
    if (kept.ok && kept.keptFiles && store.rememberKeep && !await store.rememberKeep(record.designId, record.revision, kept.keptFiles))
      return { kept: { ok: false, why: "The design changed. Review it before keeping." } };
    if (!kept.ok || !kept.html) return { kept };
    const { html, ...change } = kept;
    return { kept: change, ...pages.piece(await pages.put(html)) };
  }
  if (input.action === "approve") return workshop.approve(input.change, input.reason, review);
  const written = await workshop.write(input.change, review);
  if (!written.ok) return written;
  // Clear the reviewed values against the latest record. The panel may still
  // be waiting to hear about a concurrent edit or a newly selected version.
  await save(store, input.designId, (current) => ({
    doc: afterWrite(partsOf(current), doc, [...written.unresolved, ...(input.lost ?? [])]) as unknown as Json,
    hand: current.hand, agent: current.agent, notes: current.notes, extra: { refused: [], kept: [] },
  }));
  return { ...written, saved: true };
}

/** One built place, on its way to a panel. Its page travels in pieces, as any page does. */
export type DrawnPlace = ({ ok: true } & PagePiece) | { ok: false; why: string };

async function elsewhere(store: DesignStore, input: Extract<DesignRequest, { action: "reach" | "draw" }>, { workshop, pages }: Bench) {
  const record = await store.read(input.designId);
  if (!record) throw new DesignError("That design no longer exists. Open a new one.", 404);
  const { entry } = partsOf(record).source;
  if (!workshop.reach || !workshop.draw) throw new DesignError("This Studio can’t look at the rest of the app.", 422);
  if (input.action === "reach") return said(workshop.reach(input.parts, entry));
  const made = await said(workshop.draw(input.places, input.change));
  // Together they are more than one reply can hold, so each is asked for from its start.
  return { drawn: await Promise.all(made.map(async (it): Promise<DrawnPlace> => (it.ok ? { ok: true, page: await pages.put(it.html), text: "", next: 0 } : it))) };
}

const MOST_CODE = 60_000;
function short(files: Record<string, string>) {
  let room = MOST_CODE;
  return Object.fromEntries(Object.entries(files).filter(([, text]) => (room -= text.length) >= 0));
}

const since = (paths: Record<string, number>, revision: number) =>
  Object.entries(paths).filter(([, at]) => at > revision).map(([path]) => JSON.parse(path) as string[]);

// An empty path covers everything. Once we forget individual hand edits,
// an older tab must review the latest version before replacing any of them.
// Older full histories have no marker, so use their oldest retained revision.
const oldestUnknown = (paths: Record<string, number>) =>
  paths["[]"] ?? (Object.keys(paths).length >= MAX_PATHS ? Math.min(...Object.values(paths)) : 0);
const handSince = (paths: Record<string, number>, revision: number) =>
  revision < oldestUnknown(paths) ? [[]] : since(paths, revision);

/** Send the same history boundary used by sync, from the exact design
 * revision that supplied the owner's page. No notes or edits go with it. */
export function handHistory({ hand, handSaves }: Pick<DesignState, "hand" | "handSaves">): HandHistory {
  const floor = oldestUnknown(hand);
  const history: HandHistory = floor ? [{ path: [], revision: floor }] : [];
  for (const [path, revision] of Object.entries(hand)) {
    if (path === "[]") continue;
    history.push({ path: JSON.parse(path), revision, saveId: handSaves?.[revision] });
  }
  return history;
}

function mark(paths: Record<string, number>, steps: readonly { path: string[] }[], revision: number, hand = false) {
  if (!steps.length) return paths;
  const next = new Map(Object.entries(paths).map(([key, at]) => [key, { path: JSON.parse(key) as string[], at }]));
  const floor = hand ? oldestUnknown(paths) : 0;
  next.delete("[]");
  for (const { path } of steps) {
    // Setting a whole part replaces what was recorded inside it.
    for (const [key, { path: old }] of next) {
      if (old.length >= path.length && touches(path, old)) next.delete(key);
    }
    next.set(JSON.stringify(path), { path, at: revision });
  }
  const recent = [...next].sort((a, b) => b[1].at - a[1].at);
  const capped = hand && (floor > 0 || recent.length >= MAX_PATHS);
  const limit = MAX_PATHS - Number(capped);
  const result = Object.fromEntries(recent.slice(0, limit).map(([key, { at }]) => [key, at]));
  if (capped) result["[]"] = Math.max(floor, recent[limit]?.[1].at ?? 0);
  return result;
}

type Extra = { refused: { op: unknown; why: string }[]; kept: string[]; hand?: string[][]; confirmed?: string[][]; fenced?: boolean };

async function save(
  store: DesignStore, id: string,
  change: (current: DesignRecord) => DesignState & { extra: Extra },
) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const current = await store.read(id);
    if (!current) throw new DesignError("That design no longer exists. Open a new one.", 404);
    const { extra, ...state } = change(current);
    if (!extra.fenced && JSON.stringify(state.doc) === JSON.stringify(current.doc)) return { record: current, changed: false, ...extra };
    const record = { ...current, ...state, revision: current.revision + 1 };
    if (await store.write(record, current.revision)) return { record, changed: true, ...extra };
  }
  throw new DesignError("The design is changing quickly. Read it again and retry.", 409);
}

const identity = ({ designId, kind, revision, doc, sourceRevision }: DesignRecord) =>
  ({ designId, kind, title: kindOf(kind).title(doc), revision, ...(sourceRevision && { sourceRevision }) });
const snapshot = (record: DesignRecord) => ({
  ...identity(record), doc: record.doc, changed: kindOf(record.kind).changes(record.doc),
});
export type DesignSnapshot = ReturnType<typeof snapshot>;
