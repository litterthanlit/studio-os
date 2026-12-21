// Consume git diff --name-only --no-renames -z. Only a change made entirely of root or docs/
// Markdown takes the short path. Empty input (main, manual dispatch, or an empty diff) runs everything.
import { readFileSync } from "node:fs";

const files = readFileSync(0, "utf8").split("\0").filter(Boolean);
const docs = files.length > 0
  && files.every((path) => path.endsWith(".md") && (!path.includes("/") || path.startsWith("docs/")));

console.log(`mode=${docs ? "docs" : "full"}`);
