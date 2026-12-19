// Runs only in the disposable, network-disabled container.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { chromium } from "playwright";
import { readPlan, verifyPackage } from "./locks.mjs";
import { previewStyles } from "./styles.mjs";

// esbuild records its working directory on import. Keep it aligned with the
// preview compiler so Tailwind finds every file in the bundle's metafile.
mkdirSync("/tmp/host/node_modules", { recursive: true });
symlinkSync(
  "/studio/node_modules/tailwindcss",
  "/tmp/host/node_modules/tailwindcss",
);
process.chdir("/tmp/host");
const { build } = await import("esbuild");
const load = createRequire(import.meta.url);
const { resolveAuthorizedComponentWorkspace } = load(
  "../../lib/components/live-component-workspace.ts",
);
const { discoverComponentCatalog, buildBindingInventory } = load(
  "../../lib/components/live-component-adapter.ts",
);
const { buildLiveComponentPreviewDocument } = load(
  "../../lib/components/live-component-preview.ts",
);

async function discover(input) {
  const ws = await resolveAuthorizedComponentWorkspace(input);
  const { immutableCheckoutDir: dir, files, packageRoot, stylePaths } = ws;
  if (!dir || !files.some((f) => f.path === input.modulePath))
    throw new Error("Missing module at pinned revision");
  const catalog = discoverComponentCatalog({
    repoKey: input.repoKey,
    commitSha: input.baseSha,
    packageRoot,
    files,
  });
  const component = catalog.components.find(
    (c) =>
      c.modulePath === input.modulePath && c.exportName === input.exportName,
  );
  if (!component)
    throw new Error(
      "Selected export was not discovered in its declared module",
    );
  const inv = buildBindingInventory({
    catalog,
    componentId: component.id,
    files,
    context: input.context,
  });
  for (const [k, v] of Object.entries(input.context)) {
    if (
      !inv.contextDimensions?.some((d) => d.key === k && d.options.includes(v))
    )
      throw new Error("Unsupported context " + k);
  }
  const { metafile } = await build({
    absWorkingDir: dir,
    entryPoints: [input.modulePath],
    bundle: true,
    metafile: true,
    write: false,
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const roots = new Set(["react", "react-dom"]);
  for (const output of Object.values(metafile.outputs)) {
    for (const entry of output.imports) {
      const parts = entry.path.split("/");
      roots.add(parts.slice(0, entry.path.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  const plan = readPlan(dir, packageRoot, [...roots].sort());
  const stylePlan = previewStyles(dir, stylePaths);
  const summary = {
    componentId: component.id,
    exampleId: inv.exampleId,
    inventoryHash: inv.inventoryHash,
    context: inv.context,
    ...stylePlan,
    bindings: inv.bindings.length,
    sourceFiles: files.length,
  };
  return { dir, packageRoot, stylePaths: stylePlan.styles, summary, plan };
}

function unpack(packages) {
  // No lifecycle hooks, project build scripts, package-manager configuration or writable host mounts.
  const nodeModules = "/tmp/locked/node_modules";
  for (const [index, item] of packages.entries()) {
    const data = readFileSync("/packages/" + index + ".tgz");
    verifyPackage(data, item);
    const dest = path.join(nodeModules, item.name);
    mkdirSync(dest, { recursive: true });
    execFileSync(
      "tar",
      [
        "-xzf",
        "-",
        "--no-same-owner",
        "--no-same-permissions",
        "--strip-components=1",
        "-C",
        dest,
      ],
      { input: data },
    );
    const manifest = JSON.parse(readFileSync(path.join(dest, "package.json")));
    if (manifest.name !== item.name || manifest.version !== item.version)
      throw new Error("Package identity mismatch: " + item.name);
  }
  return nodeModules;
}

async function render(input, info) {
  const nodeModules = unpack(info.plan.packages);

  const preview = await buildLiveComponentPreviewDocument({
    files: [],
    repoDir: info.dir,
    packageRoot: info.packageRoot,
    nodeModulesDirs: [nodeModules],
    modulePath: input.modulePath,
    exportName: input.exportName,
    context: info.summary.context,
    childrenText: input.label,
    stylePaths: info.stylePaths,
  });
  if (!preview.ok) throw new Error(preview.error);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 560, height: 260 },
      deviceScaleFactor: 2,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<iframe sandbox="allow-scripts" style="border:0;position:fixed;inset:0;width:100%;height:100%"></iframe>',
    );
    // Give transparent previews a host surface in their selected theme.
    const hostBackground =
      info.summary.context?.theme === "dark" ? "#121212" : "#ffffff";
    await page.evaluate((bg) => {
      document.body.style.backgroundColor = bg;
    }, hostBackground);
    await page.evaluate((html) => {
      const frame = document.querySelector("iframe");
      window.messages = [];
      window.addEventListener("message", (e) => {
        if (e.source === frame.contentWindow)
          window.messages.push(e.data?.type);
      });
      frame.srcdoc = html;
    }, preview.html);
    const target = page
      .frameLocator("iframe")
      .locator('[data-studio-live-mount="true"] > :first-child');
    await target.waitFor({ state: "visible", timeout: 6000 });
    await page.waitForFunction(
      () => window.messages.includes("STUDIO_LIVE_PREVIEW_READY"),
      null,
      { timeout: 3500 },
    );
    const sample = () =>
      target.evaluate((el) => {
        const css = getComputedStyle(el),
          b = el.getBoundingClientRect();
        return {
          text: el.textContent.trim(),
          tag: el.tagName,
          width: b.width,
          height: b.height,
          material: el.getAttribute("data-body"),
          variant: el.getAttribute("data-variant"),
          background: css.backgroundColor,
          font: css.fontFamily,
          padding: css.paddingInlineStart,
          display: css.display,
          color: css.color,
        };
      });
    const capture = async () => {
      await page.waitForTimeout(350);
      const sampleData = await sample();
      await target.hover({ timeout: 3000 });
      let held;
      await page.mouse.down();
      try {
        await page.waitForTimeout(450);
        sampleData.heldScale = await target.evaluate((el) => {
          const style = getComputedStyle(el);
          const scale = style.scale === "none" ? 1 : parseFloat(style.scale);
          const matrix = new DOMMatrixReadOnly(
            style.transform === "none" ? undefined : style.transform,
          );
          return Number((scale * Math.hypot(matrix.a, matrix.b)).toFixed(3));
        });
        held = (await page.screenshot()).toString("base64");
      } finally {
        await page.mouse.up();
        await page.mouse.move(1, 1);
        await page.waitForTimeout(350);
      }
      return {
        sampleData,
        held,
        png: (await page.screenshot()).toString("base64"),
      };
    };
    const {
      sampleData: before,
      held: pressed,
      png: screenshot,
    } = await capture();
    if (before.text !== input.label)
      throw new Error("Selected component did not display its supplied label");
    const next = input.label + " updated";
    await page.evaluate(
      ({ children, change }) =>
        document.querySelector("iframe").contentWindow.postMessage(
          {
            type: "STUDIO_LIVE_PREVIEW_UPDATE",
            props: { ...change.props, children },
            cssVars: change.cssVars,
          },
          "*",
        ),
      { children: next, change: input.change },
    );
    await page.waitForFunction(
      () => window.messages.includes("STUDIO_LIVE_PREVIEW_APPLIED"),
      null,
      { timeout: 3000 },
    );
    await page
      .frameLocator("iframe")
      .getByText(next, { exact: true })
      .first()
      .waitFor({ timeout: 3000 });
    const {
      sampleData: after,
      held: updatedPressed,
      png: updated,
    } = await capture();
    const messages = await page.evaluate(() => window.messages);
    if (
      after.text !== next ||
      messages.includes("STUDIO_LIVE_PREVIEW_ERROR") ||
      errors.length
    )
      throw new Error("Preview did not apply the update cleanly");
    return {
      before,
      after,
      messages,
      browser: browser.version(),
      compiledBytes: preview.compiledBytes,
      hostBackground,
      screenshot,
      pressed,
      updated,
      updatedPressed,
    };
  } finally {
    await browser.close();
  }
}

const [mode, raw] = process.argv.slice(2);
const input = JSON.parse(raw);
const info = await discover(input);
const result =
  mode === "plan"
    ? { plan: info.plan, discovery: info.summary }
    : await render(input, info);
process.stdout.write(JSON.stringify(result));
