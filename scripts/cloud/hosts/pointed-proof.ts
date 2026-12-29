/** Real MCP SDK, session logic and Convex handlers. Fixture identities, source and PNGs. */
import assert from "node:assert/strict";
import sharp from "sharp";
import { readAppFromFiles } from "../../../lib/cloud/adaptive";
import { CloudError } from "../../../lib/cloud/edits";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
import type { CloudAction, CloudResponse, CloudValue, PlayAnnotation, PlayFocus } from "../../../lib/cloud/types";
import { testStore } from "../test-store";
import { screenHost } from "./screen";

async function proof() {
  const root = "apps/reader", route = "/library", path = root + "/book.css";
  const other = root + "/private.ts";
  const source = "/* 📘 */ .book { margin: 8px; padding: 14px }";
  const files = { [path]: Buffer.from(source), [other]: Buffer.from("unselected") };
  const { projectId, store } = await testStore("b".repeat(40), "sample/notes", root);
  const cells = [...readAppFromFiles(files, root, [path]).cells.values()];
  assert.deepEqual(cells.map(c => c.value), [8, 14]);
  const viewport = { width: 360, height: 240 };
  const png = async (background: string) => "data:image/png;base64," +
    (await sharp({ create: { ...viewport, channels: 3, background } }).png().toBuffer()).toString("base64");
  const original = await png("white"), edited = await png("blue");
  let renders = 0, builds = 0, reads = 0, fail = false;
  const services: CloudServices = {
    projectId, role: "owner", origin: "https://studio.invalid", store: store(false),
    source: async () => { reads++; return files; },
    head: async link => link.baseSha,
    plan: () => ({ digest: "a".repeat(64), command: "node node_modules/vite/bin/vite.js", install: "" }),
    runner: {
      async render(input) {
        renders++;
        if (fail) throw new CloudError("Fixture failure", 422);
        const image = Buffer.from(input.files[path]).toString() === source ? original : edited;
        return { image, ...viewport,
          targets: [{ selector: ".book", label: "Book", path: other, x: 8, y: 1, width: 80, height: 60 }] };
      },
      async adaptive() {
        builds++;
        return { key: "key", html: "<div/>", cells, sheet: {
          version: 1, title: "Books", limits: {},
          controls: cells.map(({ id }, i) => ({
            id: ["outer", "inner"][i], label: ["Margin", "Padding"][i], parts: [{ cell: id, low: 0, high: 32 }],
          })),
          bindings: Object.fromEntries(cells.map(c => [c.id, { how: "live" }])),
        } };
      },
    },
  };
  const agent: CloudServices = { ...services, role: "agent", store: store(true) };
  const inspect = "inspect_cloud_session", open = "open_cloud_session", compose = "compose_cloud_option";
  const first = await screenHost(agent), second = await screenHost(agent);
  const pointed = { trigger: "visual", pointed: true };
  try {
    const request = { trigger: "visual", route, intent: "Make the book cards calmer." };
    const { data: discovery } = await first.call(inspect, request);
    assert.deepEqual(discovery.openArgs, { ...request, taskId: discovery.taskId, projectId });
    const { data: opened } = await first.call(open, discovery.openArgs);
    const sessionId: string = opened.sessionId;
    assert.equal(opened.route, route);
    assert.equal((await first.call(open, discovery.openArgs)).data.sessionId, sessionId);
    await first.call(open, { ...discovery.openArgs, route: "/elsewhere" }, true);
    assert.equal((await second.call(inspect, pointed)).data.reason, "no_current_pin");
    assert.equal(reads + renders + builds, 0);
    const owner = async (action: CloudAction) => cloudSession(services, {
      projectId, sessionId, revision: (await services.store.read(sessionId)).record!.session.revision, ...action,
    }) as Promise<CloudResponse>;
    const plan = await owner({ action: "plan" });
    const preview = await owner({ action: "consent", digest: plan.session.plan!.digest });
    await second.call(inspect, { sessionId, revision: preview.session.revision, sourcePath: path }, true);
    assert.doesNotMatch(JSON.stringify(await cloudSession(agent, { projectId, sessionId, action: "status" })), /book.css|private.ts/);
    await owner({ action: "select", selector: ":screen", scope: "screen", paths: [path] });
    const start = await owner({ action: "discover_controls" });
    const focus: PlayFocus = { point: [71, 13], axes: ["inner", "outer"] };
    const captured = await owner({ action: "capture", name: "First pass", focus });
    assert.deepEqual(captured.session.playFocus, focus);
    assert.deepEqual(captured.captures?.[0].focus, focus);
    // Push the saved moment beyond both the four suggestions and the first database page.
    for (let i = 0; i < 9; i++) {
      await first.call(open, { projectId, trigger: "explicit", taskId: "newer-" + i,
        route: "/other", intent: "Try a different layout " + i });
    }
    const history = { trigger: "explicit", resume: true };
    const suggestions = (await second.call(inspect, history)).data;
    assert.equal(suggestions.recent.length, 4);
    assert(!suggestions.recent.some((s: { sessionId: string }) => s.sessionId === sessionId));
    const others = (await second.call(inspect, { ...history, route: "/other" })).data;
    assert.equal(others.reason, "choose_session");
    assert.equal(others.recent.length, 4);
    assert.equal((await second.call(inspect, { ...history, route })).data.resumeArgs.sessionId, sessionId);
    await first.call(open, { ...request, taskId: "same-route", projectId });
    const ambiguous = (await second.call(inspect, { ...history, route })).data;
    assert.equal(ambiguous.reason, "choose_session");
    assert.equal(ambiguous.recent.length, 2);
    const wrong = await second.call(inspect, { ...history, route: "/other", captureName: "First pass" });
    assert.equal(wrong.data.reason, "no_recent_match");
    // The next host only has the name. Discovery must not restore the moment or change its revision.
    const resume = { trigger: "explicit", resume: true, captureName: "First pass" };
    const recent = (await second.call(inspect, resume)).data;
    const filtered = (await second.call(inspect, { ...resume, route, captureName: "FIRST PASS" })).data;
    assert.deepEqual(filtered.resumeArgs, recent.resumeArgs);
    assert.equal(recent.shouldOpen, true);
    assert.deepEqual(recent.resumeArgs, { projectId, sessionId, trigger: "explicit" });
    const immediate = (await second.call(open, recent.resumeArgs)).data;
    const moment = captured.captures![0];
    assert.equal(immediate.revision, captured.session.revision);
    assert.deepEqual(immediate.captures, [{
      id: moment.id, name: "First pass", createdAt: moment.createdAt, revision: moment.revision,
      optionId: moment.optionId, values: moment.values, route, theme: moment.theme,
      reducedMotion: moment.reducedMotion, scrollY: moment.scrollY,
    }]);
    assert.equal((await second.call(inspect, pointed)).data.reason, "no_current_pin");
    const annotation: PlayAnnotation = {
      mark: { kind: "pin", points: [[23, 45]] }, text: "Soften the inset. Keep the outside gap.", controlIds: ["inner"],
    };
    const values = [{ id: "outer", value: 0.3 }, { id: "inner", value: 0.1 }];
    const ask = { action: "tune_many", annotation, values, focus: null } as const;
    for (const controlIds of [["missing"], ["inner", "inner"]])
      await assert.rejects(owner({ ...ask, annotation: { ...annotation, controlIds } }), /Choose controls/);
    for (const bad of [{ axes: ["missing"] }, { axes: ["outer", "outer"] }, { axes: ["inner"], point: [viewport.width, 0] }] as PlayFocus[])
      await assert.rejects(owner({ ...ask, focus: bad }), /Choose a point/);
    await assert.rejects(cloudSession(agent, { ...ask, projectId, sessionId, revision: captured.session.revision }), /Owner/);
    assert.deepEqual([renders, builds], [1, 1]);
    fail = true;
    await assert.rejects(owner(ask), /Fixture failure/);
    fail = false;
    const rollback = await owner({ action: "status" });
    assert.deepEqual(rollback.session.options, start.session.options);
    assert.equal(rollback.session.annotations, undefined);
    assert.deepEqual(rollback.session.playFocus, focus);
    const asked = await owner(ask);
    assert.equal(asked.session.playFocus, undefined);
    assert.equal(asked.session.status, "waiting_for_agent");
    assert.equal(asked.session.annotations![0].capture, asked.capture);
    assert.notEqual(asked.capture, start.capture);
    const before = [reads, renders, builds];
    // A second host can see the saved moment and newer hand edits separately.
    // Finding the capture must never restore it over those edits.
    const continued = (await second.call(open, recent.resumeArgs)).data;
    assert.equal(continued.sessionUrl, opened.sessionUrl);
    assert.equal(continued.revision, asked.session.revision);
    assert.deepEqual(continued.captures, immediate.captures);
    assert.deepEqual(continued.options[0].controls.map(({ id, value }: CloudValue) => ({ id, value })), values);
    assert.doesNotMatch(JSON.stringify(continued), /private.ts|base64|axes|playFocus|margin:|bindings/);
    assert.deepEqual([reads, renders, builds], before);
    await second.call(inspect, { ...pointed, projectId: "other" }, true);
    await second.call(inspect, { ...pointed, trigger: "project" }, true);
    await second.call(inspect, { ...pointed, intent: "new" }, true);
    assert.equal((await second.call(inspect, { ...pointed, route: "/other" })).data.reason, "no_current_pin");
    const match = (await second.call(inspect, pointed)).data;
    assert.equal(match.shouldOpen, true);
    assert.doesNotMatch(JSON.stringify(match), /inset|private.ts|book.css|base64/);
    const { data, raw } = await second.call(open, match.resumeArgs);
    assert.equal(data.sessionUrl, opened.sessionUrl);
    assert.deepEqual([reads, renders, builds], before);
    assert.doesNotMatch(JSON.stringify(raw), /private.ts|base64|axes|playFocus|margin:|bindings/);
    const [pin] = data.annotations;
    assert.equal(pin.current, true);
    assert.deepEqual(pin.values, values);
    assert.deepEqual(pin.points, annotation.mark.points);
    assert.deepEqual(pin.controlIds, annotation.controlIds);
    assert.equal(pin.target.label, "Book");
    const current = { sessionId, revision: data.revision };
    const file = (await second.call(inspect, { ...current, sourcePath: path })).data;
    const startOffset = source.indexOf("14");
    assert.deepEqual(file.bindings, [{ controlId: "inner", start: startOffset, end: startOffset + 2 }]);
    await second.call(inspect, { ...current, sourcePath: other }, true);
    const painted = await second.call(inspect, { ...current, includeScreen: true, markup: true });
    assert.equal(painted.raw.content[1].type, "image");
    assert.notEqual(painted.raw.content[1].data, edited.split(",")[1]);
    // Simulate dismissal while the numbered overlay is being prepared.
    const interrupted: CloudServices = { ...agent, store: {
      ...agent.store,
      async read(...args) {
        const snapshot = await agent.store.read(...args);
        if (!args[2] && snapshot.record) snapshot.record.session.dismissed = true;
        return snapshot;
      },
    } };
    await assert.rejects(cloudSession(interrupted, { projectId, ...current, action: "screen", markup: true }), /changed/);
    const baseId = data.activeId;
    const guide = { id: "inner", label: "Book inset" };
    const suggestion = { id: "quiet", baseId, title: "Quiet", summary: "More space inside each card",
      variation: { values: [{ id: "inner", value: 0.5 }], guides: [{ ...guide, min: -0.5, max: 0.8 }] } };
    const resolvePins = [{ id: pin.id, optionId: suggestion.id }];
    // Same PNG, different saved controls. Neither an old revision nor freshly
    // inspecting it can turn this historical mark into a current request.
    const moved = await owner({ action: "tune_many", values: [{ id: "outer", value: 0.4 }] });
    assert.equal(moved.capture, asked.capture);
    assert.equal((await second.call(open, match.resumeArgs)).data.reason, "point_changed");
    assert.equal((await second.call(inspect, pointed)).data.reason, "no_current_pin");
    for (const revision of [data.revision, moved.session.revision])
      await second.call(compose, { sessionId, revision, composition: suggestion, resolvePins }, true);
    const again = await owner({ action: "tune_many", values });
    const both = await owner({ action: "tune_many", values, annotation: { ...annotation, text: "Another" } });
    assert.equal(both.session.revision, again.session.revision + 1);
    assert.equal((await second.call(inspect, pointed)).data.reason, "choose_pin");
    const select = { ...pointed, route, pinNumber: pin.number };
    const { resumeArgs } = (await second.call(inspect, select)).data;
    assert.equal(resumeArgs.pinId, pin.id);
    const renderCount = renders;
    const guided = await second.call(compose, { sessionId, revision: resumeArgs.revision,
      composition: { ...suggestion, id: "named", variation: { values: [], guides: [guide] } } });
    assert.deepEqual(guided.data.options[1].controls.map((c: { value: number }) => c.value), [0.3, 0.1]);
    assert.equal(guided.data.options[1].controls[1].label, guide.label);
    await second.call(compose, { sessionId, revision: guided.data.revision, composition: suggestion, resolvePins });
    const result = await owner({ action: "resume" });
    assert.equal(result.session.activeId, baseId);
    assert.deepEqual(result.session.options[0], asked.session.options[0]);
    assert.deepEqual(result.session.options[2].controls.map(c => c.value), [0.3, 0.5]);
    assert.deepEqual(result.session.annotations![0].resolved, { by: "agent", optionId: suggestion.id });
    assert.equal((await second.call(inspect, select)).data.reason, "no_current_pin");
    assert.equal(renders, renderCount);
    const branch = await second.call(compose, { sessionId, revision: result.session.revision, composition: {
      ...suggestion, id: "from-capture", baseId: continued.captures[0].optionId,
      variation: { captureId: continued.captures[0].id, values: [{ id: "inner", value: 0.6 }] },
    } });
    assert.equal(branch.data.activeId, baseId);
    assert.deepEqual(branch.data.options[0].controls, continued.options[0].controls);
    assert.deepEqual(branch.data.options.at(-1).controls.map((c: CloudValue) => c.value),
      [continued.captures[0].values[0].value, 0.6]);
    assert.equal(renders, renderCount);
    const pending = (await second.call(inspect, pointed)).data.resumeArgs;
    await owner({ action: "preference", preference: "manual" });
    assert.equal((await second.call(inspect, pointed)).data.reason, "preference");
    assert.equal((await second.call(open, pending)).data.reason, "preference");
    await owner({ action: "preference", preference: "visual" });
    await owner({ action: "dismiss" });
    assert.equal((await second.call(open, pending)).data.reason, "dismissed");
    assert.equal((await second.call(inspect, pointed)).data.reason, "no_current_pin");
    assert.equal((await second.call(inspect, resume)).data.reason, "no_recent_match");
    const closed = await second.call(inspect, { sessionId, optionIds: ["quiet"] });
    assert.doesNotMatch(JSON.stringify(closed), /Book inset|book.css|private.ts|inset|inner|First pass/);
    const hidden = await cloudSession(agent, { projectId, sessionId, action: "status" }) as CloudResponse;
    assert(!hidden.adaptiveOptions && !hidden.capture && !hidden.captures && !hidden.session.selection);
    await owner({ action: "resume" });
    const restored = await owner({ action: "restore_capture", id: captured.captures![0].id });
    assert.deepEqual(restored.session.playFocus, focus);
    assert.equal((await owner({ action: "undo" })).session.playFocus, undefined);
    assert.deepEqual((await owner({ action: "redo" })).session.playFocus, focus);
    assert.doesNotMatch(JSON.stringify(await cloudSession(agent, { projectId, sessionId, action: "status" })), /"focus"|playFocus|axes/);

    // Only the owner's verified, published decision yields a draft link on a fresh read.
    const prUrl = "https://github.com/Sample/Notes/pull/42";
    let publishes = 0;
    services.publish = async () => { publishes++; return prUrl; };
    await owner({ action: "switch", optionId: "from-capture" });
    const kept = await owner({ action: "keep" });
    assert.equal((await second.call(inspect, { sessionId })).data.prUrl, undefined);
    assert.equal(publishes, 0);
    const digest = kept.session.draft!.digest;
    await owner({ action: "approve", digest });
    const published = (await second.call(inspect, { sessionId })).data;
    assert.equal(published.status, "published");
    assert.equal(published.prUrl, prUrl);
    const reopened = (await first.call(open, recent.resumeArgs)).data;
    assert.equal(reopened.prUrl, prUrl);
    for (const result of [published, reopened]) {
      assert.equal(result.draft, undefined);
      assert.equal(result.approval, undefined);
      assert.ok(!JSON.stringify(result).includes(digest));
    }
    assert.equal(publishes, 1);
    // The published capture is newest now. Move it to row 48, with older
    // sessions (including a second copy of this route) still beyond the cap.
    const addNewer = (i: number) => first.call(open, { projectId, trigger: "explicit",
      taskId: "history-" + i, route: "/other", intent: "Try another direction " + i });
    for (let i = 1; i <= 47; i++) await addNewer(i);
    const matching = agent.store.matching!;
    let pages = 0;
    agent.store.matching = args => { pages++; return matching(args); };
    const lookup = async (filters: object, expectedPages: number) => {
      pages = 0;
      const { data } = await second.call(inspect, { ...history, ...filters });
      assert.equal(pages, expectedPages);
      assert.equal(data.shouldOpen, false);
      assert.equal(data.resumeArgs, undefined);
      assert.equal(data.cursor, undefined);
      return data;
    };
    assert.equal((await lookup({}, 0)).recent.length, 4);
    assert.equal((await lookup({ route: "/other" }, 1)).recent.length, 4);
    for (const filters of [{ route }, { captureName: "First pass" }]) {
      const partial = await lookup(filters, 6);
      assert.equal(partial.historyLimited, true);
      assert.equal(partial.reason, "choose_session");
      assert.equal(partial.recent.length, 1);
      assert.equal(partial.recent[0].sessionId, sessionId);
    }
    await addNewer(48);
    const missing = await lookup({ captureName: "First pass" }, 6);
    assert.equal(missing.historyLimited, true);
    assert.equal(missing.reason, "no_recent_match");
    assert.deepEqual(missing.recent, []);
    console.log("PASS Play point · two SDK clients + Convex handlers · simulated identities, source, runner, publisher and agent");
  } finally { await first.close(); await second.close(); }
}

void proof().catch(err => { console.error(err); process.exitCode = 1; });
