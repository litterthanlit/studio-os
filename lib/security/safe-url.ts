// lib/security/safe-url.ts
// Scheme allowlists for addresses that end up in exported or rendered HTML.
// No imports: this file is used by client and server code.

/** Browsers ignore control characters and whitespace inside a scheme, so remove them before testing. */
function withoutControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code > 32 && code !== 127) out += ch;
  }
  return out;
}

function scheme(value: string): string | null {
  const match = withoutControlChars(value).match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * True for a protocol-relative address. Browsers read `\` as `/` and drop tabs and newlines,
 * so `//x`, `/\x`, `\\x` and `/<tab>/x` all leave the site; any leading `\` is refused too.
 */
function isProtocolRelative(value: string): boolean {
  const compact = withoutControlChars(value);
  return compact.startsWith("\\") || /^\/[\\/]/.test(compact);
}

/** A link target safe to write into `href`, or null. Relative paths and fragments pass. */
export function safeLinkHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const found = scheme(trimmed);
  if (found === null) return isProtocolRelative(trimmed) ? null : trimmed;
  return found === "http" || found === "https" || found === "mailto" || found === "tel" ? trimmed : null;
}

/** An image address safe to write into `src`, or "". */
export function safeImageSrc(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  const found = scheme(trimmed);
  if (found === null) return isProtocolRelative(trimmed) ? "" : trimmed;
  if (found === "http" || found === "https" || found === "blob") return trimmed;
  return found === "data" && /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(trimmed) ? trimmed : "";
}

/**
 * A node id turned into a class name that cannot leave an attribute or a style block.
 * Injective: `[A-Za-z0-9-]` stays as is and every other character, `_` included, becomes
 * `_<hex code point>_`, so `a.b` (`a_2e_b`) and `a_b` (`a_5f_b`) never share a class.
 * Non-string ids are coerced, never thrown on.
 */
export function safeClassToken(id: unknown): string {
  let out = "";
  for (const ch of String(id ?? "")) {
    out += /^[A-Za-z0-9-]$/.test(ch) ? ch : `_${ch.codePointAt(0)!.toString(16)}_`;
  }
  return out;
}
