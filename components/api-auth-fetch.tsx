"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useLayoutEffect } from "react";
import { setApiAuthToken } from "@/lib/api-auth-fetch";

/** Keeps the token that same-origin /api/ calls send in sync with the Convex Auth session. */
export function ApiAuthFetch() {
  const token = useAuthToken();
  useLayoutEffect(() => {
    setApiAuthToken(token ?? null);
  }, [token]);
  return null;
}
