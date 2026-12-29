// Only the isolated app user runs this server. Compile to browser modules in memory.
// Request URLs select a map entry, never a filesystem path or a Node import.
export const sceneServer = String.raw`
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import ts from "typescript";

const modules = new Map();
const previous = new Map();
function refresh() {
for (const path of paths) {
  const text = readFileSync(path, "utf8");
  if (previous.get(path) === text) continue;
  if (path.endsWith(".glsl")) {
    modules.set("/" + path, "export default " + JSON.stringify(text));
  } else {
    const { outputText, diagnostics } = ts.transpileModule(text, {
      fileName: path,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      reportDiagnostics: true,
    });
    if (diagnostics.some(d => d.category === ts.DiagnosticCategory.Error)) throw Error("Invalid scene module");
    modules.set("/" + path.slice(0, -3), outputText);
  }
  previous.set(path, text);
}
}
modules.set("/studio-client.js", client);
const pages = new Set(["/", ...presets.map(([name]) => "/" + name)]);
const html = '<!doctype html><meta charset="utf-8">' +
  '<style>body{margin:0}canvas{display:block;width:100vw;height:100vh;image-rendering:pixelated}</style>' +
  '<script type="importmap">' + JSON.stringify({ imports }) + '</script>' +
  '<body aria-busy="true"><canvas id="studio-shader"></canvas>' +
  '<script type="module" src="/studio-client.js"></script>';
const server = createServer((req, res) => {
  const page = pages.has(req.url);
  if (req.method !== "GET" || (!page && !modules.has(req.url))) return res.writeHead(404).end();
  if (page) refresh();
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": (page ? "text/html" : "text/javascript") + "; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'",
  });
  res.end(page ? html : modules.get(req.url));
}).listen(4137, "127.0.0.1");
`;

// Render at a fixed instant, including the first compilation. Starting the loop
// only after the PNG keeps verification independent of timing and machine speed.
// A smaller framebuffer bounds the entropy of grainy scenes in the session PNG.
export const sceneClient = String.raw`
const [name, path] = location.pathname === "/"
  ? presets[0]
  : presets.find(([id]) => "/" + id === location.pathname);
const { GradientEngine } = await import("/" + source + "engine");
const { resolveConfig } = await import("/" + source + "config");
const scene = (await import("/" + path.slice(0, -3)))[name];
const canvas = document.getElementById("studio-shader");
canvas.dataset.sourceFile = path;
canvas.setAttribute("aria-label", "Shader • " + name);
const engine = new GradientEngine(canvas, { preserveDrawingBuffer: true });
engine.resize(640, 400);
const state = resolveConfig(scene);
const clock = globalThis.__studioTimeMs;
engine.setElapsedTime(Number.isInteger(clock) && clock >= 0 && clock <= 86400000 ? clock / 1000 : 1);
function draw() {
  if (!engine.render(state)) return requestAnimationFrame(draw);
  canvas.addEventListener("studio:motion", () => engine.startLoop(() => state), { once: true });
  document.body.setAttribute("aria-busy", "false");
}
draw();
`;
