type Page = { route?: string };

const pattern = (route: string) => new RegExp("^" + route.split("/").filter(Boolean).map(part =>
  /^\[\[\.{3}.+\]\]$/.test(part) ? "(?:/.+)?" :
  /^\[\.{3}.+\]$/.test(part) ? "/.+" :
  /^(?:\[.+\]|:.+)$/.test(part) ? "/[^/]+" :
  "/" + part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("") + "/?$");

/** The page that draws a path, as /orders/42 is drawn by /orders/[id]. A page written for exactly that path wins. */
export function pageFor<P extends Page>(pages: P[], path: string): P | undefined {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return pages.find(page => page.route === clean) ??
    // Fewer open parts is the closer match, so /docs/[page] comes before /docs/[...all].
    pages.filter(page => page.route && pattern(page.route).test(clean))
      .sort((a, b) => Number(/\[\.{3}|\[\[/.test(a.route!)) - Number(/\[\.{3}|\[\[/.test(b.route!)))[0];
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
  const steps = file.replace(/^(?:src\/)?(?:app|pages)\//, "").replace(/\.[jt]sx?$/, "").split("/")
    .filter((step, i, all) => !/^\(.*\)$/.test(step) && !(i === all.length - 1 && /^(?:page|index)$/.test(step)));
  return "/" + steps.join("/");
}

/** What people call that page. */
export function pageName(file: string) {
  const route = pageRoute(file);
  return route && pageTitle(route);
}
