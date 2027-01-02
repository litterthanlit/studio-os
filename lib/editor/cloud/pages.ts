import { REPO_ROUTE_SUMMARY_LIMIT } from "../../repo/repo-types";

type Page = { route?: string };

/** The kinds of app the component editor can run, as the repository analysis names them. */
export const editable = (framework: string) => /^(?:nextjs-app|nextjs-pages|vite-react)$/.test(framework);

const pattern = (route: string) => new RegExp("^" + route.split("/").filter(Boolean).map(part =>
  /^\[\[\.{3}.+\]\]$/.test(part) ? "(?:/.+)?" :
  /^\[\.{3}.+\]$/.test(part) ? "/.+" :
  /^(?:\[.+\]|:.+)$/.test(part) ? "/[^/]+" :
  "/" + part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("") + "/?$");

/** Step by step from the left, as the router does it: written out, then one open step, then the rest of the path. */
function closer(a: string, b: string) {
  const open = (route: string) => route.split("/").filter(Boolean).map(step =>
    step.startsWith("[[") ? 3 : step.startsWith("[...") ? 2 : /^[[:]/.test(step) ? 1 : 0);
  const [one, other] = [open(a), open(b)];
  for (let i = 0; i < Math.max(one.length, other.length); i++) {
    const by = (one[i] ?? 0) - (other[i] ?? 0);
    if (by) return by;
  }
  return 0;
}

export const cleanPath = (path: string) => path.length > 1 ? path.replace(/\/+$/, "") : path;

/** The page that draws a path, as /orders/42 is drawn by /orders/[id]. A page written for exactly that path wins. */
export function pageFor<P extends Page>(pages: P[], path: string): P | undefined {
  const clean = cleanPath(path);
  return pages.find(page => page.route === clean) ??
    pages.filter(page => page.route && pattern(page.route).test(clean)).sort((a, b) => closer(a.route!, b.route!))[0];
}

const steps = (route: string) => route.split("/").filter(Boolean);
/** A step that stands for many values, as [id] does. An optional one also answers the path without it. */
const open = (step: string) => /^[[:]/.test(step) && !step.startsWith("[[");
const known: Record<string, string> = { api: "API", faq: "FAQ", ui: "UI", id: "ID", ai: "AI", sso: "SSO" };

/** "/" is Home, /beta/request is Beta request and /app/settings/api-keys is Settings API keys. The last two steps say
 *  which page it is. /orders/[id] is one of many, so it can't be called the same as /orders. */
export function pageTitle(route: string) {
  const fixed = steps(route).filter(step => !/^[[:]/.test(step)).slice(-2).join(" ").split(/[-_\s]+/).filter(Boolean);
  const words = fixed.map(word => known[word.toLowerCase()] ?? word).join(" ");
  const one = open(steps(route).at(-1) ?? "");
  if (!words) return one ? "Detail" : "Home";
  return words[0].toUpperCase() + words.slice(1) + (one ? " detail" : "");
}

/** What to call an app by its package or its folder: @acme/matter-ui-gallery is Matter UI Gallery. */
export const appName = (path: string) => path.split("/").filter(Boolean).pop()?.split(/[-_\s]+/).filter(Boolean)
  .map(word => known[word.toLowerCase()] ?? word[0].toUpperCase() + word.slice(1)).join(" ") || path;

/** The path as an address people know, without the router's brackets. */
export const pagePath = (route: string) =>
  "/" + steps(route).filter(step => !step.startsWith("[[")).map(step => open(step) ? "…" : step).join("/");

/** A file a Next.js router draws as a whole page. */
export const isPage = (file: string) => /^(?:src\/)?(?:app\/(?:.*\/)?page|pages\/(?!_|api\/).+)\.[jt]sx?$/.test(file);

/** The path a page file answers, or nothing for any other file. */
export function pageRoute(file: string) {
  if (!isPage(file)) return;
  const app = /^(?:src\/)?app\//.test(file);
  const parts = file.replace(/^(?:src\/)?(?:app|pages)\//, "").replace(/\.[jt]sx?$/, "").split("/")
    .filter((step, i, all) => !(app && /^\(.*\)$/.test(step)) && !(i === all.length - 1 && step === (app ? "page" : "index")));
  return "/" + parts.join("/");
}

/** A missing route can be an older Next.js page. An empty route explicitly
 * marks a component whose filename alone would otherwise claim a page. */
export const COMPONENT_ONLY = "";

/** The path a saved design draws whole. A page's file can export smaller parts, and work on one of those isn't the page. */
export const savedRoute = ({ file, name, route }: { file: string; name: string; route?: string }) =>
  route === COMPONENT_ONLY ? undefined : route ?? (name === "default" ? pageRoute(file) : undefined);

/** The most changed parts that Studio hears about a page at once, and remembers of it. */
export const PARTS_SEEN = 40;
/** The pages that show a change of this design. One of the whole app can have them anywhere, and a change that nobody
 *  has seen on a page counts for the first. */
export function editedPages({ edited, activeEdited = edited, pages, ...design }: Parameters<typeof savedRoute>[0] & { edited?: boolean; activeEdited?: boolean; pages?: string[] }) {
  const route = savedRoute(design);
  return !activeEdited || route === undefined ? [] : pages?.length ? pages : [route];
}

/** What people call what a design draws: the page, or the component by its own name. */
export function drawnName({ entry, route }: { entry: { file: string; name: string }; route?: string }) {
  const path = savedRoute({ ...entry, route });
  if (path !== undefined) return pageTitle(path);
  return entry.name === "default" ? entry.file.split("/").pop()!.replace(/\.\w+$/, "") : entry.name;
}

/** The routes that can confirm which page a capture represents. */
export function captureRoutes(snapshot: { routes: { path: string }[]; summary: unknown } | null | undefined) {
  if (snapshot === undefined) return;
  if (!snapshot) return [];
  // GitHub may omit a more specific page even in a short list.
  const { summary } = snapshot;
  if (summary && typeof summary === "object" && "treeTruncated" in summary && summary.treeTruncated) return [];
  return snapshot.routes.map(it => it.path);
}

/** A saved parameterized page can only represent a capture once the
 * project's route list confirms there isn't a more specific page. */
export function savedPageFor<T extends { route: string }>(saved: T[], path: string, routes?: string[]) {
  const match = pageFor(saved, path);
  if (!match || match.route === cleanPath(path)) return match;
  // The saved summary may end before a closer page. The picker can check the full list.
  if (routes?.length === REPO_ROUTE_SUMMARY_LIMIT) return;
  const actual = routes && pageFor(routes.map(route => ({ route })), path);
  return actual?.route === match.route ? match : undefined;
}
