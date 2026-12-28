import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CloudLink } from "@/lib/cloud/store";
import type { getConvexClient } from "@/lib/convex/server";
import { component } from "../component";
import type { EditorDoc } from "../document";
import type { Json } from "../patch";
import type { DesignHead, DesignSnapshot, DesignState, DesignStore } from "../session";
import type { Change } from "../source/change";
import { PIECE, type Built, type PagePiece } from "../workshop";

type Client = Pick<NonNullable<ReturnType<typeof getConvexClient>>, "query" | "mutation">;
type Access = { projectId: Id<"projects">; serviceSecret: string; actingUserId?: Id<"users"> };
type About = { file: string; name?: string };
const compress = promisify(gzip);
const packedPage = async (html: string) => (await compress(html)).toString("base64");

export function designStore(db: Client, access: Access & { cloud?: boolean }) {
  return {
    latest: async (about?: About) => (await db.query(api.editorDesigns.head, {
      ...access, file: about?.file, name: about?.name,
    }))?.designId,
    head: async (designId) => (await db.query(api.editorDesigns.head, { ...access, designId })) as DesignHead | null ?? undefined,
    async read(designId) {
      const row = await db.query(api.editorDesigns.read, { ...access, designId });
      if (!row) return undefined;
      const { state, ...head } = row;
      return { ...(head as DesignHead), ...(JSON.parse(state) as DesignState) };
    },
    write: ({ designId, kind, revision, doc, hand, agent, notes }, expected) =>
      db.mutation(api.editorDesigns.write, { ...access, designId, kind, revision, expected, state: JSON.stringify({ doc, hand, agent, notes }) }),
    async select(designId, selection) {
      await db.mutation(api.editorDesigns.select, { ...access, designId, selection });
    },
  } satisfies DesignStore;
}

function snapshot(designId: string, revision: number, doc: EditorDoc): DesignSnapshot {
  return { designId, kind: "component", title: component.title(doc), revision, doc: doc as unknown as Json, changed: component.changes(doc) };
}

/** A web instance holds no page cache. Each piece and the corresponding design
 * survive restarts, while the initial document and base page are saved atomically. */
export function cloudStore(db: Client, access: Access) {
  return {
    ...designStore(db, { ...access, cloud: true }),
    link: () => db.query(api.editorDesigns.link, access),
    async start(pin: CloudLink) {
      await db.mutation(api.editorDesigns.start, { ...access, pin });
    },
    async create(built: Built, pin: CloudLink) {
      const designId = crypto.randomUUID();
      const doc = component.parse(built.doc);
      await db.mutation(api.editorDesigns.create, { ...access, pin, designId, page: crypto.randomUUID(),
        packed: await packedPage(built.html), state: JSON.stringify({ doc, hand: {}, agent: {}, notes: [] }) });
      return snapshot(designId, 1, doc);
    },
    async page(designId: string, page?: string, at = 0): Promise<PagePiece & Partial<DesignSnapshot>> {
      const row = await db.query(api.editorDesigns.page, { ...access, designId, page, at });
      if (!("state" in row)) return row;
      const { text, next } = row;
      return { ...snapshot(designId, row.revision, JSON.parse(row.state).doc), text, page: row.page, ...(next ? { next } : {}) };
    },
    async keep(designId: string, revision: number, { html, ...change }: Change & { html: string }): Promise<Change & PagePiece> {
      const page = crypto.randomUUID(), packed = await packedPage(html);
      await db.mutation(api.editorDesigns.keep, { ...access, designId, revision, page, packed, change: JSON.stringify(change) });
      return { ...change, page, text: packed.slice(0, PIECE), ...(packed.length > PIECE ? { next: PIECE } : {}) };
    },
    async draft(designId: string) {
      const row = await db.query(api.editorDesigns.draft, { ...access, designId });
      return row ? { ...row, change: JSON.parse(row.change) as Change } : undefined;
    },
  };
}

export type CloudDesignStore = ReturnType<typeof cloudStore>;
