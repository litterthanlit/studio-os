/** The HTML document in a raw model answer (fenced or bare), or null. */
export function extractHtmlDocument(answer: string): string | null {
  const fenced = answer.match(/```(?:html)?\s*([\s\S]*?)```/i)?.[1];
  const text = (fenced ?? answer).trim();
  const start = text.search(/<!doctype html|<html[\s>]/i);
  if (start < 0) return null;
  const end = text.toLowerCase().lastIndexOf("</html>");
  return end > start ? text.slice(start, end + "</html>".length) : text.slice(start);
}

/** Raw model HTML without scripts or inline handlers, so rendering it runs no model-written code. */
export function stripScripts(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}
