import assert from "node:assert/strict";
import sharp from "sharp";
import { cloudSession, type CloudServices } from "../../../lib/cloud/session";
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
  let frame: CloudFrame | undefined;
  let renders = 0;
  const current = () => { assert.ok(record); return record.session; };
  const services: CloudServices = {
    projectId, role: "owner", origin: "https://studio.invalid",
    store: {
      async read(key, byTask) {
        const found = key === (byTask ? record?.session.taskId : record?.session.sessionId);
        return { link, preference: "visual", ...(found ? { record, frame } : {}) };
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
    await owner({ action: "mix", optionId: "Index", section: "Hero" });
    await owner({ action: "note", text: "Keep my spacing and try a quieter title." });
    const nextHost = await screenHost(services);
    try {
      const { data } = await nextHost.call("open_cloud_session", { sessionId, trigger: "explicit" });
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
      await owner({ action: "dismiss" });
      await nextHost.call(inspect, { ...pin(), sourcePath: style }, true);
      await nextHost.call(inspect, { ...pin(), includeScreen: true }, true);
    } finally { await nextHost.close(); }
    console.log("PASS · MCP whole-screen redesign · pinned source, saved PNG, owner mix, fresh agent refinement");
    return confirmed;
  } finally { await host.close(); }
}
