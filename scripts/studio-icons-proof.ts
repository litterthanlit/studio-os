/**
 * Proof gate — Studio OS Bespoke Icon System v1.0.
 *
 * Verifies:
 * 1. `STUDIO_ICON_CATALOG` exports at least 48 unique icons.
 * 2. Every icon renders valid `<svg` markup with `viewBox="0 0 16 16"` and
 *    `aria-hidden="true"` in both `duotone={true}` and `duotone={false}` modes.
 * 3. `duotone={false}` emits zero `fill-opacity` attributes across every icon.
 * 4. `app/canvas-v1/components/EditorIcons.tsx` re-exports from
 *    `@/components/icons/studio-icons`.
 * 5. `CLAUDE.md` documents `components/icons/studio-icons.tsx`.
 *
 * Run: npm run proof:studio-icons
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { STUDIO_ICON_CATALOG } from "../components/icons/studio-icons";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

function main() {
  const entries = Object.entries(STUDIO_ICON_CATALOG);

  // 1. Catalog size >= 48
  assert.ok(
    entries.length >= 48,
    `Expected at least 48 icons in STUDIO_ICON_CATALOG, found ${entries.length}`,
  );

  // 2 & 3. Render every icon in both duotone={true} and duotone={false}
  let duotoneFillCount = 0;
  for (const [name, Icon] of entries) {
    for (const duotone of [true, false] as const) {
      const html = renderToStaticMarkup(React.createElement(Icon, { duotone }));

      assert.ok(
        html.startsWith("<svg ") && html.endsWith("</svg>"),
        `${name} (duotone=${duotone}) did not render a valid <svg> element: ${html}`,
      );
      assert.ok(
        html.includes('viewBox="0 0 16 16"'),
        `${name} (duotone=${duotone}) missing viewBox="0 0 16 16"`,
      );
      assert.ok(
        html.includes('aria-hidden="true"'),
        `${name} (duotone=${duotone}) missing aria-hidden="true"`,
      );

      if (duotone) {
        if (html.includes("fill-opacity=")) {
          duotoneFillCount += 1;
        }
      } else {
        assert.ok(
          !html.includes("fill-opacity"),
          `${name} (duotone=false) must emit zero fill-opacity attributes, got: ${html}`,
        );
      }
    }
  }

  // 4. EditorIcons.tsx re-exports from @/components/icons/studio-icons
  const editorIconsSrc = readRepoFile("app/canvas-v1/components/EditorIcons.tsx");
  assert.ok(
    /export\s+(?:type\s+)?\{[\s\S]*?\}\s+from\s+["']@\/components\/icons\/studio-icons["']/.test(
      editorIconsSrc,
    ),
    "app/canvas-v1/components/EditorIcons.tsx must re-export from @/components/icons/studio-icons",
  );

  // 5. CLAUDE.md documents components/icons/studio-icons.tsx
  const claudeMd = readRepoFile("CLAUDE.md");
  assert.ok(
    claudeMd.includes("components/icons/studio-icons.tsx"),
    "CLAUDE.md must document components/icons/studio-icons.tsx",
  );

  console.log(
    `[proof:studio-icons] PASS — ${entries.length} icons verified (${duotoneFillCount} with duotone fills; 0 fill-opacity in duotone=false), EditorIcons re-exports and CLAUDE.md spec verified.`,
  );
}

main();
