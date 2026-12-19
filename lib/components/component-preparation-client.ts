/** Shared by the drawer and MCP. A pending response has no durable decision yet. */
export const preparationPhases = {
  fetching: "Fetching the linked revision…",
  discovering: "Finding the component and its imports…",
  downloading: "Preparing locked dependencies…",
  building: "Building the isolated preview…",
};

export type PreparationPhase = keyof typeof preparationPhases;

export function preparationPhase(value: unknown): PreparationPhase | null {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(preparationPhases, value)
    ? (value as PreparationPhase)
    : null;
}

// Keep long builds below the per-hour route limits, even when the server
// suggests a short delay. Never leave a drawer polling indefinitely.
export function preparationDelay(ms: unknown, polls = 0): number {
  const suggested = typeof ms === "number" && Number.isFinite(ms) ? ms : 5000;
  return Math.min(20_000, Math.max(polls < 4 ? 4000 : 12_000, suggested));
}

export type ApproximateTheme = { missing: string; inferred: string };

type ComponentResponse = {
  ok?: boolean;
  code?: string;
  error?: string;
  phase?: string;
  retryAfterMs?: number;
  retryable?: boolean;
  preparation?: { approximateTheme?: ApproximateTheme };
  decisionId?: string;
  workspaceFiles?: Array<{ path: string; content: string }>;
  html?: string;
};

export class PreparationError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function requestComponent(
  path: "/api/agent/components" | "/api/agent/components/preview",
  body: Record<string, unknown>,
  {
    signal,
    onProgress,
    retry = false,
  }: {
    signal: AbortSignal;
    onProgress: (note: string) => void;
    retry?: boolean;
  },
): Promise<ComponentResponse> {
  // The host can resolve pinned files without the local source fallback.
  // Reserve space for a single explicit retry so every poll has the same body.
  const input = { ...body };
  delete input.retryPreparation;
  const encoder = new TextEncoder();
  const maxBytes = 128 * 1024; // API_LIMITS.compositionRequestBytes (server-only module).
  const retryPayload = () => JSON.stringify({ ...input, retryPreparation: true });
  if (encoder.encode(retryPayload()).byteLength > maxBytes) {
    delete input.files;
    delete input.repoFiles;
    if (encoder.encode(retryPayload()).byteLength > maxBytes) {
      throw new PreparationError("This component request exceeds Studio’s size limit.", false);
    }
  }
  const payload = JSON.stringify(input);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 240_000);
  const lifetime = AbortSignal.any([signal, timeout.signal]);
  try {
    for (let polls = 0; ; polls++) {
      lifetime.throwIfAborted();
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: lifetime,
        // A retry starts a new attempt once. Subsequent requests only resume it.
        body: polls === 0 && retry ? retryPayload() : payload,
      });
      const result = (await response.json().catch(() => null)) as ComponentResponse | null;
      lifetime.throwIfAborted();
      if (response.status === 202 && result?.code === "COMPONENT_PREPARING") {
        const phase = preparationPhase(result.phase);
        onProgress(phase ? preparationPhases[phase] : "Preparing the component…");
        await pause(preparationDelay(result.retryAfterMs, polls), lifetime);
        continue;
      }
      if (!response.ok || response.status === 202 || !result?.ok) {
        throw new PreparationError(
          result?.error || `Studio could not prepare the component (HTTP ${response.status}).`,
          result?.retryable !== false,
        );
      }
      return result;
    }
  } catch (error) {
    if (timeout.signal.aborted) {
      throw new PreparationError(
        "Preparation is taking longer than expected. Retry to check progress.",
        true,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
