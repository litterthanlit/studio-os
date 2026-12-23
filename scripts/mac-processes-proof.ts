/** The Mac app's processes: real folders, real shells and real programs, in a home made for the test. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import { createRequire } from "node:module";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { AGENTS, agentCommand, agentStep, findAgents } from "../packages/mac/src/agents";
import { findApps } from "../packages/mac/src/apps";
import { installCommand } from "../packages/mac/src/command";
import { answers, findAddress, localAddresses, startApp } from "../packages/mac/src/dev-server";
import { readFolder } from "../packages/mac/src/folder";
import { Store } from "../packages/mac/src/store";
import { Terminal } from "../packages/mac/src/terminal";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const git = (cwd: string) => execFileSync("git", ["init", "-q"], { cwd });
const shellsHere = ["zsh", "bash", "fish", "sh"].flatMap((name) => {
  try { return [execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim()]; } catch { return []; }
});

async function files(root: string, list: Record<string, string>) {
  for (const [name, text] of Object.entries(list)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  return root;
}

async function until(what: () => boolean | Promise<boolean>, ms = 8000) {
  for (const end = Date.now() + ms; !await what();) {
    assert.ok(Date.now() < end, `waited too long for ${what}`);
    await sleep(50);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return !/^Z/.test(execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim());
  } catch { return false; }
};

const free = (port: number) => new Promise<boolean>((resolve) => {
  const server = createServer().once("error", () => resolve(false));
  server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
});

async function listening(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function freePort() {
  const server = createServer();
  const port = await listening(server);
  server.close();
  return port;
}

const ran = (terminal: Terminal) => new Promise<number>((resolve) => { terminal.onEnd(resolve); });

function addresses() {
  // Recorded from the tools themselves in a terminal.
  const vite = "\r\n  \u001b[32m\u001b[1mVITE\u001b[22m v8.4.5\u001b[39m  \u001b[2mready in \u001b[0m\u001b[1m205\u001b[22m\u001b[2m\u001b[0m ms\u001b[22m\r\n\r\n  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5391\u001b[22m/\u001b[39m\r\n  \u001b[32m➜\u001b[39m  \u001b[1mNetwork\u001b[22m: \u001b[36mhttp://192.0.2.2:\u001b[1m5391\u001b[22m/\u001b[39m  \u001b[2meth0\u001b[22m\r\n";
  const next = "\u001b[1m\u001b[38;2;173;127;168m▲ Next.js 16.4.6\u001b[39m\u001b[22m (webpack)\r\n- Local:         http://localhost:3391\r\n- Network:       http://192.0.2.2:3391\r\n\u001b[32m\u001b[1m✓\u001b[22m\u001b[39m Ready in 546ms\r\n";
  const nextTwice = "- Local:         http://localhost:3000\r\n- Network:       http://192.0.2.2:3000\r\n\u001b[32m\u001b[1m✓\u001b[22m\u001b[39m Ready in 351ms\r\n\u001b[31m\u001b[1m⨯\u001b[22m\u001b[39m Another \u001b[36mnext dev\u001b[39m server is already running.\r\n\r\n- Local:        \u001b[36mhttp://localhost:3391\u001b[39m\r\n- PID:          3348\r\n- Dir:          /tmp/nextapp\r\n\r\nYou can access the existing server at \u001b[36mhttp://localhost:3391\u001b[39m,\r\nor run \u001b[36mkill 3348\u001b[39m to stop it and start a new one.\r\n";
  const astro = "\u001b[42m\u001b[1m astro \u001b[22m\u001b[49m \u001b[32mv7.5.3\u001b[39m \u001b[2mready in\u001b[22m 96 \u001b[2mms\u001b[22m\r\n\u001b[2m┃\u001b[22m Local    \u001b[36mhttp://localhost:4393/\u001b[39m\r\n\u001b[2m┃\u001b[22m Network  \u001b[36mhttp://192.0.2.2:4393/\u001b[39m\r\n";
  const astroTwice = "Another astro dev server is already running.\r\n\r\n  URL:  http://localhost:4391\r\n  PID:  3285\r\n\r\nRun `astro dev stop` to stop it, or use `astro dev --force` to replace it.\r\n";
  // Written as their sources print them: listhen (Nuxt), react-dev-utils (Create React App), Parcel, React Router and Nuxt.
  const nuxt = "\n  \u001b[32m➜ Local:    \u001b[39m http://localhost:\u001b[1m3000\u001b[22m/ [copied to clipboard]\n  ➜ Network:  use --host to expose\n";
  const cra = "Compiled successfully!\n\nYou can now view shop in the browser.\n\n  \u001b[1mLocal:\u001b[22m            http://localhost:\u001b[1m3000\u001b[22m\n  \u001b[1mOn Your Network:\u001b[22m  http://192.168.1.4:\u001b[1m3000\u001b[22m\n";
  const parcel = "\u001b[34m\u001b[1mServer running at http://localhost:1234\u001b[22m\u001b[39m\n";
  const router = "[react-router-serve] http://localhost:3000 (http://192.168.1.4:3000)\n";
  const nuxtTwice = "\nAnother Nuxt dev server is already running:\n\n  URL:     http://localhost:3007/\n  PID:     12\n";

  const viteTwice = "\u001b[31merror when starting dev server:\r\n  Plugin: \u001b[35mvite:command-lock\u001b[31m\r\n  Error: Found another Vite dev process for this project at http://localhost:5821/ (PID 22538).\r\n  Pass --bypass-lock to bypass this check.\r\n      at scanCommandLocks (file:///tmp/shop/node_modules/vite/dist/node/cli.js:751:9)\u001b[39m\r\n";

  for (const [output, address] of [
    [viteTwice, "http://localhost:5821/"], [vite, "http://localhost:5391/"], [next, "http://localhost:3391/"], [nextTwice, "http://localhost:3391/"],
    [astro, "http://localhost:4393/"], [astroTwice, "http://localhost:4391/"], [nuxt, "http://localhost:3000/"],
    [cra, "http://localhost:3000/"], [parcel, "http://localhost:1234/"], [router, "http://localhost:3000/"], [nuxtTwice, "http://localhost:3007/"],
    ["Listening on http://0.0.0.0:3000\n", "http://localhost:3000/"],
    ["Listening on http://[::]:3000\n", "http://localhost:3000/"],
    ["Serving HTTP on http://*:3000.\n", "http://localhost:3000/"],
    ["ready at https://127.0.0.1:8443/app/\n", "https://127.0.0.1:8443/app/"],
    ["open http://[::1]:5173/\n", "http://[::1]:5173/"],
    ["http://shop.localhost:1355\n", "http://shop.localhost:1355/"],
    ["API listening on http://localhost:4000\n  ➜  Local:   http://localhost:5173/\n", "http://localhost:5173/"],
    ["[HPM] Proxy created: /api  -> http://localhost:8000\nServer started on http://localhost:3000.\n", "http://localhost:3000/"],
  ] as const) assert.equal(findAddress(output), address, JSON.stringify(output));

  for (const output of [
    "Docs: https://nextjs.org/docs/messages\n",
    "  ➜  Network: http://192.168.1.4:5173/\n",
    "see http://localhost.example.com:3000 and http://localhost:80@example.com\n",
    "https://example.com/open?url=http://localhost:3000\n",
    "[vite] http proxy error: http://localhost:8000\n",
    "Error: Found another Vite config at http://localhost:8000\n",
    "Error: could not reach another service already at http://localhost:8000\n",
    "  /api → http://localhost:8000\n",
    "Debugger listening on ws://127.0.0.1:9229/abc\n",
    "Something is already running on port 3000.\n",
    "",
  ]) assert.equal(findAddress(output), null, JSON.stringify(output));
}

async function folders(base: string, home: string) {
  const shop = await files(path.join(base, "shop"), { "package.json": JSON.stringify({ scripts: { dev: "vite", start: "x" }, dependencies: { a: "1" } }) });
  git(shop);
  const first = readFolder(shop);
  assert.deepEqual([first.name, first.root, first.path], ["shop", shop, shop]);
  assert.match(first.project, /^mac[0-9a-f]{12}$/);
  assert.deepEqual(first.run && [first.run.command, first.run.shell], ["npm install, then npm run dev", ["/bin/sh", "-c", "npm install && npm run dev"]]);
  await mkdir(path.join(shop, "node_modules"));
  const next = readFolder(shop).run!;
  assert.deepEqual([next.command, next.shell, next.scripts], ["npm run dev", ["npm", "run", "dev"], [["dev", "vite"]]]);
  assert.equal(next.plan.run, first.run!.plan.run, "installing changes nothing about what runs after it");
  assert.ok(first.run!.plan.install && !next.plan.install);
  await symlink(shop, path.join(base, "link"));
  assert.equal(readFolder(path.join(base, "link")).project, first.project, "one repo is one project, however it is reached");

  const mono = await files(path.join(base, "mono"), {
    "package.json": JSON.stringify({ workspaces: ["apps/*"] }), "pnpm-lock.yaml": "", "node_modules/.keep": "",
    "apps/web/package.json": JSON.stringify({ scripts: { start: "node ." } }),
  });
  git(mono);
  const web = readFolder(path.join(mono, "apps", "web"));
  assert.deepEqual([web.name, web.root, web.run?.command], ["web", mono, "pnpm run start"]);
  assert.equal(web.project, readFolder(mono).project);

  for (const [lock, manager] of [["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"], ["package-lock.json", "npm"]]) {
    const app = await files(path.join(base, `with-${lock}`), { "package.json": JSON.stringify({ scripts: { dev: "x" } }), [lock!]: "" });
    assert.equal(readFolder(app).run?.command, `${manager} run dev`, lock);
    assert.equal(readFolder(app).root, null);
  }
  const named = await files(path.join(base, "named"), { "package.json": JSON.stringify({ packageManager: "yarn@4.1.0", scripts: { dev: "x" } }), "package-lock.json": "" });
  assert.equal(readFolder(named).run?.command, "yarn run dev");
  const odd = await files(path.join(base, "odd"), { "package.json": JSON.stringify({ packageManager: "rm -rf /", scripts: { "dev; id": "x", build: "x" } }) });
  assert.equal(readFolder(odd).run, null);
  assert.equal(readFolder(await files(path.join(base, "plain"), { "index.html": "" })).run, null);

  git(home);
  const inHome = await files(path.join(home, "site"), { "index.html": "" });
  assert.equal(readFolder(inHome).root, null, "the home folder is never the repo");
  await rm(path.join(home, ".git"), { recursive: true });

  const huge = await files(path.join(base, "huge"), { "package.json": "{}" });
  await truncate(path.join(huge, "package.json"), 3 * 1024 * 1024);
  for (const [folder, message] of [
    [await files(path.join(base, "broken"), { "package.json": "{ nope" }), /can’t read package\.json/],
    [await files(path.join(base, "list"), { "package.json": "[]" }), /can’t read package\.json/],
    [huge, /can’t read package\.json/],
    [path.join(shop, "package.json"), /That is a file/],
    [path.join(base, "gone"), /isn’t there anymore/],
  ] as const) assert.throws(() => readFolder(folder), { message }, folder);
}

const manifest = (more: object = {}, uses = "vite") => JSON.stringify({ scripts: { dev: "x" }, dependencies: { [uses]: "1" }, ...more });

/** Records every path that is read while `work` runs, and can stand in the way of some of them. */
async function watching<T>(work: () => Promise<T>, instead: (file: string) => Promise<never> | undefined = () => undefined) {
  const promises = createRequire(__filename)("node:fs/promises") as Record<string, (file: string, ...rest: unknown[]) => Promise<unknown>>;
  const usual = ["readdir", "lstat", "stat", "readFile"].map((name) => [name, promises[name]!] as const);
  const read: Array<[string, string]> = [];
  for (const [name, real] of usual) promises[name] = (file, ...rest) => { read.push([name, file]); return instead(file) ?? real(file, ...rest); };
  try {
    return { result: await work(), read };
  } finally {
    for (const [name, real] of usual) promises[name] = real;
  }
}

async function finding(base: string) {
  const home = path.join(base, "finder");
  const outside = await files(path.join(base, "not-home"), { "linked/package.json": manifest(), "package.json": manifest() });
  const apps: Record<string, string> = {
    "code/shop": manifest(), "code/next": manifest({}, "next"), "a/b/c": manifest(), "kit": manifest({ scripts: { start: "x" }, devDependencies: { "@sveltejs/kit": "1" }, dependencies: {} }),
    "remix": manifest({}, "@remix-run/react"), "site": manifest({ dependencies: { react: "1", "react-scripts": "1" } }),
    "mono": manifest({ workspaces: ["apps/*"], packageManager: "yarn@4.0.0" }), "mono/apps/web": manifest(), "mono/packages/ui": manifest(),
    "deep/er/space/apps/web": manifest(), "deep/er/space/packages/docs": manifest(),
    "work/public": manifest(),
  };
  const others: Record<string, string> = {
    "a/b/d/e": manifest(), "code/shop/one": manifest(), "code/node_modules/dep": manifest(), ".hidden/app": manifest(), "code/.cache": manifest(),
    "phone": manifest({ dependencies: { expo: "1", react: "1", "react-native": "1" } }), "native": manifest({ dependencies: { react: "1", "react-native": "1" } }),
    "idle": manifest({ scripts: { build: "x" } }), "server": manifest({}, "express"), "broken": "{ nope", "list": "[]",
    "deep/er/space": JSON.stringify({ private: true }),
    // Not a workspace, so what is this deep stays unseen.
    "plain/er/still": "{}", "plain/er/still/apps/web": manifest(),
  };
  const protectedOnes = ["Desktop", "documents", "DOWNLOADS", "Library", "Pictures", "Movies", "Music", "Public", "Applications"];
  for (const name of protectedOnes) others[`${name}/app`] = manifest();
  await files(home, Object.fromEntries(Object.entries({ ...apps, ...others }).map(([folder, text]) => [`${folder}/package.json`, text])));
  await files(home, { "deep/er/space/pnpm-workspace.yaml": "", "deep/er/space/pnpm-lock.yaml": "", "huge/package.json": manifest(), "code/next/yarn.lock": "", "code/next/node_modules/.keep": "" });
  await truncate(path.join(home, "huge", "package.json"), 3 * 1024 * 1024);
  await symlink(path.join(outside, "linked"), path.join(home, "shortcut"));
  await mkdir(path.join(home, "borrowed"));
  await symlink(path.join(outside, "package.json"), path.join(home, "borrowed", "package.json"));
  for (const repo of ["code/shop", "mono", "deep/er/space"]) git(path.join(home, repo));
  // An empty .git folder is not a repo.
  await mkdir(path.join(home, "kit", ".git"));
  await files(home, { "remix/.git": "gitdir: ../code/shop/.git\n" });

  const before = { HOME: process.env.HOME, PATH: process.env.PATH };
  const bin = await files(path.join(base, "spy"), { git: `#!/bin/sh\necho ran >> "${base}/git-ran"\nexit 1\n` });
  await chmod(path.join(bin, "git"), 0o755);
  try {
    Object.assign(process.env, { HOME: home, PATH: `${bin}:${before.PATH}` });
    const unbounded = { folders: 4000, ms: 20_000 };
    // Only eight are returned, so the fixtures are looked at in two halves to see each of them.
    const names = Object.keys(apps);
    const seen = new Map<string, string | null>();
    let clock = Date.now() / 1000;
    const touch = async (folder: string) => {
      clock += 10;
      await utimes(path.join(home, folder, "package.json"), clock, clock);
    };
    let read: Array<[string, string]> = [];
    for (const half of [names.slice(0, 7), names.slice(7)]) {
      for (const folder of half) await touch(folder);
      const looked = await watching(() => findApps(home, unbounded));
      read = looked.read;
      assert.equal(looked.result.length, 8, "No more than eight.");
      const newest = looked.result.slice(0, half.length).map((each) => path.relative(home, each.folder));
      assert.deepEqual(newest, [...half].reverse(), "The most recently worked on comes first.");
      for (const each of looked.result) seen.set(path.relative(home, each.folder), each.command);
    }
    assert.deepEqual([...seen.keys()].sort(), [...names].sort(), "These are the apps, and nothing else is.");
    assert.ok(!existsSync(path.join(base, "git-ran")), "Git is not run while looking.");
    // Made the newest of all, so any that counted would be among the eight.
    for (const folder of Object.keys(others)) await touch(folder);
    for (const each of await findApps(home, unbounded)) assert.ok(names.includes(path.relative(home, each.folder)), `${each.folder} is not to be offered`);

    assert.ok(read.some(([name, file]) => name === "readdir" && file === path.join(home, "code")), "What is read is being watched.");
    for (const name of [...protectedOnes, "shortcut", ".hidden", "code/node_modules", "a/b/d/e", "plain/er/still/apps"]) {
      const at = path.join(home, name);
      assert.deepEqual(read.filter(([, file]) => file === at || file.startsWith(at + path.sep)), [], `${name} is never opened`);
    }
    assert.deepEqual(read.filter(([name, file]) => name === "readFile" && file.includes("borrowed")), [], "No link is followed.");

    // From here Git is the real one, which readFolder asks.
    process.env.PATH = before.PATH;
    for (const [folder, command] of seen) assert.equal(command, readFolder(path.join(home, folder)).run?.command, `${folder}: what is shown is what runs`);
    assert.equal(seen.get("mono/apps/web"), "yarn install, then yarn run dev");
    assert.equal(seen.get("deep/er/space/apps/web"), "pnpm install, then pnpm run dev");
    assert.equal(seen.get("code/next"), "yarn run dev");

    // What Git writes in the repo counts as work on the app.
    for (const [file, app] of [[".git/index", "code/shop"], [".git/logs/HEAD", "deep/er/space/apps/web"]] as const) {
      const repo = app === "code/shop" ? app : "deep/er/space";
      await files(path.join(home, repo), { [file]: "" });
      clock += 10;
      await utimes(path.join(home, repo, file), clock, clock);
      const [first] = await findApps(home, unbounded);
      assert.ok(first!.folder.startsWith(path.join(home, repo)), file);
    }

    const counted = await watching(() => findApps(home, { folders: 5, ms: 20_000 }));
    assert.equal(counted.read.filter(([name]) => name === "readdir").length, 5);
    assert.deepEqual((await findApps(home, { folders: 0, ms: 20_000 })), []);

    // A disk that stops answering: what was found by then is what there is.
    const stuck = path.join(home, "work");
    const at = Date.now();
    let patience: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<never>((_, reject) => { patience = setTimeout(() => reject(new Error("The looking never ended.")), 5000); });
    const partial = await watching(() => Promise.race([findApps(home, { folders: 4000, ms: 300 }), gaveUp]), (file) => (file === stuck ? new Promise<never>(() => {}) : undefined));
    clearTimeout(patience);
    assert.ok(Date.now() - at < 3000);
    assert.ok(partial.result.length > 0 && partial.result.every((each) => !each.folder.startsWith(stuck)));
    const refused = await watching(() => findApps(home, unbounded), (file) => (file === path.join(home, "code") ? Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) : undefined));
    assert.ok(refused.result.length > 0 && refused.result.every((each) => !each.folder.includes(`${path.sep}code${path.sep}`)));
    assert.deepEqual(await findApps(path.join(base, "no such home")), []);

    // With no limits given, the usual ones still find what is near.
    assert.equal((await findApps(home)).length, 8);
    git(home);
    await files(home, { "yarn.lock": "" });
    for (const { folder, command } of await findApps(home, unbounded)) assert.equal(command, readFolder(folder).run?.command, "the home folder is never the repo");
  } finally {
    Object.assign(process.env, before);
  }
}

function commands() {
  const command = "/Users/sam/.studio-os/bin/studio-os";
  const ideas = `${command} ideas --project mac0123456789ab`;
  const claude = agentCommand("claude", { command, project: "mac0123456789ab" });
  const message = `I want to try ideas in my running app. It is already open in Studio. Run \`${ideas}\` in this folder and do what it prints. Run it again after each step, until I say I’m done.`;
  assert.deepEqual(claude, ["claude", message, "--allowedTools", `Bash(${ideas})`, `Bash(${ideas} --wait 3600)`, "Edit(/.studio-os/ideas/**)"]);
  assert.deepEqual(agentCommand("codex", { command, project: "mac0123456789ab" }), ["codex", message]);
  assert.deepEqual(agentCommand("cursor", { command, project: "mac0123456789ab" }), ["cursor-agent", message]);
  assert.ok(agentCommand("claude", { command: "/Users/Sam Li/x", project: "p" })[3] === "Bash('/Users/Sam Li/x' ideas --project p)");
  assert.doesNotMatch(claude.join(" "), /dangerously|skip-permissions|permission-mode/);
  for (const { get } of Object.values(AGENTS)) assert.match(get, /^https:\/\//);

  const facts = { agent: "claude", running: true, started: true, owed: "asked", listening: false, waiting: false, quietFor: 0 } as const;
  assert.deepEqual(agentStep({ ...facts, agent: null }), { step: "none" });
  assert.deepEqual(agentStep({ ...facts, started: false }), { step: "none" });
  assert.deepEqual(agentStep({ ...facts, running: false }), { step: "stopped", agent: "claude", unfinished: true });
  assert.deepEqual(agentStep({ ...facts, running: false, owed: "nothing" }), { step: "stopped", agent: "claude", unfinished: false });
  assert.equal(agentStep({ ...facts, owed: "nothing", quietFor: 60_000 }).step, "ready");
  assert.equal(agentStep({ ...facts, listening: true, quietFor: 60_000 }).step, "ready");
  assert.equal(agentStep({ ...facts, quietFor: 7999 }).step, "working");
  assert.equal(agentStep({ ...facts, quietFor: 8000 }).step, "needs-you");
  assert.equal(agentStep({ ...facts, owed: "working", quietFor: 9000 }).step, "needs-you");
  assert.equal(agentStep({ ...facts, waiting: true }).step, "needs-you", "drawing is no answer");
  assert.equal(agentStep({ ...facts, waiting: true, listening: true }).step, "ready");
}

async function stores(base: string) {
  const file = path.join(base, "kept", "studio.json");
  const empty = { recent: [], agent: null, trusted: {}, panel: 240, addresses: {} };
  assert.deepEqual(new Store(file).kept, empty);
  const store = new Store(file);
  const recent = Array.from({ length: 10 }, (_, n) => ({ folder: `/a/${n % 9}`, name: `${n}` }));
  store.change({ recent, agent: "codex", trusted: { "/a": "plan" }, panel: 420, bounds: { x: 1, y: 2, width: 800, height: 600 }, addresses: { "/a": "http://localhost:1/" } });
  const again = new Store(file).kept;
  assert.deepEqual(again, store.kept);
  assert.equal(again.recent.length, 8);
  assert.deepEqual([again.recent[0]!.folder, again.trusted, again.bounds?.width], ["/a/0", { "/a": "plan" }, 800]);
  assert.deepEqual(await readdir(path.dirname(file)), ["studio.json"], "nothing is left beside it");
  for (const text of ["", "{", "null", "[1]", "7", '{"recent":"x","agent":"vim","trusted":["/a"],"panel":"big","bounds":{"x":1},"addresses":[1]}', '{"panel":-4,"recent":[null,1,{"folder":1}]}']) {
    await writeFile(file, text);
    assert.deepEqual(new Store(file).kept, empty, text);
  }
  await rm(file);
  const lid = new Store(file);
  lid.change({ welcomed: true, last: "/a" });
  assert.deepEqual(new Store(file).kept, { ...empty, welcomed: true, last: "/a" });
  lid.change({ last: undefined });
  assert.deepEqual(new Store(file).kept, { ...empty, welcomed: true });
  await writeFile(file, '{"welcomed":"yes","last":7}');
  assert.deepEqual(new Store(file).kept, empty);
  await rm(file);
  await mkdir(file);
  const blocked = new Store(file);
  blocked.change({ agent: "claude" });
  assert.equal(blocked.kept.agent, "claude", "a disk that refuses is not the end");
}

async function install(base: string) {
  const home = path.join(base, "install-home");
  const source = await files(base, { "built.cjs": "#!/usr/bin/env node\nconsole.log('one');\n" }).then(() => path.join(base, "built.cjs"));
  await mkdir(home);
  const target = installCommand(home, source);
  assert.equal(target, path.join(home, ".studio-os", "bin", "studio-os"));
  assert.equal(execFileSync(target, { encoding: "utf8" }), "one\n");
  assert.equal((await readFile(target, "utf8")).match(/^#!/gm)?.length, 1);
  for (const at of [path.dirname(target), path.dirname(path.dirname(target)), target]) assert.equal((await stat(at)).mode & 0o777, 0o700, at);
  const before = (await stat(target)).ino;
  installCommand(home, source);
  assert.equal((await stat(target)).ino, before, "the same code is not written again");
  await chmod(target, 0o600);
  await writeFile(source, "console.log('two');\n");
  assert.equal(execFileSync(installCommand(home, source), { encoding: "utf8" }), "two\n");

  const outside = await files(path.join(base, "outside"), { "mine": "keep" });
  for (const link of [target, path.dirname(target)]) {
    await rm(link, { recursive: true, force: true });
    await symlink(link === target ? path.join(outside, "mine") : outside, link);
    assert.throws(() => installCommand(home, source), /couldn’t add its command/);
    assert.deepEqual([await readdir(outside), await readFile(path.join(outside, "mine"), "utf8")], [["mine"], "keep"]);
    await rm(link);
    installCommand(home, source);
  }
}

/** Writes what it was given to a file, so no terminal gets a say in how it reads. */
const TELL = "require('fs').writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() }))";

async function shells(base: string, home: string) {
  const awkward = ["two words", "it’s \"quoted\" and 'quoted'", "$HOME `id` $(id) !! \\n", "line one\nline two", "", "*", "~", "=ls", "-c", "--help", ";&|<>", "é 👍"];
  const folder = await files(path.join(base, "where it runs"), { ".keep": "" });
  const elsewhere = await files(path.join(base, "elsewhere"), { ".keep": "" });
  const rc = `echo "welcome, this is noise"\ncd "${elsewhere}"\n`;
  await files(home, {
    ".zshrc": rc, ".bash_profile": rc, ".profile": rc, ".config/fish/config.fish": rc,
  });
  Object.assign(process.env, { ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--no-warnings", NODE_ENV: "production", npm_config_prefix: "/x", CLAUDECODE: "1", NPM_TOKEN_OF_THEIRS: "1" });
  delete process.env.LANG;
  const usual = process.env.SHELL;

  for (const shell of shellsHere) {
    process.env.SHELL = shell;
    const out = path.join(base, `told-${path.basename(shell)}.json`);
    const terminal = new Terminal({ command: [process.execPath, "-e", TELL, out, ...awkward], cwd: folder, env: { BROWSER: "none" } });
    assert.equal(await ran(terminal), 0, `${shell}: ${terminal.text}`);
    const told = JSON.parse(await readFile(out, "utf8")) as { args: string[]; env: Record<string, string>; cwd: string };
    assert.deepEqual(told.args, awkward, shell);
    assert.equal(told.cwd, folder, `${shell} runs in the folder, whatever the shell files do`);
    for (const name of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_ENV", "npm_config_prefix", "CLAUDECODE"]) assert.equal(told.env[name], undefined, `${shell} ${name}`);
    assert.deepEqual([told.env.TERM, told.env.BROWSER, told.env.SHELL, told.env.NPM_TOKEN_OF_THEIRS], ["xterm-256color", "none", shell, "1"]);
    assert.ok(told.env.LANG || told.env.LC_ALL || told.env.LC_CTYPE);
  }
  for (const name of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_ENV", "npm_config_prefix", "CLAUDECODE", "NPM_TOKEN_OF_THEIRS"]) delete process.env[name];
  process.env.SHELL = usual;
  for (const name of [".zshrc", ".bash_profile", ".profile", ".config"]) await rm(path.join(home, name), { recursive: true });
}

async function talking(base: string) {
  const echo = "process.stdout.write('ready\\n'); process.stdin.setEncoding('utf8').on('data', (t) => { process.stdout.write(`got ${t.trim()} ${process.stdout.columns}x${process.stdout.rows}\\n`); if (t.includes('bye')) process.exit(3); })";
  const terminal = new Terminal({ command: [process.execPath, "-e", echo], cwd: base });
  let heard = "";
  const stop = terminal.onText((text) => { heard += text; });
  await until(() => terminal.text.includes("ready"));
  await sleep(300);
  assert.ok(terminal.running && terminal.quietFor >= 250);
  terminal.resize(101, 33);
  terminal.resize(0, Number.NaN);
  // The program hears of its new size a moment later.
  await sleep(200);
  terminal.write("hello\r");
  await until(() => terminal.text.includes("got hello 101x33"));
  assert.ok(terminal.quietFor < 250 && heard.includes("got hello"));
  stop();
  const ended = ran(terminal);
  terminal.write("bye\r");
  assert.equal(await ended, 3);
  assert.equal(terminal.running, false);
  assert.ok(!heard.includes("got bye"));
  terminal.write("late");
  terminal.resize(80, 24);
  assert.equal(await ran(terminal), 3, "asking late still answers");
  await terminal.stop();
  await terminal.stop();

  const silent = new Terminal({ command: ["sleep", "30"], cwd: base });
  await sleep(500);
  assert.equal(silent.quietFor, 0, "a program that has said nothing yet is not quiet yet");
  const code = ran(silent);
  await silent.stop();
  assert.ok(await code > 128);
  const missing = new Terminal({ command: ["no-such-program-here"], cwd: base });
  assert.notEqual(await ran(missing), 0);

  const loud = "for (let i = 0; i < 30000; i++) process.stdout.write('\\x1b[38;2;10;20;30m👍👍👍\\x1b[0m' + (i % 997 ? '' : 'x')); process.stdout.write('the end')";
  const long = new Terminal({ command: [process.execPath, "-e", loud], cwd: base });
  await ran(long);
  assert.ok(long.text.length <= 400_000 && long.text.length > 300_000 && long.text.endsWith("the end"), String(long.text.length));
  assert.match(long.text, /^(\x1b|👍|x)/u, "it starts neither inside a character nor inside a sequence");
}

/** A program that won't leave when asked, holds a port, and says who it is. */
const STUBBORN = `
  const { spawn } = require("child_process");
  const [role, out, port] = process.argv.slice(2);
  require("fs").appendFileSync(out, role + " " + process.pid + "\\n");
  if (role !== "polite") for (const name of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(name, () => {});
  if (role === "server") {
    require("http").createServer((q, s) => s.end("ok")).listen(Number(port), "127.0.0.1");
    spawn(process.execPath, [__filename, "worker", out], { stdio: "inherit" });
    spawn(process.execPath, [__filename, "apart", out], { stdio: "ignore", detached: true }).unref();
  }
  setInterval(() => {}, 1000);
`;

async function trees(base: string) {
  const app = await files(path.join(base, "tree"), { "stubborn.js": STUBBORN });
  const started = async (out: string, count: number) => {
    const read = async () => (await readFile(out, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
    await until(async () => (await read()).length >= count);
    return (await read()).map((line) => Number(line.split(" ")[1]));
  };

  const port = await freePort();
  const out = path.join(app, "pids");
  const terminal = new Terminal({ command: ["/bin/sh", "-c", `"${process.execPath}" stubborn.js server pids ${port}; true`], cwd: app });
  const pids = await started(out, 3);
  await until(() => answers(`http://localhost:${port}`));
  const before = Date.now();
  await terminal.stop();
  assert.ok(Date.now() - before >= 900, "they were asked politely first");
  assert.deepEqual(pids.filter(alive), []);
  assert.ok(await free(port));
  assert.equal(terminal.running, false);

  const quick = new Terminal({ command: [process.execPath, "stubborn.js", "polite", "one"], cwd: app });
  await started(path.join(app, "one"), 1);
  const at = Date.now();
  await quick.stop();
  assert.ok(Date.now() - at < 1500, "one that leaves when asked isn't waited for");

  // The program ends by itself and leaves something behind.
  const orphan = new Terminal({ command: ["/bin/sh", "-c", `"${process.execPath}" stubborn.js orphan left & sleep 1`], cwd: app });
  const [left] = await started(path.join(app, "left"), 1);
  await ran(orphan);
  await until(() => !alive(left!));
}

async function agents(base: string, home: string) {
  const bin = await files(path.join(base, "agent bin"), { claude: "#!/bin/sh\nprintf '%s' \"$1\" > \"$HOME/said\"\n", "cursor-agent": "#!/bin/sh\n" });
  for (const name of ["claude", "cursor-agent"]) await chmod(path.join(bin, name), 0o755);
  // The stand-ins are only on the PATH that the person's own shell file sets.
  const shellFiles = (rest: string) => {
    const rc = `echo noise; printf 'no newline'\nexport PATH="${[bin, rest].filter(Boolean).join(":")}"\nalias codex=true\n`;
    return files(home, { ".zshrc": rc, ".bash_profile": rc, ".profile": rc, ".config/fish/config.fish": `echo noise\nset -x PATH "${bin}" ${rest}\nalias codex true\n` });
  };
  const usual = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  // Whatever agents this computer really has stay out of it. Its own shell files run first and can add them, so nothing of that PATH is kept.
  await shellFiles("");
  for (const shell of shellsHere.filter((each) => !each.endsWith("/sh"))) {
    process.env.SHELL = shell;
    assert.deepEqual(await findAgents(), ["claude", "cursor"], shell);
  }
  await shellFiles("$PATH");
  return { bin, restore: () => { process.env.PATH = usual; } };
}

async function started(base: string, home: string) {
  const session = await agents(base, home);
  process.env.SHELL = shellsHere.find((each) => each.endsWith("/bash"))!;
  const command = agentCommand("claude", { command: "/x/studio-os", project: "mac1" });
  const claude = new Terminal({ command, cwd: base });
  assert.equal(await ran(claude), 0, claude.text);
  assert.equal(await readFile(path.join(home, "said"), "utf8"), command[1], "the message arrives whole");

  await files(session.bin, { slow: "#!/bin/sh\n" });
  await files(home, { ".bash_profile": "sleep 30\n" });
  const at = Date.now();
  assert.deepEqual(await findAgents(), []);
  assert.ok(Date.now() - at < 9500, "a shell that hangs is given up on");
  await rm(path.join(home, ".bash_profile"));
  session.restore();

  const app = async (name: string, program: string) => {
    const folder = await files(path.join(base, name), { "package.json": JSON.stringify({ scripts: { dev: `"${process.execPath}" app.js` } }), "app.js": program });
    return readFolder(folder);
  };
  const serve = (port: number) => `require("http").createServer((q, s) => { s.statusCode = 500; s.end(); }).listen(${port}, () => console.log("  Local:   http://localhost:\\x1b[1m${port}\\x1b[22m/"));`;

  const port = await freePort();
  const running = startApp(await app("served", serve(port)));
  assert.equal(await running.address, `http://localhost:${port}/`, running.terminal.text);
  await running.terminal.stop();
  assert.ok(await free(port));

  // Its address can be long gone from what the terminal holds before it has been the one for long enough.
  const chatty = await freePort();
  const logs = startApp(await app("chatty", `${serve(chatty)}\nsetTimeout(() => { for (let n = 0; n < 9000; n++) console.log("GET http://localhost:1/ " + "x".repeat(60)); }, 300);`));
  assert.equal(await logs.address, `http://localhost:${chatty}/`);
  assert.ok(!logs.terminal.text.includes("Local:"));
  await logs.terminal.stop();
  assert.deepEqual(localAddresses("  \x1b[32mLocal\x1b[39m:   http://localhost:3000/\r\n  Network: http://10.0.0.2:3000/\r\nAPI http://localhost:4000\r\n- Local: http://localhost:3001"), ["http://localhost:3000/", "http://localhost:3001/"]);

  const none = startApp(await app("crashes", `console.log("Local: http://localhost:${await freePort()}/"); process.exit(1)`));
  assert.equal(await none.address, null);
  const silent = startApp(await app("silent", "console.log('built')"));
  assert.equal(await silent.address, null);

  // Another one already serves the folder: this one says where and leaves.
  const other = createHttp((_, response) => response.end("here"));
  const there = await listening(other);
  const second = startApp(await app("second", `console.log("- Local: http://localhost:1\\nAnother next dev server is already running.\\n\\n- Local: http://localhost:${there}"); process.exit(1)`));
  assert.equal(await second.address, `http://localhost:${there}/`, second.terminal.text);
  assert.ok(await answers(`http://shop.localhost:${there}`));
  const third = startApp(await app("third", `console.log("error when starting dev server:\\n  Error: Found another Vite dev process for this project at http://localhost:${there}/ (PID 1)."); process.exit(1)`));
  assert.equal(await third.address, `http://localhost:${there}/`, third.terminal.text);
  other.close();
  other.closeAllConnections();
  assert.equal(await answers(`http://localhost:${there}`), false);
}

async function secure(base: string) {
  const key = path.join(base, "key.pem");
  const cert = path.join(base, "cert.pem");
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
  } catch {
    console.log("skipped (no openssl): a certificate this computer made");
    return;
  }
  const server = createHttps({ key: await readFile(key), cert: await readFile(cert) }, (_, response) => response.end());
  const port = await listening(server);
  assert.ok(await answers(`https://localhost:${port}`));
  assert.ok(await answers(`https://127.0.0.1:${port}`));
  server.close();
  assert.equal(await answers("not an address"), false);
}

async function main() {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "mac-processes-")));
  const home = path.join(base, "home");
  await mkdir(home);
  const before = { ...process.env };
  process.env.SHELL = shellsHere.find((each) => each.endsWith("/bash"));
  process.env.HOME = home;
  delete process.env.ZDOTDIR;
  delete process.env.XDG_CONFIG_HOME;
  try {
    addresses();
    commands();
    await folders(base, home);
    await finding(base);
    await stores(base);
    await install(base);
    await secure(base);
    let terminals = true;
    try { createRequire(path.resolve("packages/mac/package.json")).resolve("node-pty"); } catch { terminals = false; }
    if (terminals) {
      await shells(base, home);
      await talking(base);
      await trees(base);
      await started(base, home);
      console.log(`Terminals proved with ${shellsHere.join(", ")}.`);
    } else {
      console.log("skipped (node-pty is not installed in packages/mac): terminals, shells and starting programs");
    }
    console.log("Mac processes proof passed.");
  } finally {
    process.env = before;
    await rm(base, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
