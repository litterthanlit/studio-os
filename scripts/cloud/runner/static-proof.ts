/** Offline HTML proof. Only the built-in page and a byte-pinned public Vyo
 * fixture may be opened in local Chromium. Never run arbitrary repository code. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { Sandbox } from "@vercel/sandbox";
import { applyEdits, exactEdits } from "../../../lib/cloud/edits";
import { capture } from "../../../lib/cloud/runner/capture.mjs";
import { preparePlan } from "../../../lib/cloud/runner/preview";
import { runIsolated, sanitizeFrame } from "../../../lib/cloud/runner/sandbox";
import { prepareAdaptive } from "../../../lib/cloud/runner/adaptive-plan";
import { inlineDrawing } from "../../../lib/cloud/adaptive/inline";
import { createAdaptiveOption } from "../../../lib/cloud/adaptive";
import { staticEntry, staticPreview, staticSource } from "../../../lib/cloud/runner/static";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
import { cloudRouteSchema } from "../../../lib/cloud/schema";
import type { CloudFrame, CloudOption, CloudResponse, RenderInput } from "../../../lib/cloud/types";
import type { Snapshot } from "../../../lib/cloud/store";
import { launchBrowser } from "./browser";

const poster = "explorations/2026-11-23-editorial-grammars/h-v3-hypher-styles/hypher-contour.html";
const commit = "8760a87674af674edf72fc6b89b85dcc1869b5d7";
const pin = "f3a28b54db5038b8be548d514b9e30e34ce00b696352dcb3e190252190da336a";
const prefix = "/_studio/static/";
const sample = Buffer.from(`<!doctype html><style>body{margin:0}</style>
  <canvas id="luminous" width="600" height="400"></canvas>
  <script>const ctx=document.querySelector("canvas").getContext("2d");
  ctx.fillStyle="#dc2525";ctx.fillRect(0,0,600,400)</script>`);

async function sourceProof() {
  const path = "art/examples/demo.html";
  const nested = "series/".repeat(36) + "Poster v2.html";
  assert.equal(staticEntry("art", cloudRouteSchema.parse(prefix + nested)!), "art/" + nested);
  assert(!cloudRouteSchema.safeParse("/app/Poster v2.html").success);
  assert(!cloudRouteSchema.safeParse("/" + "x".repeat(256)).success);
  assert.equal(staticEntry("art", prefix + "examples/demo.html"), path);
  assert.equal(staticEntry("", "/examples/demo.html"), undefined);
  for (const bad of [
    "/a.html",
    "../a.html",
    "dir//a.html",
    ".env/keys.html",
    "a.js",
    "a%2fb.html",
    "node_modules/x.html",
    "a\\b.html",
    "a.html?query",
    "a/.git/x.html",
    "a".repeat(513) + ".html",
  ])
    assert.throws(() => staticEntry("art", prefix + bad));
  const sha = createHash("sha1")
    .update("blob " + sample.length + "\0")
    .update(sample)
    .digest("hex");
  const file = { type: "blob", mode: "100644", sha, size: sample.length, path };
  const blob = { sha, size: sample.length, encoding: "base64", content: sample.toString("base64") };
  const tree = { truncated: false, tree: [file, { ...file, path: "huge.mp4", size: 220_000_000 }] };
  const calls: string[] = [];
  function source(response: unknown, data: unknown = blob) {
    return staticSource(path, commit, async (url) => {
      calls.push(url);
      return Response.json(url.startsWith("/git/trees/") ? response : data);
    });
  }
  assert.deepEqual(await source(tree), { [path]: sample });
  assert.deepEqual(calls, ["/git/trees/" + commit + "?recursive=1", "/git/blobs/" + sha]);
  for (const bad of [
    { ...tree, truncated: true },
    { ...tree, tree: [file, file] },
    ...[{ mode: "120000" }, { size: 4_000_001 }, { path: "elsewhere.html" }, { sha: "../other" }].map(
      (change) => ({ ...tree, tree: [{ ...file, ...change }] }),
    ),
  ])
    await assert.rejects(source(bad));
  assert.equal(calls.filter((p) => p.startsWith("/git/blobs/")).length, 1);
  await assert.rejects(source(tree, { ...blob, content: Buffer.alloc(sample.length).toString("base64") }));
  await assert.rejects(source(tree, { ...blob, sha: "1".repeat(40) }));
  await assert.rejects(
    staticSource(path, commit, async () => new Response(new Uint8Array(5_000_001))),
    /limit/,
  );
  await assert.rejects(staticSource(path, "main", async () => assert.fail("Unpinned request")));
  for (const invalid of [Buffer.from([0]), Buffer.from([255]), Buffer.alloc(4_000_001)])
    assert.throws(() => staticPreview({ [path]: invalid }, path));
  assert.throws(() => staticPreview({ "other.html": sample }, path));
  assert.notEqual(
    staticPreview({ [path]: sample }, path).plan.digest,
    staticPreview({ [poster]: sample }, poster).plan.digest,
  );
}

async function inlineTransport() {
  const path = "art/examples/panel.html";
  const html = '<head><style>.panel {padding: 20px}</style></head><body>✨<canvas></canvas>' +
    '<script>const fonts = [];</script><script type="module">const pen = document.querySelector("canvas").getContext("2d");' +
    'pen.fillStyle = "#adc441";pen.fillRect(0,0,50,50)</script></body>';
  assert.equal(inlineDrawing(html + '<script>b.getContext("2d")</script>'), undefined);
  assert.equal(inlineDrawing(html.replace('type="module"', 'src="remote"')), undefined);
  const input: RenderInput = {
    rootPath: "art", route: prefix + "examples/panel.html", theme: "light", reducedMotion: false,
    files: { [path]: Buffer.from(html), "art/other.html": sample, "art/public/data/x.json": Buffer.from("private") },
  };
  const paths = [path];
  const receive = () => assert.fail("Unconfirmed page");
  assert.throws(() => prepareAdaptive(input, { paths: ["art/other.html"], receive }), /Confirm/);
  assert.throws(() => prepareAdaptive(input, { paths: [...paths, "art/other.html"], receive }), /Confirm/);
  const prepared = prepareAdaptive(input, { paths, receive });
  assert.equal(prepared.modules.length, 1);
  assert.deepEqual(prepared.probe.assets, []);
  const ids = prepared.probe.tests.map(t => t.id);
  let uploaded = false, delivered = false, stopped = false;
  const vm = {
    networkPolicy: { allow: ["registry.npmjs.org"] } as unknown, routes: [],
    async update(policy: { networkPolicy: string }) { this.networkPolicy = policy.networkPolicy; },
    async writeFiles(files: { path: string; content: Buffer }[]) {
      for (const f of files) {
        assert(!f.path.endsWith("modules.json"));
        if (!f.path.includes("/incoming/")) continue;
        assert.equal(this.networkPolicy, "deny-all");
        assert.equal(f.path, "/vercel/sandbox/incoming/.studio-page");
        assert.equal(f.content.toString(), prepared.modules[0].code);
        uploaded = true;
      }
    },
    async runCommand({ cmd, args }: { cmd: string; args: string[] }) {
      if (cmd === "runuser") assert(!args.includes("node") && !args.includes("npm"));
      return { wait: async () => ({ exitCode: 0 }) };
    },
    async readFile() {
      return Readable.from([Buffer.from(JSON.stringify({ html: "<canvas>", ids }))]);
    },
  };
  await runIsolated(input, async () => ({
    persistent: false, currentSession: () => vm, stop: async () => { stopped = true; return { status: "stopped" }; },
  }) as unknown as Sandbox, undefined, undefined, { paths, receive(build) {
    const option = createAdaptiveOption({ ...input, ...build, id: "inline", paths });
    const padding = option.controls.find(c => /padding/i.test(c.label))!;
    assert(padding);
    padding.value = 1;
    const edited = applyEdits(input.files, { rootPath: input.rootPath, paths }, exactEdits(option));
    assert.equal(Buffer.from(edited[path]).toString(), html.replace("20px", "29px"));
    delivered = true;
  } });
  assert(uploaded && delivered && stopped);
}

async function transport(path: string, page: Buffer, frame: CloudFrame) {
  const [rootPath, ...parts] = path.split("/");
  const route = prefix + parts.join("/");
  const decoy = Buffer.from("never upload this sibling");
  const files = {
    [path]: page,
    [rootPath + "/package.json"]: decoy,
    [rootPath + "/index.html"]: decoy,
    [rootPath + "/static.mjs"]: decoy,
  };
  assert.equal(preparePlan(files, rootPath, route).digest, staticPreview(files, path).plan.digest);
  assert.throws(() => preparePlan(files, rootPath, "/demo.html"));
  const server = await readFile("lib/cloud/runner/tools/static.mjs");
  for (const deny of [true, false]) {
    const uploads: Record<string, Buffer> = {};
    const commands: string[][] = [];
    let stops = 0;
    let request;
    const session = {
      routes: [],
      networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
      async update({ networkPolicy }: { networkPolicy: string }) {
        if (deny) this.networkPolicy = networkPolicy;
      },
      async writeFiles(batch: { path: string; content: Buffer }[]) {
        for (const file of batch) {
          assert(!file.content.equals(decoy));
          if (file.path.includes("/incoming/")) {
            assert.equal(this.networkPolicy, "deny-all");
            uploads[file.path.split("/incoming/")[1]] = file.content;
          } else {
            assert(file.path.includes("/studio/") && !file.content.equals(page));
            if (file.path.endsWith("/request.json")) request = JSON.parse(file.content.toString());
          }
        }
      },
      async runCommand({ cmd, args, cwd }: { cmd: string; args: string[]; cwd: string }) {
        if (cmd === "npm") assert(cwd.endsWith("/studio") && args.includes("--ignore-scripts"));
        if (cmd === "runuser") {
          assert.equal(this.networkPolicy, "deny-all");
          assert(args.includes("studioapp") && !args.includes("npm"));
          if (args.includes("node")) {
            assert(cwd.endsWith("/project/" + rootPath));
            commands.push(args.slice(args.indexOf("node")));
          }
        }
        return { wait: async () => ({ exitCode: 0 }) };
      },
      async readFile() {
        return Readable.from([Buffer.from(JSON.stringify(frame))]);
      },
    };
    const vm = { persistent: false, currentSession: () => session, stop: async () => { stops++; return { status: "stopped" }; } };
    const result = runIsolated(
      { files, rootPath, route, theme: "dark", reducedMotion: false },
      async (options) => {
        assert.deepEqual(options.ports, []);
        return vm as unknown as Sandbox;
      },
    );
    if (deny) {
      assert.deepEqual(await result, frame);
      assert.deepEqual(commands, [["node", "static.mjs"]]);
      assert.deepEqual(uploads, { [rootPath + "/index.html"]: page, [rootPath + "/static.mjs"]: server });
      assert.deepEqual(request, {
        port: 4137,
        theme: "dark",
        route: "/",
        reducedMotion: false,
        scrollY: 0,
        scene: false,
      });
    } else {
      await assert.rejects(result, /isolation/);
      assert.deepEqual(uploads, {});
      assert.deepEqual(commands, []);
    }
    assert.equal(stops, 1);
  }
}

// Use only the exact input/frame pairs already exercised in Chromium. A static
// route still needs owner consent and a separate source confirmation for the agent.
async function sessionProof(
  option: CloudOption,
  html: Buffer,
  edited: Buffer,
  before: CloudFrame,
  after: CloudFrame,
) {
  const path = option.edits[0].path;
  const route = prefix + path;
  const projectId = "poster";
  let starts = 0, releases = 0, scope = "";
  const modes: string[] = [];
  const snapshot: Snapshot = {
    link: {
      baseSha: commit,
      repoKey: "test/poster",
      repoId: 1,
      rootPath: "",
      branch: "main",
      installationId: 1,
    },
    preference: "visual",
  };
  const owner: CloudServices = {
    role: "owner",
    projectId,
    origin: "http://localhost",
    store: {
      async read() {
        return structuredClone(snapshot);
      },
      async write({ expected, record, frame, start }) {
        assert.equal(snapshot.record?.session.revision ?? 0, expected);
        if (start) starts++;
        snapshot.record = structuredClone(record);
        if (frame !== undefined) snapshot.frame = frame ?? undefined;
      },
    },
    plan: preparePlan,
    head: async () => commit,
    async source(link, selected) {
      assert.equal(link.baseSha, commit);
      assert.equal(selected, route);
      return { [path]: html };
    },
    runner: {
      canReuse(ticket, binding) {
        return ticket === "server-only" && binding === scope;
      },
      async release(ticket) {
        assert.equal(ticket, "server-only");
        releases++;
      },
      async render(input, edit) {
        modes.push(!edit ? "cold verification" : edit.ticket ? "warm" : "start");
        if (edit) {
          scope = edit.scope;
          edit.retain("server-only");
        }
        assert.equal(input.route, route);
        if (html.equals(input.files[path])) return before;
        assert(edited.equals(input.files[path]));
        return after;
      },
    },
  };
  const agent: CloudServices = { ...owner, role: "agent" };
  const opened = (await cloudSession(agent, {
    action: "open",
    projectId,
    taskId: "static",
    intent: option.summary,
    visual: true,
    route,
  })) as CloudResponse;
  const { sessionId } = opened.session;
  const reopen = (nextRoute: string) => cloudSession(agent, {
    action: "open", projectId, taskId: "static", intent: option.summary, visual: true, route: nextRoute,
  }) as Promise<CloudResponse>;
  assert.equal((await reopen(route)).session.sessionId, sessionId);
  await assert.rejects(reopen("/_studio/scene/halo"), /different preview/);
  await assert.rejects(reopen("/"), /different preview/);
  assert.equal(snapshot.record?.session.revision, opened.session.revision);
  async function send(actor: CloudServices, action: string, fields: object = {}) {
    const revision = (await owner.store.read(sessionId)).record!.session.revision;
    return cloudSession(actor, {
      projectId,
      sessionId,
      revision,
      action,
      ...fields,
    }) as Promise<CloudResponse>;
  }
  const { session } = await send(owner, "plan");
  assert.deepEqual(session.availablePaths, [path]);
  const ready = await send(owner, "consent", { digest: session.plan!.digest });
  assert.equal(ready.session.suggestedDrawing, path);
  assert.equal((await send(agent, "status")).session.suggestedDrawing, undefined);
  await assert.rejects(send(agent, "discover_controls"), /Owner access/);
  await assert.rejects(send(owner, "view", { route: prefix + "other.html" }), /switch routes/);
  await assert.rejects(send(agent, "source", { path }), /confirmed/);
  await send(owner, "select", { scope: "screen", selector: ":screen", paths: [path] });
  await assert.rejects(send(agent, "source", { path: "other.html" }), /confirmed/);
  const source = await send(agent, "source", { path });
  assert("content" in source && source.content === html.toString().slice(0, 12000));
  await send(agent, "submit", { options: [option] });
  const selected = await send(owner, "switch", { optionId: option.id });
  assert.deepEqual(selected.frame, after);
  assert(!JSON.stringify(selected).includes("server-only"));
  assert(!JSON.stringify(await send(agent, "status")).includes("server-only"));
  const kept = await send(owner, "keep");
  assert.deepEqual(kept.session.draft?.edits, exactEdits(option));
  const verified = await send(owner, "approve", { digest: kept.session.draft!.digest });
  assert(verified.session.approval?.dryRun && verified.session.approval.verified);
  assert.deepEqual(modes, ["start", "warm", "cold verification"]);
  assert.equal(starts, 2);
  assert.equal(releases, 1);
  assert.equal(snapshot.record?.previewTicket, undefined);
}

async function main() {
  await inlineTransport();
  await sourceProof();
  const file = process.argv[2];
  const path = file ? poster : "art/demo.html";
  let html = sample;
  if (file) {
    const stat = await lstat(file);
    assert(stat.isFile() && stat.size === 683721);
    html = await readFile(file);
    assert.equal(createHash("sha256").update(html).digest("hex"), pin, "Unexpected Vyo fixture");
  }
  const original = { [path]: html };
  const scope = { rootPath: "", paths: [path] };
  const option: CloudOption = {
    id: "hue",
    title: "Cycle the hue",
    summary: "Animate the poster palette.",
    edits: [
      {
        path,
        find: "</style>",
        replace: `
      #luminous{filter:hue-rotate({{tone}}deg)}
      @media(prefers-reduced-motion:no-preference){
        #luminous{animation:drift 1400ms ease-in-out infinite alternate}
        @keyframes drift{from{filter:hue-rotate(0deg)}to{filter:hue-rotate({{tone}}deg)}}
      }</style>`,
      },
    ],
    controls: [{ id: "tone", label: "Hue", min: 0, max: 180, step: 5, value: 45, unit: "deg" }],
  };
  assert.throws(() => applyEdits(original, { ...scope, paths: [] }, exactEdits(option)));
  option.controls[0].value = 90;
  const edited = applyEdits(original, scope, exactEdits(option));
  const baseline = staticPreview(original, path);
  const tuned = staticPreview(edited, path);
  assert.equal(baseline.plan.digest, tuned.plan.digest);
  assert.match(tuned.content.toString(), /hue-rotate\(90deg\)/);
  assert.deepEqual(baseline.content, html);

  const browser = await launchBrowser();
  async function render(files: RenderInput["files"]) {
    const dir = await mkdtemp(join(tmpdir(), "studio-static-"));
    const { content } = staticPreview(files, path);
    const origin = "http://127.0.0.1:4137";
    try {
      await writeFile(join(dir, "index.html"), content);
      const child = spawn(process.execPath, [resolve("lib/cloud/runner/tools/static.mjs")], { cwd: dir });
      const closed = once(child, "close");
      try {
        let response;
        for (let n = 0; n < 100 && child.exitCode === null; n++) {
          response = await fetch(origin).catch(() => undefined);
          if (response) break;
          await delay(30);
        }
        assert(response?.ok && child.exitCode === null);
        assert.equal(await response.text(), content.toString());
        assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'/);
        for (const request of ["/index.html", "/../static.mjs", "/%2e%2e%2fetc/passwd", "/?file=index.html"])
          assert.equal((await fetch(origin + request)).status, 404);
        assert.equal((await fetch(origin, { method: "POST" })).status, 404);
        const input: RenderInput = { files, route: "/", rootPath: "", theme: "dark", reducedMotion: false };
        const frame = sanitizeFrame(
          await capture(browser, origin, { ...input, pressSelector: undefined }),
          input,
        );
        const bytes = Buffer.byteLength(JSON.stringify(frame));
        assert(bytes <= 940000);
        if (file) {
          assert.equal(frame.scrollHeight, 1190);
          assert(frame.image.length > 100_000, "Expected a painted poster");
        }
        console.log(path, { bytes, samples: frame.motion?.length ?? 0 });
        return frame;
      } finally {
        child.kill();
        await closed;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  try {
    const before = await render(original);
    const after = await render(edited);
    assert(!before.motion);
    assert(before.image !== after.image);
    assert(after.motion && new Set(after.motion.map((s) => s.image)).size >= 3);
    await transport(path, tuned.content, after);
    await transport("art/" + "series/".repeat(36) + "Poster v2.html", tuned.content, after);
    await sessionProof(option, html, tuned.content, before, after);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
