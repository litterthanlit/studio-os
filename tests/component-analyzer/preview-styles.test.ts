import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { buildLiveComponentPreviewDocument } from "../../lib/components/live-component-preview";
import { renderPreparedDocument } from "../../lib/components/sandbox/document";

const target = { modulePath: "src/notice.tsx", exportName: "Notice" };

test("nested stylesheets load checkout fonts in a network-isolated preview", async (t) => {
  const repoDir = mkdtempSync(path.join(tmpdir(), "studio-preview-fonts-"));
  t.after(() => rmSync(repoDir, { recursive: true, force: true }));
  mkdirSync(path.join(repoDir, "src/assets"), { recursive: true });
  const font = path.resolve("node_modules/geist/dist/fonts/geist-sans/Geist-Regular.woff2");
  copyFileSync(font, path.join(repoDir, "src/assets/face.woff2"));
  symlinkSync(font, path.join(repoDir, "src/assets/outside.woff2"));
  writeFileSync(path.join(repoDir, "src/assets/not-a-font.woff2"), "invalid".repeat(12));
  const built = await buildLiveComponentPreviewDocument({
    ...target,
    repoDir,
    reusableTemplate: true,
    stylePaths: ["src/globals.css"],
    files: [
      { path: "src/globals.css", content: '@import "./theme/fonts.css";' },
      { path: "src/theme/fonts.css", content: `
        @font-face { font-family: FixtureFace; src:
          url("https://example.invalid/blocked.woff2"),
          url(../assets/outside.woff2),
          url(../assets/not-a-font.woff2),
          url("../assets/face.woff2?v=1") format("woff2"); }
        button { font-family: FixtureFace, sans-serif; }` },
      { path: "src/notice.module.css", content: `
        @font-face { font-family: ModuleFace; src: url(./assets/face.woff2); }
        .label { font-family: ModuleFace, sans-serif; }` },
      { path: target.modulePath, content: `
        import styles from "./notice.module.css"
        export function Notice() { return <button><span className={styles.label}>Note</span></button> }` },
    ],
  });
  assert.ok(built.ok, built.ok ? "" : built.error);
  const html = renderPreparedDocument(built, {});
  assert.ok(html);
  assert.match(html, /font-src data:/);
  assert.match(html, /data:font\/woff2;base64,/);
  assert.doesNotMatch(html, /blocked\.woff2|not-a-font\.woff2|outside\.woff2/);
  assert.equal(html.match(/data:font\/woff2;base64,/g)?.length, 2);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.abort());
  await page.setContent('<iframe sandbox="allow-scripts"></iframe>');
  await page.locator("iframe").evaluate((frame, html) => { (frame as HTMLIFrameElement).srcdoc = html; }, html);
  const fonts = await page.frameLocator("iframe").locator("button").evaluate(async () => {
    await document.fonts.ready;
    return Array.from(document.fonts, (face) => [face.family, face.status]).sort();
  });
  assert.deepEqual(fonts, [["FixtureFace", "loaded"], ["ModuleFace", "loaded"]]);
});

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
