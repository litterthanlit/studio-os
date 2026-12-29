"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth, useQuery } from "convex/react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { api } from "@/convex/_generated/api";
import { Workshop, Status } from "./Workshop";
import { ownerRequest } from "./request";

export function Owner({ query }: { query: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const token = useAuthToken();
  const user = useQuery(api.users.current, isAuthenticated ? {} : "skip");
  // A token refresh should not restart the frame or lose an in-flight edit.
  const ownerId = user?._id;
  const auth = useRef({ token, ownerId });
  useLayoutEffect(() => { auth.current = { token, ownerId }; }, [token, ownerId]);
  const post = useCallback((body: object) =>
    ownerRequest(body, auth.current.ownerId === ownerId ? auth.current.token : null), [ownerId]);
  // The consent URL is replaced after building. A sign-in round trip must
  // resume the saved design even if the original server props still say "file".
  const resume = typeof window === "undefined" ? query : window.location.search.slice(1);
  if (isLoading || (isAuthenticated && user === undefined)) return <Status>Connecting to Studio…</Status>;
  if (!token || !user) return <Status>
    <a href={"/auth/login?next=" + encodeURIComponent("/cloud/editor?" + resume)}>Sign in to open Studio</a>
  </Status>;
  return <Workshop key={JSON.stringify([user._id, query])} ownerId={user._id} query={resume} post={post} />;
}
