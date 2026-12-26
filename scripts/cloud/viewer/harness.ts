import { readFileSync } from "node:fs";
import { build } from "esbuild";

// Use the shipped editor component. Tests supply a loopback /api/cloud and
// avoid the production auth provider, network resources and Next dev server.
export async function viewerHtml(projectId: string, sessionId?: string): Promise<string> {
  const bundle = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client";
        import { CloudEditor } from "./app/cloud/CloudEditor";
        const root = createRoot(document.getElementById("root"));
        window.rotateToken = token => root.render(<CloudEditor {...${JSON.stringify({ projectId, sessionId })}} token={token} />);
        window.rotateToken();`,
      resolveDir: process.cwd(), loader: "tsx",
    },
    define: { "process.env.NODE_ENV": '"production"' }, external: ["/studio-os-mark.svg"],
    write: false, jsx: "automatic", bundle: true, minify: true, outfile: "viewer.js",
  });
  const globals = readFileSync("app/globals.css", "utf8").replace(/^@(source|import|custom-variant).*$/gm, "");
  const font = readFileSync("node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2").toString("base64");
  const mark = readFileSync("public/studio-os-mark.svg").toString("base64");
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css"))!.text.replaceAll("/studio-os-mark.svg", "data:image/svg+xml;base64," + mark);
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js"))!.text.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><html data-theme="light"><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{margin:0} @font-face{font-family:Geist;src:url(data:font/woff2;base64,${font});font-weight:100 900}
    ${globals}
    ${css}</style><div id="root"></div><script>${js}</script></html>`;
}
