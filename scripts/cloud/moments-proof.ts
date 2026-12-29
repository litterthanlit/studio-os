/** Real cloud session / Convex handlers, synthetic renderer and repository.
 * No accounts, GitHub access, local app or hosted compute required. */
import assert from "node:assert/strict";
import sharp from "sharp";
import { api } from "../../convex/_generated/api";
import { CloudError, digest, parseCloudRequest } from "../../lib/cloud/edits";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import type { CloudOption, CloudResponse, RenderInput } from "../../lib/cloud/types";
import { testStore } from "./test-store";

async function proof() {
  const sha = "a".repeat(40);
  const { projectId, store, db, auth } = await testStore(sha);
  const path = "art.css";
  const original = "--opacity:.50;--gap:12.0px";
  const files = { [path]: Buffer.from(original) };
  const renders: RenderInput[] = [];
  const warm: boolean[] = [];
  let drift = false,
    fail = false,
    suggestions = 0;
  let gate: { started: () => void; hold: Promise<void> } | undefined;
  const starter: CloudOption = {
    id: "starter",
    title: "First light",
    summary: "Light and space",
    edits: [{ path, find: original, replace: "--opacity:{{opacity}};--gap:{{gap}}px" }],
    controls: [
      { id: "opacity", label: "Light", min: 0, max: 1, step: 0.01, value: 0.5, unit: "number" },
      { id: "gap", label: "Space", min: 0, max: 60, step: 2, value: 12, unit: "px" },
    ],
  };
  const owner: CloudServices = {
    role: "owner",
    projectId,
    origin: "http://localhost",
    store: store(false),
    source: async () => files,
    head: async () => sha,
    plan: () => ({ digest: "b".repeat(64), command: "Fixture", install: "" }),
    suggestInstrument: (input, s) => {
      suggestions++;
      assert(s.consented && s.selection && s.scope === "screen" && !s.options.length);
      assert.equal(input[path].toString(), original);
      return starter;
    },
    runner: {
      canReuse(ticket, scope) {
        return ticket === "private-test-ticket-" + scope;
      },
      supportsRuntime(input, option) {
        return input.option?.id === option.id && input.runtime?.seed !== 7;
      },
      async render(input, edit) {
        warm.push(!!edit?.ticket);
        renders.push(input);
        if (gate) {
          gate.started();
          await gate.hold;
        }
        if (fail) throw new CloudError("Could not run fixture.");
        edit?.retain("private-test-ticket-" + edit.scope);
        const color = digest([
          input.files[path].toString(),
          input.route,
          input.theme,
          input.reducedMotion,
          input.scrollY ?? 0,
          input.runtime,
          drift,
        ]).slice(0, 6);
        const png = await sharp({
          create: { width: 1280, height: 800, channels: 3, background: "#" + color },
        })
          .png()
          .toBuffer();
        return {
          width: 1280,
          height: 800,
          scrollY: input.scrollY ?? 0,
          scrollHeight: 3600,
          image: "data:image/png;base64," + png.toString("base64"),
          targets: [{ x: 50, y: 50, width: 300, height: 100, label: "Title", selector: "#title" }],
        };
      },
    },
  };
  const agent: CloudServices = { ...owner, role: "agent", store: store(true) };
  const open = (await cloudSession(agent, {
    projectId,
    action: "open",
    taskId: "example",
    intent: "Play with this artwork",
    explicit: true,
  })) as CloudResponse;
  const sessionId = open.session.sessionId;
  const request = { sessionId, projectId };
  const read = async (actor = owner) =>
    cloudSession(actor, { ...request, action: "status" }) as Promise<CloudResponse>;
  const send = async (payload: object, actor = owner) =>
    cloudSession(actor, {
      ...request,
      revision: (await read()).session.revision,
      ...payload,
    }) as Promise<CloudResponse>;
  const capture = { action: "capture" };
  const play = { action: "play" };
  const keep = { action: "keep" };
  await assert.rejects(send(play), /launch plan/);
  const plan = await send({ action: "plan" });
  await assert.rejects(send(play), /launch plan/);
  await assert.rejects(send(capture), /launch plan/);
  assert.equal(renders.length, 0);
  await send({ action: "consent", digest: plan.session.plan!.digest });
  await assert.rejects(send(play), /confirmed/);
  await send({ action: "select", selector: "#title", scope: "component", paths: [path] });
  await assert.rejects(send(play), /whole screen/);
  await send({ action: "select", selector: ":screen", scope: "screen", paths: [path] });
  await assert.rejects(send(capture), /Choose an idea/);
  await assert.rejects(send(play, agent), /Owner/);
  await assert.rejects(send(play, { ...owner, suggestInstrument: () => null }), /controls/);
  await assert.rejects(
    send(play, {
      ...owner,
      suggestInstrument: () => ({
        ...starter,
        edits: [{ ...starter.edits[0], path: "another.css" }],
      }),
    }),
    /outside/,
  );
  assert.equal(suggestions, 0);
  assert.equal(renders.length, 1);
  // A failed attempt cannot leave a synthetic option or even part of a recipe.
  fail = true;
  await assert.rejects(send(play), /fixture/);
  fail = false;
  assert.equal((await read()).session.options.length, 0);
  const ready = await send(play);
  assert.equal(ready.untouchedInstrument, true);
  assert.equal(renders.at(-1)?.before?.[path].toString(), original);
  assert.equal(renders.at(-1)?.option?.id, starter.id);
  assert.equal(renders.at(-1)?.files[path].toString(), "--opacity:0.5;--gap:12px");
  assert(!JSON.stringify(ready).includes('"before"'));
  await assert.rejects(send(keep), /No source change/);
  await send(play);
  assert.equal(suggestions, 2, "subsequent play must reuse the existing option");
  const count = renders.length;
  const first = await send(capture);
  assert.equal(renders.length, count, "unchanged capture must not start a runner");
  assert.equal(first.captures?.length, 1);
  const baseline = first.captures![0];
  assert.equal(baseline.name, starter.title);
  assert.equal(baseline.revision, first.session.revision);
  assert.equal(baseline.capture, first.capture);
  assert.equal(baseline.baseSha, sha);
  assert.match(baseline.sourceDigest, /^[a-f0-9]{64}$/);
  assert.match(baseline.image!, /^data:image\/jpeg;base64,/);
  const readImage = { action: "capture_image", id: baseline.id };
  assert.equal((await send(readImage)).savedImage?.image, first.frame?.image);
  await assert.rejects(send(readImage, agent), /Owner access/);
  assert.equal(renders.length, count);
  const picture = await sharp(Buffer.from(baseline.image!.split(",")[1], "base64")).metadata();
  assert.equal(picture.width, 192);
  assert.equal(picture.height, 120);
  const incoming = [
    { id: "opacity", value: 0.86 },
    { id: "gap", value: 28 },
  ];
  const runtime = { timeMs: 2643, seed: 42 };
  const save = { action: "capture", name: "  Half moon  ", values: incoming, runtime };
  const tune = { action: "tune_many", values: [{ id: "gap", value: 20 }], runtime: null };
  const fork = { action: "restore_capture", id: baseline.id, fork: true };
  const view = { x: -.2, y: .5, scale: 2 };
  const withView = { ...request, ...capture, view };
  assert.deepEqual(parseCloudRequest(withView), withView);
  for (const invalid of [{ ...view, scale: 7 }, { ...view, x: -1.01 }, { ...view, gestures: [] }, { ...view, y: NaN }])
    assert.throws(() => parseCloudRequest({ ...withView, view: invalid }), CloudError);
  for (const action of [save, tune, fork, { action: "remove_capture", id: baseline.id }])
    await assert.rejects(send(action, agent), /Owner/);
  for (const bad of [
    { ...capture, values: [incoming[0], incoming[0]] },
    { ...tune, values: [incoming[0], { id: "missing", value: 1 }] },
    { ...save, image: baseline.image },
    { ...save, runtime: { timeMs: -1 } },
    { ...save, runtime: { timeMs: 1.5 } },
    { ...save, runtime: { timeMs: 1, seed: 2 ** 32 } },
    { ...save, view }, // This renderer has no adaptive stage.
    { ...save, name: " ".repeat(3) },
    { ...save, revision: 0 },
    { ...tune, values: [{ id: "gap", value: 17 }] },
    { ...tune, values: [{ id: "gap", value: 62 }] },
    { ...fork, id: "not-found" },
  ])
    await assert.rejects(send(bad), CloudError);
  assert.equal((await read()).session.revision, first.session.revision);
  assert.equal(renders.length, count);
  const cold = { ...owner, runner: { render: owner.runner.render } };
  await assert.rejects(send(save, cold), /replay/);
  await assert.rejects(send({ ...save, runtime: { ...runtime, seed: 7 } }), /replay/);
  const cached = await owner.store.read(sessionId, false, true);
  const previousReader = { ...owner, store: { ...owner.store, read: async () => cached } };
  cached.record!.session.status = "cancelled";
  await assert.rejects(send(save, previousReader), /confirmed/);
  cached.record!.session.status = "ready";
  cached.record!.session.options[0].edits[0].replace += ";";
  await assert.rejects(send(fork, previousReader), /source or controls/);
  cached.frame!.image = "data:image/png;base64,missing";
  await assert.rejects(send(capture, previousReader), /Refresh the screen/);
  assert.equal(renders.length, count);
  assert.equal((await read()).session.revision, first.session.revision, "unsupported playback cannot take a lease");
  assert.equal((await read()).captures?.length, 1);
  const untouchedFork = await send(fork);
  assert.notEqual(untouchedFork.session.activeId, starter.id);
  await assert.rejects(send(keep), /No source change/);
  await send({ action: "undo" });
  await send({ action: "view", scrollY: 350, theme: "dark", reducedMotion: true });
  const before = renders.length;
  const moon = await send(save);
  assert.equal(renders.length, before + 1);
  assert.equal(warm.at(-1), true);
  assert.equal(renders.at(-1)?.before, undefined);
  assert.equal(renders.at(-1)?.files[path].toString(), "--opacity:0.86;--gap:28px");
  assert.deepEqual(renders.at(-1)?.runtime, runtime);
  assert.equal(moon.untouchedInstrument, undefined);
  const saved = moon.captures![0];
  assert.deepEqual(saved.values, incoming);
  assert.deepEqual(saved.runtime, runtime);
  assert.equal(saved.revision, moon.session.revision);
  assert.equal(saved.name, "Half moon");
  assert.equal(saved.scrollY, 350);
  assert.equal(saved.theme, "dark");
  assert(saved.reducedMotion);
  assert.notEqual(saved.capture, baseline.capture);
  assert.notEqual(saved.sourceDigest, baseline.sourceDigest);
  assert.equal((await auth.query(api.approvals.list, { projectId })).length, 0);
  assert.equal((await db.run((ctx) => ctx.db.query("captures").collect())).length, 0);
  const fresh = await send({ action: "resume" }, { ...owner, store: store(false) });
  assert.deepEqual(fresh.captures, moon.captures);
  const old = await send(readImage);
  assert.equal(old.savedImage?.image, first.frame?.image);
  assert.equal(old.frame, undefined);
  assert.equal((await read()).frame?.image, moon.frame?.image);
  const summary = await read(agent);
  assert.deepEqual(summary.captures![0].values, incoming);
  assert(!JSON.stringify(summary).includes("data:image/"));
  assert(!JSON.stringify(summary).includes("private-test-ticket-"));
  // A compromised service consumer using agent authority still cannot forge a moment.
  const forged = (await store(true).read(sessionId)).record!;
  forged.captures = [];
  const expected = forged.session.revision++;
  await assert.rejects(store(true).write({ record: forged, expected }), /FORBIDDEN/);
  const reset = await send(tune);
  assert.equal(reset.session.runtime, undefined);
  assert.equal(renders.at(-1)?.runtime, undefined);
  assert.deepEqual((await send({ action: "undo" })).session.runtime, runtime);
  assert.equal((await send({ action: "redo" })).session.runtime, undefined);
  const other = {
    ...starter,
    id: "other",
    title: "Orbit",
    edits: [{ ...starter.edits[0], replace: "--opacity:{{opacity}};--gap:{{gap}}px;--shape:orbit" }],
  };
  await send({ action: "submit", options: [other] }, agent);
  await send({ action: "switch", optionId: other.id });
  const previous = await send({ action: "view", scrollY: 60, theme: "light", reducedMotion: false });
  const restore = { action: "restore_capture", id: saved.id };
  drift = true;
  await assert.rejects(send(restore), /no longer matches/);
  drift = false;
  const rollback = await read();
  assert.deepEqual(rollback.captures, previous.captures);
  assert.deepEqual(rollback.session.options, previous.session.options);
  assert.equal(rollback.capture, previous.capture);
  const restored = await send(restore);
  assert.equal(restored.session.activeId, starter.id);
  assert.equal(restored.capture, moon.capture);
  assert.deepEqual(restored.session.runtime, runtime);
  assert.equal(restored.session.scrollY, 350);
  assert.equal(restored.session.theme, "dark");
  for (let round = 0; round < 2; round++) {
    const undone = await send({ action: "undo" });
    assert.equal(undone.session.activeId, other.id);
    assert.deepEqual(undone.session.options, previous.session.options);
    assert.equal(undone.session.runtime, undefined);
    assert.equal(undone.capture, previous.capture);
    const redone = await send({ action: "redo" });
    assert.equal(redone.capture, moon.capture);
    assert.deepEqual(redone.session.options, restored.session.options);
  }
  await send({ action: "undo" });
  const variation = await send({ ...restore, fork: true });
  assert.equal(variation.capture, saved.capture);
  assert.notEqual(variation.session.activeId, saved.optionId);
  assert.deepEqual(variation.session.options.slice(0, -1), previous.session.options);
  assert.match(variation.session.options.at(-1)!.title, /Half moon/);
  const more = await send({ action: "tune_many", values: [{ id: "gap", value: 40 }] });
  assert.deepEqual(more.session.options.slice(0, -1), previous.session.options);
  assert.deepEqual(more.captures![0], saved);
  await send({ action: "dismiss" });
  assert.equal((await read(agent)).captures, undefined);
  await assert.rejects(send(play), /confirmed/);
  await assert.rejects(send(save), /confirmed/);
  const reopened = await send({ action: "resume" });
  const sameRevision = { ...capture, revision: reopened.session.revision };
  const races = await Promise.allSettled([send(sameRevision), send(sameRevision)]);
  assert.equal(races.filter((p) => p.status === "fulfilled").length, 1);
  assert.equal((await read()).captures?.length, 3);
  const still = renders.length;
  for (let n = 3; n < 12; n++) await send(capture);
  await assert.rejects(send(save), /Remove a capture/);
  assert.equal(renders.length, still);
  const remove = { action: "remove_capture", id: baseline.id };
  assert.equal((await send(remove)).captures!.length, 11);
  await assert.rejects(send(readImage), /CAPTURE_UNAVAILABLE|unavailable/);
  await assert.rejects(send(remove), /unavailable/);
  await assert.rejects(send(fork), /unavailable/);
  assert.equal(renders.length, still);
  const { promise: hold, resolve: release } = Promise.withResolvers<void>();
  const { promise: begin, resolve: started } = Promise.withResolvers<void>();
  gate = { started, hold };
  const running = send(restore);
  await Promise.race([begin, running.then(() => assert.fail("A restore should wait for its renderer"))]);
  try {
    await assert.rejects(send(capture), /already running/);
    await assert.rejects(send(play), /already running/);
  } finally {
    gate = undefined;
    release();
  }
  await running;
  const frozen = await send(keep);
  assert.equal(frozen.session.draft!.capture, saved.capture);
  await assert.rejects(send(capture), /confirmed/);
  await assert.rejects(send(play), /confirmed/);
  const result = await send({ action: "approve", digest: frozen.session.draft!.digest });
  assert.equal(result.session.approval?.dryRun, true);
  assert.equal(warm.at(-1), false, "approval must always have its own cold renderer");
  assert.equal(result.pastChoices?.choices.length, 1);
  assert.deepEqual(renders.at(-1)?.runtime, runtime);
  assert.equal((await auth.query(api.approvals.list, { projectId })).length, 1);
  await assert.rejects(send(restore), /frozen/);
  assert.equal(files[path].toString(), original);
  await db.run(async (ctx) => {
    const project = (await ctx.db.get(projectId))!;
    await ctx.db.patch(projectId, { linkedRepo: { ...project.linkedRepo!, lastSyncedRef: "d".repeat(40) } });
  });
  await assert.rejects(read(), /connected repo changed/);
  console.log(
    "PASS cloud moments · real Convex handlers, simulated auth, source and renderer · owner Play, exact values and runtime, capture, restore, variation, concurrency, ledger",
  );
}

void proof().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
