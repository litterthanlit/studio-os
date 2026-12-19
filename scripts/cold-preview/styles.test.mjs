import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { previewStyles } from "./styles.mjs";

function buildTree(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "css-test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const put = (name, data) => writeFileSync(path.join(dir, name), data);
  const styles = ["tokens.css", "app.css"];
  put("app.css", '@import "./generated.css";');
  put("tokens.css", ":root { --large: 44px; }");
  const theme =
    '@import "./tokens.css"; @theme inline { --spacing-lg:var(--large); }';
  put("tailwind.css", theme);
  return { dir, styles, put, theme };
}
test("a missing generated style with one matching token theme stays marked approximate", (t) => {
  const { dir, styles, put } = buildTree(t);
  const result = previewStyles(dir, styles);
  assert.deepEqual(result.approximateTheme, {
    missing: "generated.css",
    inferred: "tailwind.css",
  });
  assert.deepEqual(result.styles, ["tailwind.css", ...styles]);
  put("generated.css", '@import "./tokens.css";');
  assert.deepEqual(previewStyles(dir, styles), { styles });
});
test("no substitute for missing or ambiguous theme sources", (t) => {
  const { dir, styles, put, theme } = buildTree(t);
  mkdirSync(path.join(dir, "other"));
  put("other/tokens.css", "");
  put("other/tailwind.css", theme);
  assert.throws(
    () => previewStyles(dir, [...styles, "other/tokens.css"]),
    /Unresolved CSS/,
  );
  put("tailwind.css", "/* " + theme + " */");
  assert.throws(() => previewStyles(dir, styles), /Unresolved CSS/);
  put("app.css", '@import "../parent.css";');
  assert.throws(() => previewStyles(dir, styles), /outside repository/);
});
