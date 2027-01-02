/** An app with more in it than one page is sent with. Its build is real. The machine it would run on is simulated. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { WorkshopServices } from "../../lib/editor/cloud/session";
import { laterScript, writePage } from "../../lib/editor/lock";
import { openParts } from "../../lib/editor/source/open";
import { designPart, readFile } from "../../lib/editor/source/read";

export const entry = { file: "src/App.jsx", name: "default" };
/** A heading the page doesn't start with. */
export const laterTitle = "src/Settings.jsx#Settings.h2.1";
const fixture = (path: string) => readFileSync("scripts/cloud/runner/vite/" + path, "utf8");
export const files: Record<string, Buffer> = Object.fromEntries(Object.entries({
  "package.json": fixture("package.json"), "package-lock.json": fixture("package-lock.json"), "index.html": fixture("index.html"),
  "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App";
createRoot(document.getElementById("root")).render(<App />);
`,
  "src/App.jsx": `import { lazy, Suspense, useEffect, useState } from "react";
const Settings = lazy(() => import("./Settings"));
const Archive = lazy(() => import("./Archive"));
const screens = import.meta.glob("./screens/*.jsx");
export default function App() {
  const [Help, setHelp] = useState(null);
  const [all, setAll] = useState(false);
  useEffect(() => { screens["./screens/Help.jsx"]().then((it) => setHelp(() => it.default)); }, []);
  return (
    <main style={{ padding: 40, fontFamily: "system-ui" }}>
      <h1 style={{ fontSize: 32 }}>Tea shop</h1>
      <Suspense fallback={<p>Loading settings</p>}><Settings /></Suspense>
      {Help ? <Help /> : <p>Loading help</p>}
      <button onClick={() => setAll(true)}>Show every order</button>
      {all && <Suspense fallback={<p>Loading orders</p>}><Archive /></Suspense>}
    </main>
  );
}
`,
  "src/Settings.jsx": `export default function Settings() {
  return (
    <section style={{ padding: 16 }}>
      <h2 style={{ fontSize: 24 }}>Delivery settings</h2>
      <p>Every Tuesday morning</p>
    </section>
  );
}
`,
  "src/screens/Help.jsx": `export default function Help() {
  return <h3 style={{ fontSize: 18 }}>Ask about your order</h3>;
}
`,
  // More parts than one page is sent with, so the rest of the app comes after it.
  "src/Archive.jsx": `export default function Archive() {
  return (
    <ul>
${Array.from({ length: 820 }, (_, i) => `      <li>Order ${i + 1}</li>`).join("\n")}
    </ul>
  );
}
`,
  // Nothing to see for a moment, like a part that first reads something.
  "src/Delivery.jsx": `import { useEffect, useState } from "react";
export default function Delivery() {
  const [day, setDay] = useState("");
  useEffect(() => {
    const soon = setTimeout(() => setDay("Tuesday"), 400);
    return () => clearTimeout(soon);
  }, []);
  return day && <h2 style={{ fontSize: 24 }}>Next delivery on {day}</h2>;
}
`,
}).map(([path, text]) => [path, Buffer.from(text)]));

/** `runtime` is the one a hosted page starts with. Left out, the page is as the local editor builds it. */
export function laterApp(runtime?: string) {
  const folder = mkdtempSync(join(tmpdir(), "studio-later-"));
  symlinkSync(resolve("node_modules"), join(folder, "node_modules"), "dir");
  const build: WorkshopServices["build"] = async ({ files, repo, commit, rootPath, wanted, large }) => {
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), bytes);
    }
    const { doc, page, reads, later = [] } = await openParts({ folder, repo, commit, root: rootPath, ...wanted }, runtime, large);
    const sealed = later.map(({ parts, ...it }) => ({ ...it, script: laterScript(it)!,
      parts: Object.fromEntries(Object.keys(it.files).flatMap(file => readFile(Buffer.from(files[file]).toString(), file).parts)
        .filter(part => parts.includes(part.id)).map(part => [part.id, designPart(part, false)])) }));
    return { doc, html: writePage(page, sealed), reads, ...(sealed.length ? { later: sealed } : {}) };
  };
  return { build, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
