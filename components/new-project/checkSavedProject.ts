import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";

type SavedProject = Pick<Doc<"projects">, "_id" | "name" | "brief" | "color">;
type Check = { ok: true; project: SavedProject } | { ok: false; retry: boolean; message: string };
const CHECK_FAILED = {
  ok: false,
  retry: true,
  message: "Studio couldn’t check this project. Check your connection and try again.",
} as const;

/** A slug can be reused while a saved project waits for an explicit Open. */
export async function checkSavedProject(
  convex: ConvexReactClient,
  slug: string,
  expectedId: string | null,
  signal: AbortSignal,
): Promise<Check> {
  if (signal.aborted) return CHECK_FAILED;
  const { promise: stopped, resolve } = Promise.withResolvers<undefined>();
  const stop = () => resolve(undefined);
  signal.addEventListener("abort", stop);
  const timer = window.setTimeout(stop, 15_000);
  try {
    const project = await Promise.race([convex.query(api.projects.getBySlug, { slug }), stopped]);
    if (project === undefined) return CHECK_FAILED;
    if (!project || project._id !== expectedId) {
      return { ok: false, retry: false, message: "This project is no longer available. Choose Exit and check your projects." };
    }
    return { ok: true, project };
  } catch {
    return CHECK_FAILED;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
