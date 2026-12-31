"use client";

import * as React from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isConvexErrorCode } from "@/lib/convex/convex-error";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import type { createBlankProjectWithUniqueSlug } from "./ExistingRepoView";

type Upsert = Parameters<typeof createBlankProjectWithUniqueSlug>[0]["upsert"];
const ACCOUNT_CHANGED = "Your Studio account changed. Start the project again.";

function createError(error: unknown) {
  if (isConvexErrorCode(error, "PROJECT_OWNER_CHANGED")) return ACCOUNT_CHANGED;
  if (isConvexErrorCode(error, "UNAUTHENTICATED", "UNAUTHORIZED")) return SIGN_IN_MESSAGE;
  return "Studio couldn’t create this project. Check your connection and try again.";
}

/** Each slug attempt must have the same owner, even if the live client reauthenticates. */
export function useBlankProject(ownerId?: Id<"users">) {
  const storeCurrent = useMutation(api.users.storeCurrent);
  const writeProject = useMutation(api.projects.upsertBySlug);
  const active = React.useRef<AbortController | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  React.useLayoutEffect(() => () => active.current?.abort(), [ownerId]);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setCreating(false);
    setFormError(null);
  }

  async function create(submit: (upsert: Upsert, signal: AbortSignal) => Promise<void>) {
    if (!ownerId || active.current) return;
    const request = new AbortController();
    const { signal } = request;
    active.current = request;
    setCreating(true);
    try {
      const signedIn = await storeCurrent({});
      if (signal.aborted) return;
      if (signedIn !== ownerId) {
        setFormError(ACCOUNT_CHANGED);
        return;
      }
      await submit(args => {
        signal.throwIfAborted();
        return writeProject({ ...args, expectedOwnerId: ownerId });
      }, signal);
    } catch (error) {
      if (!signal.aborted) setFormError(createError(error));
    } finally {
      if (active.current === request) {
        active.current = null;
        if (!signal.aborted) setCreating(false);
      }
    }
  }

  return { create, cancel, creating, formError, setFormError };
}
