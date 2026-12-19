/** Local diagnostic only. The operator supplies an already-authorized GitHub repo and immutable ref. */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { tarball, verifyPackage } from "./locks.mjs";

const image =
  "mcr.microsoft.com/playwright@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27";
const root = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);
const [
  repoKey,
  baseSha,
  modulePath,
  exportName,
  output,
  label = "Preview",
  json = "{}",
  update = "{}",
] = process.argv.slice(2);
if (
  !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repoKey ?? "") ||
  !/^[0-9a-f]{40}$/.test(baseSha ?? "") ||
  !/^(?:[\w-]+\/)*[\w-][\w.-]*\.[jt]sx$/.test(modulePath ?? "") ||
  !/^[A-Z]\w*$/.test(exportName ?? "") ||
  !output ||
  !label.trim()
) {
  throw new Error(
    "Usage: node scripts/cold-preview/run.mjs owner/repository fullCommitSha path/to/component.tsx ExportName new-output-directory [label] [context-json] [change-json]",
  );
}
const context = JSON.parse(json);
if (
  !context ||
  Array.isArray(context) ||
  typeof context !== "object" ||
  Object.entries(context).some(
    ([k, v]) =>
      !(
        /^[-a-z0-9]+$/i.test(k) &&
        typeof v === "string" &&
        /^[-a-z0-9_]+$/i.test(v)
      ),
  )
)
  throw new Error("Invalid component context");
const change = JSON.parse(update);
const object = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
if (
  !object(change) ||
  Object.keys(change).some((k) => k !== "props" && k !== "cssVars") ||
  (change.props !== undefined &&
    (!object(change.props) ||
      Object.entries(change.props).some(
        ([k, v]) =>
          !(
            /^[a-zA-Z][\w-]*$/.test(k) &&
            ["string", "number", "boolean"].includes(typeof v)
          ),
      ))) ||
  (change.cssVars !== undefined &&
    (!object(change.cssVars) ||
      Object.entries(change.cssVars).some(
        ([k, v]) => !(/^--[\w-]+$/.test(k) && typeof v === "string"),
      )))
)
  throw new Error("Invalid preview update");
const input = {
  repoKey,
  baseSha,
  modulePath,
  exportName,
  label,
  context,
  change,
};
mkdirSync(output, { mode: 0o700 });
const scratch = mkdtempSync(path.join(tmpdir(), "studio-cold-"));
const source = path.join(scratch, "source.git");
const packages = path.join(scratch, "packages");
const started = Date.now();
const events = [];
function record(status, extra = {}) {
  events.push({ status, elapsedMs: Date.now() - started });
  console.log(status, events.at(-1).elapsedMs + "ms");
  writeFileSync(
    path.join(output, "report.json"),
    JSON.stringify({ input, image, status, events, ...extra }, null, 2) + "\n",
  );
}
function fetchSource() {
  // A fresh bare store avoids checkout hooks, untracked source and any dependency cache.
  execFileSync("git", ["init", "--quiet", "--bare", source]);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: source,
      timeout: 120000,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 12 * 1024 * 1024,
    });
  git(
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-recurse-submodules",
    "--depth=1",
    "https://github.com/" + repoKey + ".git",
    baseSha,
  );
  if (git("rev-parse", "FETCH_HEAD^{commit}").trim() !== baseSha)
    throw new Error("Fetched revision mismatch");
  const entries = git("ls-tree", "-rz", "--long", baseSha)
    .split("\0")
    .filter(Boolean);
  let bytes = 0;
  for (const entry of entries) {
    const match = /^100(?:644|755) blob [a-f0-9]{40}\s+(\d+)\t(.+)$/u.exec(
      entry,
    );
    if (!match || /(^|\/)node_modules(\/|$)/.test(match[2]))
      throw new Error("Unsupported Git entry or vendored node_modules");
    bytes += Number(match[1]);
  }
  if (bytes > 220 * 1024 * 1024)
    throw new Error("Repository exceeds the local preview limit");
}
function isolated(phase) {
  const mount = (dir, dst) => [
    "--mount",
    "type=bind,src=" + realpathSync(dir) + ",dst=" + dst + ",readonly",
  ];
  const args = [
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--user",
    "1000:1000",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=192",
    "--cpus=2",
    "--memory=2g",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=805306368",
    "--workdir",
    "/studio",
    ...mount(source, "/pinned"),
    ...mount(packages, "/packages"),
    ...["lib/components", "scripts/cold-preview", "node_modules"].flatMap(
      (dir) => mount(path.join(root, dir), "/studio/" + dir),
    ),
    image,
    "env",
    "-i",
    "PATH=/usr/bin:/bin",
    "HOME=/tmp",
    "PLAYWRIGHT_BROWSERS_PATH=/ms-playwright",
    "STUDIO_OS_CHECKOUT_DIRS=/pinned",
    "timeout",
    "80s",
    "node",
    "--import",
    "tsx",
    "scripts/cold-preview/worker.mjs",
    phase,
    JSON.stringify(input),
  ];
  return JSON.parse(
    execFileSync("docker", args, {
      encoding: "utf8",
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024,
    }),
  );
}
async function download(items) {
  if (!Array.isArray(items) || !items.length || items.length > 256)
    throw new Error("Invalid locked dependency plan");
  // The host chooses the registry and destinations. No URLs, shell commands or
  // paths supplied by the imported project are accepted here.
  const urls = items.map(tarball);
  let bytes = 0;
  for (let i = 0; i < urls.length; i += 8) {
    const group = await Promise.allSettled(
      urls.slice(i, i + 8).map(async (url, j) => {
        const file = path.join(packages, i + j + ".tgz");
        await run(
          "curl",
          [
            "--disable",
            "--silent",
            "--show-error",
            "--fail",
            "--proto",
            "=https",
            "--max-filesize",
            "33554432",
            "--max-time",
            "40",
            "--retry",
            "2",
            "--output",
            file,
            url,
          ],
          { timeout: 100000 },
        );
        const data = readFileSync(file);
        bytes += data.length;
        verifyPackage(data, items[i + j]);
      }),
    );
    for (const result of group)
      if (result.status === "rejected") throw result.reason;
    if (bytes > 160 * 1024 * 1024)
      throw new Error("Dependencies exceed the local preview limit");
  }
  return bytes;
}
try {
  mkdirSync(packages);
  record("fetching");
  fetchSource();
  record("discovering");
  const { plan, discovery } = isolated("plan");
  record("downloading", { plan, discovery });
  const downloadedBytes = await download(plan.packages);
  record("rendering", { plan, discovery, downloadedBytes });
  const { screenshot, pressed, updated, updatedPressed, ...preview } =
    isolated("render");
  for (const [file, data] of [
    ["preview.png", screenshot],
    ["pressed.png", pressed],
    ["updated.png", updated],
    ["updated-pressed.png", updatedPressed],
  ]) {
    const png = Buffer.from(data, "base64");
    if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
      throw new Error("Missing browser screenshot");
    writeFileSync(path.join(output, file), png, { flag: "wx" });
  }
  record("passed", {
    plan,
    discovery,
    downloadedBytes,
    preview,
    trust: "untrusted-local",
  });
} catch (error) {
  const failure = error.stderr?.toString().trim() || error.message;
  record("blocked", {
    phase: events.at(-1).status,
    error: failure.slice(0, 1400),
  });
  console.error(failure.slice(0, 1400));
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
