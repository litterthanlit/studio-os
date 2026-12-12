"use client";

import { ConvexAuthProvider, type TokenStorage } from "@convex-dev/auth/react";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { usePathname } from "next/navigation";
import { ReactNode, useMemo, useState } from "react";
import { ApiAuthFetch } from "@/components/api-auth-fetch";
import { ConvexUserSync } from "@/components/convex-user-sync";
import { getPublicConvexUrl } from "@/lib/convex/is-configured";

export function createMemoryTokenStorage(): TokenStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

export function isEmbedAuthRoute(pathname: string | null | undefined): boolean {
  return pathname === "/embed" || Boolean(pathname?.startsWith("/embed/"));
}

function createEmbedAuthIsolation() {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/[^A-Za-z0-9]/g, "")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return {
    storage: createMemoryTokenStorage(),
    storageNamespace: `embed${suffix}`,
  };
}

export function StudioConvexProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isEmbed = isEmbedAuthRoute(pathname);
  const convexUrl = getPublicConvexUrl();
  const client = useMemo(
    () => new ConvexReactClient(convexUrl || "https://placeholder.convex.cloud"),
    [convexUrl],
  );
  // Isolate auth storage per /embed instance so parallel project-scoped panes
  // never overwrite each other's session or clobber a main browser tab's auth.
  const [embedIsolation] = useState(createEmbedAuthIsolation);

  if (!convexUrl) {
    return <ConvexProvider client={client}>{children}</ConvexProvider>;
  }

  return (
    <ConvexAuthProvider
      client={client}
      storage={isEmbed ? embedIsolation.storage : undefined}
      storageNamespace={isEmbed ? embedIsolation.storageNamespace : undefined}
      shouldHandleCode={isEmbed ? false : undefined}
    >
      <ConvexUserSync />
      <ApiAuthFetch />
      {children}
    </ConvexAuthProvider>
  );
}
