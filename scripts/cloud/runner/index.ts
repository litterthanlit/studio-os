/** Test-only. Never start a local process for bytes supplied by a repository or agent. */
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { launchBrowser } from "./browser";
import { capture } from "../../../lib/cloud/runner/capture.mjs";
import { previewRuntime } from "../../../lib/cloud/runner/preview";
import type { CloudOption, CloudRunner, RenderInput } from "../../../lib/cloud/types";

type App = "vite" | "next";
const checkout = "src/Checkout.jsx";
const before = "#place-order:active { transform:scale(0.99); }";
const apps = {
  vite: ["index.html", "src/main.jsx"],
  next: ["pages/index.jsx", "next.config.mjs"],
};

export async function loadFixture(name: App): Promise<RenderInput> {
  const paths = [...apps[name], checkout, "package.json", "package-lock.json"];
  const files: RenderInput["files"] = {};
  for (const path of paths)
    files[path] = await readFile(join(process.cwd(), "scripts/cloud/runner", name, path));
  return { files, route: "/", rootPath: "", theme: "light", reducedMotion: false };
}

export function sampleOptions(name: App): CloudOption[] {
  const options = [
    ["A", "Soft dip", "translateY(3px)", "filter: brightness(.9);"],
    ["B", "Quiet spring", "translateY(0px)", "box-shadow: inset 0 0 0 2px currentColor;"],
    ["C", "Slide and settle", "translateX(4px)", "letter-spacing: 1.5px;"],
  ];
  return options.map(([id, title, effect, extra]) => ({
    id,
    title,
    summary: title + (name === "vite" ? " on tea checkout" : " on coffee checkout"),
    edits: [
      {
        path: checkout,
        find: before,
        replace: "#place-order:active { transform:scale({{depth}}) " + effect + "; " + extra + " }",
      },
    ],
    controls: [
      { id: "depth", label: "Press depth", unit: "scale", min: 0.85, max: 1, step: 0.01, value: 0.97 },
    ],
  }));
}

// A simulated agent reply to "keep this press but use C’s spacing".
export function sampleRefinement(picked: CloudOption, spacing: CloudOption): CloudOption {
  const change = spacing.edits[0].replace.match(/letter-spacing: [\d.]+px;/);
  if (!change) throw new Error("Missing spacing in fixture");
  const next = structuredClone(picked);
  next.id = "D";
  next.title = "Quiet spring with more space";
  next.summary = "Keep the button response and adjust spacing.";
  next.edits[0].replace += " #place-order { " + change[0] + " }";
  return next;
}

// Recreate the possible test files from known bytes and a bounded number. Do not rely on
// file names or a flag in the request to establish that it came from this test suite.
async function trustedFiles(input: RenderInput) {
  const name = input.files["index.html"] ? "vite" : "next";
  const { files } = await loadFixture(name);
  if (
    input.rootPath ||
    input.route !== "/" ||
    Object.keys(files).length !== Object.keys(input.files).length
  ) {
    throw new Error("Not an offline fixture");
  }
  for (const [path, original] of Object.entries(files)) {
    const actual = input.files[path];
    if (actual && Buffer.from(original).equals(actual)) continue;
    if (path === checkout && actual) {
      const options = sampleOptions(name);
      options.push(sampleRefinement(options[1], options[2]));
      for (const option of options) {
        const { find, replace } = option.edits[0];
        for (let percent = 85; percent <= 100; percent++) {
          const variation = replace.replace("{{depth}}", String(percent / 100));
          const generated = Buffer.from(Buffer.from(original).toString().replace(find, variation));
          if (generated.equals(actual)) files[path] = generated;
        }
      }
      if (Buffer.from(files[path]).equals(actual)) continue;
    }
    throw new Error("Not an offline fixture");
  }
  return { name, files } as const;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((ready, reject) => server.on("error", reject).listen(0, "127.0.0.1", ready));
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string") throw new Error("No port");
  return String(address.port);
}

export const fixtureRunner: CloudRunner = {
  async render(input) {
    input.signal?.throwIfAborted();
    const { name, files } = await trustedFiles(input);
    return renderFixture(name, { ...input, files });
  },
};

// Only these fixed fixture bytes can exercise a non-root page locally.
export async function paymentFixture(name: App, configured: boolean) {
  const input = await loadFixture(name);
  const { files } = input;
  if (name === "vite") {
    files["index.html"] = Buffer.from(`<!doctype html><h1></h1><script type="module">
      const base = import.meta.env.BASE_URL
      document.querySelector("h1").textContent = location.pathname === base + "pay" ? "Pay"
        : location.pathname === base + "repo/pay" ? "Nested payment" : "Home"
    </script>`);
    if (configured) files["vite.config.mjs"] = Buffer.from('import { defineConfig } from "vite"; export default defineConfig({ base: "/repo/" });');
  } else {
    files["pages/pay.jsx"] = Buffer.from('export default function Pay() { return <h1>Pay</h1> }');
    files["pages/repo/pay.jsx"] = Buffer.from('export default function Nested() { return <h1>Nested payment</h1> }');
    if (configured) files["next.config.mjs"] = Buffer.from('const config = { devIndicators: false, basePath: "/repo" }; export default config;');
  }
  return input;
}

export async function renderPayScreen(name: App, configured: boolean, page: string) {
  const input = await paymentFixture(name, configured);
  const { route } = previewRuntime(input.files, "", page);
  return renderFixture(name, { ...input, route });
}

async function renderFixture(name: App, input: RenderInput) {
  const { files } = input;
  const port = await freePort();
  const root = await mkdtemp(join(tmpdir(), "studio-cloud-"));
  const deps = resolve("node_modules");
  try {
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(join(root, dirname(path)), { recursive: true });
      await writeFile(join(root, path), bytes);
    }
    await symlink(deps, join(root, "node_modules"), "dir");
    const args =
      name === "vite"
        ? [join(deps, "vite/bin/vite.js"), "--host", "127.0.0.1", "--strictPort", "--port", port]
        : [join(deps, "next/dist/bin/next"), "dev", "--webpack", "-H", "127.0.0.1", "-p", port];
    const app = spawn(process.execPath, args, {
      cwd: root,
      detached: true,
      stdio: "ignore",
      env: {
        NODE_ENV: "development",
        PATH: process.env.PATH,
        HOME: root,
        NEXT_TELEMETRY_DISABLED: "1",
        CI: "1",
      },
    });
    const stop = () => {
      if (app.pid)
        try {
          process.kill(-app.pid, "SIGKILL");
        } catch {
          /* exited */
        }
    };
    try {
      const browser = await launchBrowser();
      const abort = () => {
        stop();
        void browser.close();
      };
      input.signal?.addEventListener("abort", abort, { once: true });
      try {
        input.signal?.throwIfAborted();
        return await capture(browser, "http://127.0.0.1:" + port, {
          ...input,
          pressSelector: input.pressSelector,
        });
      } finally {
        input.signal?.removeEventListener("abort", abort);
        await browser.close();
      }
    } finally {
      stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
