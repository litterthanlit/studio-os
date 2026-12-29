/** Optional private fixture test. No checkout or fixture source is bundled or written back. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import { launchBrowser } from "./browser";
import postcss from "postcss";
import { applyEdits, exactEdits } from "../../../lib/cloud/edits";
import { measure } from "../../../lib/cloud/runner/capture.mjs";
import type { CloudOption } from "../../../lib/cloud/types";

const trusted = {
  "button.tsx": "20c093bc4750e2db766453cfce386f143608c6f07a643d79772a4f7f94a1130b",
  "tailwind.css": "42c179c1c21dc5664efb34362664e3257cc4c631edd91d72916ca2307305331b",
  "tokens.css": "58d42556a89d612ab4d47df765c10d5ba4451a0d46b888cbe6b4760a7ccec106",
};
const savedByPriorProof = "1ab3fb77937244858b71dbbb913c0294c1834ad28f43db717b0bbb6fb93394fe";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function load(path: string) {
  const sources: Record<string, Buffer> = {};
  for (const [file, digest] of Object.entries(trusted)) {
    const absolute = join(path, file);
    const stat = await lstat(absolute);
    assert(stat.isFile() && stat.size < 200000);
    let bytes = await readFile(absolute);
    if (file === "tokens.css" && hash(bytes) === savedByPriorProof) {
      // The earlier proof may have left its tuned value. Reconstruct the verified base in memory.
      bytes = Buffer.from(bytes.toString().replace("--press-scale: 0.94;", "--press-scale: 0.97;"));
    }
    assert.equal(hash(bytes), digest, "Unexpected fixture bytes");
    sources[file] = bytes;
  }
  return sources;
}

const find = '@import "./tokens.css";';
const b: CloudOption = {
  id: "B",
  title: "Lighter press",
  summary: "Change one use of the real component.",
  controls: [
    { id: "depth", label: "Press depth", unit: "scale", min: 0.85, max: 1, step: 0.01, value: 0.94 },
  ],
  edits: [{ path: "tailwind.css", find, replace: find + "\n#candidate { --press-scale: {{depth}}; }" }],
};

async function run() {
  const location = process.argv[2];
  if (!location) throw new Error("Specify an authorized, pre-pinned fixture directory.");
  const baseline = await load(location);
  const scope = { rootPath: "", paths: ["tailwind.css"] };
  const draft = JSON.stringify(exactEdits(b));
  const browser = await launchBrowser();
  async function rebuild(label: string, files: Record<string, Uint8Array>, expect: number) {
    const dir = await mkdtemp(join(tmpdir(), "studio-matte-"));
    try {
      await symlink(resolve("node_modules"), join(dir, "node_modules"), "dir");
      for (const [file, content] of Object.entries(files)) await writeFile(join(dir, file), content);
      const bundle = await build({
        stdin: {
          resolveDir: dir,
          loader: "tsx",
          contents: `import {ButtonMatteBody} from "./button";
            import {createRoot} from "react-dom/client";
            window.interactions = 0;
            const increment = () => window.interactions++;
            const buttons = ["candidate","sibling"].map(id =>
              <ButtonMatteBody key={id} size="md" variant="primary"
                rootProps={{id,onClick:increment,onPointerDown:increment}}>Press</ButtonMatteBody>);
            createRoot(document.body).render(buttons);`,
        },
        jsx: "automatic",
        platform: "browser",
        bundle: true,
        write: false,
        logLevel: "silent",
      });
      const compiled = await postcss([tailwind({ base: dir, optimize: false })]).process(
        Buffer.from(files["tailwind.css"]).toString() + '\n@source "./button.tsx";',
        { from: join(dir, "tailwind.css") },
      );
      for (const theme of ["dark", "light", "dark"]) {
        const page = await browser.newPage({ colorScheme: theme as "dark" | "light" });
        try {
          await page.route("**/*", (route) => route.abort());
          await page.setContent(
            '<html data-material="matte" data-theme="' + theme + '"><body></body></html>',
          );
          await page.addStyleTag({ content: compiled.css });
          await page.addScriptTag({ content: bundle.outputFiles[0].text });
          await page.locator("#candidate[data-body=matte]").waitFor({ timeout: 5000 });
          const { pressedScale: changed } = await measure(page, { selector: "#candidate" });
          const { pressedScale: sibling } = await measure(page, { selector: "#sibling" });
          assert(changed !== undefined && Math.abs(changed - expect) < 0.001);
          assert(sibling !== undefined && Math.abs(sibling - 0.97) < 0.001);
          assert.equal(await page.evaluate("window.interactions"), 0);
          console.log(label, theme, { changed, sibling, interactions: 0 });
        } finally {
          await page.close();
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  try {
    await rebuild("original", baseline, 0.97);
    const tuned = applyEdits(baseline, scope, exactEdits(b));
    await rebuild("tuned", tuned, 0.94);
    const resumed = applyEdits(await load(location), scope, JSON.parse(draft));
    assert.deepEqual(tuned, resumed);
    await rebuild("fresh", resumed, 0.94);
  } finally {
    await browser.close();
  }
}
run().catch((err) => {
  console.error(
    "Matte proof failed",
    err?.code ?? "Check the three pinned fixture inputs and local browser.",
  );
  process.exitCode = 1;
});
