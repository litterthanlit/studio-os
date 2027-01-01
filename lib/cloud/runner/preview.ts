import { posix } from "node:path";
import { CloudError } from "../edits";
import type { RenderInput } from "../types";
import { previewWorkspace } from "./editor-plan";
import { cannotRun, prepare, sharedModules, sharedStyles, startup, validPath, type LaunchPlan } from "./plan";
import { prepareScene } from "./scene";
import { staticEntry, staticPreview } from "./static";

type Files = RenderInput["files"];
const manifest = "package.json";
const lock = "package-lock.json";
const otherLocks = { "pnpm-lock.yaml": "pnpm", "yarn.lock": "Yarn", "bun.lock": "Bun", "bun.lockb": "Bun" };
const short = (paths: string[]) => paths.slice(0, 20).join(", ") + (paths.length > 20 ? " and " + (paths.length - 20) + " more" : "");

/** An app that npm installs from the lock at the top of the repository. */
function workspaceApp(files: Files, root: string) {
  const linked = previewWorkspace(files, root);
  if (!linked) return;
  const { app, metadata, omitted, workspaces } = linked;
  const packages = workspaces.filter(dir => dir !== root);
  const started = startup(files, root, app, posix.relative(root, linked.tool), [
    ...(packages.length ? ["Linked packages from repository: " + short(packages)] : []),
    ...(omitted.length ? ["Left out because they may hold keys: " + short(omitted)] : []),
  ], [JSON.stringify([metadata, omitted])]);
  const sources = { ...linked.sources };
  for (const path of [...started.styles, ...started.modules]) sources[path] = files[path];
  return { ...started, metadata, workspaces, sources };
}

function standaloneApp(files: Files, root: string) {
  const { pkg, lock: pinned, ...started } = prepare(files, root);
  return { ...started, metadata: { [started.prefix + manifest]: pkg, [started.prefix + lock]: pinned }, workspaces: [], sources: undefined };
}

// An app's own lock still comes first, so nothing that opened before changes.
function previewApp(files: Files, root: string) {
  const prefix = root ? root + "/" : "";
  let problem: unknown;
  try {
    return standaloneApp(files, root);
  } catch (error) {
    problem = error;
  }
  if (root && files[lock]) {
    const app = workspaceApp(files, root);
    if (app) return app;
  }
  if (files[prefix + manifest] && !files[prefix + lock]) {
    const other = Object.entries(otherLocks).find(([name]) => files[prefix + name] || files[name]);
    if (other) throw cannotRun("This app uses " + other[1] + ". Studio can only install apps that use npm for now.");
  }
  throw problem;
}

/** The files outside the app folder that Play needs, from the whole pinned
 * repository. When Play will refuse the app, keep only the manifests that say why. */
export function outsideApp(files: Files, root: string) {
  const kept = new Set([...sharedStyles(files, root), ...sharedModules(files, root)]);
  try {
    prepare(files, root);
    return kept;
  } catch { /* It may be installed from the top of the repository. */ }
  for (const path of [manifest, lock, ...Object.keys(otherLocks)]) kept.add(path);
  let inScope = (path: string) => path.endsWith("/" + manifest);
  try {
    const linked = previewWorkspace(files, root);
    if (!linked) return kept;
    inScope = linked.inScope;
  } catch { /* The launch plan reads the workspace manifests again to report the reason. */ }
  for (const path of Object.keys(files)) if (inScope(path)) kept.add(path);
  return kept;
}

// Special entries are opt-in. A file named index.html or a repository with
// a shader engine must never change how a normal route starts.
export function previewRuntime(files: RenderInput["files"], rootPath: string, route: string) {
  if (rootPath && !validPath(rootPath)) throw new CloudError("Choose a valid app root.");
  const path = staticEntry(rootPath, route);
  if (path) return { kind: "static" as const, path, ...staticPreview(files, path), route: "/" };
  if (route.startsWith("/_studio/scene/")) {
    const name = route.slice("/_studio/scene/".length);
    const prepared = prepareScene(files, rootPath);
    if (!prepared || (name && !prepared.presets.includes(name)))
      throw new CloudError("Choose a supported gradient preset from this workspace.");
    return { kind: "scene" as const, ...prepared, route: "/" + name };
  }
  // Keep the session and capture app-relative. Only the server URL needs the mount point.
  if (!route.startsWith("/") || route.startsWith("//")) throw new CloudError("Choose a local app route.");
  const app = previewApp(files, rootPath);
  return { kind: "app" as const, ...app, route: app.basePath + route };
}

export function preparePlan(files: RenderInput["files"], rootPath: string, route = "/"): LaunchPlan {
  const runtime = previewRuntime(files, rootPath, route);
  if (runtime.kind === "scene") return { ...runtime.plan, editablePaths: runtime.scene.paths };
  if (runtime.kind === "static") return { ...runtime.plan, editablePaths: [runtime.path] };
  return runtime.basePath ? { ...runtime.plan, basePath: runtime.basePath } : runtime.plan;
}
