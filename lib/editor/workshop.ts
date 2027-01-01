import type { BuiltDoc, Drawn, EditorDoc, Facts, PartId } from "./document";
import type { Drawing, Entry, Reach } from "./reach";
import type { Kept, Lost } from "./source/change";

/** Which component to open, as someone would say it. */
export type Wanted = Drawn & { file: string; name?: string };
export type Built = {
  doc: BuiltDoc; html: string;
  /** The path it answers, for a page whose file name doesn't say. */
  route?: string;
  /** The code of a big app that its page starts without, nearest first. */
  later?: LaterCode[];
  /** Every file of the repo the page is made of. */
  reads?: string[];
};
/** A piece of a page's code, by the name the page asks for it. */
export type LaterCode = Facts & { name: string; script: string };
export type Found = { file: string; names: string[] };
export type Done = { ok: true; note: string } | { ok: false; why: string };
export type Review = { designId: string; revision: number };
export type Written = { ok: true; note: string; receipt: string; unresolved: Lost[]; saved?: boolean } | { ok: false; why: string };

/**
 * Where a component's code is and can be built. The editor's rules never read
 * a file or run a build themselves, so a folder on this computer and a sandbox
 * in the cloud can both stand here.
 */
export interface Workshop {
  /** Components that could be opened, best match first. */
  find(words: string): Promise<Found[]>;
  /** Builds the component from the code as it is now. */
  open(wanted: Wanted): Promise<Built>;
  /** The code this document's parts are written in, as it is now. */
  code(doc: EditorDoc): Promise<Record<string, string>>;
  /** Works out the exact change and builds a copy with it. Nothing in the project changes. */
  keep(doc: EditorDoc, lost: Lost[], review?: Review): Promise<Kept>;
  /** The owner's yes to exactly the change with this id. */
  approve(change: string, reason: string, review?: Review): Promise<Done>;
  /** Makes an approved change in the code. */
  write(change: string, review?: Review): Promise<Written>;
  /** Everywhere else these parts show, read from the code. Runs nothing. */
  reach?(parts: PartId[], here: Entry): Promise<Reach>;
  /** Builds other places from the code as it is, or as a kept change would make it. One that fails says why by itself. */
  draw?(places: Entry[], change?: string): Promise<Drawing[]>;
  /** Takes back the last change that was written, in one step, if nobody touched those files since. */
  undo?(designId: string, receipt?: string): Promise<Done>;
}

/** A chat app can drop a reply of more than about 150,000 characters, so a page travels in pieces. */
export const PIECE = 100_000;
export type PagePiece = { page: string; text: string; next?: number };
/** All the code a hosted page may start without, packed. An app with more than this shows what it does while loading. */
export const MAX_LATER = 6_000_000;
/** Code a page asked for by name, as packed as a page. What isn't coming is `missing`. What is in neither list is asked for again. */
export type LaterReply = { code: { name: string; text: string }[]; missing: string[] };

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Asks for code by name until every name has an answer. What a request fails for three times isn't coming either. */
export async function bring(names: string[], ask: (names: string[]) => Promise<LaterReply>): Promise<LaterCode[]> {
  const found: LaterCode[] = [];
  const left = new Set(names);
  for (let failed = 0; left.size && failed < 3;) {
    const before = left.size;
    const { code, missing } = await ask([...left]).catch((): LaterReply => ({ code: [], missing: [] }));
    for (const name of missing) left.delete(name);
    found.push(...await Promise.all(code.filter((it) => left.delete(it.name)).map(async ({ name, text }): Promise<LaterCode> =>
      ({ ...JSON.parse(await unpack([text])) as Omit<LaterCode, "name">, name }))));
    if (left.size === before) await pause(400 * 2 ** failed++);
  }
  return found;
}

/** Built pages, ready to send. They can always be built again, so only the last few are held: enough for every place a
 *  change reaches, before and after. */
export function pages(most = 32) {
  const held = new Map<string, string>();
  const current = new Map<string, { page: string; source: string }>();
  const pack = async (html: string) => {
    const squeezed = await new Response(new Blob([html]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
    let text = "";
    for (const bytes = new Uint8Array(squeezed), at = { it: 0 }; at.it < bytes.length; at.it += 0x8000) text += String.fromCharCode(...bytes.subarray(at.it, at.it + 0x8000));
    return btoa(text);
  };
  const put = async (html: string) => {
    const page = crypto.randomUUID();
    held.set(page, await pack(html));
    for (const old of [...held.keys()].slice(0, -most)) held.delete(old);
    return page;
  };
  return {
    put,
    /** The page that shows this design, for as long as its document is about the same code. */
    async show(design: string, { doc, html }: Built) { current.set(design, { page: await put(html), source: JSON.stringify(doc.source) }); },
    forget(design: string) { current.delete(design); },
    shown(design: string, doc: EditorDoc) {
      const it = current.get(design);
      return it && held.has(it.page) && it.source === JSON.stringify(doc.source) ? it.page : undefined;
    },
    piece(page: string, at = 0): PagePiece | undefined {
      const text = held.get(page);
      if (text === undefined) return;
      const end = at + PIECE;
      return { page, text: text.slice(at, end), ...(end < text.length ? { next: end } : {}) };
    },
  };
}
export type Pages = ReturnType<typeof pages>;

/** The page again, in the view that asked for it. */
export async function unpack(pieces: string[]): Promise<string> {
  // Avoid allocating an intermediate array of one string per byte.
  const binary = atob(pieces.join(""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}
