import { z } from "zod";
import { applyEdits, CloudError, digest, editable } from "@/lib/cloud/edits";
import { prepareEditor } from "@/lib/cloud/runner/editor-plan";
import { validPath } from "@/lib/cloud/runner/plan";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import type { CloudLink } from "@/lib/cloud/store";
import type { RenderInput } from "@/lib/cloud/types";
import { component } from "../component";
import type { EditorDoc } from "../document";
import { MAX_LINK_PROPS } from "./enabled";
import { DesignError, designRequest, designSession, propValues, refreshed, type DesignRequest, type DrawnPlace } from "../session";
import { componentsIn } from "../source/exports";
import { inspectComponents, type Prop } from "../source/props";
import { issues } from "../source/issues";
import { placesIn, readable, type Sources } from "../source/places";
import { changeFor, pathIn } from "../source/write";
import type { Built } from "../workshop";
import { drawnKey, packedPage, type CloudDesignStore } from "./store";

const validFile = (file: string) => validPath(file) && editable(file, "") && /\.[jt]sx$/.test(file);
const entry = z.object({
  file: z.string().max(260).refine(validFile),
  name: z.string().max(80).regex(/^(?:default|[A-Z]\w*)$/),
}).strict();
const projectId = z.string().min(1).max(128);
const ownerInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("catalog"), projectId, words: z.string().max(200).default("") }).strict(),
  z.object({ action: z.literal("build"), projectId, entry, pin: z.string().length(64),
    props: propValues.default({}), fresh: z.boolean().optional() }).strict(),
]);
export const hostedRequest = z.union([ownerInput, designRequest]);
type Input = z.infer<typeof hostedRequest>;
type Entry = z.infer<typeof entry>;
/** `props` are the values it asks for, so the owner can fill them in before it runs. */
export type Candidate = Entry & { pin: string; props: Prop[]; problem?: string };
type Drawing = Entry & { props?: Record<string, unknown> };
export type Catalog = {
  repo: string; root: string; commit: string; candidates: Candidate[];
  /** The app's own scripts, which run before the build. */
  prepare: string[];
  install: string; workspaces: string[]; next: boolean; more: boolean;
};

type Files = RenderInput["files"];
export type WorkshopServices = {
  store: CloudDesignStore;
  origin: string;
  role: "owner" | "agent";
  source(link: CloudLink): Promise<Files>;
  head(link: CloudLink): Promise<string>;
  build(input: { files: Files; rootPath: string; repo: string; commit: string; wanted: Drawing; signal?: AbortSignal }): Promise<Built>;
  signal?: AbortSignal;
};

function ownerLink(origin: string, projectId: string, params: Record<string, string>) {
  const url = new URL("/cloud/editor", origin);
  url.search = new URLSearchParams({ projectId, ...params }).toString();
  return url.href;
}

function targets(file: string, name: string, words: string) {
  const text = (file + " " + name).toLowerCase();
  return words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).every(word => text.includes(word));
}

// The owner alone can enumerate a private repo. Search is static. No npm, Vite,
// sandbox or source transfer to a connected chat happens at this point.
function catalog(files: Files, link: CloudLink, words: string, exact?: Entry): Catalog {
  const { rootPath: root, repoKey: repo, baseSha: commit } = link;
  const plan = prepareEditor(files, root);
  const { prefix, sources } = plan;
  const candidates: Omit<Candidate, "props">[] = [];
  for (const [path, bytes] of Object.entries(sources)) {
    if (!path.startsWith(prefix) || bytes.length > 1_000_000) continue;
    const file = path.slice(prefix.length);
    if ((exact && file !== exact.file) || !validFile(file) ||
        /(?:^|\/)(?:dist|coverage|public|out|build)\/|\.(?:stories|test|spec)\./.test(file)) continue;
    const names = new Set(componentsIn(Buffer.from(bytes).toString()));
    for (const name of names) {
      if ((exact && name !== exact.name) || !entry.safeParse({ file, name }).success || !targets(file, name, words)) continue;
      const pin = digest([repo, link.repoId, link.installationId, link.branch, root, commit, plan.pin, file, name]);
      candidates.push({ file, name, pin });
    }
  }
  candidates.sort((a, b) => a.file.length - b.file.length || a.file.localeCompare(b.file));
  const read = new Map<string, ReturnType<typeof inspectComponents>>();
  const listed = candidates.slice(0, 60).map(it => {
    const bytes = sources[prefix + it.file];
    // A file this long is generated. Reading it would hold up the list for everyone else.
    if (!read.has(it.file)) read.set(it.file, bytes.length > 200_000 ? () => ({ props: [] }) : inspectComponents(Buffer.from(bytes).toString(), it.file));
    const { props, issue } = read.get(it.file)!(it.name);
    return { ...it, props, ...(plan.framework === "next" && issue ? { problem: issues[issue] } : {}) };
  });
  return { repo, root, commit, candidates: listed, more: candidates.length > 60, install: plan.install,
    prepare: plan.generators, workspaces: plan.workspaces, next: plan.framework === "next" };
}

async function current({ head, signal }: WorkshopServices, link: CloudLink) {
  signal?.throwIfAborted();
  if (await head(link) !== link.baseSha)
    throw new DesignError("The branch moved. Re-sync this project before building. Your saved design is unchanged.", 409);
}

async function build(services: WorkshopServices, link: CloudLink, files: Files, wanted: Drawing) {
  const { store, signal } = services;
  await current(services, link);
  await store.start(link);
  const built = await services.build({ files, wanted, repo: link.repoKey, commit: link.baseSha, rootPath: link.rootPath, signal });
  const doc = component.parse(built.doc);
  const { source } = doc;
  if (source.repo !== link.repoKey || source.commit !== link.baseSha || source.root !== link.rootPath ||
      source.entry.file !== wanted.file || source.entry.name !== wanted.name || source.drawn?.example !== undefined ||
      drawnKey(source.drawn?.props) !== drawnKey(wanted.props) || !built.html)
    throw new DesignError("The build didn’t match the component you chose.", 409);
  await current(services, link);
  return { doc, html: built.html };
}

const drawing = ({ source }: EditorDoc): Drawing => ({ ...entry.parse(source.entry), ...(source.drawn?.props ? { props: source.drawn.props } : {}) });

/** Builds a saved component from the project's commit now, and puts the edits made so far on it. */
async function reopen(services: WorkshopServices, designId: string, link: CloudLink, built: Built) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const record = await services.store.read(designId);
    if (!record) throw new DesignError("That design no longer exists. Open a new one.", 404);
    const { doc, left } = refreshed(record, built.doc);
    const saved = await services.store.reopen(record, { ...built, doc }, link);
    if (saved) return { ...saved, ...(left ? { note: left } : {}) };
  }
  throw new DesignError("The design is changing quickly. Try again.", 409);
}

/** The app's own code at the pin, read and never run. A file this long is generated. */
function appIn(files: Files, root: string) {
  const prefix = root ? root + "/" : "";
  const sources: Sources = {};
  for (const [path, bytes] of Object.entries(files)) {
    const file = path.slice(prefix.length);
    if (path.startsWith(prefix) && readable(file) && bytes.length <= 200_000 && !/(?:^|\/)(?:node_modules|dist|coverage|public|out|build)\//.test(file))
      sources[file] = Buffer.from(bytes).toString();
  }
  return placesIn(sources);
}

/** At a time. Each is a build in a sandbox of its own, and counts as one start. */
const MOST_DRAWN = 4, LARGEST_REPLY = 4_000_000;
async function elsewhere(services: WorkshopServices, input: Extract<DesignRequest, { action: "reach" | "draw" }>) {
  const { store } = services;
  const record = await store.read(input.designId);
  if (!record || record.kind !== "component") throw new DesignError("That design no longer exists. Open a new one.", 404);
  const { source } = component.parse(record.doc);
  const link = await store.link();
  if (source.commit !== link.baseSha || source.root !== link.rootPath || source.repo !== link.repoKey)
    throw new DesignError("The project moved to newer code since you opened this. Open it again first.", 409);
  const files = await services.source(link);
  if (input.action === "reach") return appIn(files, link.rootPath).reachOf(input.parts, source.entry);
  let code = files;
  if (input.change !== undefined) {
    // The exact edits Studio saved at Keep. The panel only names them.
    const draft = await store.draft(input.designId);
    if (draft?.change.id !== input.change) throw new DesignError("Keep this version again first.", 409);
    code = applyEdits(files, { rootPath: link.rootPath, paths: Object.keys(source.files).map(file => pathIn(link.rootPath, file)) }, draft.change.edits);
  }
  let room = LARGEST_REPLY;
  const drawn = await Promise.all(input.places.slice(0, MOST_DRAWN).map(async (place): Promise<DrawnPlace> => {
    const wanted = entry.safeParse(place);
    if (!wanted.success) return { ok: false, why: "Studio can’t build this one here." };
    try {
      const text = await packedPage((await build(services, link, code, wanted.data)).html);
      return (room -= text.length) < 0 ? { ok: false, why: "These screens are too large to show together." } : { ok: true, page: "", text };
    } catch (error) {
      if (error instanceof DesignError || error instanceof CloudError) return { ok: false, why: error.message };
      // The ones that did start are still worth showing.
      if (getConvexErrorCode(error) === "START_LIMIT") return { ok: false, why: "Hourly preview limit reached. Try again next hour." };
      throw error;
    }
  }));
  return { drawn };
}

async function keep(services: WorkshopServices, input: Extract<DesignRequest, {action: "keep"}>) {
  const { store } = services;
  const { designId, revision, lost } = input;
  const record = await store.read(designId);
  if (!record || record.kind !== "component" || record.revision !== revision)
    throw new DesignError("The design changed. Review it before keeping.", 409);
  const doc = component.parse(record.doc);
  const link = await store.link();
  if (doc.source.commit !== link.baseSha || doc.source.root !== link.rootPath || doc.source.repo !== link.repoKey)
    return { kept: { ok: false, why: "The project moved to newer code since you opened this. Your edits are saved. Open it again to put them on the new code." } };
  // Start with untouched GitHub bytes, never a diff or file supplied by the panel.
  const files = await services.source(link);
  const change = changeFor(doc, files, lost, appIn(files, link.rootPath));
  if (!change.ok) return { kept: change };
  if (!change.edits.length) return { kept: { ok: false, why: "No editable source changes to keep yet." } };
  const draft = await store.draft(designId);
  if (draft && draft.revision === revision && draft.change.id === change.id) {
    await current(services, link);
    return { kept: draft.change, ...await store.page(designId, draft.page) };
  }
  const paths = Object.keys(doc.source.files).map(file => pathIn(link.rootPath, file));
  const after = applyEdits(files, { rootPath: link.rootPath, paths }, change.edits);
  const { html } = await build(services, link, after, drawing(doc));
  // A concurrent edit or relink while Vite ran invalidates the save atomically.
  const { page, text, next, ...kept } = await store.keep(designId, revision, { ...change, html });
  return { kept, page, text, next };
}

export async function hostedSession(services: WorkshopServices, input: Input) {
  const { role, store, origin } = services;
  const { projectId } = input;
  if (input.action === "approve" || input.action === "write" || input.action === "undo")
    throw new DesignError("Hosted component changes are drafts only.", 403);
  if (input.action === "build" || input.action === "catalog" || input.action === "keep" || input.action === "reach" || input.action === "draw") {
    if (role !== "owner") throw new DesignError("Only the signed-in owner can run or keep a component.", 403);
    if (input.action === "keep") return keep(services, input);
    if (input.action === "reach" || input.action === "draw") return elsewhere(services, input);
    const link = await store.link();
    const files = await services.source(link);
    if (input.action === "catalog") return catalog(files, link, input.words);
    const [selected] = catalog(files, link, "", input.entry).candidates;
    if (!selected || selected.pin !== input.pin) throw new DesignError("The component changed. Choose it again.", 409);
    if (selected.problem) throw new DesignError(selected.problem, 422);
    // The same component keeps the work already done on it, as it does on a computer.
    const before = input.fresh ? undefined : await store.latest({ ...input.entry, props: input.props });
    const saved = before ? await store.read(before) : undefined;
    // Nothing moved, so there is nothing to build, and a kept draft stays.
    if (saved && component.parse(saved.doc).source.commit === link.baseSha) return { designId: saved.designId };
    const wanted = { ...input.entry, ...(Object.keys(input.props).length ? { props: input.props } : {}) };
    const built = await build(services, link, files, wanted);
    if (!before) return { designId: (await store.create(built, link)).designId };
    const { note } = await reopen(services, before, link, built);
    return { designId: before, ...(note ? { note } : {}) };
  }
  if (input.action === "page") {
    if (input.again) {
      if (role !== "owner") throw new DesignError("Only the signed-in owner can run or keep a component.", 403);
      const record = await store.read(input.designId);
      if (!record) throw new DesignError("That design no longer exists. Open a new one.", 404);
      const link = await store.link();
      const built = await build(services, link, await services.source(link), drawing(component.parse(record.doc)));
      const { note } = await reopen(services, input.designId, link, built);
      return { ...await store.page(input.designId), ...(note ? { note } : {}) };
    }
    return store.page(input.designId, input.page, input.at);
  }
  if (input.action === "find") {
    const id = await store.latest();
    const recent = id && await store.read(id);
    const last = recent && component.parse(recent.doc).source.entry;
    return {
      components: last && targets(last.file, last.name, input.words) ? [{ file: last.file, names: [last.name] }] : [],
      sessionUrl: ownerLink(origin, projectId, { words: input.words }),
    };
  }
  if (input.action === "open") {
    const { component: asked, words, fresh } = input;
    if (asked && (!validFile(asked.file) || asked.example !== undefined ||
        (asked.name !== undefined && !entry.shape.name.safeParse(asked.name).success)))
      throw new DesignError("Choose an exported component inside the app, without extra code.", 400);
    const values = asked?.props && JSON.stringify(propValues.parse(asked.props));
    if (values && values.length > MAX_LINK_PROPS)
      throw new DesignError("Those values are too long for a link. Send fewer, or ask the owner to fill them in.", 400);
    if ((input.designId && (fresh || words || asked)) || (asked && words))
      throw new DesignError("Choose one design or one component.", 400);
    // A natural-language request is a search, never permission to pick the
    // last unrelated design. Only the owner chooses among possible matches.
    const designId = input.designId ?? (!fresh && !words ? await store.latest(asked) : undefined);
    if (!designId) {
      const search: Record<string, string> = {
        ...(asked ? { file: asked.file, ...(asked.name ? { name: asked.name } : {}) } : { words: words ?? "" }),
        ...(values ? { props: values } : {}), ...(fresh ? { fresh: "1" } : {}),
      };
      return { needsConsent: true, sessionUrl: ownerLink(origin, projectId, search),
        next: "Open the link to choose and run the component. Then resume the design in this project." };
    }
    const result = await designSession(store, { action: "open", projectId, designId });
    return { ...result, sessionUrl: ownerLink(origin, projectId, { designId }) };
  }
  return designSession(store, input);
}
