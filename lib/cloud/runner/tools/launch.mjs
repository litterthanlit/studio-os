import { readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import executable, { inflate, setupLambdaEnvironment } from "@sparticuz/chromium";
import { chromium } from "playwright-core";
import { capture } from "./capture.mjs";

// A stale response must never satisfy a later request in the same VM.
const suffix = process.argv[2] || "";
if (suffix && !/^-[a-f0-9]{32}$/.test(suffix)) throw new Error("Invalid capture id");
const settings = JSON.parse(await readFile("request" + suffix + ".json", "utf8"));
// The Node 24 sandbox image lacks NSPR and NSS. Use the libraries shipped
// with our integrity-pinned Chromium, entirely inside its private TMPDIR.
const runtime = await inflate(join(import.meta.dirname, "node_modules/@sparticuz/chromium/bin/al2023.tar.br"));
setupLambdaEnvironment(join(runtime, "lib"));
// Include the packaged headless-shell graphics flags, without disabling
// site isolation or web security for a repository-controlled page.
const required = new Set([
  "--ignore-gpu-blocklist", "--in-process-gpu", "--use-gl=angle",
  "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
  "--font-render-hinting=none", "--no-zygote", "--no-pings",
]);
// The packaged fonts.conf assumes /tmp/fonts. The private sandbox uses a
// different TMPDIR, and headless Chromium silently lays out zero text there
// without a usable font. Keep fonts and caches inside the trusted directory.
const executablePath = await executable.executablePath();
const fontDir = join(tmpdir(), "fonts");
const config = join(fontDir, "studio-fonts.conf");
await writeFile(config, `<fontconfig>
  <dir prefix="relative">fonts</dir>
  <cachedir prefix="xdg">fontconfig</cachedir>
</fontconfig>`);
process.env.FONTCONFIG_FILE = config;
process.env.XDG_CACHE_HOME = tmpdir();
const browser = await chromium.launch({
  executablePath,
  args: [
    ...executable.args.filter(arg => required.has(arg)),
    "--disable-gpu-rasterization",
    // Defense in depth alongside the VM's egress policy. Headless shell needs
    // the force switch to keep WebRTC from sending ICE packets directly.
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ],
  timeout: 15_000,
});
const output = "frame" + suffix + ".json";
const save = (path, frame) => writeFile(path, JSON.stringify(frame), { flag: "wx" });
let saved = false;
async function saveStill(frame) {
  await save(output, frame);
  saved = true;
  // The sandbox command has 65 seconds including browser startup. Reserve
  // eight for the optional clip and five for writing and shutting down.
  return process.uptime() < 52;
}
try {
  const result = settings.adaptive
    ? await (await import("./adaptive-probe.mjs")).inspectAdaptive(browser, settings, join(import.meta.dirname, "../project/.studio-page"))
    : await capture(browser, "http://127.0.0.1:" + settings.port, settings, saveStill);
  if (!saved) await save(output, result);
  else if (result.motion) {
    // Preserve the complete PNG even if the optional clip cannot be written.
    const extra = output + ".motion";
    await save(extra, result).then(() => rename(extra, output)).catch(() => {});
  }
} finally {
  await browser.close();
}
