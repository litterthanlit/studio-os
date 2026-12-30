// Installs Matter's slider from its registry (matterui.dev, source: litterthanlit/litt.md), then keeps
// only the part of its stylesheet the slider and the editor use. Run: npm run matter:update
// The registry's stylesheet is written for a whole app: it imports Tailwind, sets its own `dark` and styles
// every page. Studio has all three already, so taking it whole would change screens that have no slider.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import postcss from "postcss";

const sheet = "components/matter/matter.css";
const users = [
  "components/matter/slider.tsx",
  "components/matter/bodies/slider.matte.tsx",
  "lib/matter/motion/tokens.ts",
  "prototypes/matter-editor/look.css",
];

if (!process.argv.includes("--trim-only")) {
  fs.mkdirSync(path.dirname(sheet), { recursive: true });
  fs.writeFileSync(sheet, '@import "tailwindcss";\n');
  execFileSync("npx", ["--yes", "shadcn@4.24.1", "add", "@matter/matte/slider", "--yes", "--overwrite"], { stdio: "inherit" });
}

const css = postcss.parse(fs.readFileSync(sheet, "utf8"));
const words = new Set(users.flatMap((f) => fs.readFileSync(f, "utf8").match(/matter-[a-z0-9-]+/g) ?? []));
const inTheme = (decl) => decl.parent.type === "atrule" && decl.parent.name === "theme";
const values = new Map();
const wanted = new Set();
const want = (text) => {
  for (const [, name] of text.matchAll(/var\(\s*(--matter-[a-z0-9-]+)/g)) {
    if (wanted.has(name)) continue;
    wanted.add(name);
    values.get(name)?.forEach(want);
  }
};
css.walkDecls(/^--matter-/, (d) => {
  if (!values.has(d.prop)) values.set(d.prop, []);
  values.get(d.prop).push(d.value);
});
/** A Tailwind name such as h-matter-control-md reads --spacing-matter-control-md. */
const named = (prop) => {
  const word = /matter(?:-[a-z0-9]+)*/.exec(prop)?.[0];
  return !!word && (words.has(word) || prop === "--ease-matter");
};
const ours = (selector) => /\.matter-(tray|slab)\b/.test(selector) && !/\.matter-sheet/.test(selector);

css.walkComments((c) => c.remove());
css.each((node) => {
  if (node.type === "atrule" && ["import", "custom-variant"].includes(node.name)) node.remove();
  if (node.type === "atrule" && node.name === "layer" && node.params === "base") node.remove();
});
css.walkRules((rule) => {
  if (!ours(rule.selector) && rule.nodes.some((n) => n.type !== "decl" || !n.prop.startsWith("--"))) rule.remove();
});
css.walkAtRules("theme", (theme) => {
  theme.walkDecls((d) => {
    if (named(d.prop)) want(d.value);
    else d.remove();
  });
});
// A callback that returns false would end the walk.
css.walkRules((rule) => {
  if (ours(rule.selector)) rule.walkDecls((d) => want(d.value));
});
for (const word of words) want(`var(--${word})`);
css.walkDecls(/^--matter-/, (d) => {
  if (!inTheme(d) && !wanted.has(d.prop)) d.remove();
});
for (let empty = true; empty; ) {
  empty = false;
  css.walk((n) => {
    if (n.nodes && !n.nodes.length) (n.remove(), (empty = true));
  });
}
css.prepend(postcss.comment({ text: "Written by npm run matter:update, from matterui.dev. Don't edit it here." }));
fs.writeFileSync(sheet, css.toString().replace(/\n{3,}/g, "\n\n").trimEnd() + "\n");
console.log(`${sheet}: ${wanted.size} tokens`);
