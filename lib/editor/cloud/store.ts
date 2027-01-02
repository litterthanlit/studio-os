import { createHash } from "node:crypto";
import { gunzip, gzip } from "node:zlib";
import { promisify } from "node:util";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CloudLink } from "@/lib/cloud/store";
import type { getConvexClient } from "@/lib/convex/server";
import { digest } from "@/lib/cloud/edits";
import { component } from "../component";
import { fileOf, type EditorDoc, type Facts, type PartId } from "../document";
import type { HandHistory } from "../host";
import type { Json } from "../patch";
import { DesignError, handHistory, sourceRevisionFor, type DesignHead, type DesignRecord, type DesignSnapshot, type DesignState, type DesignStore } from "../session";
import type { Change } from "../source/change";
import { MAX_LATER, PIECE, type Built, type LaterCode, type LaterReply, type PagePiece } from "../workshop";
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
type Wanted = { file: string; name?: string; props?: Record<string, unknown> };

const sorted = (it: unknown): unknown => Array.isArray(it) ? it.map(sorted)
  : it && typeof it === "object" ? Object.fromEntries(Object.entries(it).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : it;
/** Two components drawn with the same values are the same picture. No values is the empty string. */
export const drawnKey = (props: Record<string, unknown> = {}) => Object.keys(props).length ? digest(sorted(props)) : "";
const compress = promisify(gzip), expand = promisify(gunzip);
export const packedPage = async (html: string) => (await compress(html)).toString("base64");
const unpacked = async (bytes: Buffer): Promise<unknown> => JSON.parse((await expand(bytes, { maxOutputLength: 30_000_000 })).toString());

/** What a page is made of: the repo's files, and which of the code it starts without holds the parts of a file. */
type About = { made?: Record<string, string>; holds: Record<string, string> };
/** The code a page starts without as one file, nearest first, for as long as there is room. A kept change `has` most of it already. */
async function packedLater(later: LaterCode[], has: Map<string, string>) {
  let size = 0;
  const pieces: Record<string, [key: string, from: number, to: number]> = {}, code: Buffer[] = [], missing = new Set<string>();
  const made = await Promise.all(later.map(async ({ name, ...it }) => {
    const text = JSON.stringify(it), key = createHash("sha256").update(text).digest("base64url").slice(0, 22);
    return { name, key, bytes: has.get(name) === key ? undefined : await compress(text) };
  }));
  for (const { name, key, bytes } of made) {
    if (!bytes) continue;
    if (size + bytes.length > MAX_LATER) { missing.add(name); continue; }
    code.push(bytes);
    pieces[name] = [key, size, size += bytes.length];
  }
  return { missing, ...(size ? { code: new Uint8Array(Buffer.concat(code)).buffer, pieces: JSON.stringify(pieces) } : {}) };
}

/** Near enough that one request for both is quicker than two. */
const GAP = 32_000;
type Place = { name: string; url: string; from: number; to: number };
/** Reads pieces out of the files they are in, and as little else as it can. */
async function readPieces(places: Place[]): Promise<{ name: string; bytes: Buffer }[]> {
  const runs: Place[][] = [];
  for (const it of [...places].sort((a, b) => a.url === b.url ? a.from - b.from : a.url < b.url ? -1 : 1)) {
    const run = runs.at(-1), last = run?.at(-1);
    if (last?.url === it.url && it.from - last.to <= GAP) run!.push(it);
    else runs.push([it]);
  }
  const read = async (run: Place[]) => {
    const start = run[0].from, end = run.at(-1)!.to;
    const reply = await fetch(run[0].url, { headers: { range: `bytes=${start}-${end - 1}` }, signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
    if (!reply?.ok) throw new DesignError("Studio couldn’t load part of this page. Try again.", 503);
    const bytes = Buffer.from(await reply.arrayBuffer()), at = reply.status === 206 ? start : 0;
    return run.map(({ name, from, to }) => ({ name, bytes: bytes.subarray(from - at, to - at) }));
  };
  return (await Promise.all(runs.map(read))).flat();
}

export function designStore(db: Client, access: Access & { cloud?: boolean }) {
  return {
    async latest(about?: Wanted, requireUnique = false) {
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

/** A build with what identifies each file it was made of. */
export type HostedBuilt = Built & { made?: Record<string, string> };
async function packed({ html, later = [], made }: HostedBuilt) {
  const [text, { missing, ...code }] = await Promise.all([packedPage(html), packedLater(later, new Map())]);
  const holds = Object.fromEntries(later.flatMap(it => missing.has(it.name) ? [] : Object.keys(it.files).map(file => [file, it.name])));
  return { page: crypto.randomUUID(), packed: text, about: await packedPage(JSON.stringify({ made, holds } satisfies About)), ...code };
}
const described = ({ doc }: Built, state: Omit<DesignState, "doc">) =>
  ({ drawn: drawnKey(doc.source.drawn?.props), state: JSON.stringify({ doc, ...state }), ...(doc.source.route !== undefined ? { route: doc.source.route } : {}) });

/** A web instance holds no page cache. Each piece and the corresponding design
 * survive restarts, while the initial document and base page are saved atomically. */
export function cloudStore(db: Client, access: Access) {
  const madeOf = async (designId: string) => {
    const { about } = await db.query(api.editorDesigns.about, { ...access, designId });
    return about ? await unpacked(Buffer.from(about, "base64")) as About : undefined;
  };
  return {
    ...designStore(db, { ...access, cloud: true }),
    recent: () => db.query(api.editorDesigns.recent, access),
    screens: () => db.query(api.editorDesigns.screens, access),
    link: () => db.query(api.editorDesigns.link, access),
    allowed: () => db.query(api.editorDesigns.allowed, access),
    async allow(runs: string) { await db.mutation(api.editorDesigns.allow, { ...access, runs }); },
    async seen(designId: string, at: string, parts: PartId[]) { await db.mutation(api.editorDesigns.seen, { ...access, designId, at, parts }); },
    async start(pin: CloudLink, keep?: KeepAttempt) {
      if (await db.mutation(api.editorDesigns.start, { ...access, pin, keep }) === false)
        throw new DesignError("Studio is already preparing this change. Try Keep again when it finishes or in four minutes.", 409);
    },
    async releaseKeep(designId: string, attempt: string) {
      await db.mutation(api.editorDesigns.releaseKeep, { ...access, designId, attempt });
    },
    async create(built: HostedBuilt, pin: CloudLink, reuse = false) {
      const designId = crypto.randomUUID();
      const doc = component.parse(built.doc);
      const saved = await packed(built);
      const previous = await db.mutation(api.editorDesigns.create, { ...access, pin, designId, ...saved,
        ...described({ ...built, doc }, { hand: {}, agent: {}, notes: [] }), reuse });
      // The other tab may have edited it. Let the opener read its actual page and revision.
      if (previous) return { designId: previous, initial: undefined };
      return { ...snapshot(designId, 1, doc), initial: { page: saved.page, text: saved.packed, doc, revision: 1 } };
    },
    /** Puts a saved design on a fresh build of its component. Resolves nothing when an edit landed meanwhile. */
    async reopen(record: DesignRecord, built: HostedBuilt, pin: CloudLink, unmoved?: boolean) {
      const { designId, revision, hand, handSaves, agent, notes } = record;
      const sourceRevision = sourceRevisionFor(record, built.doc);
      const saved = await packed(built);
      const done = await db.mutation(api.editorDesigns.reopen, { ...access, pin, designId, expected: revision, ...(unmoved && { unmoved }), ...saved,
        ...described(built, { hand, handSaves, agent, notes, sourceRevision }) });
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
    /** The files of the repo the open page was made of. A design from before Studio kept them says nothing. */
    made: async (designId: string) => (await madeOf(designId))?.made,
    /** Code the page asked for by name, packed. What doesn't fit in one reply of `most` characters is in neither list. */
    async later(designId: string, page: string | undefined, names: string[], most: number): Promise<LaterReply> {
      const places = new Map((await db.query(api.editorDesigns.later, { ...access, designId, page, names })).map(it => [it.name, it]));
      const size = (name: string) => { const { from, to } = places.get(name)!; return Math.ceil((to - from) / 3) * 4; };
      const missing = names.filter(name => !places.has(name) || size(name) > most);
      let room = most;
      const fits = names.filter(name => !missing.includes(name)).filter(name => (room -= size(name)) >= 0);
      const code = await readPieces(fits.map(name => places.get(name)!));
      return { code: code.map(({ name, bytes }) => ({ name, text: bytes.toString("base64") })), missing };
    },
    /** What the build said about the files of these parts, for code the page started without. */
    async facts(designId: string, parts: PartId[]): Promise<Facts | undefined> {
      const { holds = {} } = await madeOf(designId) ?? {};
      const files = new Set(parts.map(fileOf).filter(file => Object.hasOwn(holds, file)));
      if (!files.size) return;
      const names = [...new Set([...files].map(file => holds[file]))];
      const all = await Promise.all((await readPieces(await db.query(api.editorDesigns.later, { ...access, designId, names })))
        .map(it => unpacked(it.bytes) as Promise<Facts>));
      return {
        parts: Object.fromEntries(all.flatMap(it => Object.entries(it.parts)).filter(([, part]) => files.has(part.file))),
        files: Object.fromEntries(all.flatMap(it => Object.entries(it.files)).filter(([file]) => files.has(file))),
        classes: Object.assign({}, ...all.map(it => it.classes)),
      };
    },
    async keep(designId: string, revision: number, { html, later, ...change }: Change & Pick<Built, "html" | "later">, whole = false, attempt?: string): Promise<Change & PagePiece> {
      const has = new Map(later && (await db.query(api.editorDesigns.about, { ...access, designId })).keys);
      const [text, { missing: _missing, ...code }] = await Promise.all([packedPage(html), packedLater(later ?? [], has)]);
      const page = crypto.randomUUID();
      await db.mutation(api.editorDesigns.keep, { ...access, designId, revision, page, packed: text, ...code, change: JSON.stringify(change), attempt });
      return whole ? { ...change, page, text }
        : { ...change, page, text: text.slice(0, PIECE), ...(text.length > PIECE ? { next: PIECE } : {}) };
    },
    async draft(designId: string) {
      const row = await db.query(api.editorDesigns.draft, { ...access, designId });
      return row ? { ...row, change: JSON.parse(row.change) as Change } : undefined;
    },
  };
}

export type CloudDesignStore = ReturnType<typeof cloudStore>;
