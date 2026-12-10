/**
 * Structured ConvexError code extraction with legacy Error.message fallback.
 *
 * Production Convex redacts plain `Error.message` to `"Server Error"`, while
 * `ConvexError` preserves its structured `data` payload across the wire.
 * These helpers inspect `err.data` first (`err.data.code` or string `err.data`)
 * and fall back to `err.message` matching for backwards compatibility before
 * `npx convex deploy`.
 */

const EXACT_CODE_RE = /^\s*([A-Z][A-Z0-9_]{2,})\s*$/;
const UNCAUGHT_JSON_CODE_RE =
  /Uncaught\s+(?:Convex)?Error:\s*\{\s*"code"\s*:\s*"([A-Z][A-Z0-9_]{2,})"/;
const UNCAUGHT_PLAIN_CODE_RE =
  /Uncaught\s+(?:Convex)?Error:\s*([A-Z][A-Z0-9_]{2,})\b/;

function extractMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string") return msg;
  }
  return "";
}

function extractStructuredCode(err: unknown, depth = 0): string | null {
  if (!err || typeof err !== "object" || depth > 2) return null;

  if ("data" in err) {
    const data = (err as { data?: unknown }).data;
    if (typeof data === "string") {
      const trimmed = data.trim();
      if (trimmed.length > 0) return trimmed;
    } else if (data && typeof data === "object" && "code" in data) {
      const code = (data as { code?: unknown }).code;
      if (typeof code === "string") {
        const trimmed = code.trim();
        if (trimmed.length > 0) return trimmed;
      }
    }
  }

  if ("cause" in err && (err as { cause?: unknown }).cause !== undefined) {
    return extractStructuredCode((err as { cause?: unknown }).cause, depth + 1);
  }

  return null;
}

/**
 * Extracts an application error code from a `ConvexError` (via `err.data.code`
 * or string `err.data`) or falls back to parsing legacy `Error.message` codes.
 * Returns `null` when no code is present (e.g. a redacted `"Server Error"`).
 */
export function getConvexErrorCode(err: unknown): string | null {
  const structured = extractStructuredCode(err);
  if (structured) return structured;

  const message = extractMessage(err);
  if (!message) return null;

  const exact = message.match(EXACT_CODE_RE);
  if (exact?.[1]) return exact[1];

  const uncaughtJson = message.match(UNCAUGHT_JSON_CODE_RE);
  if (uncaughtJson?.[1]) return uncaughtJson[1];

  const uncaughtPlain = message.match(UNCAUGHT_PLAIN_CODE_RE);
  if (uncaughtPlain?.[1]) return uncaughtPlain[1];

  return null;
}

/**
 * Checks whether an error matches any of the given Convex error codes.
 * Checks structured `ConvexError` data first (`err.data.code` or string
 * `err.data`), and falls back to `err.message` substring matching for
 * backwards compatibility with legacy plain `Error` throws before deploy.
 */
export function isConvexErrorCode(err: unknown, ...codes: string[]): boolean {
  if (codes.length === 0) return false;

  const structured = extractStructuredCode(err);
  if (structured) {
    return codes.includes(structured);
  }

  const parsedCode = getConvexErrorCode(err);
  if (parsedCode && codes.includes(parsedCode)) {
    return true;
  }

  const message = extractMessage(err);
  if (!message) return false;

  return codes.some((code) => code.length > 0 && message.includes(code));
}

/**
 * Returns true only when Convex rejects a call because the target function is not
 * yet deployed on the backend (pre-deploy skew). Always returns false for
 * application-level `ConvexError` codes (`PROJECT_NOT_FOUND`, `PROJECT_FORBIDDEN`,
 * `UNAUTHENTICATED`, `UNAUTHORIZED`, etc.).
 */
export function isMissingConvexFunctionError(err: unknown): boolean {
  if (getConvexErrorCode(err)) return false;
  const message = extractMessage(err);
  if (!message) return false;
  return /Could not find public function|FunctionNotFound|No function found|Cannot find function/i.test(
    message,
  );
}
