/**
 * The authoring subset (spec docs/superpowers/specs/2026-11-14-html-import.md, section 4): the rules a
 * page follows to import as an exact design. Rules 1 to 9 are the spec's, word for word. Rule 10 is
 * replaced: this version does not compile Tailwind (plan 030, "Decisions already made").
 */

export const AUTHORING_SUBSET_RULES: string[] = [
  "Put the whole design inside one `<div id=\"root\">`. Set the page background on `#root`, not on `body`. Put at least one container (not only text) directly inside `#root`.",
  "Every container is `display: flex` (with `flex-direction`) or `display: grid` (with `grid-template-columns` in `px`, `fr` or `%`). Space things with `gap` and `padding`. Do not use `margin`, except `margin: 0` to clear browser defaults. When two gaps in a column differ, nest a container.",
  "Centre with `align-items` or `justify-content` on the parent, not with auto margins. A centred column has an explicit `width` in px.",
  "Children that share a row use `display: grid` with `grid-template-columns`, not `flex: 1`.",
  "A border is solid and on all four sides, or absent. A separator is its own element: an `<hr>` or a 1 px tall `<div>` with a background colour.",
  "A text element has one style: no `<b>`, `<em>`, `<a>` or `<span>` inside a line of text. Give every text element an explicit `line-height`. The Tier A result depends on this rule. The converter always writes `lineHeight`, but for `line-height: normal` it has to measure the line and round it to three decimals. With the line heights stripped from `a-article`, the page fails Tier A on one unexplained region (0.05% of pixels), found in review and reproduced here. The plan expected the converter to cover this on its own; it does not quite, so the rule is needed until a build measures `normal` more exactly.",
  "Backgrounds are flat colours.",
  "No `position: absolute` or `fixed`, no `::before` or `::after` content, no `transform`, no `<script>`, no external stylesheet except font stylesheets from Google Fonts or Fontshare.",
  "Use `<img>` with explicit `width` and `height` for pictures. No inline `<svg>`, `<iframe>`, form fields or `<table>`.",
  "Write plain CSS, inline or in a `<style>` block. Do not rely on a Tailwind CDN script or any other script: scripts do not run at import.",
];

export const AUTHORING_SUBSET_EXAMPLE = "<!doctype html><html><head><meta charset=\"utf-8\"><style>body{margin:0;font-family:Arial,sans-serif}</style></head><body>\n<div id=\"root\" style=\"background:#FAFAF8;padding:64px;display:flex;flex-direction:column;gap:32px\">\n  <div style=\"display:flex;flex-direction:column;gap:8px\">\n    <h2 style=\"font-size:32px;line-height:1.2;margin:0;color:#1A1A1A\">Selected projects</h2>\n    <p style=\"font-size:15px;line-height:1.5;margin:0;color:#6B6B6B\">Three recent commissions.</p>\n  </div>\n  <div style=\"display:grid;grid-template-columns:repeat(3,1fr);gap:24px\">\n    <div style=\"background:#fff;border:1px solid #E5E5E0;border-radius:6px;padding:20px;display:flex;flex-direction:column;gap:6px\">\n      <h3 style=\"font-size:18px;line-height:1.3;margin:0\">Harbour House</h3>\n      <p style=\"font-size:14px;line-height:1.5;margin:0;color:#6B6B6B\">A timber home on a narrow coastal plot.</p>\n    </div>\n    <!-- two more cards -->\n  </div>\n</div></body></html>";

/** Rules and example as one plain-text block, for an agent to read before it writes a page. */
export function authoringSubsetText(): string {
  const rules = AUTHORING_SUBSET_RULES.map((rule, index) => `${index + 1}. ${rule}`).join("\n");
  return `Authoring rules for import_html (desktop, 1440 px):\n${rules}\n\nExample:\n${AUTHORING_SUBSET_EXAMPLE}`;
}
