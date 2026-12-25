/**
 * Run the real canvas provider in an isolated browser, including React effects
 * and localStorage. Only the Convex hooks and time are simulated.
 * Run: npm run proof:canvas-provider
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { launchProofBrowser } from "./fixtures/browser-proof";

declare const canvasProof: typeof import("./fixtures/canvas-provider");

async function main() {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["scripts/fixtures/canvas-provider.tsx"],
    alias: {
      "convex/react": "./scripts/fixtures/canvas-provider-convex.ts",
      "@convex-dev/auth/react": "./scripts/fixtures/canvas-provider-convex.ts",
    },
    define: {
      "process.env.NODE_ENV": '"development"', // React.act
      "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://convex.invalid"',
      "process.env": "{}",
    },
    // The editor imports a module that also holds server code. Nothing here runs that part.
    plugins: [{
      name: "no-node-modules",
      setup({ onResolve, onLoad }) {
        onResolve({ filter: /^node:/ }, ({ path }) => ({ path, namespace: "node" }));
        onLoad({ filter: /.*/, namespace: "node" }, () => ({ contents: "module.exports = {}" }));
        // Next compiles this attribute away. Without that step React warns about it.
        onLoad({ filter: /LayersPanelV3\.tsx$/ }, async ({ path }) => ({
          contents: (await readFile(path, "utf8")).replace("<style jsx>", "<style>"), loader: "tsx",
        }));
      },
    }],
    bundle: true,
    write: false,
    outfile: "canvas-provider.js",
    external: ["/studio-os-mark.svg"],
    globalName: "canvasProof",
  });

  const browser = await launchProofBrowser();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
      if (message.type() === "log") console.log(message.text());
    });
    // Give localStorage a real origin without a web server or outbound requests.
    await page.setRequestInterception(true);
    page.on("request", (req) => req.respond({ contentType: "text/html", body: "<!doctype html><body>" }));
    await page.goto("https://canvas.invalid/");
    for (const asset of outputFiles.filter(file => file.path.endsWith(".css"))) {
      await page.addStyleTag({ content: asset.text });
    }
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js"))!.text });
    const failures = await page.evaluate(() => canvasProof.run());
    errors.push(...failures);
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("proof:canvas-provider passed");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
