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
  status?: "idle" | "pending" | "ready" | "blocked";
  code?: string;
  error?: string;
  phase?: string;
  baseSha?: string;
  repoKey?: string;
  rootPath?: string;
  installationId?: number | null;
  statusAction?: string;
  retryAfterMs?: number;
  retryable?: boolean;
  preparation?: { approximateTheme?: ApproximateTheme };
  decisionId?: string;
  workspaceFiles?: Array<{ path: string; content: string }>;
  html?: string;
};

const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i;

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

function buildStatusPayload(input: Record<string, unknown>): string {
  const statusBody: Record<string, unknown> = { action: "preparation_status" };
  for (const field of [
    "projectId",
    "repoKey",
    "baseSha",
    "rootPath",
    "packageRoot",
    "installationId",
    "modulePath",
    "exportName",
  ]) {
    if (input[field] !== undefined) statusBody[field] = input[field];
  }
  return JSON.stringify(statusBody);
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
  // Reserve room for the first retry and the pinned identity returned by a cold open.
  const input: Record<string, unknown> = { ...body };
  delete input.retryPreparation;
  const encoder = new TextEncoder();
  const maxBytes = 128 * 1024; // API_LIMITS.compositionRequestBytes (server-only module).
  const retryPayload = () => JSON.stringify({ ...input, retryPreparation: true });
  const exceedsLimit = () =>
    encoder.encode(
      JSON.stringify({
        ...input,
        baseSha:
          typeof input.baseSha === "string" && input.baseSha !== "HEAD"
            ? input.baseSha
            : "0".repeat(40),
        ...(input.repoKey === undefined ? { repoKey: "o".repeat(40) + "/" + "r".repeat(60) } : {}),
        ...(input.rootPath === undefined ? { rootPath: "p".repeat(64) } : {}),
        ...(input.installationId === undefined ? { installationId: 9007199254740991 } : {}),
        retryPreparation: true,
      }),
    ).byteLength > maxBytes;
  if (exceedsLimit()) {
    delete input.files;
    delete input.repoFiles;
    if (exceedsLimit()) {
      throw new PreparationError("This component request exceeds Studio’s size limit.", false);
    }
  }
  let payload = JSON.stringify(input);
  let passiveStatus = false;

  const pinOrVerifyIdentity = (result: ComponentResponse | null) => {
    const sha = result?.baseSha;
    if (typeof sha !== "string" || !SHA_RE.test(sha)) {
      throw new PreparationError(
        "Missing or invalid prepared revision. Reopen this component.",
        false,
      );
    }
    if (!input.baseSha || input.baseSha === "HEAD") {
      input.baseSha = sha;
    } else if (input.baseSha !== sha) {
      throw new PreparationError("The linked revision changed. Reopen this component.", false);
    }

    if (result?.repoKey !== undefined) {
      if (typeof result.repoKey !== "string" || !REPO_RE.test(result.repoKey)) {
        throw new PreparationError(
          "Missing or invalid prepared repository. Reopen this component.",
          false,
        );
      }
      if (input.repoKey === undefined || input.repoKey === "") {
        input.repoKey = result.repoKey;
      } else if (input.repoKey !== result.repoKey) {
        throw new PreparationError("The linked repository changed. Reopen this component.", false);
      }
    }

    if (result?.rootPath !== undefined) {
      if (typeof result.rootPath !== "string") {
        throw new PreparationError(
          "Missing or invalid prepared repository root. Reopen this component.",
          false,
        );
      }
      if (input.rootPath === undefined) {
        input.rootPath = result.rootPath;
      } else if (input.rootPath !== result.rootPath) {
        throw new PreparationError(
          "The linked repository root changed. Reopen this component.",
          false,
        );
      }
    }

    if (result?.installationId !== undefined) {
      const validInstall =
        result.installationId === null ||
        (typeof result.installationId === "number" && Number.isSafeInteger(result.installationId));
      if (!validInstall) {
        throw new PreparationError(
          "Missing or invalid prepared GitHub installation. Reopen this component.",
          false,
        );
      }
      if (input.installationId === undefined) {
        input.installationId = result.installationId;
      } else if (input.installationId !== result.installationId) {
        throw new PreparationError(
          "The linked GitHub installation changed. Reopen this component.",
          false,
        );
      }
    }

    payload = JSON.stringify(input);
  };

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 240_000);
  const lifetime = AbortSignal.any([signal, timeout.signal]);
  try {
    for (let polls = 0; ; polls++) {
      lifetime.throwIfAborted();
      const targetUrl = passiveStatus ? "/api/agent/components" : path;
      // A retry starts a new attempt once. Passive polls use read-only preparation_status
      // when supported so progress checks can never start a second build or create a decision.
      const reqBody = passiveStatus
        ? buildStatusPayload(input)
        : polls === 0 && retry
          ? retryPayload()
          : payload;
      const response = await fetch(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: lifetime,
        body: reqBody,
      });
      const result = (await response.json().catch(() => null)) as ComponentResponse | null;
      lifetime.throwIfAborted();

      if (passiveStatus) {
        if (
          (response.status === 200 && result?.ok && result.status === "pending") ||
          (response.status === 202 && result?.code === "COMPONENT_PREPARING")
        ) {
          pinOrVerifyIdentity(result);
          const phase = preparationPhase(result?.phase);
          onProgress(phase ? preparationPhases[phase] : "Preparing the component…");
          await pause(preparationDelay(result?.retryAfterMs, polls), lifetime);
          continue;
        }
        if (response.status === 200 && result?.ok && result.status === "ready") {
          pinOrVerifyIdentity(result);
          // Preparation is ready: complete the original pinned open or preview once.
          passiveStatus = false;
          continue;
        }
        if (response.status === 200 && result?.ok && result.status === "idle") {
          throw new PreparationError(
            "Preparation timed out before completing. Retry to start a new isolated build.",
            true,
          );
        }
        throw new PreparationError(
          result?.error || `Studio could not prepare the component (HTTP ${response.status}).`,
          result?.retryable !== false,
        );
      }

      if (response.status === 202 && result?.code === "COMPONENT_PREPARING") {
        // With no local file hint the drawer can start unpinned. Pin the first pending
        // identity so a re-sync or relink invalidates the open instead of starting another build.
        pinOrVerifyIdentity(result);
        if (result.statusAction === "preparation_status") {
          passiveStatus = true;
        }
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
