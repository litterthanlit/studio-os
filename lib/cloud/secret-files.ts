import { likelySecretPath } from "../repo/repo-file-filter";
import type { RenderInput } from "./types";

/** A downloaded service account often has a random project/ID filename.
 * Recognize the file by its fields as well, even after a rename. These
 * heuristics never return or log matching values. */
export function likelySecretContent(path: string, value: Uint8Array) {
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.includes("PRIVATE KEY-----") && /-----BEGIN (?:[\w-]+ )*PRIVATE KEY-----/.test(bytes.toString())) return true;
  // Skip decoding ordinary source and binary assets. A JSON key file may
  // have no extension, leading whitespace or a UTF-8 byte order mark.
  let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (start < bytes.length && bytes[start] <= 32) start++;
  if (bytes[start] !== 123 && bytes[start] !== 91 && !/\.(?:json\w*|ya?ml|toml|ini|conf|properties)$/i.test(path)) return false;
  const text = bytes.toString("utf8", start);
  return /["']?\btype["']?\s*:\s*["']?service[_-]account\b/i.test(text) ||
    /["']?\b(?:private[_-]?key|client[_-]?secret|api[_-]?key|(?:aws_)?secret_access_key|refresh_token|access_token)["']?\s*[:=]\s*["']?[^\s"'}\],]/i.test(text);
}

export function withoutSecrets(files: RenderInput["files"], omitted: string[] = []) {
  let safe = files;
  for (const [path, value] of Object.entries(files)) {
    if (!likelySecretPath(path) && !likelySecretContent(path, value)) continue;
    if (safe === files) safe = { ...files };
    delete safe[path];
    omitted.push(path);
  }
  return safe;
}
