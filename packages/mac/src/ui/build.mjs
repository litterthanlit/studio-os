import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** The tokens are TypeScript, so they are built and run here instead of being copied. */
async function tokensCss() {
  const { outputFiles } = await build({ entryPoints: [path.join(here, "tokens.ts")], bundle: true, format: "esm", write: false });
  const tokens = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
  return tokens.tokensCss();
}

/** Writes the interface into `out`: index.html, main.js, ui.css and fonts. */
export async function buildUi({ out }) {
  await mkdir(path.join(out, "fonts"), { recursive: true });
  const source = path.join(here, "ui.css");
  const css = await postcss([tailwind({ optimize: { minify: true } })]).process(await readFile(source, "utf8"), { from: source, to: path.join(out, "ui.css") });
  await writeFile(path.join(out, "ui.css"), `${css.css}\n${await tokensCss()}\n`);
  await build({
    entryPoints: [path.join(here, "main.tsx")],
    outfile: path.join(out, "main.js"),
    bundle: true, minify: true, format: "iife", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  const fonts = path.join(path.dirname(require.resolve("geist/font/sans")), "fonts");
  await Promise.all([
    copyFile(path.join(here, "index.html"), path.join(out, "index.html")),
    ...["geist-sans/Geist-Variable.woff2", "geist-mono/GeistMono-Variable.woff2"].map((font) => copyFile(path.join(fonts, font), path.join(out, "fonts", path.basename(font)))),
  ]);
}
