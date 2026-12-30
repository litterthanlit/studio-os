/** Drives the real editor in Chromium with the pages real sandboxes returned.
 * A build the sandboxes never made is an error, so the browser's own edit must
 * produce the same source, byte for byte, as the one that ran on Vercel. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { launchBrowser } from "./browser";
import { journey } from "./next-journey";
import { buildKey, cases } from "./vercel-cases";
import type { Recorded } from "./vercel-proof";

async function main() {
  const [dir = "proof-output", only] = process.argv.slice(2);
  const browser = await launchBrowser();
  const failed: string[] = [];
  try {
    for (const name of Object.keys(cases).filter(it => !only || it === only)) {
      const { checkout, example } = cases[name]();
      try {
        const { ok, error, builds } = JSON.parse(gunzipSync(readFileSync(join(dir, example.name + ".json.gz"))).toString()) as Recorded;
        if (!ok) throw Error("Did not finish on Vercel. " + error);
        await journey(browser, checkout, example, async input => {
          const built = builds[buildKey(input)];
          if (!built) throw Error("No sandbox built this source");
          return structuredClone(built);
        });
      } catch (error) {
        failed.push(example.name);
        console.error("FAIL", example.name, error);
      }
    }
  } finally { await browser.close(); }
  process.exit(failed.length ? 1 : 0);
}

main();
