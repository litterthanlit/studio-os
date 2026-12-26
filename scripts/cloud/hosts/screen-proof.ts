import assert from "node:assert/strict";
import sharp from "sharp";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
import { orderedOptions } from "../../../lib/cloud/layout";
import type { CloudLink, CloudRecord } from "../../../lib/cloud/store";
import type { CloudAction, CloudFrame, CloudOption } from "../../../lib/cloud/types";
import { screenHost } from "./screen";

/** Real MCP tools and session logic. The owner, backend, source and PNG are fixtures. */
export async function verifyScreen(link: CloudLink) {
  const projectId = "shop";
  const route = "/catalog";
  const page = link.rootPath + "/Page.tsx";
  const style = link.rootPath + "/feed.css";
  const other = link.rootPath + "/Unselected.tsx";
  const hero = "<h1>Catalog</h1>";
  const feed = "gap: 0px";
  // Preserve a non-BMP character at the edge of a read window.
  const source = " ".repeat(11_999) + "📐\r\n" + hero;
  const files = {
    [page]: Buffer.from(source), [style]: Buffer.from(feed), [other]: Buffer.from("unselected"),
  };
  const image = (await sharp({ create: { width: 10, height: 7, channels: 3, background: "blue" } })
    .png().toBuffer()).toString("base64");
  let record: CloudRecord | undefined;
  const otherSessions: CloudRecord[] = [];
  let statusReads = 0;
  let frame: CloudFrame | undefined;
  let renders = 0;
  const current = () => { assert.ok(record); return record.session; };
  const services: CloudServices = {
    projectId, role: "owner", origin: "https://studio.invalid",
    store: {
      async read(key, byTask, includeFrame) {
        if (!byTask && !includeFrame) statusReads++;
        const other = otherSessions.find(r => key === (byTask ? r.session.taskId : r.session.sessionId));
        if (other) return { link, preference: "visual", record: other };
        const found = key === (byTask ? record?.session.taskId : record?.session.sessionId);
        return { link, preference: "visual", ...(found ? { record, frame: includeFrame ? frame : undefined } : {}) };
      },
      async recent() {
        return [...otherSessions, record].flatMap(item => {
          if (!item || item.session.dismissed) return [];
          const { sessionId, revision, intent } = item.session;
          return [{ sessionId, revision, intent }];
        });
      },
      async write(change) {
        assert.equal(change.expected, record?.session.revision ?? 0);
        record = structuredClone(change.record);
        if (change.frame !== undefined) frame = change.frame ?? undefined;
      },
    },
    source: async () => files,
    head: async () => link.baseSha,
    plan: () => ({ digest: "a".repeat(64), command: "fixture", install: "fixture" }),
    runner: { async render(input) {
      assert.equal(input.route, route);
      assert.equal(input.pressSelector, undefined);
      renders++;
      return {
        image: "data:image/png;base64," + image, width: 10, height: 7,
        scrollY: input.scrollY ?? 0, scrollHeight: 21, targets: [],
      };
    } },
  };
  const host = await screenHost(services);
  const inspect = "inspect_cloud_session";
  const submit = "submit_cloud_options";
  const launch = { taskId: "catalog", trigger: "visual", intent: "Redesign this screen", route };
  try {
    await host.call("open_cloud_session", { ...launch, route: "//another.invalid" }, true);
    const opened = await host.call("open_cloud_session", launch);
    assert.equal(opened.data.route, route);
    const { sessionId } = current();
    const pin = () => ({ sessionId, revision: current().revision });
    const owner = (command: CloudAction) => cloudSession(services, { projectId, ...pin(), ...command });
    await host.call(inspect, { ...pin(), includeScreen: true }, true);
    await owner({ action: "plan" });
    await owner({ action: "consent", digest: current().plan!.digest });
    await host.call(inspect, { ...pin(), sourcePath: page }, true);
    await owner({ action: "view", scrollY: 7 });
    await owner({ action: "select", selector: ":screen", scope: "screen", paths: [page, style] });
    assert.ok(record && frame);
    const confirmed = structuredClone({ record, frame });
    const before = pin();
    const state = await host.call(inspect, { sessionId });
    assert.deepEqual(state.data.paths, [page, style]);
    assert.equal(state.data.scope, "screen");
    assert.equal(state.data.scrollY, 7);
    assert.doesNotMatch(JSON.stringify(state.raw), /base64|<h1>|Unselected/);
    await host.call(inspect, { sessionId, sourcePath: page }, true);
    await host.call(inspect, { ...before, sourcePath: other }, true);
    await host.call(inspect, { ...before, includeScreen: true, sourcePath: page }, true);
    await host.call(inspect, { ...before, offset: 1 }, true);
    const first = (await host.call(inspect, { ...before, sourcePath: page })).data;
    assert.equal(first.baseSha, link.baseSha);
    assert.equal(first.nextOffset, 11_999);
    const last = (await host.call(inspect, { ...before, sourcePath: page, offset: first.nextOffset })).data;
    assert.equal(first.content + last.content, source);
    assert.equal(last.nextOffset, undefined);
    const screen = await host.call(inspect, { ...before, includeScreen: true });
    assert.equal(screen.data.route, route);
    assert.equal(screen.data.scrollY, 7);
    assert.equal(screen.data.scrollHeight, 21);
    assert.equal(screen.data.baseSha, link.baseSha);
    assert.deepEqual(screen.raw.content[1], { type: "image", mimeType: "image/png", data: image });
    assert.equal(renders, 2);
    assert.deepEqual(before, pin());

    const options: CloudOption[] = ["Gallery", "Journal", "Index"].map((title, i) => ({
      id: title, title, summary: title + " layout",
      edits: [
        { path: page, section: "Hero", find: hero, replace: "<h1>" + title + "</h1>" },
        { path: style, section: "Grid", find: feed, replace: "gap: {{gap}}px" },
      ],
      controls: [{ id: "gap", label: "Row spacing", min: 4, max: 40, step: 1, value: 8 + i, unit: "px" }],
    }));
    await host.call(submit, { ...before, options });
    await host.call(inspect, { ...before, includeScreen: true }, true);
    await host.call(inspect, { ...before, sourcePath: style }, true);
    await owner({ action: "switch", optionId: "Gallery" });
    await owner({ action: "tune", controlId: "gap", value: 28 });
    const beforePin = renders;
    await assert.rejects(owner({ action: "capture", focus: { axes: ["missing"] } }), /point and axes/);
    await owner({ action: "tune_many", values: [], focus: { point: [3, 5], axes: ["gap"] }, annotation: {
      mark: { kind: "pin", points: [[3, 5]] }, text: "Keep the row spacing", controlIds: ["gap"],
    } });
    assert.deepEqual(current().playFocus, { point: [3, 5], axes: ["gap"] });
    const pinnedState = (await host.call(inspect, { sessionId })).data;
    assert.deepEqual(pinnedState.annotations[0].controlIds, ["gap"]);
    assert.deepEqual(pinnedState.annotations[0].values, [{ id: "gap", value: 28 }]);
    assert.equal(pinnedState.playFocus, undefined);
    const layoutFile = (await host.call(inspect, { ...pin(), sourcePath: style })).data;
    assert.deepEqual(layoutFile.bindings, [{ controlId: "gap", start: 0, end: feed.length }]);
    assert.equal(renders, beforePin);
    await owner({ action: "mix", optionId: "Index", section: "Hero" });
    assert.equal((await host.call(inspect, { ...pin(), sourcePath: style })).data.bindings, undefined);
    await owner({ action: "capture", name: "Quiet catalog" });
    await owner({ action: "note", text: "Keep my spacing and try a quieter title." });
    // Two newer sessions, one on the same route. Recency cannot break either tie.
    for (const [id, path] of [["checkout", "/checkout"], ["alternate", route]]) {
      const another = structuredClone(confirmed.record);
      Object.assign(another.session, { sessionId: id, taskId: id, route: path, intent: "Another " + id });
      otherSessions.push(another);
    }
    const nextHost = await screenHost(services);
    try {
      const resume = { trigger: "explicit", resume: true };
      const lastRead = statusReads;
      const latest = pin();
      const choices = (await nextHost.call(inspect, resume)).data;
      assert.equal(choices.reason, "choose_session");
      assert.equal(choices.shouldOpen, false);
      assert.equal(choices.resumeArgs, undefined);
      assert.equal(statusReads, lastRead);
      const screenMatches = (await nextHost.call(inspect, { ...resume, route })).data;
      assert.equal(screenMatches.reason, "choose_session");
      assert.equal(screenMatches.recent.length, 2);
      assert.equal(statusReads, lastRead + 3);
      const byCapture = { ...resume, captureName: "quiet catalog" };
      const elsewhere = (await nextHost.call(inspect, { ...byCapture, route: "/checkout" })).data;
      assert.equal(elsewhere.reason, "no_recent_match");
      assert.equal(elsewhere.shouldOpen, false);
      const matched = (await nextHost.call(inspect, byCapture)).data;
      assert.equal(matched.shouldOpen, true);
      assert.equal(matched.recent[0].route, route);
      assert.doesNotMatch(JSON.stringify(matched), /base64|<h1>|Quiet catalog|Keep my spacing|feed.css/);
      const { data } = await nextHost.call("open_cloud_session", matched.resumeArgs);
      assert.equal(data.captures[0].name, "Quiet catalog");
      assert.equal(data.sessionId, sessionId);
      assert.deepEqual(pin(), latest);
      assert.equal(data.route, route);
      assert.equal(data.notes.length, 1);
      assert.equal(data.options[3].edits, undefined);
      assert.deepEqual(data.options[3].sections.sort(), ["Grid", "Hero"]);
      const saved = await nextHost.call(inspect, { sessionId, optionIds: [data.activeId] });
      const mixed: CloudOption = saved.data.options[3];
      assert.equal(mixed.controls[0].value, 28);
      assert.equal(mixed.edits.find(e => e.section === "Hero")!.replace, "<h1>Index</h1>");
      mixed.id = "Quiet";
      mixed.edits.find(e => e.section === "Hero")!.replace = "<h2>Index</h2>";
      await nextHost.call(submit, { ...pin(), options: [mixed] });
      assert.equal(current().activeId, data.activeId);
      assert.equal(current().options.length, 5);
      assert.equal(current().options[4].controls[0].value, 28);
      const renderCount = renders;
      const savedOptions = structuredClone(current().options);
      const compose = "compose_cloud_option";
      const instruction = {
        baseId: "Journal", id: "Air", title: "Air", summary: "Journal with the tuned spacing",
        take: [{ optionId: "Gallery", section: "Grid" }],
      };
      const old = pin();
      const proposal = await nextHost.call(compose, { ...old, composition: instruction });
      assert.equal(proposal.data.options[5].controls[0].value, 28);
      assert.equal(proposal.data.activeId, data.activeId);
      assert.doesNotMatch(JSON.stringify(proposal.raw), /base64|<h1>/);
      assert.deepEqual(current().options.slice(0, 5), savedOptions);
      const edit = {
        baseId: "Gallery", id: "NewHero", title: "New hero", summary: "Rescale the title",
        edits: [{ path: page, find: hero, replace: "<h1 style='font-size:{{size}}px'>Air</h1>" }],
        controls: [
          { ...options[0].controls[0], value: 28, max: 60 },
          { id: "size", label: "Title", min: 20, max: 60, step: 1, unit: "px", value: 35 },
        ],
      };
      await nextHost.call(compose, { ...old, composition: edit }, true);
      // Restating the original gap must fail instead of silently substituting 28.
      await nextHost.call(compose, { ...pin(), composition: { ...edit, controls: [options[0].controls[0], edit.controls[1]] } }, true);
      await nextHost.call(compose, { ...pin(), composition: { ...edit, edits: [{ ...edit.edits[0], path: other }] } }, true);
      await nextHost.call(compose, { ...pin(), composition: { ...edit, controls: [{ ...edit.controls[0], max: 20 }, edit.controls[1]] } }, true);
      await nextHost.call(compose, { ...pin(), composition: { ...instruction, id: "Bad", take: [{ optionId: "Gallery", section: "Missing" }] } }, true);
      await nextHost.call(compose, { ...pin(), composition: edit });
      const revised = current().options[6];
      assert.deepEqual(revised.controls.map(c => c.value), [28, 35]);
      assert.equal(revised.edits[0].section, "Hero");
      assert.equal(current().options[0].controls[0].max, 40);
      const order = current().options.map(o => o.id).reverse();
      const arrange = { action: "arrange", change: { order } } as const;
      await assert.rejects(cloudSession({ ...services, role: "agent" }, { ...arrange, projectId, ...pin() }), /Owner/);
      await assert.rejects(owner({ action: "arrange", change: { order: ["Air", "Air"] } }), /latest/);
      await owner(arrange);
      const position = { optionId: "Gallery", x: 120, y: -56 };
      await owner({ action: "arrange", change: { position } });
      assert.deepEqual((await nextHost.call(inspect, { sessionId })).data.layout, { order, positions: [position] });
      await owner({ action: "undo" });
      assert.deepEqual(current().layout, { order });
      // Another proposal must survive both undo and redo of a previous layout.
      await nextHost.call(compose, { ...pin(), composition: {
        ...instruction, id: "Fine", baseId: "Gallery", take: undefined,
        controls: [{ ...options[0].controls[0], value: 28, step: 0.5 }],
      } });
      await owner({ action: "undo" });
      assert.equal(orderedOptions(current())[0].id, "Gallery");
      await owner({ action: "redo" });
      await owner({ action: "redo" });
      assert.deepEqual(orderedOptions(current()).map(o => o.id), [...order, "Fine"]);
      assert.deepEqual(current().layout?.positions, [position]);
      assert.equal(current().activeId, data.activeId);
      assert.equal(renders, renderCount, "agent proposals and layout-only history run no code");
      const gap = mixed.controls[0];
      await owner({ action: "tune", controlId: gap.id, value: 36 });
      const beforeBranch = pin();
      const fromCapture = {
        baseId: data.activeId, id: "FromQuiet", title: "From Quiet", summary: "Try a new title",
        variation: { captureId: data.captures[0].id, values: [] },
        edits: [{ path: page, find: hero, replace: "<h1>Still</h1>" }],
      };
      for (const bad of [
        { baseId: "Gallery" },
        { variation: { captureId: "missing", values: [] } },
        { controls: [{ ...gap, value: 36 }] },
        { variation: { ...fromCapture.variation, values: [{ id: gap.id, value: 104 }] } },
      ]) await nextHost.call(compose, { ...beforeBranch, composition: { ...fromCapture, ...bad } }, true);
      assert.deepEqual(pin(), beforeBranch);
      await nextHost.call(compose, { ...beforeBranch, composition: fromCapture });
      assert.equal(current().options.at(-1)!.controls[0].value, 28);
      assert.equal(current().options.at(-1)!.edits.find(e => e.section === "Hero")!.replace, "<h1>Still</h1>");
      await nextHost.call(compose, { ...pin(), composition: {
        ...fromCapture, id: "Tighter", edits: undefined,
        variation: { ...fromCapture.variation, values: [{ id: gap.id, value: 24 }] },
      } });
      assert.equal(current().options.at(-1)!.controls[0].value, 24);
      assert.equal(current().activeId, data.activeId);
      assert.equal(current().options[3].controls[0].value, 36);
      assert.deepEqual(record!.captures![0].values, data.captures[0].values);
      await owner({ action: "dismiss" });
      await nextHost.call(compose, { ...pin(), composition: { ...edit, id: "AfterPause" } }, true);
      await nextHost.call(inspect, { ...pin(), sourcePath: style }, true);
      await nextHost.call(inspect, { ...pin(), includeScreen: true }, true);
    } finally { await nextHost.close(); }
    console.log("PASS · MCP whole-screen redesign · pinned source, saved PNG, owner mix, fresh agent refinement");
    return confirmed;
  } finally { await host.close(); }
}
