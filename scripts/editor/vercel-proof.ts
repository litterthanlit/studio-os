/** Open, edit, Keep and reopen on real Vercel Sandbox, from an authorized
 * Preview build. The runner, SDK, session rules and stored-design functions are
 * the shipped ones. Convex runs in memory, and GitHub is a pinned checkout, so
 * no project, database or repository is touched.
 *
 * Every page the sandboxes return is saved for vercel-replay.ts, which drives
 * the real editor with them in a browser. `--rehearse` uses local stand-ins. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { Sandbox } from "@vercel/sandbox";
import { applyEdits, digest } from "../../lib/cloud/edits";
import { buildHostedComponent } from "../../lib/cloud/runner/editor";
import type { Create } from "../../lib/cloud/runner/sandbox";
import { buildEditorRunner } from "../../lib/cloud/runner/tools/editor-pack";
import { hostedRequest, hostedSession, type Catalog, type WorkshopServices } from "../../lib/editor/cloud/session";
import { cloudStore } from "../../lib/editor/cloud/store";
import type { EditorDoc } from "../../lib/editor/document";
import type { Built } from "../../lib/editor/workshop";
import { testStore } from "../cloud/test-store";
import { testBuild } from "./test-build";
import { buildKey, cases, type Case } from "./vercel-cases";

const rehearse = process.argv.includes("--rehearse");
const out = process.env.STUDIO_PROOF_OUTPUT ?? "proof-output";
/** An open, a Keep and a reopen. One app has nothing to reopen, so a run makes at most twelve with the control. */
const perApp = 3;
let started = 0;

type Step = { step: string; ms: number; failed?: string };
type Machine = { stage: string; name?: string; region?: string; steps: Step[]; stopped?: string; policy?: unknown };
export type Recorded = {
  name: string; ok: boolean; error?: string; reached: string[]; timings: Record<string, number>;
  machines: Machine[]; builds: Record<string, Built>; diff?: string;
};

const reason = (error: unknown) => {
  const { name, message, json } = error as { name?: string; message?: string; json?: unknown };
  return [name, message, json && JSON.stringify(json)].filter(Boolean).join(" ").slice(0, 600);
};

/** The real SDK, with a note of each step. The runner hides provider errors from
 * people on purpose, so this is the only place they can be read. */
function watched(stage: string, machines: Machine[], skipFolder = false): Create {
  return async options => {
    assert(++started <= perApp, "Sandbox limit for one app");
    const machine: Machine = { stage, steps: [] };
    machines.push(machine);
    const timed = async <T>(step: string, work: () => Promise<T>, failed?: (value: T) => string | undefined) => {
      const from = performance.now();
      const note: Step = { step, ms: 0 };
      machine.steps.push(note);
      try {
        const value = await work();
        note.failed = failed?.(value);
        return value;
      } catch (error) {
        note.failed = reason(error);
        throw error;
      } finally { note.ms = Math.round(performance.now() - from); }
    };
    const vm = await timed("create", () => Sandbox.create(options));
    machine.name = vm.name;
    const real = vm.currentSession();
    const session = new Proxy(real, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key === "runCommand") return async (job: { cmd: string; args: string[]; cwd: string }) => {
          if (skipFolder && job.cmd === "mkdir") return { wait: async () => ({ exitCode: 0 }) };
          const shown = (job.cmd === "runuser" ? job.args.slice(9) : [job.cmd, ...job.args]).slice(0, 4).join(" ").slice(0, 120);
          const command = await timed("start " + shown, () => target.runCommand(job as never)) as unknown as { wait(o: object): Promise<{ exitCode: number }> };
          return { wait: (o: object) => timed("run " + shown, () => command.wait(o), done => done.exitCode ? "exit " + done.exitCode : undefined) };
        };
        if (key === "writeFiles") return (files: unknown[], o: object) => timed("upload " + files.length, () => target.writeFiles(files as never, o));
        if (key === "update") return async (change: object, o: object) => {
          await timed("lock network", () => target.update(change as never, o));
          machine.policy = target.networkPolicy;
        };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return {
      persistent: vm.persistent, name: vm.name, currentSession: () => session,
      async stop(o: Parameters<typeof vm.stop>[0]) {
        const stopped = await timed("stop", () => vm.stop(o));
        machine.stopped = stopped?.status;
        return stopped;
      },
    } as unknown as Awaited<ReturnType<Create>>;
  };
}

async function prove({ checkout, example, framework, mark }: Case): Promise<Recorded> {
  const { root, repo, commit, files, folders, forbidden, newer } = checkout;
  const { name, file, component = name, props = {}, edit, change } = example;
  const record: Recorded = { name, ok: false, reached: [], timings: {}, machines: [], builds: {} };
  let stage = "open";
  let head = { files, commit };
  try {
    const { db, auth, project, projectId } = await testStore(commit, repo, root);
    const store = cloudStore(auth as never, project);
    const services: WorkshopServices = {
      role: "owner", origin: "https://studio.invalid", store, source: async () => head.files, head: async () => head.commit,
      async build(input) {
        const built = rehearse ? await testBuild(input, folders, forbidden, { framework, measure() {} })
          : await buildHostedComponent(input, watched(stage, record.machines));
        record.builds[buildKey(input)] = built;
        return built;
      },
    };
    const send = async <T>(body: object) => {
      const from = performance.now();
      try { return await hostedSession(services, hostedRequest.parse({ projectId, ...body })) as T; }
      finally { record.timings[stage] = Math.round(performance.now() - from); }
    };
    const entry = { file, name: component };
    const { candidates } = await send<Catalog>({ action: "catalog", words: component === "default" ? file : component });
    const chosen = candidates.find(it => it.file === file && it.name === component);
    assert(chosen, "The component must be listed");
    const { designId } = await send<{ designId: string }>({ action: "build", entry, pin: chosen.pin, props });
    record.reached.push(stage);

    stage = "edit";
    const opened = await send<{ doc: EditorDoc; revision: number }>({ action: "page", designId });
    const drawnIn = example.drawnIn ?? file;
    const lines = Buffer.from(files[(root ? root + "/" : "") + drawnIn]).toString().split("\n");
    const line = lines.findIndex(it => it.includes(mark)) + 1;
    assert(line, "The marked element must be in the source");
    const part = Object.entries(opened.doc.parts).find(([, it]) => it.file === drawnIn && it.line === line)?.[0];
    assert(part, "The marked element must be editable");
    const saved = await send<{ revision: number }>({ action: "sync", designId, revision: opened.revision,
      steps: [{ path: ["variants", "a", "edits", part], value: { style: { fontSize: edit } } }] });
    record.reached.push(stage);

    stage = "keep";
    const { kept } = await send<{ kept: { ok: boolean; why?: string; diff: string; edits: never[] } }>({ action: "keep", designId, revision: saved.revision });
    assert(kept.ok, kept.why);
    record.diff = kept.diff;
    const target = (root ? root + "/" : "") + (change.file ?? file);
    const after = applyEdits(files, { rootPath: root, paths: [target] }, kept.edits);
    assert.equal(Buffer.from(after[target]).toString(), Buffer.from(files[target]).toString().replace(change.before, change.after));
    record.reached.push(stage);

    if (newer) {
      stage = "reopen";
      head = newer;
      await db.run(async ctx => {
        const { linkedRepo } = (await ctx.db.get(projectId))!;
        await ctx.db.patch(projectId, { linkedRepo: { ...linkedRepo!, lastSyncedRef: newer.commit } });
      });
      const request = { action: "page", designId, again: true };
      const { consent } = await send<{ consent: { commit: string; confirmation: string } }>(request);
      assert.equal(consent.commit, newer.commit);
      const again = await send<{ doc: EditorDoc; conflict?: { message: string } }>({ ...request, shared: consent.confirmation });
      assert(!again.conflict, again.conflict?.message);
      assert.equal(again.doc.source.commit, newer.commit);
      assert.deepEqual(Object.values(again.doc.variants[0].edits), [{ style: { fontSize: edit } }]);
      record.reached.push(stage);
    }
    record.ok = true;
  } catch (error) {
    record.error = stage + ": " + reason(error);
  }
  return record;
}

/** The same Vite app without the runner's first step, which makes its working
 * folder. Vercel must refuse it, or this run can't see the defect it guards. */
async function control({ checkout, example }: Case): Promise<Recorded> {
  const record: Recorded = { name: "control", ok: false, reached: [], timings: {}, machines: [], builds: {} };
  const { files, root, repo, commit } = checkout;
  try {
    await buildHostedComponent({ files, rootPath: root, repo, commit, wanted: { file: example.file } }, watched("control", record.machines, true));
    record.error = "Opened without the folder";
  } catch {
    const refused = record.machines[0]?.steps.find(it => it.failed && it.step !== "stop")?.failed;
    record.ok = /chdir|no such file/i.test(refused ?? "");
    record.error = refused;
  }
  return record;
}

async function main() {
  if (!rehearse) {
    assert.equal(process.env.STUDIO_TEST_AUTHORIZED, "staging-only", "Run only with the owner's authorization");
    assert.equal(process.env.VERCEL_ENV, "preview");
  }
  process.env.STUDIO_CLOUD_RUNNER = "vercel";
  const saved = (name: string) => out + "/" + name + ".json.gz";
  const app = process.argv.includes("--app") && process.argv[process.argv.indexOf("--app") + 1];
  if (app) {
    const record = app === "control" ? await control(cases["vite-checkout"]()) : await prove(cases[app]());
    return writeFileSync(saved(app), gzipSync(JSON.stringify(record)));
  }

  await buildEditorRunner(process.cwd());
  mkdirSync(out, { recursive: true });
  // The in-memory database allows one store per process, so each app gets its own.
  const names = [...Object.keys(cases), ...rehearse ? [] : ["control"]];
  // A recording from an earlier run must not stand in for an app that crashes in this one.
  for (const name of names) rmSync(saved(name), { force: true });
  await Promise.all(names.map(name => new Promise(done =>
    spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1), "--app", name], { stdio: "inherit" }).on("close", done))));
  const summary = names.map(name => {
    try {
      const { builds, ...rest } = JSON.parse(gunzipSync(readFileSync(saved(name))).toString()) as Recorded;
      return { ...rest, pages: Object.fromEntries(Object.entries(builds).map(([key, built]) => [key.slice(0, 12), digest(built.html).slice(0, 12)])) };
    } catch (error) {
      return { name, ok: false, reached: [], error: reason(error), timings: {}, machines: [], pages: {} };
    }
  });
  writeFileSync(out + "/summary.json", JSON.stringify({ commit: process.env.VERCEL_GIT_COMMIT_SHA, rehearse, summary }, null, 2));
  // On Vercel a failure must still publish its record, or the evidence is lost.
  // The replay fails for any app that didn't finish.
  if (rehearse && summary.some(it => !it.ok)) process.exitCode = 1;
  for (const { name, ok, reached, error, timings, machines, pages } of summary)
    console.log("STUDIO_EDITOR", JSON.stringify({ name, ok, reached, error, timings, pages,
      stopped: machines.map(it => it.stopped ?? "unknown"), refused: machines.flatMap(it => it.steps.filter(step => step.failed)) }));
}

// convex-test leaves timers behind, so finish explicitly.
main().then(() => process.exit(process.exitCode ?? 0), error => { console.error(reason(error)); process.exit(1); });
