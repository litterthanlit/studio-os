import { rememberResponse } from "@/lib/feedback";
import { ownerMessage, ownerResult, signIn } from "@/lib/editor/cloud/owner-errors";

export { signIn };

export class OwnerRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const ACCOUNT_WAIT = 15_000;
export const accountIssue = "Studio couldn’t check your account. Check your connection and try again.";

/** Some provider operations ignore cancellation. End our wait and discard
 * their late results even when the underlying operation cannot be stopped. */
export async function accountCheck<T>(start: (signal: AbortSignal) => Promise<T>, caller?: AbortSignal): Promise<T> {
  const stop = new AbortController();
  const signal = caller ? AbortSignal.any([caller, stop.signal]) : stop.signal;
  const timer = setTimeout(() => stop.abort(), ACCOUNT_WAIT);
  let abort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      start(signal).then(resolve, reject);
    });
  } catch {
    if (caller?.aborted) throw caller.reason;
    throw new OwnerRequestError(503, accountIssue);
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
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
  const pictures = action === "picture";
  const controller = new AbortController();
  const request = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), builds ? 240_000 : pictures ? 130_000 : action === "catalog" || action === "reach" || action === "newer" ? 60_000 : 20_000);
  try {
    const response = await fetch("/api/cloud/editor" + (pictures ? "/pictures" : ""), {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal: request,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
    rememberResponse("editor", response);
    if (response.status === 401) throw new OwnerRequestError(401, signIn);
    const data = await response.json().catch(error => {
      // Headers can arrive before the connection breaks. A failed read
      // cannot confirm a successful request or undo an explicit refusal.
      if (response.ok) throw error;
      return null;
    });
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
