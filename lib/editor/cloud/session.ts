import { z } from "zod";
import { applyEdits, CloudError, digest, editable } from "@/lib/cloud/edits";
import { editorInput } from "@/lib/cloud/runner/editor-plan";
import { validPath } from "@/lib/cloud/runner/plan";
import { getConvexErrorCode } from "@/lib/convex/convex-error";
import { extractRoutesFromPaths } from "@/lib/repo/analyze-repo";
import type { CloudLink } from "@/lib/cloud/store";
import type { RenderInput } from "@/lib/cloud/types";
import { component } from "../component";
import { fileOf, knowing, linesOf, partsNamed, type EditorDoc, type Facts } from "../document";
import { MAX_LINK_PROPS } from "./enabled";
import { editorPath } from "./link";
import { COMPONENT_ONLY, pageFor, savedRoute } from "./pages";
import { targets } from "./search";
import { packedPage } from "./store";
import { DesignError, designRequest, designSession, pageRequest, propValues, refreshed, type DesignRecord, type DesignRequest, type DrawnPlace } from "../session";
import { componentExports, sendsOn } from "../source/exports";
import { rootOf } from "../source/root";
import { inspectComponents, type Prop } from "../source/props";
import { issues, type Issue } from "../source/issues";
import { placesIn, readable, type Sources } from "../source/places";
import { quietNote } from "../source/services";
import { missingTailwindClasses, stylesFromHtml } from "../source/rebuild";
import { changeFor, hashOf, pathIn, type Change, type EmittedTailwind } from "../source/write";
import type { Built } from "../workshop";
import { drawnKey, type CloudDesignStore, type HostedBuilt, type KeepAttempt } from "./store";
import type { InstallStore } from "./install";

const validFile = (file: string) => validPath(file) && editable(file, "") && /\.[jt]sx$/.test(file);
const entry = z.object({
  file: z.string().max(260).refine(validFile),
  name: z.string().max(80).regex(/^(?:default|[A-Z]\w*)$/),
}).strict();
const projectId = z.string().min(1).max(128);
const confirmation = z.string().regex(/^[a-f0-9]{64}$/);
const ownerInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("recent"), projectId }).strict(),
  z.object({ action: z.literal("screens"), projectId }).strict(),
  z.object({ action: z.literal("newer"), projectId, designId: pageRequest.shape.designId }).strict(),
  z.object({ action: z.literal("catalog"), projectId, words: z.string().max(200).default(""), route: z.string().max(2000).optional() }).strict(),
  z.object({ action: z.literal("build"), projectId, entry, pin: z.string().length(64),
    props: propValues.default({}), fresh: z.boolean().optional() }).strict(),
  pageRequest.omit({ page: true, later: true, about: true }).extend({ projectId, again: z.literal(true), at: z.literal(0).default(0),
    without: confirmation.optional(), shared: confirmation.optional() }),
]);
export const hostedRequest = z.union([ownerInput, designRequest]);
type Input = z.infer<typeof hostedRequest>;
type Entry = z.infer<typeof entry>;
/** `props` are the values it asks for, so the owner can fill them in before it runs. */
export type Candidate = Entry & { label?: string; pin: string; props: Prop[]; problem?: string;
  /** The path this page answers. A part of a page has none. */
  route?: string;
  /** What is missing from a page that does open, because it comes from a sign-in or data service. */
  note?: string;
  /** For a page that can't open, the parts it is made of that can. */
  parts?: string[] };
/** A picture of a running page, taken when the project was imported or synced. */
export type Screen = { route: string; image: string };
export type Recent = Awaited<ReturnType<CloudDesignStore["recent"]>>[number];
type Drawing = Entry & { props?: Record<string, unknown> };
export type Catalog = {
  repo: string; root: string; commit: string; candidates: Candidate[];
  /** The pin for the requested path, or null when its page cannot be opened. */
  requestedPage?: string | null;
  /** The app's own scripts, which run before the build. */
  prepare: string[];
  install: string; workspaces: string[]; sharedFiles: string[]; omitted: string[]; next: boolean; more: boolean;
};

type Files = RenderInput["files"];
type Plan = ReturnType<typeof editorInput>["plan"];
export type WorkshopServices = {
  store: CloudDesignStore;
  origin: string;
  role: "owner" | "agent";
  source(link: CloudLink, omitted?: string[]): Promise<Files>;
  head(link: CloudLink): Promise<string>;
  installs?(link: CloudLink): InstallStore;
  build(input: { files: Files; rootPath: string; repo: string; commit: string; wanted: Drawing; large?: boolean; signal?: AbortSignal; installs?: InstallStore }): Promise<Built>;
  signal?: AbortSignal;
};

function ownerLink(origin: string, projectId: string, params: Record<string, string>) {
  return new URL(editorPath(projectId, params), origin).href;
}

// GitHub returns a filtered snapshot and the owner-only list of skipped paths.
// Enforce the same boundary for an adapter that supplies a raw checkout.
async function ownerSource(services: WorkshopServices, link: CloudLink) {
  const omitted: string[] = [];
  const files = await services.source(link, omitted);
  return editorInput(files, link.rootPath, omitted);
}

/** Use the same app-relative page paths for the catalog and a confirmed rebuild. */
function pagesIn({ sources, omitted, prefix, framework }: Plan) {
  const next = framework === "next";
  // Resolve the path before filtering by extension, exports, search or list size.
  // Omitted files still reserve their routes. Their contents remain unavailable.
  const files = [...Object.keys(sources), ...omitted].filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length));
  // A Next.js app can keep ordinary components in a folder called pages. Only the router's own folder has paths.
  const paths = next ? files.filter(file => /^(?:src\/)?(?:app|pages)\//.test(file)) : files;
  const routes = new Map(extractRoutesFromPaths(paths, "", next ? "nextjs-app" : "unknown", paths.length).map(page => [page.filePath, page.path]));
  function components(file: string) {
    const bytes = sources[prefix + file];
    if (!bytes || bytes.length > 1_000_000 || !validFile(file) ||
        /(?:^|\/)(?:dist|coverage|public|out|build)\/|\.(?:stories|test|spec)\./.test(file)) return;
    const { names, label, passed } = componentExports(Buffer.from(bytes).toString());
    if (routes.has(file) && passed) names.unshift("default");
    return { names, label };
  }
  // The mounted app includes the header and frame around an index component.
  // Decide which one draws Home before a search or exact build hides the other.
  const mounted = next ? undefined : rootOf(file => sources[prefix + file] && Buffer.from(sources[prefix + file]).toString());
  const main = mounted && entry.safeParse({ file: mounted.file, name: mounted.name }).success &&
    components(mounted.file)?.names.includes(mounted.name) ? mounted : undefined;
  function routeOf({ file, name }: Entry) {
    if (file === main?.file && name === main.name) return "/";
    const route = name === "default" ? routes.get(file) : undefined;
    return main && route === "/" ? undefined : route;
  }
  return { routes, routeOf, components };
}

const routeToSave = (part: Entry, route?: string) => route ?? (savedRoute(part) ? COMPONENT_ONLY : undefined);

/** Older builds could save both the app and its index as Home. Keep Recent
 * newest-first and all designs accessible. Compare only the newest version of
 * each component, so a fresh design still replaces an older one of its own. */
function recentPages(items: Recent[]) {
  const homes = new Map<string, Recent>();
  for (const item of items) {
    if (savedRoute(item) !== "/") continue;
    const key = JSON.stringify([item.file, item.name]);
    if (!homes.has(key)) homes.set(key, item);
  }
  if (homes.size < 2) return items;
  const choices = [...homes.values()];
  const edited = choices.filter(item => item.activeEdited ?? item.edited);
  const eligible = edited.length ? edited : choices;
  // When both have edits (or neither does), prefer the mounted app. Only
  // mounting could have assigned "/" to a file or export that isn't an index.
  const home = eligible.find(item => item.name !== "default" ||
    extractRoutesFromPaths([item.file], "", "vite-react")[0]?.path !== "/") ?? eligible[0];
  return items.map(item => savedRoute(item) === "/" && (item.file !== home.file || item.name !== home.name)
    ? { ...item, route: COMPONENT_ONLY } : item);
}

/** Pages first, "/" before the rest. Then the parts, with the files that only wrap or decorate a page last. */
const rank = ({ route, file, name }: { route?: string; file: string; name: string }) =>
  route !== undefined ? 0 : /(?:^|\/)(?:layout|template|loading|error|global-error|not-found|default|_app|_document)\.[jt]sx$/.test(file) || /Icon$/.test(name) ? 2 : 1;

// The owner alone can enumerate a private repo. Search is static. No npm, Vite,
// sandbox or source transfer to a connected chat happens at this point.
function catalog(plan: Plan, link: CloudLink, words: string, exact?: Entry, route?: string): Catalog {
  const { rootPath: root, repoKey: repo, baseSha: commit } = link;
  const { prefix, sources } = plan;
  const candidates: Omit<Candidate, "props">[] = [];
  const { routes, routeOf, components } = pagesIn(plan);
  const matched = route && pageFor([...routes.values()].map(route => ({ route })), route);
  for (const path of Object.keys(sources)) {
    if (!path.startsWith(prefix)) continue;
    const file = path.slice(prefix.length);
    if (exact && file !== exact.file) continue;
    const found = components(file);
    if (!found) continue;
    const { names, label: defaultLabel } = found;
    for (const name of names) {
      if ((exact && name !== exact.name) || !entry.safeParse({ file, name }).success) continue;
      const label = name === "default" ? defaultLabel : undefined;
      if (!targets({ file, name, label }, words)) continue;
      const route = routeOf({ file, name });
      const pin = digest([repo, link.repoId, link.installationId, link.branch, root, commit, plan.pin, file, name]);
      candidates.push({ file, name, pin, ...(label ? { label } : {}), ...(route ? { route } : {}) });
    }
  }
  // A page that waits for a server can still be edited piece by piece.
  const pieces = new Map<string, string[]>();
  const inspected = new Map<string, ReturnType<typeof inspectComponents>>();
  const inspect = ({ file, name }: Entry) => {
    const bytes = sources[prefix + file];
    // A file this long is generated. Reading it would hold up the list for everyone else.
    if (!inspected.has(file)) inspected.set(file, bytes.length > 200_000 ? () => ({ props: [] }) : inspectComponents(Buffer.from(bytes).toString(), file));
    return inspected.get(file)!(name);
  };
  let app: ReturnType<typeof placesIn> | undefined;
  // Two folders can each have a Header. Follow the page's own imports to the one it draws.
  const drawnIn = (file: string) => (app ??= appIn(sources, root, plan.framework === "next")).drawnIn(file);
  const read = (file: string) => { const bytes = sources[prefix + file]; return !bytes || bytes.length > 200_000 ? "" : Buffer.from(bytes).toString(); };
  // Following imports takes a while in a large app, so only one that uses such a service pays for it.
  const quiet = candidates.some(it => quietNote([read(it.file)]));
  const notes = new Map<string, string>();
  for (const page of candidates) {
    if (!page.route) continue;
    if (plan.framework !== "next" || !inspect(page).issue) {
      const note = quiet && quietNote([page.file, ...drawnIn(page.file).map(it => it.file)].map(read));
      if (note) notes.set(page.pin, note);
      continue;
    }
    const used = drawnIn(page.file);
    pieces.set(page.pin, candidates.filter(it => !it.route && used.some(own => own.file === it.file && own.name === it.name) &&
      !inspect(it).issue).slice(0, 8).map(it => it.pin));
  }
  const near = new Set([...pieces.values()].flat());
  candidates.sort((a, b) => rank(a) - rank(b) || Number(near.has(b.pin)) - Number(near.has(a.pin)) || (a.route ?? a.file).length - (b.route ?? b.file).length || a.file.localeCompare(b.file));
  // The page someone asked for is listed with its parts, however many others there are.
  const asked = matched ? candidates.find(it => it.route === matched.route) : route ? pageFor(candidates, route) : undefined;
  const wanted = new Set(asked && [asked.pin, ...pieces.get(asked.pin) ?? []]);
  const problem = (it: (typeof candidates)[number], issue?: Issue) => plan.framework !== "next" ? undefined
    : it.route && sendsOn(read(it.file)) ? "It only sends people on to another page."
    : issue && (it.route ? "Its content comes from your server." : issues[issue]);
  const listed = candidates.filter((it, i) => i < 60 || wanted.has(it.pin)).map(it => {
    const { props, issue } = inspect(it);
    return { ...it, props, ...(problem(it, issue) ? { problem: problem(it, issue) } : {}),
      ...(notes.has(it.pin) ? { note: notes.get(it.pin) } : {}), ...(pieces.get(it.pin)?.length ? { parts: pieces.get(it.pin) } : {}) };
  });
  return { repo, root, commit, candidates: listed, ...(matched && { requestedPage: asked?.pin ?? null }),
    more: candidates.length > listed.length, install: plan.install, sharedFiles: plan.sharedFiles,
    prepare: plan.generators, workspaces: plan.workspaces, omitted: plan.omitted, next: plan.framework === "next" };
}

/** The app as it is on GitHub now. Opening a page asks for it, and never the work done on one since. */
async function newest({ store, head }: WorkshopServices): Promise<CloudLink> {
  const link = await store.link();
  return { ...link, baseSha: await head(link) };
}

/** The app at the commit a design was opened from. A hosted build always has one. */
const openedAt = async ({ store }: WorkshopServices, { source }: EditorDoc): Promise<CloudLink> =>
  ({ ...await store.link(), baseSha: source.commit! });

/** Whether this page's own code changed on GitHub since it was opened. A push elsewhere in the app doesn't count. */
async function isBehind(services: WorkshopServices, designId: string) {
  const record = await services.store.read(designId);
  if (!record || record.kind !== "component") throw new DesignError("That design no longer exists. Open a new one.", 404);
  const { source } = component.parse(record.doc);
  const link = await newest(services);
  if (link.baseSha === source.commit) return false;
  return moved(services, designId, source, await ownerSource(services, link));
}

type Code = { files: Files; plan: Pick<Plan, "metadata" | "workspaces" | "prefix"> };
const inPackage = (path: string) => /(?:^|\/)node_modules\//.test(path);
/** Tells two versions of a file apart, or of a package by what the lockfile installs in its folder. Half a hash is enough for that. */
function stamps({ files, plan: { metadata, workspaces, prefix } }: Code) {
  const home = workspaces.length ? "" : prefix;
  const { packages } = metadata[home + "package-lock.json"] as { packages: Record<string, { version?: string; integrity?: string }> };
  return (path: string) => {
    if (!inPackage(path)) return Object.hasOwn(files, path) ? hashOf(files[path]).slice(0, 32) : undefined;
    const key = path.slice(home.length);
    if (!path.startsWith(home) || !Object.hasOwn(packages, key)) return;
    return hashOf(JSON.stringify([packages[key].version, packages[key].integrity])).slice(0, 32);
  };
}
async function moved({ store }: WorkshopServices, designId: string, { root, files }: EditorDoc["source"], now: Code) {
  // An older design only knows the files it can edit.
  const made = await store.made(designId) ?? Object.fromEntries(Object.entries(files).map(([file, hash]) => [pathIn(root, file), hash.slice(0, 32)]));
  const stamp = stamps(now);
  return Object.entries(made).some(([path, was]) => stamp(path) !== was);
}

/** The files of the repo and the packages a page was made of. A step that runs before the build can write some of what it
 *  reads, such as styles copied from elsewhere in the repo. Then the files that step names in its own code count too. */
function madeOf(code: Code, reads: string[], steps: string[]) {
  const { files } = code, own = reads.filter(path => !inPackage(path));
  const made = new Set(own.filter(path => Object.hasOwn(files, path)));
  if (made.size < own.length) {
    const named = new Set<string>();
    for (const step of steps.filter(path => Object.hasOwn(files, path))) {
      made.add(step);
      for (const [, name] of Buffer.from(files[step]).toString().matchAll(/["'`/]([\w@.-]+\.\w+)["'`]/g)) named.add(name);
    }
    for (const path of Object.keys(files)) if (named.has(path.slice(path.lastIndexOf("/") + 1))) made.add(path);
  }
  const stamp = stamps(code);
  return Object.fromEntries([...made, ...reads.filter(inPackage)].sort().flatMap(path => {
    const now = stamp(path);
    return now ? [[path, now]] : [];
  }));
}

type How = Pick<Plan, "omitted" | "generators" | "metadata" | "workspaces" | "prefix"> & {
  keep?: KeepAttempt;
  /** The path it answers, when it is opened as a page. */
  route?: string;
  /** One file, for a page nobody can send the rest to. */
  alone?: boolean;
};
async function build(services: WorkshopServices, link: CloudLink, files: Files, wanted: Drawing, { omitted, generators, keep, route, alone, ...plan }: How): Promise<HostedBuilt> {
  const { store, signal } = services;
  signal?.throwIfAborted();
  await store.start(link, keep);
  const built = await services.build({ files, wanted, repo: link.repoKey, commit: link.baseSha, rootPath: link.rootPath,
    signal, installs: services.installs?.(link), large: !alone })
    .catch(error => {
      // Only name paths from the owner's scoped snapshot. A compiler or a
      // sandbox can put arbitrary text in its errors, including source bytes.
      if (!omitted.length || !(error instanceof CloudError) || error.message !== issues.build) throw error;
      throw new CloudError(error.message + " Studio left out " + omitted.join(", ") +
        ". Check whether the app imports any of these files.", error.status);
    });
  const doc = component.parse(built.doc);
  const { source } = doc;
  if (source.repo !== link.repoKey || source.commit !== link.baseSha || source.root !== link.rootPath ||
      source.entry.file !== wanted.file || source.entry.name !== wanted.name || source.drawn?.example !== undefined ||
      drawnKey(source.drawn?.props) !== drawnKey(wanted.props) || !built.html)
    throw new DesignError("The build didn’t match the component you chose.", 409);
  // The app's own code can't say which page it is.
  if (route === undefined) delete source.route;
  else source.route = route;
  return { doc, html: built.html, ...(built.later ? { later: built.later } : {}),
    ...(built.reads ? { made: madeOf({ files, plan }, built.reads, generators.map(step => pathIn(link.rootPath, step))) } : {}) };
}

const drawing = ({ source }: EditorDoc): Drawing => ({ ...entry.parse(source.entry), ...(source.drawn?.props ? { props: source.drawn.props } : {}) });

/** Files with a part someone changed or grouped. */
const touched = ({ variants, captures, groups, suggested }: EditorDoc) => [...new Set([
  ...[...variants, ...captures].flatMap(it => Object.keys(it.edits)), ...Object.values({ ...groups, ...suggested }).flatMap(it => it.parts),
].map(fileOf))];

/** The design as a request needs it. It is saved with what its page started with, and learns about the rest when someone picks or changes it. */
function learning(store: CloudDesignStore, input: Input): CloudDesignStore {
  const named = partsNamed(input);
  return { ...store, async read(designId) {
    const record = await store.read(designId);
    if (record?.kind !== "component") return record;
    const doc = record.doc as unknown as EditorDoc;
    const unknown = [...named, ...(record.selection ? [record.selection.id] : [])].filter(id => !Object.hasOwn(doc.parts, id));
    const facts = unknown.length ? await store.facts(designId, unknown) : undefined;
    return facts ? { ...record, doc: knowing(doc, facts) as unknown as DesignRecord["doc"] } : record;
  } };
}

export type ReopenConflict = { message: string; values: string; confirmation: string };

// carry() keeps variants and captures in order. Compare their edit maps so
// duplicate element names and edits that exist only in a capture stay distinct.
function missingEdits(record: DesignRecord, next: EditorDoc, link: CloudLink, message: string): ReopenConflict {
  const saved = component.parse(record.doc);
  const lost = (["variants", "captures"] as const).flatMap(group =>
    saved[group].flatMap((version, index) => Object.entries(version.edits).flatMap(([id, edit]) => {
      if (Object.hasOwn(next[group][index].edits, id)) return [];
      const part = saved.parts[id];
      const where = part ? `${part.name} <${part.tag}> (${part.file}:${part.line})` : id;
      const name = group === "captures" ? "Capture “" + version.name + "”" : version.name;
      return [{ group, version: version.id, id, label: name + " · " + where, edit }];
    })));
  return {
    message: message + " Your previous component is still saved. Copy any values you need before opening without them.",
    values: lost.map(({ label, edit }) => [label, ...linesOf(edit)].join("\n")).join("\n\n"),
    confirmation: digest([record.designId, record.revision, link, lost]),
  };
}

/** Exact revision and scope the owner reviews before running newer code. */
export type SharedConsent = Pick<Catalog, "repo" | "commit" | "workspaces" | "prepare" | "install" | "next"> &
  { files: string[]; folder: string; confirmation: string };
const sharedConsent = (designId: string, link: CloudLink, plan: Plan): SharedConsent => ({
  repo: link.repoKey, commit: link.baseSha, prepare: plan.generators, workspaces: plan.workspaces,
  install: plan.install, next: plan.framework === "next", files: plan.sharedFiles, folder: link.rootPath, confirmation: digest([designId, link, plan.pin]),
});

/** Builds a saved component from the project's commit now, and puts the edits made so far on it. */
async function reopen(services: WorkshopServices, designId: string, link: CloudLink, built: HostedBuilt, without?: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const record = await services.store.read(designId);
    if (!record) throw new DesignError("That design no longer exists. Open a new one.", 404);
    // An edit can be on code the new page starts without. What the build says about it tells whether its part is still there.
    const files = touched(component.parse(record.doc));
    const unseen = built.later?.filter(it => files.some(file => Object.hasOwn(it.files, file))) ?? [];
    const { doc, left } = refreshed(record, unseen.reduce<EditorDoc>(knowing, built.doc));
    // A changed checkout or an edit during the build invalidates the choice.
    // The atomic reopen below also checks this exact revision and pin.
    if (left) {
      const conflict = missingEdits(record, doc, link, left);
      if (without !== conflict.confirmation) return { conflict };
    }
    const saved = await services.store.reopen(record, { ...built, doc }, link);
    if (saved) return { initial: saved.initial };
  }
  throw new DesignError("The design is changing quickly. Try again.", 409);
}

/** The app's own code at the pin, read and never run. A file this long is generated. */
function appIn(files: Files, root: string, next: boolean) {
  const prefix = root ? root + "/" : "";
  const sources: Sources = {};
  for (const [path, bytes] of Object.entries(files)) {
    const file = path.slice(prefix.length);
    if (path.startsWith(prefix) && readable(file) && bytes.length <= 200_000 && !/(?:^|\/)(?:node_modules|dist|coverage|public|out|build)\//.test(file))
      sources[file] = Buffer.from(bytes).toString();
  }
  return placesIn(sources, next);
}

/** At a time. Each is a build in a sandbox of its own, and counts as one start. */
const MOST_DRAWN = 4, LARGEST_REPLY = 4_000_000;
async function elsewhere(services: WorkshopServices, input: Extract<DesignRequest, { action: "reach" | "draw" }>) {
  const { store } = services;
  const record = await store.read(input.designId);
  if (!record || record.kind !== "component") throw new DesignError("That design no longer exists. Open a new one.", 404);
  const doc = component.parse(record.doc);
  const { source } = doc;
  const link = await openedAt(services, doc);
  const { files, plan } = await ownerSource(services, link);
  if (input.action === "reach") return appIn(files, link.rootPath, plan.framework === "next").reachOf(input.parts, source.entry);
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
      const text = await packedPage((await build(services, link, code, wanted.data, { ...plan, alone: true })).html);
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

// The owner endpoint can return the whole bounded page (at most 2.4 MB).
// Convex returns it in one snapshot. Piece-based adapters remain pinned to the same page ID.
async function ownerPage(store: CloudDesignStore, designId: string, page?: string) {
  const { next, ...first } = await store.page(designId, page, 0, true);
  for (let at = next; at !== undefined;) {
    const piece = await store.page(designId, first.page, at);
    first.text += piece.text;
    at = piece.next;
  }
  return first;
}

async function keep(services: WorkshopServices, input: Extract<DesignRequest, {action: "keep"}>) {
  const { store } = services;
  const { designId, revision, lost } = input;
  const record = await store.read(designId);
  if (!record || record.kind !== "component" || record.revision !== revision)
    throw new DesignError("The design changed. Review it before keeping.", 409);
  const doc = component.parse(record.doc);
  const link = await openedAt(services, doc);
  // Start with untouched GitHub bytes, never a diff or file supplied by the panel.
  const [{ files, plan }, now] = await Promise.all([ownerSource(services, link), newest(services)]);
  const { omitted } = plan;
  const app = appIn(files, link.rootPath, plan.framework === "next");
  const emitted: EmittedTailwind[] = [];
  let change = changeFor(doc, files, lost, app, undefined, {
    onTailwindClass: (entry) => emitted.push(entry),
  });
  if (!change.ok) return { kept: change };
  if (!change.edits.length) return { kept: { ok: false, why: "No editable source changes to keep yet." } };
  // A push elsewhere leaves the change as good as it was. One to these files would fight with it.
  let todayFiles: Files | undefined;
  const movedEdits = async (edits: Change["edits"]) => {
    if (now.baseSha === link.baseSha) return false;
    todayFiles ??= (await ownerSource(services, now)).files;
    return edits.some(({ path }) => !todayFiles![path] || hashOf(todayFiles![path]) !== hashOf(files[path]));
  };
  if (await movedEdits(change.edits))
    return { kept: { ok: false, why: "The project moved to newer code since you opened this. Your edits are saved. Open it again to put them on the new code." } };
  const draft = await store.draft(designId);
  if (draft && draft.revision === revision && draft.change.id === change.id)
    return { kept: draft.change, omitted, ...await ownerPage(store, designId, draft.page) };
  const paths = Object.keys(doc.source.files).map(file => pathIn(link.rootPath, file));
  const after = applyEdits(files, { rootPath: link.rootPath, paths }, change.edits);
  const attempt = crypto.randomUUID();
  try {
    let built = await build(services, link, after, drawing(doc),
      { ...plan, keep: { designId, revision, attempt, previous: draft?.page } });
    if (emitted.length) {
      const fallback = missingTailwindClasses(emitted, stylesFromHtml(built.html));
      if (fallback.length) {
        const retried = changeFor(doc, files, lost, app, undefined, { fallback });
        if (!retried.ok) {
          await store.releaseKeep(designId, attempt).catch(() => undefined);
          return { kept: retried };
        }
        if (!retried.edits.length) {
          await store.releaseKeep(designId, attempt).catch(() => undefined);
          return { kept: { ok: false, why: "No editable source changes to keep yet." } };
        }
        if (await movedEdits(retried.edits)) {
          await store.releaseKeep(designId, attempt).catch(() => undefined);
          return { kept: { ok: false, why: "The project moved to newer code since you opened this. Your edits are saved. Open it again to put them on the new code." } };
        }
        change = retried;
        const retriedAfter = applyEdits(files, { rootPath: link.rootPath, paths }, change.edits);
        // Reuse the active Keep reservation without re-locking buildingKeep.
        built = await build(services, link, retriedAfter, drawing(doc), { ...plan });
      }
    }
    // A concurrent edit or relink while Vite ran invalidates the save atomically.
    const { page, text, next, ...kept } = await store.keep(designId, revision, { ...change, html: built.html, later: built.later }, true, attempt);
    return { kept, page, text, next, omitted };
  } catch (error) {
    // If the connection is gone too the reservation expires by itself.
    await store.releaseKeep(designId, attempt).catch(() => undefined);
    throw error;
  }
}

/** A reply has to fit through the host the site runs on, or through a chat app. */
const MOST_LATER = { owner: 3_500_000, agent: 100_000 };
const NO_FACTS: Facts = { parts: {}, files: {}, classes: {} };

export async function hostedSession(services: WorkshopServices, input: Input) {
  const { role, store, origin } = services;
  const { projectId } = input;
  if (input.action === "approve" || input.action === "write" || input.action === "undo")
    throw new DesignError("Hosted component changes are drafts only.", 403);
  if (input.action === "recent" || input.action === "screens" || input.action === "newer" || input.action === "build" || input.action === "catalog" || input.action === "keep" || input.action === "reach" || input.action === "draw") {
    if (role !== "owner") throw new DesignError("Only the signed-in owner can run or keep a component.", 403);
    if (input.action === "recent") return { recent: recentPages(await store.recent()) };
    if (input.action === "screens") return { screens: await store.screens() };
    if (input.action === "newer") return { newer: await isBehind(services, input.designId) };
    if (input.action === "keep") return keep(services, input);
    if (input.action === "reach" || input.action === "draw") return elsewhere(services, input);
    const link = await newest(services);
    const { files, plan } = await ownerSource(services, link);
    if (input.action === "catalog") return catalog(plan, link, input.words, undefined, input.route);
    const today = catalog(plan, link, "", input.entry);
    const [selected] = today.candidates;
    if (!selected) throw new DesignError("The component changed. Choose it again.", 409);
    if (selected.problem) throw new DesignError(selected.problem, 422);
    // Someone pushed since the owner saw what runs. Show it again instead of running something else.
    if (selected.pin !== input.pin) return { moved: today };
    // The same component keeps the work already done on it, as it does on a computer.
    const before = input.fresh ? undefined : await store.latest({ ...input.entry, props: input.props });
    const saved = before ? await store.read(before) : undefined;
    if (saved) {
      const { designId, doc } = saved, { source } = component.parse(doc);
      // Nothing moved, so there is nothing to build. Nor does a push elsewhere throw a kept draft away.
      if (source.commit === link.baseSha || (await store.draft(designId) && !await moved(services, designId, source, { files, plan }))) return { designId };
    }
    const wanted = { ...input.entry, ...(Object.keys(input.props).length ? { props: input.props } : {}) };
    const built = await build(services, link, files, wanted, { ...plan, route: routeToSave(selected, selected.route) });
    // Reuse the exact bytes just committed instead of fetching them again.
    if (!before) {
      const { designId, initial } = await store.create(built, link, !input.fresh);
      return { designId, initial };
    }
    // If edits no longer fit, the picker already obtained consent to this exact build.
    const result = await reopen(services, before, link, built);
    return { designId: before, ...result, ...(result.conflict && { shared: sharedConsent(before, link, plan).confirmation }) };
  }
  if (input.action === "page") {
    if ("later" in input && input.later) return store.later(input.designId, input.page, input.later, MOST_LATER[role]);
    if ("about" in input && input.about) return { facts: await store.facts(input.designId, input.about) ?? NO_FACTS };
    if (input.again) {
      if (role !== "owner") throw new DesignError("Only the signed-in owner can run or keep a component.", 403);
      const record = await store.read(input.designId);
      if (!record) throw new DesignError("That design no longer exists. Open a new one.", 404);
      const link = await newest(services);
      const { files, plan } = await ownerSource(services, link);
      const { omitted } = plan;
      const saved = component.parse(record.doc);
      // Consent for the old commit cannot authorize new scripts, workspace sources or styles.
      if (saved.source.commit !== link.baseSha) {
        const consent = sharedConsent(input.designId, link, plan);
        if (!("shared" in input) || input.shared !== consent.confirmation) return { consent, omitted };
      }
      const wanted = drawing(saved);
      const route = routeToSave(wanted, pagesIn(plan).routeOf(wanted));
      const built = await build(services, link, files, wanted, { ...plan, route });
      const { conflict, initial } = await reopen(services, input.designId, link, built,
        "without" in input ? input.without : undefined);
      return conflict ? { conflict, omitted } : { ...initial, omitted };
    }
    if (role === "owner" && !input.page && !input.at) return ownerPage(store, input.designId);
    return store.page(input.designId, input.page, input.at);
  }
  // Opening a saved design does not edit it. The most recent write is not evidence
  // of which design the owner chose in another window.
  if (input.action === "read" && !input.designId) {
    const designId = await store.latest(undefined, true);
    if (!designId) throw new DesignError("No design is open yet. Use open_design_editor first.", 404);
    return designSession(learning(store, input), { ...input, designId });
  }
  if (input.action === "find") {
    const id = await store.latest();
    const recent = id && await store.read(id);
    const last = recent && component.parse(recent.doc).source.entry;
    return {
      components: last && targets(last, input.words) ? [{ file: last.file, names: [last.name] }] : [],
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
    const designId = input.designId ?? (!fresh && !words ? await store.latest(asked, true) : undefined);
    if (!designId) {
      const search: Record<string, string> = {
        ...(asked ? { file: asked.file, ...(asked.name ? { name: asked.name } : {}) } : { words: words ?? "" }),
        ...(values ? { props: values } : {}), ...(fresh ? { fresh: "1" } : {}),
      };
      return { needsConsent: true, sessionUrl: ownerLink(origin, projectId, search),
        next: "Open the link to choose and run the component. Resume with the designId from the chosen Studio editor link. Ask for the link if several designs match." };
    }
    const result = await designSession(store, { action: "open", projectId, designId });
    return { ...result, sessionUrl: ownerLink(origin, projectId, { designId }) };
  }
  return designSession(learning(store, input), input);
}
