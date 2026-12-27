import { z } from "zod";
import { opSchema, type DocumentKind } from "./kind";
import { matter } from "./matter";
import { diff, patch, reach, touches, type Json, type Step } from "./patch";
import type { EditorSelection } from "./host";

/**
 * One design, edited by a person in the panel and by their agent in the chat.
 * The server holds the only copy that both sides trust. It remembers which
 * properties each side set and when, so an agent working from an older read
 * cannot undo the person's work.
 */
const kinds = { matter };
export type KindName = keyof typeof kinds;
const kindOf = (name: KindName) => kinds[name] as unknown as DocumentKind<Json>;
function checked(kind: DocumentKind<Json>, doc: Json) {
  try { return kind.parse(doc); } catch (error) { throw new DesignError((error as Error).message, 422); }
}

export type DesignHead = { designId: string; kind: KindName; revision: number; selection: EditorSelection | null };
export type DesignState = {
  doc: Json;
  /** A path the person set, as JSON, and the revision it was saved in. */
  hand: Record<string, number>;
  /** The same for the agent, so a hand edit made before seeing it still wins. */
  agent: Record<string, number>;
  /** The agent's latest changes, newest last. */
  notes: { revision: number; note: string }[];
};
export type DesignRecord = DesignHead & DesignState;

export interface DesignStore {
  latest(): Promise<string | undefined>;
  head(designId: string): Promise<DesignHead | undefined>;
  read(designId: string): Promise<DesignRecord | undefined>;
  /** Resolves false when someone else saved first. `expected` is 0 for a new design. */
  write(record: DesignRecord, expected: number): Promise<boolean>;
  select(designId: string, selection: EditorSelection | null): Promise<void>;
}

export class DesignError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const designId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const revision = z.number().int().nonnegative();
const json: z.ZodType<Json> = z.json() as z.ZodType<Json>;
const stepSchema = z.object({ path: z.array(z.string().max(200)).min(1).max(12), value: json.optional() }).strict();
const selection = z.object({ id: z.string().max(200), label: z.string().max(120) }).strict().nullable();

export const designRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), projectId: z.string(), designId: designId.optional(), fresh: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("read"), projectId: z.string(), designId: designId.optional() }).strict(),
  z.object({
    action: z.literal("edit"), projectId: z.string(), designId, revision,
    ops: z.array(opSchema).min(1).max(40), note: z.string().trim().min(1).max(120),
  }).strict(),
  z.object({
    action: z.literal("sync"), projectId: z.string(), designId, revision,
    steps: z.array(stepSchema).max(400).optional(), selection: selection.optional(),
  }).strict(),
]);
export type DesignRequest = z.infer<typeof designRequest>;

const ATTEMPTS = 5;
const MAX_PATHS = 800;

export async function designSession(store: DesignStore, input: DesignRequest, id = () => crypto.randomUUID()) {
  if (input.action === "open") {
    const wanted = input.designId ?? (input.fresh ? undefined : await store.latest());
    const found = wanted ? await store.read(wanted) : undefined;
    if (input.designId && !found) throw new DesignError("That design no longer exists. Open a new one.", 404);
    if (found) return snapshot(found);
    const record: DesignRecord = {
      designId: id(), kind: "matter", revision: 1, selection: null, doc: kindOf("matter").create(), hand: {}, agent: {}, notes: [],
    };
    if (!await store.write(record, 0)) throw new DesignError("Couldn’t save the new design. Try again.", 409);
    return snapshot(record);
  }

  if (input.action === "read") {
    const wanted = input.designId ?? await store.latest();
    const record = wanted ? await store.read(wanted) : undefined;
    if (!record) throw new DesignError("No design is open yet. Use open_design_editor first.", 404);
    return { ...identity(record), design: kindOf(record.kind).describe(record.doc, record.selection) };
  }

  if (input.action === "edit") {
    const { record, kept, refused, changed } = await save(store, input.designId, (current) => {
      if (input.revision > current.revision) throw new DesignError("That revision doesn’t exist. Use read_open_design again.", 409);
      const kind = kindOf(current.kind);
      const result = kind.applyOps(current.doc, input.ops);
      // Hand edits made after the agent's last read win, property by property.
      const unseen = since(current.hand, input.revision).map(kind.property);
      const steps = diff(current.doc, result.doc);
      const held = steps.filter((step) =>
        reach(current.doc, step).map(kind.property).some((path) => unseen.some((mine) => touches(mine, path))));
      const used = steps.filter((step) => !held.includes(step));
      return {
        doc: checked(kind, patch(current.doc, used)), hand: current.hand,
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
  if (input.selection !== undefined) await store.select(input.designId, input.selection);
  if (!input.steps?.length) {
    const head = await store.head(input.designId);
    if (!head) throw new DesignError("That design no longer exists. Open a new one.", 404);
    if (head.revision === input.revision) return { ...identity(head) };
  }
  const steps = input.steps ?? [];
  const { record, changed } = await save(store, input.designId, (current) => {
    const kind = kindOf(current.kind);
    // The person had not seen these, and they would cover what the person just set.
    const recent = since(current.agent, input.revision);
    const covering = steps.filter((step) => step.value !== undefined).flatMap((step) => kind.hiding(step.path))
      .filter((path) => recent.some((theirs) => touches(path, theirs))).map((path) => ({ path }));
    return {
      doc: steps.length ? checked(kind, patch(current.doc, [...covering, ...steps] as Step[])) : current.doc,
      hand: mark(current.hand, steps, current.revision + 1), agent: current.agent, notes: current.notes,
      extra: { refused: [], kept: [] },
    };
  });
  // Send the document only when it holds something this panel has not seen.
  const behind = record.revision - (changed ? 1 : 0) > input.revision;
  const news = record.notes.filter((n) => n.revision > input.revision).at(-1);
  return { ...identity(record), ...(behind ? { doc: record.doc } : {}), ...(news ? { note: news.note } : {}) };
}

const since = (paths: Record<string, number>, revision: number) =>
  Object.entries(paths).filter(([, at]) => at > revision).map(([path]) => JSON.parse(path) as string[]);

function mark(paths: Record<string, number>, steps: readonly { path: string[] }[], revision: number) {
  const next = { ...paths };
  for (const { path } of steps) {
    // Setting a whole part replaces what was recorded inside it.
    for (const key of Object.keys(next)) {
      const old = JSON.parse(key) as string[];
      if (old.length >= path.length && touches(path, old)) delete next[key];
    }
    next[JSON.stringify(path)] = revision;
  }
  return Object.fromEntries(Object.entries(next).sort((a, b) => b[1] - a[1]).slice(0, MAX_PATHS));
}

type Extra = { refused: { op: unknown; why: string }[]; kept: string[] };

async function save(
  store: DesignStore, id: string,
  change: (current: DesignRecord) => DesignState & { extra: Extra },
) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const current = await store.read(id);
    if (!current) throw new DesignError("That design no longer exists. Open a new one.", 404);
    const { extra, ...state } = change(current);
    if (JSON.stringify(state.doc) === JSON.stringify(current.doc)) return { record: current, changed: false, ...extra };
    const record = { ...current, ...state, revision: current.revision + 1 };
    if (await store.write(record, current.revision)) return { record, changed: true, ...extra };
  }
  throw new DesignError("The design is changing quickly. Read it again and retry.", 409);
}

const identity = ({ designId, kind, revision }: DesignHead) => ({ designId, kind, title: kindOf(kind).title, revision });
const snapshot = (record: DesignRecord) => ({
  ...identity(record), doc: record.doc, changed: kindOf(record.kind).changes(record.doc),
});
export type DesignSnapshot = ReturnType<typeof snapshot>;
