"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth } from "convex/react";
import { CloudEditor, Notice } from "./CloudEditor";
import type { EditorProps } from "./useCloudSession";

export function Account(props: Omit<EditorProps, "token">) {
  const { isLoading } = useConvexAuth();
  const token = useAuthToken();
  if (isLoading && !token) return <Notice onExit={props.onExit}>Connecting to Studio…</Notice>;
  if (!token) {
    const params = new URLSearchParams({ projectId: props.projectId });
    if (props.sessionId) params.set("sessionId", props.sessionId);
    return <Notice onExit={props.onExit}><a href={`/auth/login?next=${encodeURIComponent("/cloud?" + params)}`}>Sign in to open this project</a></Notice>;
  }
  return <CloudEditor {...props} token={token} />;
}
