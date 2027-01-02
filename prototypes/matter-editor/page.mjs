// The editor as one page that needs no other file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const get = (f) => fs.readFileSync(path.join(here, f), "utf8");
const url = (f, type) =>
  "data:" +
  type +
  ";base64," +
  fs.readFileSync(path.join(here, f)).toString("base64");

/** Studio's own styles, with only the classes the inspector uses. */
export async function railCss() {
  const globals = path.join(repo, "app/globals.css");
  const source = fs
    .readFileSync(globals, "utf8")
    .replace(
      '@import "tailwindcss";',
      '@import "tailwindcss" source(none);\n@source "./canvas-v1/components/inspector";\n@source "./canvas-v1/components/ColorPickerPopover.tsx";\n@source "./canvas-v1/components/EditorIcons.tsx";\n@source "../components/ui";\n@source "../components/matter";',
    );
  const { css } = await postcss([
    tailwind({ base: path.dirname(globals), optimize: true }),
  ]).process(source, { from: globals });
  return css;
}

/** The MCP Apps SDK checks messages with Zod, which brings its own errors in every language. Nobody reads them here. */
const inEnglish = {
  name: "in-english",
  setup(build) {
    build.onLoad({ filter: /zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({ contents: "" }));
  },
};

/** The editor's script and styles. The offline page, the local server and the chat view share them. */
export async function editorParts(entry) {
  const { outputFiles } = await esbuild.build({
    alias: { "@": repo, "node:crypto": path.join(here, "sha256.mjs") },
    absWorkingDir: here,
    entryPoints: [entry],
    jsx: "automatic",
    platform: "browser",
    logLevel: "error",
    target: "safari16",
    bundle: true,
    define: {
      "process.env": "{}",
      "process.env.NODE_ENV": '"production"',
      LOGO: JSON.stringify(url("mark.svg", "image/svg+xml")),
    },
    loader: { ".woff2": "binary" },
    plugins: [inEnglish],
    minify: true,
    write: false,
  });
  const js = outputFiles[0].text;
  const css = get("studio.css").replace(
    "GEISTHERE",
    url("geist.woff2", "font/woff2"),
  );
  return {
    js: js.replace(/<\\?\/script/gi, "<\\/script"),
    css: [await railCss(), [css, get("rail.css"), get("code.css"), get("look.css")].join("\n")],
    licenses: fs
      .readdirSync(path.join(here, "licenses"))
      .map((f) => get("licenses/" + f))
      .join("\n")
      .replaceAll("-->", "-- >"),
  };
}

/**
 * @param {{ entry: string, title: string, connect?: string, opened?: object }} page
 * `connect` is where the page may send requests: nowhere, unless a server next to it answers them.
 * `opened` is a component to carry inside the page.
 */
export async function editorPage({
  entry,
  title,
  connect = "'none'",
  opened,
}) {
  const { js, css, licenses } = await editorParts(entry);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src ${connect}; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#f5f5f3"><link rel="icon" href="${url("mark.svg", "image/svg+xml")}"><title>${title} · Studio OS Play</title>${css.map((text) => `<style>${text}</style>`).join("")}</head><body><div id="app"></div>${opened ? `<script type="application/json" id="opened">${JSON.stringify(opened).replaceAll("<", "\\u003c")}</script>` : ""}<script>${js}</script><!--${licenses}--></body></html>`;
}
