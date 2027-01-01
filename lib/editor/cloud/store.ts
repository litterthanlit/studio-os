import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CloudLink } from "@/lib/cloud/store";
import type { getConvexClient } from "@/lib/convex/server";
import { digest } from "@/lib/cloud/edits";
import { component } from "../component";
import type { EditorDoc } from "../document";
import type { HandHistory } from "../host";
import type { Json } from "../patch";
import { DesignError, handHistory, sourceRevisionFor, type DesignHead, type DesignRecord, type DesignSnapshot, type DesignState, type DesignStore } from "../session";
import type { Change } from "../source/change";
import { PIECE, type Built, type PagePiece } from "../workshop";
import type { InstallStore } from "./install";

type Client = Pick<NonNullable<ReturnType<typeof getConvexClient>>, "query" | "mutation">;
type Access = { projectId: Id<"projects">; serviceSecret: string; actingUserId?: Id<"users"> };
export type KeepAttempt = { designId: string; revision: number; attempt: string; previous?: string };

// Bound by the owner route, never by a request field. Convex separately
// checks the browser's unscoped identity and the project pin on both writes.
export function installStore(db: Client, { projectId, serviceSecret }: Access, ownerId: string, pin: CloudLink): InstallStore {
  const access = { projectId, serviceSecret, pin };
  return {
    reserve: key => db.mutation(api.editorInstalls.reserve, {
      ...access, drive: "studio-deps-" + crypto.randomUUID().replaceAll("-", ""),
      key: digest([ownerId, projectId, pin.repoId, pin.installationId, pin.rootPath, key]),
    }),
    async finish(drive, receipt) {
      await db.mutation(api.editorInstalls.finish, { ...access, drive, receipt });
    },
  };
}
/** Without `props`, whichever values it was last drawn with. */
type About = { file: string; name?: string; props?: Record<string, unknown> };

const sorted = (it: unknown): unknown => Array.isArray(it) ? it.map(sorted)
  : it && typeof it === "object" ? Object.fromEntries(Object.entries(it).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : it;
/** Two components drawn with the same values are the same picture. No values is the empty string. */
export const drawnKey = (props: Record<string, unknown> = {}) => Object.keys(props).length ? digest(sorted(props)) : "";
const compress = promisify(gzip);
export const packedPage = async (html: string) => (await compress(html)).toString("base64");

export function designStore(db: Client, access: Access & { cloud?: boolean }) {
  return {
    async latest(about?: About, requireUnique = false) {
      const match = await db.query(api.editorDesigns.head, {
        ...access, file: about?.file, name: about?.name, ...(about?.props ? { drawn: drawnKey(about.props) } : {}),
      });
      if (requireUnique && match && (!("ambiguous" in match) || match.ambiguous)) {
        throw new DesignError("Several designs may match. Ask for the selected Studio editor link and use its designId.", 409);
      }
      return match?.designId;
    },
    head: async (designId) => (await db.query(api.editorDesigns.head, { ...access, designId })) as DesignHead | null ?? undefined,
    async read(designId) {
      const row = await db.query(api.editorDesigns.read, { ...access, designId });
      if (!row) return undefined;
      const { state, ...head } = row;
      return { ...(head as DesignHead), ...(JSON.parse(state) as DesignState) };
    },
    write: ({ designId, kind, revision, doc, hand, handSaves, agent, notes, sourceRevision }, expected) =>
      db.mutation(api.editorDesigns.write, { ...access, designId, kind, revision, expected, state: JSON.stringify({ doc, hand, handSaves, agent, notes, sourceRevision }) }),
    async select(designId, selection) {
      await db.mutation(api.editorDesigns.select, { ...access, designId, selection });
    },
  } satisfies DesignStore;
}

function snapshot(designId: string, revision: number, doc: EditorDoc): DesignSnapshot {
  return { designId, kind: "component", title: component.title(doc), revision, doc: doc as unknown as Json, changed: component.changes(doc) };
}

const packed = async (built: Built, state: Omit<DesignState, "doc">) => ({
  page: crypto.randomUUID(), packed: await packedPage(built.html), drawn: drawnKey(built.doc.source.drawn?.props),
  state: JSON.stringify({ doc: built.doc, ...state }), ...(built.route !== undefined ? { route: built.route } : {}),
});

/** A web instance holds no page cache. Each piece and the corresponding design
 * survive restarts, while the initial document and base page are saved atomically. */
export function cloudStore(db: Client, access: Access) {
  return {
    ...designStore(db, { ...access, cloud: true }),
    recent: () => db.query(api.editorDesigns.recent, access),
    screens: () => db.query(api.editorDesigns.screens, access),
    link: () => db.query(api.editorDesigns.link, access),
    async start(pin: CloudLink, keep?: KeepAttempt) {
      if (await db.mutation(api.editorDesigns.start, { ...access, pin, keep }) === false)
        throw new DesignError("Studio is already preparing this change. Try Keep again when it finishes or in four minutes.", 409);
    },
    async releaseKeep(designId: string, attempt: string) {
      await db.mutation(api.editorDesigns.releaseKeep, { ...access, designId, attempt });
    },
    async create(built: Built, pin: CloudLink, reuse = false) {
      const designId = crypto.randomUUID();
      const doc = component.parse(built.doc);
      const saved = await packed({ ...built, doc }, { hand: {}, agent: {}, notes: [] });
      const previous = await db.mutation(api.editorDesigns.create, { ...access, pin, designId, ...saved, reuse });
      // The other tab may have edited it. Let the opener read its actual page and revision.
      if (previous) return { designId: previous, initial: undefined };
      return { ...snapshot(designId, 1, doc), initial: { page: saved.page, text: saved.packed, doc, revision: 1 } };
    },
    /** Puts a saved design on a fresh build of its component. Resolves nothing when an edit landed meanwhile. */
    async reopen(record: DesignRecord, built: Built, pin: CloudLink) {
      const { designId, revision, hand, handSaves, agent, notes } = record;
      const sourceRevision = sourceRevisionFor(record, built.doc);
      const saved = await packed(built, { hand, handSaves, agent, notes, sourceRevision });
      const done = await db.mutation(api.editorDesigns.reopen, { ...access, pin, designId, expected: revision, ...saved });
      return done ? { ...snapshot(designId, revision + 1, built.doc), sourceRevision,
        initial: { page: saved.page, text: saved.packed, doc: built.doc, revision: revision + 1, sourceRevision,
          handHistory: handHistory(record) } } : undefined;
    },
    async page(designId: string, page?: string, at = 0, whole = false): Promise<PagePiece & Partial<DesignSnapshot> & { handHistory?: HandHistory }> {
      const row = await db.query(api.editorDesigns.page, { ...access, designId, page, at, ...(whole && { whole }) });
      if (!("state" in row)) return row;
      const { text, next } = row;
      const state = JSON.parse(row.state);
      return { ...snapshot(designId, row.revision, state.doc), sourceRevision: state.sourceRevision, text, page: row.page,
        ...(!access.actingUserId && !page && { handHistory: handHistory(state) }), ...(next ? { next } : {}) };
    },
    async keep(designId: string, revision: number, { html, ...change }: Change & { html: string }, whole = false, attempt?: string): Promise<Change & PagePiece> {
      const page = crypto.randomUUID(), packed = await packedPage(html);
      await db.mutation(api.editorDesigns.keep, { ...access, designId, revision, page, packed, change: JSON.stringify(change), attempt });
      return whole ? { ...change, page, text: packed }
        : { ...change, page, text: packed.slice(0, PIECE), ...(packed.length > PIECE ? { next: PIECE } : {}) };
    },
    async draft(designId: string) {
      const row = await db.query(api.editorDesigns.draft, { ...access, designId });
      return row ? { ...row, change: JSON.parse(row.change) as Change } : undefined;
    },
  };
}

export type CloudDesignStore = ReturnType<typeof cloudStore>;
