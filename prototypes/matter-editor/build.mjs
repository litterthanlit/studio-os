import "./bundle-rail.mjs";
import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
const get = (f) => fs.readFileSync(f, "utf8");
const url = (f, type) =>
  "data:" + type + ";base64," + fs.readFileSync(f).toString("base64");
const js = esbuild.buildSync({
  alias: { "@": path.resolve("../..") },
  entryPoints: ["studio.jsx"],
  jsx: "automatic",
  target: "safari16",
  bundle: true,
  define: {
    "process.env": "{}",
    "process.env.NODE_ENV": '"production"',
    LOGO: JSON.stringify(url("mark.svg", "image/svg+xml")),
  },
  minify: true,
  write: false,
}).outputFiles[0].text;
const css = get("studio.css").replace(
  "GEISTHERE",
  url("geist.woff2", "font/woff2"),
);
const licenses = fs
  .readdirSync("licenses")
  .map((f) => get("licenses/" + f))
  .join("\n")
  .replaceAll("-->", "-- >");
fs.writeFileSync(
  "Studio-Full-Editor.html",
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#f5f5f3"><link rel="icon" href="${url("mark.svg", "image/svg+xml")}"><title>Transfer card · Studio OS Play</title><style>${get("rail-built.css")}</style><style>${css}
${get("rail.css")}</style></head><body><div id="app"></div><script>${js.replace(/<\\?\/script/gi, "<\\/script")}</script><!--${licenses}--></body></html>`,
);
