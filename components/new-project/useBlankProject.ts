"use client";

import * as React from "react";
import { useConvex, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { isConvexErrorCode } from "@/lib/convex/convex-error";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import type { createBlankProjectWithUniqueSlug } from "./ExistingRepoView";
import { checkSavedProject, stillAvailable, UNAVAILABLE, type ActiveProjects } from "./checkSavedProject";

type Upsert = Parameters<typeof createBlankProjectWithUniqueSlug>[0]["upsert"];
type SavedBlank = {
  slug: string;
  convexProjectId: string;
  open: (current?: Pick<Doc<"projects">, "name" | "brief" | "color">) => void;
};
type Step = "idle" | "creating" | "checking" | { label: "Check save" | "Open project"; message: string; run: () => void };
const SAVE_WAIT_MS = 30_000;
const ACCOUNT_CHANGED = "Your Studio account changed. Start the project again.";

function createError(error: unknown) {
  if (isConvexErrorCode(error, "PROJECT_OWNER_CHANGED")) return ACCOUNT_CHANGED;
  if (isConvexErrorCode(error, "UNAUTHENTICATED", "UNAUTHORIZED")) return SIGN_IN_MESSAGE;
  return "Studio couldn’t create this project. Check your connection and try again.";
}

/** Each slug attempt must have the same owner, even if the live client reauthenticates. */
export function useBlankProject(ownerId: Id<"users"> | undefined, activeProjects: ActiveProjects) {
  const convex = useConvex();
  const storeCurrent = useMutation(api.users.storeCurrent);
  const writeProject = useMutation(api.projects.upsertBySlug);
  const active = React.useRef<AbortController | null>(null);
  const [step, setStep] = React.useState<Step>("idle");
  const [formError, setFormError] = React.useState<string | null>(null);
  React.useLayoutEffect(() => () => active.current?.abort(), [ownerId]);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setStep("idle");
    setFormError(null);
  }

  async function create(submit: (upsert: Upsert) => Promise<SavedBlank>) {
    if (!ownerId || active.current) return;
    const request = new AbortController();
    const { signal } = request;
    active.current = request;
    let submitted = false;
    let late = false;
    let ready = false;
    let timer: number | undefined;
    const stop = () => window.clearTimeout(timer);
    function check() {
      if (active.current !== request || signal.aborted || ready) return;
      stop();
      setStep(late ? "checking" : "creating");
      timer = window.setTimeout(() => {
        if (!submitted) {
          cancel();
          setFormError("Studio couldn’t start saving your project. Check your connection and try again.");
          return;
        }
        // A queued mutation can still finish. Check it without sending a second one.
        late = true;
        setStep({
          label: "Check save",
          message: "Studio hasn’t confirmed the save yet. Check your connection, then choose Check save. This won’t create another project.",
          run: check,
        });
      }, SAVE_WAIT_MS);
    }
    signal.addEventListener("abort", stop);
    check();
    try {
      const signedIn = await storeCurrent({});
      if (signal.aborted) return;
      if (signedIn !== ownerId) {
        setFormError(ACCOUNT_CHANGED);
        return;
      }
      const { slug, convexProjectId, open } = await submit(args => {
        signal.throwIfAborted();
        submitted = true;
        return writeProject({ ...args, expectedOwnerId: ownerId });
      });
      if (signal.aborted) return;
      if (!stillAvailable(ownerId, slug, convexProjectId, activeProjects)) {
        setFormError(UNAVAILABLE.message);
        return;
      }
      if (!late) return open();
      ready = true;
      let checking = false;
      async function openSaved() {
        if (checking || active.current !== request || signal.aborted) return;
        checking = true;
        setStep("checking");
        const result = await checkSavedProject(convex, slug, convexProjectId, signal, ownerId, activeProjects);
        if (signal.aborted) return;
        checking = false;
        if (result.ok) {
          active.current = null;
          open(result.project);
        } else if (result.retry) {
          setStep({ label: "Open project", message: result.message, run: openSaved });
        } else {
          cancel();
          setFormError(result.message);
        }
      }
      setStep({ label: "Open project", message: "Your project is saved. Open it when you’re ready.", run: openSaved });
    } catch (error) {
      if (!signal.aborted) setFormError(createError(error));
    } finally {
      stop();
      signal.removeEventListener("abort", stop);
      if (!ready && active.current === request) {
        active.current = null;
        if (!signal.aborted) setStep("idle");
      }
    }
  }

  const action = typeof step === "object" ? step : null;
  const creating = step === "creating" || step === "checking";
  const label = action?.label ?? (step === "checking" ? "Checking…" : creating ? "Creating…" : "Create");
  return { create, cancel, creating, locked: step !== "idle", action, label, formError, setFormError };
}
