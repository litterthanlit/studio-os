import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import executable, { inflate, setupLambdaEnvironment } from "@sparticuz/chromium";
import { chromium } from "playwright-core";
import { capture } from "./capture.mjs";

const settings = JSON.parse(await readFile("request.json", "utf8"));
// The Node 24 sandbox image lacks NSPR and NSS. Use the libraries shipped
// with our integrity-pinned Chromium, entirely inside its private TMPDIR.
const runtime = await inflate(join(import.meta.dirname, "node_modules/@sparticuz/chromium/bin/al2023.tar.br"));
setupLambdaEnvironment(join(runtime, "lib"));
const browser = await chromium.launch({
  executablePath: await executable.executablePath(),
  args: ["--use-gl=angle", "--use-angle=swiftshader"],
  timeout: 15_000,
});
try {
  const frame = await capture(browser, "http://127.0.0.1:" + settings.port, settings);
  await writeFile("frame.json", JSON.stringify(frame), { flag: "wx" });
} finally {
  await browser.close();
}
