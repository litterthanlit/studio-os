"use client";

import * as React from "react";
import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { normalizeRepoKey } from "@/lib/repo/repo-types";
import type { StudioProjectListItem } from "@/lib/studio-projects";
import { mapRemoteRepoMatches, matchProjectsByRepoKey } from "./ExistingRepoView";
import type { RepoPickTarget } from "./RepoPicker";

const LOOKUP_WAIT_MS = 15_000;

/** Check for duplicates by index only while the project list is still loading. */
export function useRepoLookup({
  convex, ownerId, projects, loading, onResult,
}: {
  convex: ConvexReactClient;
  ownerId?: Id<"users">;
  projects: StudioProjectListItem[];
  loading: boolean;
  onResult: (pick: RepoPickTarget, matches: StudioProjectListItem[]) => void;
}) {
  const pending = React.useRef<AbortController | null>(null);
  const [lookup, setLookup] = React.useState<{ target: RepoPickTarget; failed: boolean } | null>(null);
  React.useLayoutEffect(() => () => pending.current?.abort(), [ownerId]);

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setLookup(null);
  }

  async function pick(target: RepoPickTarget) {
    if (pending.current) return;
    const repoKey = normalizeRepoKey(target.kind === "installed" ? target.repo.fullName : target.fullName);
    const matches = matchProjectsByRepoKey(projects, repoKey);
    if (matches.length || !loading || !repoKey || !ownerId) {
      setLookup(null);
      onResult(target, matches);
      return;
    }

    const request = new AbortController();
    pending.current = request;
    setLookup({ target, failed: false });
    // Convex queries don't accept an AbortSignal. Release the dialog immediately
    // on cancellation, and ignore late answers, including after a retry.
    let timer: number | undefined;
    const stopped = new Promise<null>(resolve => {
      request.signal.onabort = () => resolve(null);
      timer = window.setTimeout(() => resolve(null), LOOKUP_WAIT_MS);
    });
    let remote;
    try {
      remote = await Promise.race([
        convex.query(api.projects.findByLinkedRepo, { repoKey, expectedOwnerId: ownerId }),
        stopped,
      ]);
    } catch {
      remote = null;
    } finally {
      window.clearTimeout(timer);
      if (pending.current === request) pending.current = null;
    }
    if (request.signal.aborted) return;
    if (!remote) {
      setLookup({ target, failed: true });
      return;
    }
    setLookup(null);
    onResult(target, mapRemoteRepoMatches(remote));
  }

  return { pick, cancel, active: !!lookup, retry: lookup?.failed ? () => void pick(lookup.target) : null };
}
