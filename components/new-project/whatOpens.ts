import { OwnerRequestError } from "@/app/cloud/editor/request";
import { fromServer } from "@/lib/editor/cloud/owner-errors";
import { pageTitle } from "@/lib/editor/cloud/pages";
import type { Catalog, Runs } from "@/lib/editor/cloud/session";

/** What the card at the end of an import leads to. */
export type WhatOpens =
  /** Home, or the first page that can open. Then `why` says so. */
  | { is: "page"; route: string; runs: Runs; why?: string }
  /** Every page waits for the app's server. The parts they are made of don't. */
  | { is: "parts" }
  | { is: "nothing"; why: string }
  /** Nobody could say in time. The editor finds out by itself, and asks before anything runs. */
  | { is: "unknown" };

/** Asks the editor about the app that was just saved. Nothing of it runs yet. */
export async function whatOpens(ask: (request: { action: "catalog"; route: string }) => Promise<object>): Promise<WhatOpens> {
  try {
    const runs = await ask({ action: "catalog", route: "/" }) as Catalog;
    const { candidates, requestedPage } = runs;
    const home = candidates.find(it => it.id === requestedPage);
    if (home && !home.problem) return { is: "page", route: "/", runs };
    const other = candidates.find(it => it.route && !it.problem && !it.props.some(prop => prop.required));
    if (other) return { is: "page", route: other.route!, runs, why:
      (home ? home.problem === fromServer ? "Home gets its content from your server, so it" : "Home sends visitors to another page, so it" : "It") +
      " opens at " + pageTitle(other.route!) + "." };
    return candidates.some(it => !it.problem) ? { is: "parts" }
      : { is: "nothing", why: "Studio found nothing here that it can open without your server." };
  } catch (error) {
    // The app itself is the reason, so trying again won't help.
    const refused = error instanceof OwnerRequestError && (error.status === 413 || error.status === 422);
    return refused ? { is: "nothing", why: error.message } : { is: "unknown" };
  }
}
