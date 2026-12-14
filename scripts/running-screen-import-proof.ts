/** Mount the real folder picker with read-only handles. No filesystem permission needed. */
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import React, { act, createElement as h } from "react";
import { CaptureFieldset, RunningScreenImport, RunningScreenProvider } from "../app/canvas-v1/components/RunningScreenImport";
import { readCaptureFiles } from "../lib/verify/approval";

async function main() {
  const window = new Window({ url: "https://studio.test/" });
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import("react-dom/client");
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const root = createRoot(mount);
  const reads: string[] = [];
  const selected: Array<{ label: string; files: File[] }> = [];
  const paint = async (projectId: string, labels = ["Before", "Target"]) => {
    await act(async () => root.render(h(
      RunningScreenProvider as React.FC<React.PropsWithChildren<{ projectId: string }>>,
      { projectId },
      h(CaptureFieldset, null, ...labels.map(label => h(RunningScreenImport, {
        key: label, label, onRead: (files) => selected.push({ label, files }),
      }))),
    )));
  };
  const button = (text: string) => {
    const found = Array.from(mount.querySelectorAll("button")).find(b => b.textContent?.includes(text));
    assert.ok(found, text);
    return found;
  };
  const click = async (text: string) => { await act(async () => button(text).click()); };
  const bundle = (id: string, time: number, missing?: string) => {
    const png = new File([id], "screen.png", { lastModified: 1 });
    const json = new File([id], "screen.json", { lastModified: time });
    return {
      name: id, kind: "directory", png, json,
      async getFileHandle(name: string) {
        reads.push(id + "/" + name);
        if (name === missing) throw new Error("Permission denied");
        return { getFile: async () => name === "screen.json" ? json : png };
      },
    };
  };
  const old = bundle("screen-old", 10);
  const latest = bundle("screen-new", 20);
  let entries = [latest, bundle("unrelated", 30), old];
  let pending: Promise<void> | undefined;
  let picks = 0;
  let folder = "captures";
  const picker = async (options: unknown) => {
    assert.deepEqual(options, { mode: "read" });
    picks++;
    return {
      name: folder,
      async *values() {
        await pending;
        yield { name: "screen-other", kind: "file" };
        yield* entries;
      },
    };
  };
  try {
    await paint("unsupported");
    assert.equal(mount.querySelector("button"), null, "unsupported browser keeps only manual controls");
    const input = mount.querySelector("input")!;
    assert.ok(input.multiple);
    assert.equal(input.accept, ".png,.json");
    Object.defineProperty(input, "files", { configurable: true, value: [old.png, old.json] });
    await act(async () => { input.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event); });
    assert.deepEqual(selected.pop(), { label: "Before", files: [old.png, old.json] });

    Object.assign(window, { showDirectoryPicker: picker });
    await paint("one");
    folder = "Documents";
    await click("Choose");
    assert.ok(mount.querySelector("[role=alert]"));
    folder = "captures";
    await click("Choose");
    assert.equal(reads.length, 0, "choosing a folder never reads captures");
    assert.equal(selected.length, 0);
    await click("Preview latest for Target");
    assert.deepEqual(selected.splice(0), [
      { label: "Target", files: [] },
      { label: "Target", files: [latest.png, latest.json] },
    ]);
    assert.deepEqual(reads.splice(0), [
      "screen-new/screen.json", "screen-old/screen.json", "screen-new/screen.png",
    ], "only open the newest PNG and no unrelated files");
    assert.equal(picks, 2, "one accepted picker shared across inputs");
    for (entries of [
      [], [old, bundle("screen-tied", 10)], [old, bundle("screen-missing", 30, "screen.json")],
      [old, bundle("screen-missing", 30, "screen.png")],
    ]) {
      await click("Preview latest for Before");
      assert.ok(mount.querySelector("[role=alert]"));
      assert.deepEqual(selected.splice(0), [{ label: "Before", files: [] }]);
      assert.ok(!reads.splice(0).includes("screen-old/screen.png"), "never fall back to older pixels");
    }
    entries = [old, bundle("screen-bad", 30)];
    await click("Preview latest for Before");
    const malformed = selected.splice(0).at(-1)!.files;
    assert.equal(malformed[1], entries[1]!.json);
    await assert.rejects(() => readCaptureFiles(malformed), SyntaxError);
    assert.ok(!reads.splice(0).includes("screen-old/screen.png"));

    // A second click cannot start a second scan. Closing an input cancels its pending result.
    let release!: () => void;
    pending = new Promise<void>(resolve => { release = resolve; });
    await act(async () => {
      button("Preview latest for Target").click();
      button("Preview latest for Target").click();
    });
    assert.equal(button("Preview latest for Before").disabled, true);
    assert.equal(mount.querySelector("fieldset")!.disabled, true, "draft cannot render or approve during scan");
    await paint("one", ["Before"]);
    assert.equal(mount.querySelector("fieldset")!.disabled, false, "cancellation releases draft");
    assert.equal(button("Preview latest for Before").disabled, false);
    await act(async () => release());
    assert.deepEqual(selected.splice(0), [{ label: "Target", files: [] }]);
    assert.deepEqual(reads, []);
    await click("Forget folder");
    await click("Choose");
    await paint("two");
    assert.ok(button("Choose"), "switching projects releases the folder");
    assert.equal(window.localStorage.length + window.sessionStorage.length, 0);
    console.log("Running screen import passed. Manual pair, newest export, invalid inputs, cancellation and project isolation.");
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
