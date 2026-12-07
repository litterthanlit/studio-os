/**
 * Convex wire/document field-name sanitization helpers.
 *
 * Convex forbids object field names that:
 *   - exceed 1,024 characters
 *   - start with "$" (reserved, e.g. W3C DTCG "$type" / "$value")
 *   - contain characters outside printable ASCII (0x20..0x7E)
 *
 * See convex/dist/esm/values/value.js (`validateObjectField`).
 */

const CONVEX_MAX_FIELD_LEN = 1024;
const PRINTABLE_ASCII_REGEX = /^[\x20-\x7e]*$/;

export function isConvexSafeFieldName(key: string): boolean {
  return (
    key.length <= CONVEX_MAX_FIELD_LEN &&
    !key.startsWith("$") &&
    PRINTABLE_ASCII_REGEX.test(key)
  );
}

export function sanitizeConvexFieldName(key: string): string {
  // Replace non-printable / non-ASCII chars with "_", and rewrite leading "$" to "_"
  // so keys never violate Convex's reserved-prefix or ASCII checks.
  const ascii = key.replace(/[^\x20-\x7e]/g, "_");
  const withoutLeadingDollar = ascii.replace(/^\$+/, (match) => "_".repeat(match.length));
  return withoutLeadingDollar.slice(0, CONVEX_MAX_FIELD_LEN);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively sanitizes plain-object field names so the value can be passed to Convex
 * mutations/actions without tripping Convex's field-name validator.
 *
 * Copy-on-write: returns the original reference untouched when every nested key is
 * already Convex-safe.
 */
export function sanitizeConvexValue<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false;
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const next = sanitizeConvexValue(item);
      if (next !== item) changed = true;
      out[i] = next;
    }
    return (changed ? out : value) as T;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const entries = Object.entries(value);
  const nextValues = new Array<unknown>(entries.length);
  let changed = false;
  for (let i = 0; i < entries.length; i += 1) {
    const [k, v] = entries[i]!;
    const nextV = sanitizeConvexValue(v);
    nextValues[i] = nextV;
    if (!isConvexSafeFieldName(k) || nextV !== v) {
      changed = true;
    }
  }
  if (!changed) return value;

  const out: Record<string, unknown> = {};
  const dirtyIndices: number[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const [k] = entries[i]!;
    if (isConvexSafeFieldName(k)) {
      out[k] = nextValues[i];
    } else {
      dirtyIndices.push(i);
    }
  }
  for (const idx of dirtyIndices) {
    const [k] = entries[idx]!;
    const baseKey = sanitizeConvexFieldName(k);
    let finalKey = baseKey;
    let suffix = 2;
    while (Object.prototype.hasOwnProperty.call(out, finalKey)) {
      const tag = `_${suffix}`;
      finalKey = `${baseKey.slice(0, CONVEX_MAX_FIELD_LEN - tag.length)}${tag}`;
      suffix += 1;
    }
    out[finalKey] = nextValues[idx];
  }
  return out as T;
}

/**
 * W3C DTCG token trees use reserved "$"-prefixed keys ("$type", "$value", "$description")
 * which Convex rejects on nested objects. Serialize objects to JSON strings so the full
 * W3C DTCG payload is stored losslessly inside Convex `v.any()` columns.
 */
export function serializeDtcgForConvex(dtcg: unknown): string | undefined {
  if (dtcg === undefined) return undefined;
  if (typeof dtcg === "string") return dtcg;
  return JSON.stringify(dtcg);
}
