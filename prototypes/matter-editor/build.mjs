import fs from "node:fs";
import path from "node:path";
import { bundleEditor, dataUrl } from "./bundle.mjs";

const { js, css, licenses } = bundleEditor(path.resolve("main.jsx"));
fs.writeFileSync(
  "Studio-Full-Editor.html",
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#f5f5f3"><link rel="icon" href="${dataUrl("mark.svg", "image/svg+xml")}"><title>Transfer card · Studio OS Play</title><style>${css.join("</style><style>")}</style></head><body><div id="app"></div><script>${js}</script><!--${licenses}--></body></html>`,
);
