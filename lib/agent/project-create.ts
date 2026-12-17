/** Shared by the HTTP boundary and Convex, which also accepts authenticated JWTs. */
export function parseAgentProjectInput(name: unknown, requestId: unknown) {
  if (
    typeof name !== "string" || !name.trim() || name.trim().length > 100 ||
    /\p{Cc}/u.test(name.trim()) ||
    typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)
  ) return null;
  return { name: name.trim(), requestId };
}
