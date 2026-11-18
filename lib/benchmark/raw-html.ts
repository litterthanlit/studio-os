/** The HTML document in a raw model answer (fenced or bare), or null. */
export function extractHtmlDocument(answer: string): string | null {
  const fenced = answer.match(/```(?:html)?\s*([\s\S]*?)```/i)?.[1];
  const text = (fenced ?? answer).trim();
  const start = text.search(/<!doctype html|<html[\s>]/i);
  if (start < 0) return null;
  const end = text.toLowerCase().lastIndexOf("</html>");
  return end > start ? text.slice(start, end + "</html>".length) : text.slice(start);
}

/**
 * Removes the obvious script forms from raw model HTML (script tags, quoted on* handlers,
 * "javascript:") as a tidy-up before rendering. It is NOT a safety boundary: a regex pass misses
 * other ways HTML acts: meta refresh, <link rel="prerender">, handlers it does not parse such as
 * <img/onerror=...>, and entity-encoded javascript: URLs all pass through.
 * The render lockdown and plan 028 are what keep rendered HTML contained.
 */
export function stripScripts(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}
