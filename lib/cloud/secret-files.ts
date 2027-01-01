import { likelySecretPath, sampleEnv } from "../repo/repo-file-filter";
import type { RenderInput } from "./types";

const credentialField = /(?:^|[._-])(?:private[_-]?key|client[_-]?secret|api[_-]?key|(?:aws[_-]?)?secret(?:[_-]?access)?[_-]?key|password|(?:refresh|access|auth)?[_-]?token|secret)$/i;
const keyPrefix = /^(?:(?:sk|rk)_(?:live|test)_|gh[pousr]_|github_pat_|sk-(?:proj|ant)-|xox[baprs]-)\S+/;

// Field names alone commonly describe labels, npm dependencies and API schemas.
function credential(key: string, value: string) {
  // Provider prefixes are meaningful even in an array or under an unrelated name.
  if (keyPrefix.test(value.trimStart())) return true;
  if (key === "type" && /^service[_-]account$/i.test(value)) return true;
  const field = key.replace(/([a-z\d])([A-Z])/g, "$1_$2");
  if (!credentialField.test(field) || value.length < 8 || /\s/.test(value)) return false;
  // A file path, a dotted design token or an npm alias points to another value.
  // A slash alone isn't enough to identify a path in an opaque key.
  if (/^(?:[a-z]:|~|\.{1,2})?[\\/][\w.\\/-]+$/i.test(value) ||
      /^(?:[\w.-]+[\\/])+[\w.-]+\.[\w-]+$/.test(value) ||
      /^[a-z][a-z\d_-]*(?:[./\\][a-z\d_-]+)+$/.test(value) ||
      /^npm:(?:@[\w.-]+\/)?[\w.-]+(?:@\S+)?$/.test(value)) return false;
  if (/^[~^<>=]*v?\d+(?:\.[\dx*]+){1,3}(?:[-+][\w.+-]+)?$/i.test(value) ||
      /^(?:\$\{|\{\{|<|\*+$|x+$|undefined$|changeme$|redacted$|placeholder$)/i.test(value) ||
      value.replace(/[-_]/g, "").toLowerCase() === key.replace(/[-_]/g, "").toLowerCase()) return false;
  // Hyphens and periods are common in translated labels and autocomplete names.
  return /[a-z]/i.test(value) && (value.length >= 20 || /[\d+/=_!@#$%&*?]/.test(value));
}

function structuredSecret(root: unknown) {
  // Iterative traversal also handles deeply nested data from untrusted repos.
  const pending = [root];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object") continue;
    for (const [key, value] of Object.entries(item)) {
      if (typeof value === "string" && credential(key, value)) return true;
      if (value && typeof value === "object") pending.push(value);
    }
  }
  return false;
}

/** Sample settings are usually made up. One that reads like a real key is still worth a warning. */
const madeUp = (value: string) => value.length < 16 || !/\d/.test(value) ||
  /your|example|sample|placeholder|change|replace|insert|here|dummy|fake|xxx|\.{3}|[<>*]|1234|abc/i.test(value);

/** Recognize renamed service accounts and credential files without logging
 * their contents. An assignment inside a JSON string isn't a config field. */
export function likelySecretContent(path: string, value: Uint8Array) {
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.includes("PRIVATE KEY-----") && /-----BEGIN (?:[\w-]+ )*PRIVATE KEY-----/.test(bytes.toString())) return true;
  let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (start < bytes.length && bytes[start] <= 32) start++;
  const json = bytes[start] === 123 || bytes[start] === 91;
  const passwords = /(?:^|\/)passwords?\.txt$/i.test(path), sample = sampleEnv(path);
  if (!json && !passwords && !sample && !/\.(?:json\w*|ya?ml|toml|ini|conf|properties|tfvars)$/i.test(path)) return false;
  const text = bytes.toString("utf8", start);
  if (json) {
    try { return structuredSecret(JSON.parse(text)); }
    catch { /* INI sections and commented config can also start with [ or {. */ }
  }
  for (const line of text.split(/\r?\n/)) {
    const row = line.trim();
    if (!row || row.startsWith("#") || row.startsWith("//")) continue;
    const field = /^(?:-\s+|export\s+)?["']?([\w.-]+)["']?\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^\s#{}[\],]+))/.exec(row);
    const setting = field && (field[2] ?? field[3] ?? field[4]);
    if (setting && credential(field[1], setting) && !(sample && madeUp(setting))) return true;
    if (passwords && credential("password", row.split(/[:=\s]+/).at(-1)!)) return true;
  }
  return false;
}

export function withoutSecrets(files: RenderInput["files"], omitted: string[] = []) {
  let safe = files;
  for (const [path, value] of Object.entries(files)) {
    if (!likelySecretPath(path) && !likelySecretContent(path, value)) continue;
    if (safe === files) safe = { ...files };
    delete safe[path];
    if (!sampleEnv(path) || likelySecretContent(path, value)) omitted.push(path);
  }
  return safe;
}
