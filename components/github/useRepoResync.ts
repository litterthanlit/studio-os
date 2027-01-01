"use client";

import * as React from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { setupErrorFrom, type SetupError } from "@/lib/repo/setup-requests";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { RESYNC_SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import { resyncProject, type ResyncOptions, type ResyncProjectRef } from "@/lib/repo/resync-project";

export type ResyncStatus =
  | { status: "syncing" }
  | { status: "synced"; at: number; warnings?: string[]; treeTruncated?: boolean }
  | { status: "error"; error: SetupError };

/** A slug can be used again after a project is removed. */
export function resyncKey(project: ResyncProjectRef, ownerId?: string) {
  return JSON.stringify([ownerId, project.id, project.convexProjectId, project.localId, project.createdAt]);
}

type Entry = { ownerId?: string; slug: string; status: ResyncStatus };

/** "synced just now", "synced 3 min ago", "synced 2 h ago", "synced 4 d ago"; null when never. */
export function syncedLabel(syncedAt: number | undefined, now: number): string | null {
  if (!syncedAt) return null;
  const minutes = Math.floor(Math.max(0, now - syncedAt) / 60_000);
  if (minutes < 1) return "synced just now";
  if (minutes < 60) return `synced ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `synced ${hours} h ago`;
  return `synced ${Math.floor(hours / 24)} d ago`;
}

/**
 * Re-sync for one or more linked projects: per-project status, one run per project (a double click
 * is ignored), and every run aborted when the component unmounts. Runs go one at a time: the
 * capture server takes one capture per user, so a second run alongside would get no new pages.
 */
export function useRepoResync(github?: ResyncOptions["github"], projects?: readonly ResyncProjectRef[]) {
  const convex = useConvex();
  const convexReady = isConvexConfigured();
  const currentUser = useQuery(api.users.current, convexReady ? {} : "skip");
  const ready = !convexReady || currentUser !== undefined;
  const ownerId = currentUser?._id;
  const [entries, setEntries] = React.useState<Record<string, Entry>>({});
  const controllers = React.useRef(new Map<string, AbortController>());
  /** Settles when the run started last has finished; the next run waits for it. */
  const queue = React.useRef<Promise<void>>(Promise.resolve());
  const [now, setNow] = React.useState(() => Date.now());

  React.useLayoutEffect(() => {
    const running = controllers.current;
    return () => {
      for (const controller of running.values()) controller.abort();
      running.clear();
    };
  }, [ownerId]);

  React.useLayoutEffect(() => {
    if (!projects) return;
    const visible = new Set(projects.map(target => resyncKey(target, ownerId)));
    for (const [key, controller] of controllers.current) {
      if (visible.has(key)) continue;
      controller.abort();
      controllers.current.delete(key);
    }
  }, [ownerId, projects]);

  // Keeps "synced N min ago" current.
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const dismiss = React.useCallback((target: ResyncProjectRef) => {
    const key = resyncKey(target, ownerId);
    setEntries(all => {
      const rest = { ...all };
      delete rest[key];
      return rest;
    });
  }, [ownerId]);

  const resync = React.useCallback(
    async (
      target: ResyncProjectRef,
      applyCanvas?: ResyncOptions["applyCanvas"],
      githubOverride?: ResyncOptions["github"],
    ) => {
      const project = { id: resyncKey(target, ownerId), slug: target.id, ownerId };
      // Wait until the account is known, and only start once per project.
      if (!ready || controllers.current.has(project.id)) return;
      const controller = new AbortController();
      controllers.current.set(project.id, controller);
      const set = (status: ResyncStatus) => setEntries(all => ({ ...all, [project.id]: { ...project, status } }));
      set({ status: "syncing" });
      const previous = queue.current;
      const { promise, resolve: done } = Promise.withResolvers<void>();
      // Removing a queued row must still let the earlier capture finish first.
      queue.current = previous.then(() => promise);
      controller.signal.onabort = () => {
        dismiss(target);
        done();
      };
      try {
        await previous;
        if (controller.signal.aborted) return;
        // Signed out of Studio OS: say so instead of a 401 from the analyze route.
        if (convexReady && currentUser === null) throw new Error(RESYNC_SIGN_IN_MESSAGE);
        let warnings: string[] = [];
        let treeTruncated = false;
        // As in onboarding: Convex whenever it is configured; its mutations reject a signed-out caller.
        const outcome = await resyncProject(target, {
          convex: convexReady ? convex : null,
          signal: controller.signal,
          github: githubOverride ?? github,
          applyCanvas,
          onWarnings: (nextWarnings, info) => {
            warnings = nextWarnings;
            treeTruncated = info.treeTruncated;
          },
        });
        if (controller.signal.aborted) return;
        // Joined a run that someone else aborted: nothing was saved, so say nothing changed.
        if (outcome !== "applied") {
          dismiss(target);
          return;
        }
        const at = Date.now();
        setNow(at);
        set({
          status: "synced",
          at,
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(treeTruncated ? { treeTruncated: true } : {}),
        });
      } catch (error) {
        if (!controller.signal.aborted) set({ status: "error", error: setupErrorFrom(error, RESYNC_SIGN_IN_MESSAGE) });
      } finally {
        done();
        if (controllers.current.get(project.id) === controller) controllers.current.delete(project.id);
      }
    },
    [convex, convexReady, currentUser, dismiss, github, ownerId, ready],
  );

  const statusFor = (target: ResyncProjectRef) => entries[resyncKey(target, ownerId)]?.status;
  // PlayAccess is already mounted for one project and reads its status by slug.
  const statuses = Object.fromEntries(Object.values(entries)
    .filter(entry => entry.ownerId === ownerId).map(entry => [entry.slug, entry.status]));
  return { statuses, statusFor, resync, dismiss, now, ready };
}
