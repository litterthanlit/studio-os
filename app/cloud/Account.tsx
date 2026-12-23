"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth } from "convex/react";
import { CloudEditor, Notice } from "./CloudEditor";

export function Account(props: { projectId: string; sessionId?: string }) {
  const { isLoading } = useConvexAuth();
  const token = useAuthToken();
  if (isLoading) return <Notice>Connecting to Studio…</Notice>;
  if (!token) {
    const params = new URLSearchParams({ projectId: props.projectId });
    if (props.sessionId) params.set("sessionId", props.sessionId);
    return <Notice><a href={`/auth/login?next=${encodeURIComponent("/cloud?" + params)}`}>Sign in to open this project</a></Notice>;
  }
  return <CloudEditor {...props} token={token} />;
}
