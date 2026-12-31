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

/** The page that draws a path, as /orders/42 is drawn by /orders/[id]. A page written for exactly that path wins. */
export function pageFor<P extends Page>(pages: P[], path: string): P | undefined {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return pages.find(page => page.route === clean) ??
    pages.filter(page => page.route && pattern(page.route).test(clean)).sort((a, b) => closer(a.route!, b.route!))[0];
}

/** "/" is Home, and /beta/request is Beta request. */
export function pageTitle(route: string) {
  const words = route.split("/").filter(part => part && !/^\[|^:/.test(part)).join(" ").replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : route === "/" ? "Home" : route;
}

/** A file a Next.js router draws as a whole page. */
export const isPage = (file: string) => /^(?:src\/)?(?:app\/(?:.*\/)?page|pages\/(?!_|api\/).+)\.[jt]sx?$/.test(file);

/** The path a page file answers, or nothing for any other file. */
export function pageRoute(file: string) {
  if (!isPage(file)) return;
  const app = /^(?:src\/)?app\//.test(file);
  const steps = file.replace(/^(?:src\/)?(?:app|pages)\//, "").replace(/\.[jt]sx?$/, "").split("/")
    .filter((step, i, all) => !(app && /^\(.*\)$/.test(step)) && !(i === all.length - 1 && step === (app ? "page" : "index")));
  return "/" + steps.join("/");
}

/** What people call that page. */
export function pageName(file: string) {
  const route = pageRoute(file);
  return route && pageTitle(route);
}
