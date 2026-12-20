import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { buildLiveComponentPreviewDocument } from "../../lib/components/live-component-preview";
import { renderPreparedDocument } from "../../lib/components/sandbox/document";

const target = { modulePath: "src/notice.tsx", exportName: "Notice" };

test("prepared preview replaces only the selected context classes and attributes", async (t) => {
  const built = await buildLiveComponentPreviewDocument({
    ...target,
    reusableTemplate: true,
    files: [
      {
        path: "src/globals.css",
        content: `
          :root { --ink: rgb(5, 6, 7) }
          html.dark { --ink: rgb(101, 102, 103) }
          .theme-plum { --surface: rgb(90, 30, 60) }
          .theme-sky { --surface: rgb(60, 90, 130) }
          [data-theme="bold"] { --weight: 700 }
          [dir="rtl"] { text-align: right }
          button { color: var(--ink); background: var(--surface); font-weight: var(--weight, 400) }`,
      },
      {
        path: target.modulePath,
        content: `
          const first = document.documentElement.classList.contains("dark")
          document.documentElement.classList.add("app")
          export function Notice() { return <button data-first={first}>Note</button> }`,
      },
    ],
  });
  assert.ok(built.ok, built.ok ? "" : built.error);
  const html = renderPreparedDocument(built, {
    context: { theme: "dark", "theme-variant": "plum", direction: "rtl", legacy: "active" },
  });
  assert.ok(html);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.abort());
  await page.setContent('<iframe sandbox="allow-scripts"></iframe>');
  await page.evaluate((source) => {
    const frame = document.querySelector("iframe")!;
    window.addEventListener("message", (e) => {
      if (e.source === frame.contentWindow && e.data?.type === "STUDIO_LIVE_PREVIEW_READY")
        frame.dataset.ready = "true";
    });
    frame.srcdoc = source;
  }, html);
  const frame = page.frameLocator("iframe[data-ready]");
  const sample = () => frame.locator("button").evaluate((el) => {
    const css = getComputedStyle(el);
    return [css.color, css.backgroundColor, css.fontWeight, css.direction];
  });
  const update = (context: Record<string, string>) =>
    page.locator("iframe").evaluate((el, values) => {
      (el as HTMLIFrameElement).contentWindow!.postMessage(
        { type: "STUDIO_LIVE_PREVIEW_UPDATE", context: values }, "*",
      );
    }, context);
  await frame.locator('html.app.dark.theme-plum:not([data-theme])[data-legacy="active"] [data-first="true"]').waitFor();
  assert.deepEqual(await sample(), ["rgb(101, 102, 103)", "rgb(90, 30, 60)", "400", "rtl"]);
  await update({ theme: "light", "theme-variant": "sky", "data-theme": "bold" });
  await frame.locator('html.app.theme-sky:not(.theme-plum):not(.dark):not([data-legacy])[data-theme="bold"] button').waitFor();
  assert.deepEqual(await sample(), ["rgb(5, 6, 7)", "rgb(60, 90, 130)", "700", "ltr"]);
  await update({});
  await frame.locator('html.app:not(.theme-sky):not([data-theme]) [data-studio-live-mount]:not([data-theme])').waitFor();
  assert.deepEqual(await sample(), ["rgb(5, 6, 7)", "rgba(0, 0, 0, 0)", "400", "ltr"]);
});

test("direct preview scopes identically named CSS Module classes and leaves global classes alone", async (t) => {
  const built = await buildLiveComponentPreviewDocument({
    ...target,
    context: { theme: "dark" },
    files: [
      { path: "tsconfig.json", content: '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}' },
      { path: "src/globals.css", content: ".dark { --ink: rgb(70, 80, 90) }" },
      { path: "src/a/note.module.css", content: ".label { background: var(--ink) }" },
      { path: "src/b/note.module.css", content: ".label { background: rgb(3, 4, 5) }" },
      { path: "src/unused.module.css", content: ".label { background: red }" },
      {
        path: target.modulePath,
        content: `
          import a from "./a/note.module.css"
          import b from "@/b/note.module.css"
          export function Notice() {
            return <div><span className={a.label}/><span className={b.label}/><span className="label"/></div>
          }`,
      },
    ],
  });
  assert.ok(built.ok, built.ok ? "" : built.error);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.abort());
  await page.setContent(built.html);
  await page.locator("span").first().waitFor({ state: "attached" });
  const colors = await page.locator("span").evaluateAll((spans) =>
    spans.map((span) => getComputedStyle(span).backgroundColor),
  );
  assert.deepEqual(colors, ["rgb(70, 80, 90)", "rgb(3, 4, 5)", "rgba(0, 0, 0, 0)"]);
});

test("CSS Modules compile Tailwind @apply into scoped styles in direct and reusable previews", async () => {
  for (const reusableTemplate of [false, true]) {
    const built = await buildLiveComponentPreviewDocument({
      ...target,
      reusableTemplate,
      files: [
        { path: "src/notice.module.css", content: '@reference "tailwindcss"; .badge { @apply flex bg-red-500; }' },
        {
          path: target.modulePath,
          content: 'import styles from "./notice.module.css"; export function Notice() { return <span className={styles.badge} /> }',
        },
      ],
    });
    assert.ok(built.ok, built.ok ? "" : built.error);
    const html = reusableTemplate ? renderPreparedDocument(built, {}) : built.html;
    assert.ok(html);
    const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join("\n");
    const scoped = css.match(/\.[\w-]+_badge\s*\{([^}]+)\}/)?.[1] ?? "";
    assert.match(scoped, /display:\s*flex/);
    assert.match(scoped, /background-color:\s*var\(--color-red-500\)/);
    assert.match(css, /--color-red-500\s*:/);
    assert.doesNotMatch(css, /@apply\b|\.badge\s*\{/);
  }
});

test("Tailwind @apply in a module does not enable external stylesheet references", async () => {
  const built = await buildLiveComponentPreviewDocument({
    ...target,
    reusableTemplate: true,
    files: [
      { path: "src/notice.module.css", content: '@reference "./other.css"; .badge { @apply flex; }' },
      {
        path: target.modulePath,
        content: 'import styles from "./notice.module.css"; export function Notice() { return <span className={styles.badge} /> }',
      },
    ],
  });
  assert.equal(built.ok, false);
  if (!built.ok) assert.match(built.error, /Unsupported stylesheet directive in CSS Module/);
});
