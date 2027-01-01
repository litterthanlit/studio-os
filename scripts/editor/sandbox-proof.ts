import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Sandbox } from "@vercel/sandbox";
import { applyEdits } from "../../lib/cloud/edits";
import { buildHostedComponent, type EditorBuildInput } from "../../lib/cloud/runner/editor";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { applyOps } from "../../lib/editor/document";
import type { OpenedParts } from "../../lib/editor/source/open";
import { changeFor, hashOf } from "../../lib/editor/source/write";
import { launchBrowser } from "../cloud/runner/browser";
import { callsOut, CLONE, listen } from "./outside";

const fixture = "scripts/cloud/runner/vite";
const file = "src/Checkout.jsx";
const rootPath = "apps/tea";
const input: EditorBuildInput = {
  files: {
    ...Object.fromEntries(["package.json", "package-lock.json", "index.html", file].map(path =>
      [rootPath + "/" + path, readFileSync(join(fixture, path))])),
    "apps/tea/.env": Buffer.from("SECRET"),
    "apps/tea/.npmrc": Buffer.from("SECRET"),
    "apps/tea/.aws/credentials": Buffer.from("SECRET"),
    "apps/tea/SeCrEtS.production.JSON": Buffer.from("SECRET"),
    "apps/tea/service-account-key.json": Buffer.from("SECRET"),
    "apps/tea/public/data": Buffer.from('{"type":"service_account","private_key":"omitted-fixture-bytes"}'),
    ...Object.fromEntries(["id_rsa", "id_ecdsa", "keys/AuthKey.p8", "upload.jks", "server.pfx"].map(path => [rootPath + "/" + path, Buffer.from("SECRET")])),
    "other/Checkout.jsx": Buffer.from("SECRET"),
  },
  rootPath, wanted: { file }, repo: "owner/shop", commit: "a".repeat(40),
};

// Asks for a value, as most real components do.
const badge = "src/ConfidenceBadge.tsx";
input.files[rootPath + "/" + badge] = Buffer.from(`import { step } from "./made.js";
export function ConfidenceBadge({ confidence }: { confidence: number }) {
  return <span className="confidence-badge" style={{ fontSize: 11 }}>{step}{Math.round(confidence * 100)}%</span>;
}
`);
type Fault = "port" | "network" | "cancel" | "install" | "permissions" | "timeout" | "failure" | "large" | "bomb" | "wrong-source" | "wrong-part" | "shutdown" | keyof typeof wrongPieces;

/** A piece of the app's code that the page would start without. */
const piece = { name: "badge.js", needs: [], code: "exports.late=1", parts: [badge + "#ConfidenceBadge.span.1"],
  files: { [badge]: hashOf(input.files[rootPath + "/" + badge]) }, classes: {} };
const wrongPieces = {
  "piece-name": [{ ...piece, name: "../badge.js" }],
  "piece-twice": [piece, piece],
  "piece-source": [{ ...piece, files: { [badge]: "0".repeat(64) } }],
  "piece-file": [{ ...piece, files: { "../../other/Checkout.jsx": hashOf("SECRET") }, parts: [] }],
  "piece-part": [{ ...piece, parts: [...piece.parts, file + "#Checkout.main.1"] }],
};

// Only locally checked-in fixture code runs. Use the actual Next build helper
// and app dependencies, with the Vercel SDK and npm install simulated.
async function proof() {
  const temp = mkdtempSync(join(tmpdir(), "studio-build-"));
  await buildEditorRunner(process.cwd());
  const app = join(temp, "project", rootPath);
  mkdirSync(app, { recursive: true });
  symlinkSync(resolve("node_modules"), join(app, "node_modules"), "dir");
  let raw: Buffer | undefined, planted: ((reply: OpenedParts) => void) | undefined;
  try {
    const run = async (fault?: Fault, files = input.files, wanted = input.wanted) => {
      const controller = new AbortController();
      let stops = 0, installs = 0, builds = 0;
      let protectedInstall = false;
      const session = {
        networkPolicy: { allow: ["registry.npmjs.org"] } as unknown,
        routes: fault === "port" ? [443] : [],
        async update({ networkPolicy }: { networkPolicy: string }) {
          assert.equal(networkPolicy, "deny-all");
          assert.notEqual(fault, "install", "A failed install must stop before source transfer");
          if (fault !== "network") this.networkPolicy = networkPolicy;
          if (fault === "cancel") controller.abort();
        },
        async writeFiles(files: { path: string; content: Buffer }[]) {
          for (const { path, content } of files) {
            assert(!content.equals(Buffer.from("SECRET")));
            assert(!content.includes("omitted-fixture-bytes"));
            assert.doesNotMatch(path, /secrets\.production|service-account-key|public\/data$/i);
            if (this.networkPolicy !== "deny-all") {
              if (path === "/vercel/sandbox/packages.mjs") continue;
              assert(/\/(?:package|package-lock|packages)\.json$/.test(path));
              assert(!JSON.parse(content.toString()).scripts);
              continue;
            }
            if (path.includes("/incoming/")) {
              assert(protectedInstall, "Before source transfer the app must lose write access to its install");
              const relative = path.split("/incoming/")[1];
              assert(relative.startsWith(rootPath + "/"));
              const put = join(temp, "project", relative);
              mkdirSync(dirname(put), { recursive: true });
              writeFileSync(put, content);
            } else {
              assert(/^\/vercel\/sandbox\/(editor-runner.mjs|component.json|result.json)$/.test(path));
              writeFileSync(join(temp, path.split("/").pop()!), content);
            }
          }
        },
        async runCommand({ cmd, args, detached, sudo }: { cmd: string; args: string[]; detached: boolean; sudo: boolean }) {
          assert(detached);
          if (cmd === "env" && args.at(-2) === "protect") {
            assert(sudo && installs === 1 && this.networkPolicy === "deny-all");
            if (fault === "permissions") return { wait: async () => ({ exitCode: 1 }) };
            protectedInstall = true;
            return { wait: async () => ({ exitCode: 0 }) };
          }
          // Studio's own installer gives up here, so npm does the whole job.
          if (args.includes("/vercel/sandbox/packages.mjs")) return { wait: async () => ({ exitCode: 1 }) };
          if (args.includes("ci")) {
            assert(args.includes("--ignore-scripts"));
            installs++;
            if (fault === "install") return { wait: async () => ({ exitCode: 1 }) };
          }
          if (args.includes("prepare.mjs")) {
            assert.equal(this.networkPolicy, "deny-all");
            assert.equal(builds, 0, "The app prepares its files before the component is built");
            execFileSync(process.execPath, ["prepare.mjs"], { cwd: app, env: { PATH: process.env.PATH, NODE_ENV: "production" } });
          } else if (args.includes("node")) {
            assert.equal(cmd, "runuser");
            assert.deepEqual(args.slice(0, 5), ["-u", "studioapp", "--", "env", "-i"]);
            assert.equal(this.networkPolicy, "deny-all");
            assert(!controller.signal.aborted);
            builds++;
            if (fault === "timeout") throw new DOMException("PRIVATE PROVIDER LOGS", "TimeoutError");
            if (fault === "failure") throw Error("PRIVATE PROVIDER LOGS");
            if (!fault || fault === "shutdown") {
              execFileSync(process.execPath, args.slice(-3).map(path => join(temp, path.split("/").pop()!)),
                { cwd: app, env: { PATH: process.env.PATH, HOME: temp, NODE_ENV: "production" } });
              raw = readFileSync(join(temp, "result.json"));
            }
          }
          return { wait: async () => ({ exitCode: 0 }) };
        },
        async readFile() {
          assert(raw);
          if (fault === "large") return Readable.from([Buffer.alloc(9_000_001)]);
          if (fault === "bomb") return Readable.from([gzipSync(Buffer.alloc(30_000_001, " "))]);
          const reply = JSON.parse(gunzipSync(raw).toString());
          if (fault === "wrong-source") reply.doc.source.files[file] = "0".repeat(64);
          if (fault === "wrong-part") reply.doc.parts.fake = { file };
          reply.doc.source.drawn = { props: { confidence: 0 }, example: "forged" };
          reply.html = "<script>forged</script>";
          if (fault && fault in wrongPieces) reply.later = wrongPieces[fault as keyof typeof wrongPieces];
          planted?.(reply);
          reply.doc.variants[0].edits.forged = { style: { padding: 88 } };
          return Readable.from([gzipSync(JSON.stringify(reply))]);
        },
      };
      const built = buildHostedComponent({ ...input, files, wanted, signal: controller.signal }, async options => {
        assert.equal(options.persistent, false);
        assert.deepEqual(options.ports, []);
        assert.deepEqual(options.networkPolicy, { allow: ["registry.npmjs.org"] });
        return { persistent: false, currentSession: () => session, stop: async () => {
          stops++;
          if (fault === "shutdown") throw Error("PRIVATE PROVIDER LOGS");
          return { status: "stopped" };
        } } as unknown as Sandbox;
      });
      const expectedFailure = fault && fault !== "shutdown";
      if (expectedFailure) await assert.rejects(built, (e: Error) => {
        assert.doesNotMatch(e.message, /PRIVATE PROVIDER LOGS/);
        if (fault === "timeout") assert.match(e.message, /sandbox timed out/);
        if (fault === "install") assert.match(e.message, /Install failed/);
        return true;
      });
      const answer = expectedFailure ? undefined : await built;
      assert.equal(stops, 1);
      assert.equal(builds, fault && ["port", "network", "cancel", "install", "permissions"].includes(fault) ? 0 : 1);
      assert.equal(installs, fault === "port" ? 0 : 1);
      return answer;
    };

    let creates = 0;
    const none = async () => { creates++; throw Error("Unexpected VM"); };
    delete process.env.STUDIO_CLOUD_RUNNER;
    await assert.rejects(buildHostedComponent(input, none), /not configured/);
    process.env.STUDIO_CLOUD_RUNNER = "vercel";
    for (const wanted of [{ file: "../../other/Checkout.jsx" }, { file, example: "test" }, { file, name: "Missing" }])
      await assert.rejects(buildHostedComponent({ ...input, wanted }, none));
    await assert.rejects(buildHostedComponent({ ...input, files: { ...input.files, [rootPath + "/package-lock.json"]: Buffer.from("{}") } }, none));
    const next = JSON.parse(input.files[rootPath + "/package.json"].toString());
    await assert.rejects(buildHostedComponent({ ...input, files: { ...input.files,
      [rootPath + "/package.json"]: Buffer.from(JSON.stringify({ ...next, scripts: { dev: "next dev" } })) } }, none),
      (e: Error) => !/drawing/.test(e.message));
    assert.equal(creates, 0);

    const outside = await listen();
    // A build that has been taken over answers with whatever it likes. See lock-proof.ts for each way out on its own.
    planted = ({ page }) => {
      const call = callsOut(outside.port), frame = `<iframe srcdoc='<script>function globalThis(){}${call}</script>'></iframe>`;
      page.scripts.push(`function globalThis(){}${call}`, `let Object;${call}`, `}catch{}let globalThis;try{${call}`);
      page.styles.push(`</style>${frame}`);
      page.html += `>${frame}`;
      page.body += ` x="">${frame}`;
      page.main = `${CLONE}${call};${page.main}`;
    };
    const taken = await run();
    planted = reply => {
      reply.later = [piece, { ...piece, name: "out.js", parts: [], files: {}, code: '})()});})();let Object;(function(){__studio.add("x.js",[],function(){(function(){' }] as never;
      reply.reads = [file, "../../other/Checkout.jsx", "src/made.js"];
    };
    const split = await run();
    planted = reply => { reply.doc.parts = {}; reply.later = [piece] as never; };
    assert.deepEqual((await run())?.later?.map(it => it.name), ["badge.js"], "A large app may keep everything there is to edit in its later code");
    planted = reply => { reply.doc.parts = {}; reply.later = [{ ...piece, parts: [], files: {} }] as never; };
    await assert.rejects(run(), /doesn't match/, "An app with nothing to edit anywhere is refused");
    planted = undefined;
    assert.deepEqual(split?.later?.map(it => [it.name, Object.entries(it.parts).map(([id, part]) => [id, part.name, part.line]), it.files]),
      [["badge.js", [[piece.parts[0], "Confidence badge", 3]], piece.files]], "A piece says what GitHub's bytes say, and one that can't be sealed is left out");
    assert(split?.html.includes(createHash("sha256").update(split.later![0].script).digest("base64")), "The page may run exactly the piece that comes with it");
    assert.deepEqual(split?.reads, [rootPath + "/" + file, "other/Checkout.jsx", rootPath + "/src/made.js"]);
    const opened = await run();
    assert(opened && !opened.later);
    assert(opened.reads?.includes(rootPath + "/" + file) && opened.reads.some(it => it.endsWith("/node_modules/react")), "The page names its own code and the packages it uses");
    assert.deepEqual(opened.doc.variants[0].edits, {});
    assert.equal(opened.doc.source.commit, input.commit);
    assert.equal(opened.doc.source.root, rootPath);
    assert.equal(opened.doc.source.entry.file, file);
    assert.equal(opened.doc.source.drawn, undefined, "What the sandbox says it drew is never stored");
    const prepared = { ...input.files, [rootPath + "/prepare.mjs"]: Buffer.from('import { writeFileSync } from "node:fs"; writeFileSync("src/made.js", "export const step = \\"≈ \\";");'),
      [rootPath + "/package.json"]: Buffer.from(JSON.stringify({ ...next, scripts: { ...next.scripts, predev: "node prepare.mjs" } })) };
    const filled = await run(undefined, prepared, { file: badge, name: "ConfidenceBadge", props: { confidence: 0.85 } });
    assert.deepEqual(filled?.doc.source.drawn, { props: { confidence: 0.85 } });
    assert((await run("shutdown"))?.html, "A shutdown error must not discard an accepted component");
    for (const fault of ["port", "network", "cancel", "install", "permissions", "timeout", "failure", "large", "bomb", "wrong-source", "wrong-part", ...Object.keys(wrongPieces) as (keyof typeof wrongPieces)[]] as const)
      await run(fault);
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      // Chrome 158 can crash when a sandboxed srcdoc inherits an about:blank
      // parent. Give the owner page an origin, as in Studio. Keep the child opaque.
      await page.route("**/*", route => route.request().url() === "https://studio.invalid/"
        ? route.fulfill({ contentType: "text/html", body: '<!doctype html><iframe sandbox="allow-scripts" style="width:390px;height:844px"></iframe>' })
        : route.abort());
      page.on("pageerror", e => console.error("page:", e.message));
      page.on("console", m => { if (m.type() === "error") console.error("console:", m.text()); });
      page.on("crash", () => console.error("The page crashed"));
      await page.goto("https://studio.invalid/");
      // Reassigning srcdoc while Chromium is still navigating can cancel a
      // load or let a check see the previous page. Await each actual document,
      // especially when the hostile and the clean page share a selector.
      const show = (html: string) => page.evaluate(html => new Promise<void>((resolve, reject) => {
        const frame = document.querySelector("iframe")!;
        const timer = setTimeout(() => reject(Error("The component frame never loaded")), 5000);
        frame.addEventListener("load", () => { clearTimeout(timer); resolve(); }, { once: true });
        frame.srcdoc = html;
      }), html);
      await show(opened.html);
      const frame = page.frameLocator("iframe");
      await frame.locator("#place-order").waitFor({ timeout: 5000 });
      await show(filled!.html);
      assert.equal(await frame.locator(".confidence-badge").innerText({ timeout: 5000 }), "≈ 85%");
      await show(opened.html);
      await show(taken!.html);
      await frame.locator("#place-order").waitFor({ timeout: 5000 });
      await page.waitForTimeout(1000);
      assert.equal(outside.heard(), 0, "A planted script reached the network");
      outside.close();
      await show(opened.html);
      const button = frame.locator("#place-order");
      const id = await button.getAttribute("data-studio-part", { timeout: 5000 });
      assert(id && opened.doc.parts[id].file === file);
      await button.click();
      assert.match(await frame.locator("output").innerText(), /Orders: [1-9]/);
      const edited = applyOps(opened.doc, [
        { op: "text", part: id, text: "Confirm tea" },
        { op: "style", part: id, set: { fontSize: 24 } },
      ]);
      const change = changeFor(edited.doc, input.files);
      assert(change.ok && change.edits.length && !change.unresolved.length);
      const after = applyEdits(input.files, { rootPath, paths: [rootPath + "/" + file] }, change.edits);
      const fresh = await run(undefined, after);
      assert(fresh && !opened.html.includes("Confirm tea"));
      await show(fresh.html);
      const confirmed = frame.getByRole("button", { name: "Confirm tea" });
      assert.equal(await confirmed.evaluate(el => getComputedStyle(el).fontSize, undefined, { timeout: 5000 }), "24px");
      assert.deepEqual(input.files[rootPath + "/" + file], readFileSync(join(fixture, file)));
    } finally { await browser.close(); }

    console.log("Hosted editor passed. Real packed Vite/React build, 390px Chromium interaction and exact source rebuild. Simulated SDK and isolation failures.");
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

proof().catch(error => { console.error(error); process.exitCode = 1; });
