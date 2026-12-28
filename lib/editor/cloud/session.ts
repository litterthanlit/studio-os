import { z } from "zod";
import { applyEdits, digest, editable } from "@/lib/cloud/edits";
import { prepare, validPath } from "@/lib/cloud/runner/plan";
import type { CloudLink } from "@/lib/cloud/store";
import type { RenderInput } from "@/lib/cloud/types";
import { component } from "../component";
import { DesignError, designRequest, designSession, type DesignRequest } from "../session";
import { componentsIn } from "../source/exports";
import { changeFor, pathIn } from "../source/write";
import type { Built } from "../workshop";
import type { CloudDesignStore } from "./store";

const validFile = (file: string) => validPath(file) && editable(file, "") && /\.[jt]sx$/.test(file);
const entry = z.object({
  file: z.string().max(260).refine(validFile),
  name: z.string().max(80).regex(/^(?:default|[A-Z]\w*)$/),
}).strict();
const projectId = z.string().min(1).max(128);
const ownerInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("catalog"), projectId, words: z.string().max(200).default("") }).strict(),
  z.object({ action: z.literal("build"), projectId, entry, pin: z.string().length(64) }).strict(),
]);
export const hostedRequest = z.union([ownerInput, designRequest]);
type Input = z.infer<typeof hostedRequest>;
type Entry = z.infer<typeof entry>;
export type Candidate = Entry & { pin: string };
export type Catalog = {
  repo: string; root: string; commit: string; candidates: Candidate[];
  install: string; more: boolean;
};

type Files = RenderInput["files"];
export type WorkshopServices = {
  store: CloudDesignStore;
  origin: string;
  role: "owner" | "agent";
  source(link: CloudLink): Promise<Files>;
  head(link: CloudLink): Promise<string>;
  build(input: { files: Files; rootPath: string; repo: string; commit: string; wanted: Entry; signal?: AbortSignal }): Promise<Built>;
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
  const { plan, prefix, args, lock } = prepare(files, root);
  if (!args[0].includes("/vite/") || !lock.packages["node_modules/react"] || !lock.packages["node_modules/react-dom"])
    throw new DesignError("Choose a Vite React app with its own npm lockfile.", 422);
  const candidates: Candidate[] = [];
  for (const [path, bytes] of Object.entries(files)) {
    if (!path.startsWith(prefix) || bytes.length > 1_000_000) continue;
    const file = path.slice(prefix.length);
    if ((exact && file !== exact.file) || !validFile(file) ||
        /(?:^|\/)(?:dist|coverage|public|out|build)\/|\.(?:stories|test|spec)\./.test(file)) continue;
    const names = new Set(componentsIn(Buffer.from(bytes).toString()));
    for (const name of names) {
      if ((exact && name !== exact.name) || !entry.safeParse({ file, name }).success || !targets(file, name, words)) continue;
      const pin = digest([repo, link.repoId, link.installationId, link.branch, root, commit, plan.digest, file, name]);
      candidates.push({ file, name, pin });
    }
  }
  candidates.sort((a, b) => a.file.length - b.file.length || a.file.localeCompare(b.file));
  return { repo, root, commit, candidates: candidates.slice(0, 60), more: candidates.length > 60, install: plan.install };
}

async function current({ head, signal }: WorkshopServices, link: CloudLink) {
  signal?.throwIfAborted();
  if (await head(link) !== link.baseSha)
    throw new DesignError("The branch moved. Re-sync this project before building. Your saved design is unchanged.", 409);
}

async function build(services: WorkshopServices, link: CloudLink, files: Files, wanted: Entry) {
  const { store, signal } = services;
  await current(services, link);
  await store.start(link);
  const built = await services.build({ files, wanted, repo: link.repoKey, commit: link.baseSha, rootPath: link.rootPath, signal });
  const doc = component.parse(built.doc);
  const { source } = doc;
  if (source.repo !== link.repoKey || source.commit !== link.baseSha || source.root !== link.rootPath ||
      source.entry.file !== wanted.file || source.entry.name !== wanted.name || source.drawn || !built.html)
    throw new DesignError("The build didn’t match the component you chose.", 409);
  await current(services, link);
  return { doc, html: built.html };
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
    throw new DesignError("The project changed. Open the component again.", 409);
  // Start with untouched GitHub bytes, never a diff or file supplied by the panel.
  const files = await services.source(link);
  const change = changeFor(doc, files, lost);
  if (!change.ok) return { kept: change };
  if (!change.edits.length) return { kept: { ok: false, why: "No editable source changes to keep yet." } };
  const draft = await store.draft(designId);
  if (draft && draft.revision === revision && draft.change.id === change.id) {
    await current(services, link);
    return { kept: draft.change, ...await store.page(designId, draft.page) };
  }
  const paths = Object.keys(doc.source.files).map(file => pathIn(link.rootPath, file));
  const after = applyEdits(files, { rootPath: link.rootPath, paths }, change.edits);
  const { html } = await build(services, link, after, entry.parse(doc.source.entry));
  // A concurrent edit or relink while Vite ran invalidates the save atomically.
  const { page, text, next, ...kept } = await store.keep(designId, revision, { ...change, html });
  return { kept, page, text, next };
}

export async function hostedSession(services: WorkshopServices, input: Input) {
  const { role, store, origin } = services;
  const { projectId } = input;
  if (input.action === "approve" || input.action === "write")
    throw new DesignError("Hosted component changes are drafts only.", 403);
  if (input.action === "build" || input.action === "catalog" || input.action === "keep") {
    if (role !== "owner") throw new DesignError("Only the signed-in owner can run or keep a component.", 403);
    if (input.action === "keep") return keep(services, input);
    const link = await store.link();
    const files = await services.source(link);
    if (input.action === "catalog") return catalog(files, link, input.words);
    const [selected] = catalog(files, link, "", input.entry).candidates;
    if (!selected || selected.pin !== input.pin) throw new DesignError("The component changed. Choose it again.", 409);
    const result = await store.create(await build(services, link, files, input.entry), link);
    return { designId: result.designId, revision: result.revision, title: result.title };
  }
  if (input.action === "page") {
    if (input.again) throw new DesignError("Choose and run the component in Studio to rebuild.", 403);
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
    if (asked && (!validFile(asked.file) || asked.props || asked.example !== undefined ||
        (asked.name !== undefined && !entry.safeParse(asked).success)))
      throw new DesignError("Choose an exported component inside the app, without extra code or props.", 400);
    if ((input.designId && (fresh || words || asked)) || (asked && words))
      throw new DesignError("Choose one design or one component.", 400);
    // A natural-language request is a search, never permission to pick the
    // last unrelated design. Only the owner chooses among possible matches.
    const designId = input.designId ?? (!fresh && !words ? await store.latest(asked) : undefined);
    if (!designId) {
      const search: Record<string, string> = asked ? { file: asked.file, ...(asked.name ? { name: asked.name } : {}) } : { words: words ?? "" };
      return { needsConsent: true, sessionUrl: ownerLink(origin, projectId, search),
        next: "Open the link to choose and run the component. Then resume the design in this project." };
    }
    const result = await designSession(store, { action: "open", projectId, designId });
    return { ...result, sessionUrl: ownerLink(origin, projectId, { designId }) };
  }
  return designSession(store, input);
}
