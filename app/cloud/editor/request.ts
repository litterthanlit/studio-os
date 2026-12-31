import { ownerMessage, ownerResult, signIn } from "@/lib/editor/cloud/owner-errors";

export { signIn };

export class OwnerRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Covers errors before the request, such as an unsuccessful session refresh. */
export function ownerReason(error: unknown, action?: string) {
  if (error instanceof OwnerRequestError) return error.message;
  if (error instanceof TypeError) return "Connection lost. Check your connection and try again.";
  return ownerMessage(error instanceof Error ? error.message : undefined, 0, action);
}

/** One attempt only. The owner can refresh a rejected token before resending. */
export async function ownerRequest(body: object, token: string | null | undefined, signal?: AbortSignal) {
  if (!token) throw new OwnerRequestError(401, signIn);
  // A build has its own sandbox deadline. Bound stalled reads and saves too,
  // so a disconnected request cannot hold the only sync slot indefinitely.
  const { action, again } = body as { action?: string; again?: boolean };
  const builds = action === "build" || action === "keep" || action === "draw" || again;
  const controller = new AbortController();
  const request = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), builds ? 240_000 : action === "catalog" || action === "reach" ? 60_000 : 20_000);
  try {
    const response = await fetch("/api/cloud/editor", {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal: request,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
    if (response.status === 401) throw new OwnerRequestError(401, signIn);
    const data = await response.json().catch(() => null);
    request.throwIfAborted();
    if (!response.ok || !data || typeof data !== "object" || Array.isArray(data))
      throw new OwnerRequestError(response.status, ownerMessage(data?.error, response.status, action));
    return ownerResult(action, data);
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (controller.signal.aborted) throw new OwnerRequestError(0, ownerMessage(undefined, 504));
    if (error instanceof OwnerRequestError) throw error;
    throw new OwnerRequestError(0, ownerReason(error, action));
  } finally { clearTimeout(timer); }
}
