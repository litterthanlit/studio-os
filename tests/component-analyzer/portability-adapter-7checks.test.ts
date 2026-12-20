import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { buildPortabilityInventoryWithNewAnalyzer } from "../../lib/components/analyzer/test-adapter";
import { buildLiveComponentPreviewDocument } from "../../lib/components/live-component-preview";
import { renderPreparedDocument } from "../../lib/components/sandbox/document";

/**
 * Exact 7-check portability suite from `checks/component-portability.test.ts`,
 * routing ONLY the 4 discovery checks through the explicit test adapter
 * (`buildPortabilityInventoryWithNewAnalyzer`) while leaving the untouched
 * PR #188 browser renderer (`buildLiveComponentPreviewDocument` + `renderPreparedDocument`)
 * visible for M3.
 *
 * Expected outcome on untouched PR #188 production renderer:
 * - Tests 1–4 (discovery via new TS AST + CSS context analyzer): PASS
 * - Tests 5–6 (M3 browser rendering: class `.dark` & CSS Modules): FAIL (visible for M3)
 * - Test 7 (positive data-attribute control): PASS
 */

const pkg = {
  path: "package.json",
  content: JSON.stringify({
    dependencies: {
      react: "19.2.3",
      "react-dom": "19.2.3",
      "class-variance-authority": "0.7.1",
    },
  }),
};
const styles = {
  path: "src/globals.css",
  content: `
  @custom-variant dark (&:is(.dark *));
  :root { --ink: rgb(1, 2, 3); }
  .dark { --ink: rgb(201, 202, 203); }
  .message { color:var(--ink); }
`,
};
const component = {
  path: "src/chip.tsx",
  content: `
  import * as React from "react"
  import {cva, type VariantProps} from "class-variance-authority"
  const chipStyles = cva("px-2", {
    variants: {
      tone: {
        calm: "bg-sky-200",
        loud: "bg-rose-300",
      },
    },
    defaultVariants: {
      tone: "calm",
    },
})
  function Chip({tone="calm", ...props}: React.ComponentProps<"span"> & VariantProps<typeof chipStyles>) {
    return <span className={chipStyles({tone})} {...props} />
  }
  export { Chip }
`,
};

function inventory(files: { path: string; content: string }[], name: string) {
  return buildPortabilityInventoryWithNewAnalyzer(files, name);
}

test("1. CVA configuration and choice names must not become public props", () => {
  const { bindings } = inventory([pkg, component, styles], "Chip");
  const invalid = ["variants", "calm", "loud", "defaultVariants"].map(
    (k) => "prop:" + k,
  );
  assert.deepEqual(
    bindings.map((b) => b.id).filter((k) => invalid.includes(k)),
    [],
  );
});

test("2. The real CVA axis keeps its exact finite set of valid options", () => {
  const { bindings } = inventory([pkg, component, styles], "Chip");
  const tone = bindings.find((b) => b.id === "prop:tone");
  assert.ok(tone, "Missing tone binding");
  assert.deepEqual([...(tone.options ?? [])].sort(), ["calm", "loud"]);
  assert.equal(tone.defaultValue, "calm");
});

test("3. Imported forwardRef props expose the public string union", () => {
  const { bindings } = inventory(
    [
      pkg,
      {
        path: "src/options.ts",
        content:
          'export interface NoticeOptions { placement?: "inline" | "overlay" }',
      },
      {
        path: "src/notice.tsx",
        content: `
      import * as React from "react"
      import type {NoticeOptions} from "./options"
      export const Notice = React.forwardRef<HTMLElement, NoticeOptions>((props, ref) => (
        <section ref={ref} data-placement={props.placement} />
      ))
    `,
      },
    ],
    "Notice",
  );
  assert.deepEqual(
    bindings
      .find((b) => b.id === "prop:placement")
      ?.options?.slice()
      .sort(),
    ["inline", "overlay"],
  );
});

test("4. Discover a dark class context from CSS (without translating to data-theme)", () => {
  const inv = inventory([pkg, component, styles], "Chip");
  const darkDim = inv.contextDimensions.find((d) => d.options.includes("dark"));
  assert.ok(darkDim, "Missing dark class context");
  assert.equal(darkDim.mechanism, "class");
  assert.equal(darkDim.apply.mechanism, "class");
  assert.equal(darkDim.attributeName, undefined);
  assert.equal(darkDim.runtimeEffectVerified, false);
});

async function sample(
  files: { path: string; content: string }[],
  context: Record<string, string>,
) {
  const result = await buildLiveComponentPreviewDocument({
    files: [pkg, ...files],
    modulePath: "src/action.tsx",
    exportName: "Action",
    reusableTemplate: true,
  });
  assert.ok(result.ok, result.ok ? "" : result.error);
  const html = renderPreparedDocument(
    result as unknown as Parameters<typeof renderPreparedDocument>[0],
    { context, childrenText: "Send" },
  );
  assert.ok(html, "No usable document");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent('<iframe sandbox="allow-scripts"></iframe>');
    await page.evaluate((source) => {
      document.querySelector("iframe")!.srcdoc = source;
    }, html);
    const el = page.frameLocator("iframe").locator("button");
    await el.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await el.textContent(), "Send");
    return await el.evaluate((node) => ({
      className: node.className,
      color: getComputedStyle(node).color,
      background: getComputedStyle(node).backgroundColor,
    }));
  } finally {
    await browser.close();
  }
}

test("5. [M3 visible failure] Real class-based dark mode must change computed color in the prepared document", async () => {
  const files = [
    styles,
    {
      path: "src/action.tsx",
      content:
        'export function Action({children}) { return <button className="message">{children}</button> }',
    },
  ];
  const base = await sample(files, {});
  assert.equal(base.color, "rgb(1, 2, 3)");
  const dark = await sample(files, { theme: "dark" });
  assert.equal(dark.color, "rgb(201, 202, 203)");
});

test("6. [M3 visible failure] Imported CSS Module assigns a class and renders its intended background", async () => {
  const result = await sample(
    [
      {
        path: "src/action.module.css",
        content: ".primary {background-color: rgb(16, 72, 179)}",
      },
      {
        path: "src/action.tsx",
        content:
          'import styles from "./action.module.css"; export function Action({children}) {return <button className={styles.primary}>{children}</button>}',
      },
    ],
    {},
  );
  assert.ok(
    result.className && result.background === "rgb(16, 72, 179)",
    JSON.stringify(result),
  );
});

test("7. Control case preserves a working attribute-defined context", async () => {
  const files = [
    {
      path: "src/notice.css",
      content:
        ':root {--ink: rgb(1,2,3)} [data-mode="evening"] {--ink: rgb(141,142,143)} .message {color: var(--ink)}',
    },
    {
      path: "src/action.tsx",
      content:
        'export function Action({children}) { return <button className="message">{children}</button> }',
    },
  ];
  const sampleState = await sample(files, { mode: "evening" });
  assert.equal(sampleState.color, "rgb(141, 142, 143)");
});
