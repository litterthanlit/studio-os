// Only lift a single unambiguous inline drawing in a standalone document.
// Other scripts (for instance font loading) and the markup stay byte-for-byte
// intact. This is source selection, never an isolation or execution boundary.
export function inlineDrawing(html: string) {
  if (html.length > 2_000_000 || !/<canvas\b/i.test(html)) return;
  let drawing: { source: string; start: number; end: number } | undefined;
  const tags = /<\/?script\b[^>]*>/gi;
  let start: number | undefined;
  for (const match of html.matchAll(tags)) {
    if (/^<script(?:\s+type\s*=\s*(?:"module"|'module'))?\s*>$/i.test(match[0]) && start === undefined) {
      start = match.index + match[0].length;
      continue;
    }
    if (!/^<\/script\s*>$/i.test(match[0]) || start === undefined) return;
    const source = html.slice(start, match.index);
    if (/\.getContext\s*\(/.test(source)) {
      if (drawing || source.length > 400_000) return;
      drawing = { source, start, end: match.index };
    }
    start = undefined;
  }
  if (start === undefined) return drawing;
}

/** CSS has its own parser and slot namespace, never its own filesystem path.
 * On an ordinary page the single stylesheet can itself be the instrument.
 * Don't guess if the document has multiple styles, a template, or a canvas
 * whose drawing couldn't be lifted. No external stylesheet is followed. */
export function inlineParts(html: string, file: string) {
  if (html.length > 2_000_000) return [];
  const drawing = inlineDrawing(html);
  if (!drawing && /<canvas\b/i.test(html)) return [];
  const parts = drawing ? [{ ...drawing, file }] : [];
  const head = drawing ? html.slice(0, drawing.start).split(/<\/head\s*>/i, 1)[0] : html;
  const style = /<style\s*>([\s\S]*?)<\/style\s*>/i.exec(head);
  if (style && style[1].length <= 128_000 && head.match(/<style\b/gi)?.length === 1 &&
      !/<(?:script|template|textarea|svg|noscript|iframe|xmp)\b|<!--/i.test(head.slice(0, style.index)) &&
      !(drawing && /<body\b/i.test(head.slice(0, style.index)))) {
    const start = style.index + style[0].indexOf(">") + 1;
    parts.push({ file: file + ".css", start, end: start + style[1].length, source: style[1] });
  }
  return parts;
}
