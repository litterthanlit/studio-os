/** The browser always sends its current owner token. Never retry a mutation here. */
export const signIn = "Sign in again to continue.";

export async function ownerRequest(body: object, token: string | null | undefined) {
  if (!token) throw new Error(signIn);
  // A build has its own sandbox deadline. Bound stalled reads and saves too,
  // so a disconnected request cannot hold the only sync slot indefinitely.
  const { action, again } = body as { action?: string; again?: boolean };
  const builds = action === "build" || action === "keep" || again;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), builds ? 240_000 : action === "catalog" ? 60_000 : 20_000);
  try {
    const response = await fetch("/api/cloud/editor", {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
    if (response.status === 401) throw new Error(signIn);
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error ?? "Studio couldn’t reach the workspace. Try again.");
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Studio took too long to respond. Try again.");
    if (error instanceof TypeError) throw new Error("Connection lost. Check your connection and try again.");
    throw error;
  } finally { clearTimeout(timer); }
}
