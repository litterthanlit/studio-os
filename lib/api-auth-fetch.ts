// Same-origin /api/ routes guarded with requireAuth read the Convex Auth JWT
// from an Authorization: Bearer header (lib/security/api-guard.ts). The
// browser's calls are plain fetch("/api/..."), so this attaches the signed-in
// user's token to them in one place instead of at every call site.

let token: string | null = null;
let installed = false;

export function setApiAuthToken(next: string | null): void {
  token = next;
  if (!installed && typeof window !== "undefined") install();
}

function isSameOriginApi(input: RequestInfo | URL): boolean {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, window.location.href);
  // A report works signed out. Even in an authenticated canvas, it must
  // never carry the account token alongside the issue category.
  if (url.pathname === "/api/feedback" || url.pathname === "/api/feedback/") return false;
  return url.origin === window.location.origin && url.pathname.startsWith("/api/");
}

function install(): void {
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (!token || !isSameOriginApi(input)) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
    return original(input, { ...init, headers });
  };
}
