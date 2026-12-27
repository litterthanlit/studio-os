import fs from "node:fs";
import { editorPage } from "./page.mjs";
fs.writeFileSync(
  "Studio-Full-Editor.html",
  await editorPage({ entry: "main.jsx", title: "Transfer card" }),
);
