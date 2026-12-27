// The editor's script and styles, inlined. The offline file and the chat view share this.
import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import { railCss } from "./bundle-rail.mjs";

const file = (name) => path.join(import.meta.dirname, name);
const get = (name) => fs.readFileSync(file(name), "utf8");
export const dataUrl = (name, type) =>
  "data:" + type + ";base64," + fs.readFileSync(file(name)).toString("base64");

export function bundleEditor(entry) {
  const js = esbuild.buildSync({
    alias: { "@": path.resolve(import.meta.dirname, "../..") },
    entryPoints: [entry],
    jsx: "automatic",
    target: "safari16",
    bundle: true,
    define: {
      "process.env": "{}",
      "process.env.NODE_ENV": '"production"',
      LOGO: JSON.stringify(dataUrl("mark.svg", "image/svg+xml")),
    },
    loader: { ".woff2": "binary" },
    minify: true,
    write: false,
  }).outputFiles[0].text;
  const css = get("studio.css").replace("GEISTHERE", dataUrl("geist.woff2", "font/woff2"));
  return {
    js: js.replace(/<\\?\/script/gi, "<\\/script"),
    css: [railCss, css + "\n" + get("rail.css")],
    licenses: fs.readdirSync(file("licenses")).map((name) => get("licenses/" + name)).join("\n").replaceAll("-->", "-- >"),
  };
}
