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
const MAX_SANITIZE_DEPTH = 64;
const PRINTABLE_ASCII_REGEX = /^[\x20-\x7e]*$/;
const OMIT_VALUE = Symbol("OMIT_CONVEX_VALUE");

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
  return proto === Object.prototype || proto === null || proto?.constructor?.name === "Object";
}

function defineOwnDataProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function sanitizeEntriesToPlainObject(
  entries: ReadonlyArray<readonly [string, unknown]>,
  ancestors: Set<object>,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const dirty: Array<{ key: string; value: unknown }> = [];

  for (let i = 0; i < entries.length; i += 1) {
    const [k, rawV] = entries[i]!;
    if (rawV === undefined) continue;
    const nextV = sanitizeInternal(rawV, ancestors, depth + 1);
    if (nextV === OMIT_VALUE || nextV === undefined) continue;
    if (isConvexSafeFieldName(k)) {
      defineOwnDataProperty(out, k, nextV);
    } else {
      dirty.push({ key: k, value: nextV });
    }
  }

  for (const { key, value } of dirty) {
    const baseKey = sanitizeConvexFieldName(key);
    let finalKey = baseKey;
    let suffix = 2;
    while (Object.prototype.hasOwnProperty.call(out, finalKey)) {
      const tag = `_${suffix}`;
      finalKey = `${baseKey.slice(0, CONVEX_MAX_FIELD_LEN - tag.length)}${tag}`;
      suffix += 1;
    }
    defineOwnDataProperty(out, finalKey, value);
  }

  return out;
}

function sanitizeInternal(value: unknown, ancestors: Set<object>, depth: number): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return OMIT_VALUE;
  }

  // At this point typeof value === "object" && value !== null.
  const obj = value as object;
  if (ancestors.has(obj) || depth >= MAX_SANITIZE_DEPTH) {
    return null;
  }

  if (obj instanceof Date) {
    return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  }
  if (obj instanceof RegExp) {
    return obj.toString();
  }
  if (obj instanceof ArrayBuffer) {
    return obj;
  }
  if (ArrayBuffer.isView(obj)) {
    return Array.from(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength));
  }
  if (obj instanceof String || obj instanceof Number || obj instanceof Boolean) {
    return sanitizeInternal(obj.valueOf(), ancestors, depth + 1);
  }

  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      let changed = false;
      const out = new Array<unknown>(obj.length);
      for (let i = 0; i < obj.length; i += 1) {
        if (!(i in obj)) {
          changed = true;
          out[i] = null;
          continue;
        }
        const item = obj[i];
        if (item === undefined) {
          changed = true;
          out[i] = null;
          continue;
        }
        const rawNext = sanitizeInternal(item, ancestors, depth + 1);
        const next = rawNext === OMIT_VALUE || rawNext === undefined ? null : rawNext;
        if (next !== item) changed = true;
        out[i] = next;
      }
      return changed ? out : obj;
    }

    if (obj instanceof Set) {
      const out: unknown[] = [];
      for (const item of obj) {
        const rawNext = item === undefined ? null : sanitizeInternal(item, ancestors, depth + 1);
        out.push(rawNext === OMIT_VALUE || rawNext === undefined ? null : rawNext);
      }
      return out;
    }

    if (obj instanceof Map) {
      const pairs: Array<readonly [string, unknown]> = [];
      for (const [k, v] of obj.entries()) {
        pairs.push([String(k), v]);
      }
      return sanitizeEntriesToPlainObject(pairs, ancestors, depth);
    }

    if (obj instanceof Error) {
      const errorEntries: Array<readonly [string, unknown]> = [
        ["name", obj.name],
        ["message", obj.message],
      ];
      if ("cause" in obj && (obj as { cause?: unknown }).cause !== undefined) {
        errorEntries.push(["cause", (obj as { cause?: unknown }).cause]);
      }
      return sanitizeEntriesToPlainObject(errorEntries, ancestors, depth);
    }

    if (isPlainObject(obj)) {
      const entries = Object.entries(obj);
      const nextValues = new Array<unknown>(entries.length);
      let changed = false;
      for (let i = 0; i < entries.length; i += 1) {
        const [k, v] = entries[i]!;
        if (v === undefined) {
          nextValues[i] = OMIT_VALUE;
          if (!isConvexSafeFieldName(k)) {
            changed = true;
          }
          continue;
        }
        const nextV = sanitizeInternal(v, ancestors, depth + 1);
        nextValues[i] = nextV;
        if (!isConvexSafeFieldName(k) || nextV !== v || nextV === OMIT_VALUE || nextV === undefined) {
          changed = true;
        }
      }
      if (!changed) return obj;

      const out: Record<string, unknown> = {};
      const dirtyIndices: number[] = [];
      for (let i = 0; i < entries.length; i += 1) {
        const [k] = entries[i]!;
        const nextV = nextValues[i];
        if (nextV === OMIT_VALUE || nextV === undefined) continue;
        if (isConvexSafeFieldName(k)) {
          defineOwnDataProperty(out, k, nextV);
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
        defineOwnDataProperty(out, finalKey, nextValues[idx]);
      }
      return out;
    }

    // Non-plain object (e.g. URL or custom class instance): prefer toJSON() when available,
    // otherwise fall back to own enumerable properties.
    const maybeToJson = (obj as { toJSON?: unknown }).toJSON;
    if (typeof maybeToJson === "function") {
      try {
        const jsonValue = maybeToJson.call(obj);
        if (jsonValue !== obj) {
          return sanitizeInternal(jsonValue, ancestors, depth + 1);
        }
      } catch {
        // Fall through to own enumerable properties.
      }
    }

    return sanitizeEntriesToPlainObject(Object.entries(obj), ancestors, depth);
  } finally {
    ancestors.delete(obj);
  }
}

/**
 * Recursively sanitizes values so they can be passed to Convex mutations/actions without
 * tripping Convex's wire validator (`convexToJson`).
 *
 * Handles:
 *   - Reserved "$"-prefixed, >1024-char, and non-printable/non-ASCII object field names
 *   - `undefined` / sparse elements inside arrays (normalized to `null`)
 *   - Non-finite numbers (`NaN`, `Infinity`, `-Infinity` -> `null`; `-0` -> `0`) and `bigint` (-> string)
 *   - Non-plain objects (`Date`, `Set`, `Map`, `RegExp`, `Error`, TypedArrays, custom instances)
 *   - Functions / symbols (dropped from objects, `null` in arrays / top-level)
 *   - Circular references (broken safely with `null` while preserving shared DAG references)
 *
 * Copy-on-write: returns the original reference untouched when every nested key and value
 * is already Convex-safe.
 */
export function sanitizeConvexValue<T>(value: T): T {
  const result = sanitizeInternal(value, new Set<object>(), 0);
  return (result === OMIT_VALUE ? null : result) as T;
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
