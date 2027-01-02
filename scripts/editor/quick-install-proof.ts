import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { choosePackages, type PackageList } from "../../lib/cloud/runner/editor-packages";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { openComponent } from "../../lib/editor/source/open";
import { fixture } from "./benchmark-fixtures";
import { testBuild } from "./test-build";

process.env.STUDIO_CLOUD_RUNNER = "vercel";
const commit = "a".repeat(40);

type Plan = Parameters<typeof choosePackages>[0];
const entry = (rest: object = {}) => ({ version: "1.0.0", resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz", integrity: "sha512-x", ...rest });
const locked = {
  "": {},
  "node_modules/react": entry(), "node_modules/react-dom": entry({ dependencies: { scheduler: "1" } }), "node_modules/scheduler": entry(),
  "node_modules/next": entry({ dependencies: { "@swc/helpers": "1" }, optionalDependencies: { sharp: "1", "@next/swc-linux-x64-gnu": "1" },
    peerDependencies: { react: "1", sass: "1" }, peerDependenciesMeta: { sass: { optional: true } } }),
  "node_modules/@swc/helpers": entry(), "node_modules/sharp": entry(), "node_modules/@next/swc-linux-x64-gnu": entry(), "node_modules/sass": entry(),
  "node_modules/motion": entry({ dependencies: { tslib: "1" } }), "node_modules/tslib": entry(), "node_modules/motion/node_modules/tslib": entry(),
  "node_modules/@scope/icons": entry({ peerDependencies: { react: "1", theme: "1" } }), "node_modules/theme": entry(),
  "node_modules/typography": entry(), "node_modules/fancy-font": entry(), "node_modules/eslint": entry(), "node_modules/charts": entry(),
};
const plan = (sources: Record<string, string>, more: Partial<Plan> = {}): Plan => ({
  prefix: "", framework: "next", generators: [], workspaces: [], metadata: { "package-lock.json": { packages: locked } },
  sources: Object.fromEntries(Object.entries({ "package.json": "{}", ...sources }).map(([path, text]) => [path, Buffer.from(text)])), ...more,
});
const kept = (sources: Record<string, string>, more?: Partial<Plan>) => {
  const { list, left } = choosePackages(plan(sources, more), "app/page.tsx")!;
  assert.equal(list.packages.length + left.length, Object.keys(locked).length - 1, "Every package is either installed or known to be left out");
  return list.packages.map(({ path }) => path.replace("node_modules/", "")).sort();
};
const base = ["@swc/helpers", "next", "react", "react-dom", "scheduler"];

test("a page gets what its code, layouts and styles ask for, with everything those need", () => {
  assert.deepEqual(kept({ "app/page.tsx": "export default () => <p/>", "app/other/page.tsx": 'import "charts"' }), base);
  assert.deepEqual(kept({
    "app/page.tsx": 'import { Hero } from "@/parts/hero"; import type { Chart } from "charts"; import logo from "@/logo.png"; import fs from "node:fs"; export default Hero',
    "parts/hero.tsx": 'const lazy = () => import("@scope/icons/sun"); export function Hero() { return null }', "logo.png": "",
    "app/layout.tsx": 'import "./globals.css"; export { default } from "motion/react"',
    "app/globals.css": '@plugin "typography"; @font-face { src: url("fancy-font/files/a.woff2") }',
  }), [...base, "@scope/icons", "fancy-font", "motion", "motion/node_modules/tslib", "theme", "typography"].sort());
});

test("a page that can't be followed gets every package", () => {
  for (const [why, sources] of Object.entries<Record<string, string>>({
    "an unknown package": { "app/page.tsx": 'import "nowhere"' },
    "a computed import": { "app/page.tsx": "const load = name => import(name)" },
    "code that can't be read": { "app/page.tsx": "export default <" },
    "classes read from a package": { "app/page.tsx": 'import "./a.css"', "app/a.css": '@source "../node_modules/charts";' },
    "classes read by an older Tailwind": { "app/page.tsx": "", "tailwind.config.js": 'module.exports = { content: ["./node_modules/charts/**/*.js"] }' },
    "a language that is compiled": { "app/page.tsx": 'import "./a.scss"', "app/a.scss": '@use "charts";' },
    "styling set up in package.json": { "app/page.tsx": "", "package.json": '{ "postcss": { "plugins": {} } }' },
  })) assert.equal(kept(sources).length, Object.keys(locked).length - 1, why);
  assert.equal(choosePackages(plan({ "app/page.tsx": "" }, { framework: "vite" }), "app/page.tsx"), undefined);
  assert.equal(choosePackages(plan({ "app/page.tsx": "" }, { generators: ["scripts/make.js"] }), "app/page.tsx"), undefined);
});

/** One tar entry with the header fields the installer reads. */
function packed(name: string, body: string | Buffer, { type = "0", mode = "644", link = "" } = {}) {
  const header = Buffer.alloc(512), bytes = Buffer.from(body);
  header.write(name, 0); header.write(mode.padStart(7, "0"), 100); header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header.write(type, 156); header.write(link, 157); header.write("ustar", 257);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}
const pax = (key: string, value: string) => {
  const rest = ` ${key}=${value}\n`;
  let length = rest.length + 2;
  while (String(length).length + rest.length !== length) length++;
  return packed("PaxHeader", length + rest, { type: "x" });
};
const manifest = packed("package/package.json", "{}");
const long = "deep/".repeat(40) + "file.js";
const tarballs: Record<string, Buffer[]> = {
  good: [packed("package/", "", { type: "5" }), manifest, packed("package/cli.js", "run", { mode: "755" }), pax("path", "package/" + long), packed("short", "long"),
    packed("package/escape", "", { type: "2", link: "../../../outside" }), Buffer.alloc(1024)],
  climbs: [manifest, packed("package/../../../outside", "no")],
  absolute: [manifest, packed("/tmp/studio-outside", "no")],
  empty: [packed("package/index.js", "")],
  short: [manifest, packed("package/a.js", "x".repeat(600)).subarray(0, 700)],
};

test("Studio's installer writes exactly what a checked package holds, and stops at anything else", async t => {
  const gone = new Set<string>();
  const server = createServer((request, response) => {
    const name = request.url!.slice(1);
    if (name === "flaky" && !gone.has(name)) { gone.add(name); request.socket.destroy(); return; }
    const tar = tarballs[name === "flaky" ? "good" : name];
    response.writeHead(tar ? 200 : 404).end(tar && gzipSync(Buffer.concat(tar)));
  }).listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  const top = mkdtempSync(join(tmpdir(), "studio-quick-"));
  t.after(() => { server.close(); rmSync(top, { recursive: true, force: true }); });
  const wanted = (name: string, more: object = {}) => ({
    path: "node_modules/" + name, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`,
    integrity: "sha512-" + createHash("sha512").update(gzipSync(Buffer.concat(tarballs[name === "flaky" ? "good" : name] ?? []))).digest("base64"), ...more,
  });
  const sha1 = (name: string) => "sha1-" + createHash("sha1").update(gzipSync(Buffer.concat(tarballs[name]))).digest("base64");
  const install = async (packages: PackageList["packages"], links: PackageList["links"] = []) => {
    const dir = mkdtempSync(join(top, "app-"));
    mkdirSync(join(dir, "node_modules/left-behind"), { recursive: true });
    writeFileSync(join(dir, "list.json"), JSON.stringify({ packages, links }));
    await promisify(execFile)(process.execPath, [resolve("lib/cloud/runner/tools/editor/packages.mjs"), "list.json"], { cwd: dir, env: { PATH: process.env.PATH, NODE_ENV: "test" } });
    return (path: string) => join(dir, "node_modules", path);
  };

  const at = await install([wanted("good"), wanted("flaky"), wanted("missing", { os: ["aix"], optional: true })], [["node_modules/@acme/ui", "packages/ui"]]);
  assert.equal(readFileSync(at("good/" + long), "utf8"), "long");
  assert.equal(statSync(at("good/cli.js")).mode & 0o777, 0o755);
  assert.equal(statSync(at("good/package.json")).mode & 0o777, 0o644);
  assert.equal(readFileSync(at("flaky/cli.js"), "utf8"), "run", "A dropped connection is tried again");
  assert.equal(readlinkSync(at("@acme/ui")), "../../packages/ui");
  for (const path of ["good/escape", "missing", "left-behind"]) assert(!existsSync(at(path)), path);

  for (const integrity of [sha1("good"), undefined])
    assert.equal(readFileSync((await install([wanted("good", { integrity })]))("good/cli.js"), "utf8"), "run", "An old checksum, or none");

  for (const [what, list] of Object.entries({
    "a different file": [wanted("good", { integrity: "sha512-" + "A".repeat(86) + "==" })], "a different old file": [wanted("good", { integrity: sha1("short") })], "a missing file": [wanted("missing")],
    "another platform": [wanted("good", { os: ["aix"] })], "a path that climbs out": [wanted("climbs")], "an absolute path": [wanted("absolute")],
    "no package": [wanted("empty")], "a file that is cut off": [wanted("short")],
  })) await assert.rejects(install([wanted("good"), ...list]), { code: 1 }, what);
  assert(!existsSync(join(top, "outside")) && !existsSync("/tmp/studio-outside"));
});

test("a page that asks for a package that was left out is never drawn without it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-left-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, text: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  for (const name of ["react", "react-dom", "scheduler", "vite", "next"]) {
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    symlinkSync(resolve("node_modules", name), join(dir, "node_modules", name));
  }
  write("package.json", "{}");
  write("node_modules/kind/package.json", '{ "name": "kind", "main": "index.js" }');
  write("node_modules/kind/index.js", 'try { exports.word = require("quiet") } catch { exports.word = "plain" }');
  write("app/layout.tsx", "export default function Layout({ children }) { return <main>{children}</main> }");
  write("app/page.tsx", "export default function Page() { return <p>Tea</p> }");
  const open = (left: string[]) => openComponent({ folder: dir, file: "app/page.tsx", next: true, left });
  const left = ["node_modules/quiet", "node_modules/unused"];
  assert.match((await open(left)).html, /Tea/, "Leaving out what nobody asks for changes nothing");

  write("app/page.tsx", 'import { word } from "kind";\nexport default function Page() { return <p>{word}</p> }');
  assert.match((await open([])).html, /plain/);
  await assert.rejects(open(left), { issue: "packages" }, "A package that does without it would look different");
  write("app/page.tsx", "export default function Page() { return <p>Tea</p> }");
  write("app/layout.tsx", 'import "quiet";\nexport default function Layout({ children }) { return <main>{children}</main> }');
  await assert.rejects(open(left), { issue: "packages" }, "Not the page without its layout");
});

// Real packages, Studio's real builder and a simulated machine.
test("the page is the same however its packages arrive", async () => {
  await buildEditorRunner(process.cwd());
  const { files, file } = fixture("fresh-next");
  const lock = JSON.parse(files["package-lock.json"].toString()), pkg = JSON.parse(files["package.json"].toString());
  const name = "postcss-flexbugs-fixes";
  pkg.dependencies[name] = lock.packages[""].dependencies[name] = "5.0.2";
  lock.packages["node_modules/" + name] = { version: "5.0.2", resolved: `https://registry.npmjs.org/${name}/-/${name}-5.0.2.tgz`,
    integrity: "sha512-18f9voByak7bTktR2QgDveglpn9DTbBWPUzSOe9g0N4WR/2eSt6Vrcbf0hmspvMI6YWGywz6B9f7jzpFNJJgnQ==", peerDependencies: { postcss: "^8.1.4" } };
  const app = (config: string) => ({ ...files, "package.json": Buffer.from(JSON.stringify(pkg)), "package-lock.json": Buffer.from(JSON.stringify(lock)),
    [file]: Buffer.from('import "./fix.css";\n' + files[file]), "app/fix.css": Buffer.from(".fixed-here { flex: 1 }"),
    "postcss.config.mjs": Buffer.from(config) });
  const open = async (config: string, npm = false) => {
    let machines = 0;
    const page = await testBuild({ files: app(config), rootPath: "", repo: "test/shop", commit, wanted: { file } }, [], /private-value/,
      { framework: "next", npm, measure() {}, started() { machines++; } });
    return { page, machines };
  };
  const named = `export default { plugins: { "${name}": {} } }`;
  const quick = await open(named), npm = await open(named, true);
  assert.match(quick.page.html.match(/\.fixed-here[^}]*}/)?.[0] ?? "", /flex: ?1 1/);
  assert.deepEqual(quick, npm, "npm takes over on the same machine and draws the same page");
  assert.equal(quick.machines, 1);

  // The name can't be read from the code, so the page turns out to need more. npm starts again on a new machine.
  const hidden = await open(named.replace(name, name.slice(0, 8) + '" + "' + name.slice(8)).replace(/("postcss-" \+ "[^"]+")/, "[$1]"));
  assert.equal(hidden.machines, 2);
  assert.equal(hidden.page.html, quick.page.html);
});
