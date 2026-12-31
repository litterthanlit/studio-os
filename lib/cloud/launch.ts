import type { CloudSession } from "./types";

/** Vite can sit above the app folder when a workspace installs it. */
export function runsVite(plan: CloudSession["plan"]) {
  return /(?:^|\n)node (?:\.\.\/)*node_modules\/vite\/bin\/vite\.js(?: |$)/.test(plan?.command ?? "");
}
