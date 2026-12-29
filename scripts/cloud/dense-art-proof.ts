/** Dense 1280 × 800 artwork must survive a real store round trip without
 * recompression. All accounts, GitHub data and artwork are test fixtures. */
import assert from "node:assert/strict";
import sharp from "sharp";
import { api } from "../../convex/_generated/api";
import { joinFrame, maxCloudFrameBytes, splitFrame } from "../../lib/cloud/frame-parts";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { sanitizeFrame } from "../../lib/cloud/runner/sandbox";
import { cloudResult } from "../../lib/cloud/response";
import type { CloudAction, CloudFrame, CloudResponse } from "../../lib/cloud/types";
import { testStore } from "./test-store";

async function noise(channels: 1 | 3) {
  const raw = Buffer.alloc(1280 * 800 * channels);
  let seed = 42;
  for (let i = 0; i < raw.length; ++i) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    raw[i] = seed >>> 24;
  }
  const input = sharp(raw, { raw: { width: 1280, height: 800, channels } });
  const image = await (channels === 1 ? input.toColourspace("b-w") : input).png().toBuffer();
  return "data:image/png;base64," + image.toString("base64");
}

async function proof() {
  const label = "A".repeat(899999) + "🎨" + "B".repeat(899997) + "\uFEFF⛰";
  const boundary = splitFrame(label)!;
  assert.equal(joinFrame(boundary.slice().reverse()), label);
  assert.throws(() => joinFrame(boundary.slice(1)), /Incomplete/);
  assert.throws(() => joinFrame([...boundary.slice(1), boundary[1]]), /Incomplete/);
  assert.equal(joinFrame([{ frame: "before" }]), "before");
  assert.equal(joinFrame([]), undefined);
  assert.equal(splitFrame("💡".repeat(maxCloudFrameBytes / 4 + 1)), undefined);
  const sha = "a".repeat(40);
  const { db, project, projectId, store, auth, otherId } = await testStore(sha);
  const file = "style.css";
  const files = { [file]: Buffer.from("body{opacity:0.1}") };
  const gray = await noise(1);
  const color = await noise(3);
  assert(gray.length > 950000 && gray.length < 3900000);
  assert(color.length > 4000000);
  const tiny = "data:image/png;base64," + (await sharp({
    create: { width: 1280, height: 800, channels: 3, background: "#f7f7f7" },
  }).png().toBuffer()).toString("base64");
  const services: CloudServices = {
    projectId, role: "owner", origin: "https://studio.test", store: store(false),
    plan: () => ({ digest: "b".repeat(64), command: "Fixture", install: "" }),
    source: async () => files, head: async () => sha,
    suggestInstrument: () => ({
      id: "art", title: "Light", summary: "Make the surface brighter",
      edits: [{ path: file, find: "opacity:0.1", replace: "opacity:{{light}}" }],
      controls: [{ id: "light", label: "Light", min: 0, max: 1, step: 0.1, value: 0.1, unit: "number" }],
    }),
    runner: {
      async render(input) {
        const value = input.option?.controls[0].value;
        const frame: CloudFrame = {
          width: 1280, height: 800, image: value === 1 ? color : value === 0 ? tiny : gray,
          targets: [{ selector: "#field", label: "Grain ✨", x: 0, y: 0, width: 1280, height: 800 }],
        };
        return sanitizeFrame(frame, input);
      },
    },
  };
  let result = await cloudSession(services, {
    projectId, action: "open", taskId: "grain", intent: "Tune grain", explicit: true,
  }) as CloudResponse;
  const sessionId = result.session.sessionId;
  async function send(action: CloudAction) {
    result = await cloudSession(services, { ...action, sessionId, projectId, revision: result.session.revision }) as CloudResponse;
    return result;
  }
  const frames = (capture?: string) => db.run(ctx => ctx.db.query("cloudFrames")
    .withIndex("by_frame", q => q.eq("projectId", projectId).eq("sessionId", sessionId).eq("capture", capture)).take(8));
  await send({ action: "plan" });
  await send({ action: "consent", digest: result.session.plan!.digest });
  assert.equal((await send({ action: "resume" })).frame?.image, gray);
  await send({ action: "select", selector: ":screen", scope: "screen", paths: [file] });
  await send({ action: "play" });
  const saved = await send({ action: "capture", name: "Dusk", values: [{ id: "light", value: 1 }] });
  assert(saved.captures?.[0].image?.startsWith("data:image/jpeg;base64,"));
  const reply = cloudResult({ ...saved, payload: label });
  assert.equal(reply.headers.get("cache-control"), "private, no-store");
  assert.equal(reply.headers.get("content-length"), null);
  const reader = reply.body!.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    assert(chunk.value.byteLength <= 65536);
    chunks.push(chunk.value);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  assert.equal(data.frame.image, color);
  assert.equal(data.payload, label);
  const pieces = await frames();
  assert(pieces.length >= 5 && pieces.length <= 6);
  assert(pieces.every(p => Buffer.byteLength(p.frame) <= 950000));
  const momentId = saved.captures![0].id;
  assert.equal((await frames(saved.capture)).length, pieces.length);
  const duplicate = await send({ action: "capture", name: "Evening" });
  assert.equal((await frames(saved.capture)).length, pieces.length, "identical pixels share one archive");
  await send({ action: "remove_capture", id: duplicate.captures![0].id });
  assert.equal((await frames(saved.capture)).length, pieces.length, "the first reference is still alive");
  assert.equal((await send({ action: "resume" })).frame?.image, color);
  assert.equal((await store(true).read(sessionId)).frame, undefined);
  const check = { ...project, sessionId, revision: result.session.revision };
  assert.equal(await auth.query(api.cloudSessions.unchanged, check), true);
  await assert.rejects(db.withIdentity({ subject: otherId }).query(api.cloudSessions.read, {
    ...project, key: sessionId, byTask: false, includeFrame: true,
  }), /FORBIDDEN/);
  const record = (await store(false).read(sessionId)).record!;
  const alteration = { ...project, expected: record.session.revision, state: JSON.stringify({
    ...record, session: { ...record.session, revision: record.session.revision + 1 },
  }) };
  await assert.rejects(auth.mutation(api.cloudSessions.commit, {
    ...alteration, frame: "x".repeat(maxCloudFrameBytes + 1),
  }), /SESSION_LIMIT/);
  await assert.rejects(auth.mutation(api.cloudSessions.commit, { ...alteration, expected: 0, frame: "{}" }), /REVISION_CONFLICT/);
  assert.equal((await send({ action: "resume" })).frame?.image, color);
  await send({ action: "tune_many", values: [{ id: "light", value: 0 }] });
  assert.equal((await frames()).length, 1);
  assert.equal((await send({ action: "resume" })).frame?.image, tiny);
  const revision = result.session.revision;
  const offscreen = await send({ action: "capture_image", id: momentId });
  assert.equal(offscreen.session.revision, revision);
  assert.equal(offscreen.frame, undefined);
  assert.equal(offscreen.savedImage?.image, color);
  assert.equal(offscreen.savedImage?.capture, saved.capture);
  assert.equal((await send({ action: "resume" })).frame?.image, tiny);
  await assert.rejects(store(true).read(sessionId, false, true, false, momentId), /FORBIDDEN/);
  await assert.rejects(db.withIdentity({ subject: otherId }).query(api.cloudSessions.read, {
    ...project, key: sessionId, byTask: false, includeFrame: true, captureId: momentId,
  }), /FORBIDDEN/);
  const restored = await send({ action: "restore_capture", id: saved.captures![0].id });
  assert.equal(restored.frame?.image, color);
  assert.equal(restored.capture, saved.capture);
  const kept = await send({ action: "keep" });
  const verified = await send({ action: "approve", digest: kept.session.draft!.digest });
  assert.equal(verified.session.approval?.dryRun, true);
  assert.equal((await auth.query(api.approvals.list, { projectId })).length, 1);
  assert.equal((await send({ action: "resume" })).frame?.image, color);
  assert.equal((await send({ action: "capture_image", id: momentId })).savedImage?.image, color);
  console.log("PASS dense art", { grayBytes: gray.length, colorBytes: color.length, documents: pieces.length, fullSize: true,
    exact: true, published: false });
}
proof().catch(e => { console.error(String(e).slice(0, 330)); process.exitCode = 1; });
