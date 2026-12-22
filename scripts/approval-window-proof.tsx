/** Drives the mounted approval window: what is frozen, what is uploaded, and what stays on this device. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Window } from "happy-dom";
import React, { act } from "react";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import sharp from "sharp";
import type { Id } from "../convex/_generated/dataModel";
import { CanvasApproval, ApprovalPanel, type ApprovalView } from "../app/canvas-v1/components/ApprovalPanel";
import { isModalDialogOpen } from "../app/canvas-v1/hooks/useCanvasKeyboard";
import { CanvasContext, computeMemoizedPersistInputs } from "../lib/canvas/canvas-context";
import { createEmptyCanvas, type AgentDirection } from "../lib/canvas/unified-canvas-state";
import { helperPort } from "../packages/connect/src/protocol";

type Args = Record<string, unknown>;
const picture = async (background: string) => {
  const bytes = await sharp({ create: { width: 1200, height: 900, channels: 3, background } }).png().toBuffer();
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
};

async function main() {
  const window = new Window({ url: "http://localhost/canvas" });
  Object.assign(globalThis, {
    MutationObserver: window.MutationObserver, Element: window.Element, window, document: window.document, requestAnimationFrame: window.requestAnimationFrame.bind(window),
    createImageBitmap: async () => ({ close() {} }), IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import("react-dom/client");
  const mount = document.createElement("div");
  document.body.append(mount);
  let crash: unknown;
  const root = createRoot(mount, { onUncaughtError: (e) => { crash = e; } });
  const [approved, changed, built, rebuilt] = await Promise.all(["#fff", "#eee", "#123", "#456"].map(picture));

  const option = (id: string, width: number) => ({ id, label: id, title: `Idea ${id}`, summary: "", artifactItemId: `item-${id}`, width });
  const items = [option("A", 1200), option("B", 800)].map(({ artifactItemId, width }) => ({
    id: artifactItemId, kind: "artboard", name: artifactItemId, breakpoint: "desktop", x: 0, y: 0, width, height: 900, zIndex: 1, locked: false,
    pageTree: { id: `${artifactItemId}-root`, type: "frame", name: "Page", style: {}, children: [] },
  }));
  const thread = (pickedOptionId: string) => ({
    id: "thread", prompt: "Invoices", kind: "brainstorm", status: "picked", pickedOptionId, pickedOptionMessageId: "round", createdAt: "", updatedAt: "",
    messages: [{ id: "round", role: "agent", text: "", createdAt: "", options: [option("A", 1200), option("B", 800)] }],
  }) as unknown as AgentDirection;

  let state = { ...createEmptyCanvas(), items, agentDirections: [thread("A")] } as unknown as ReturnType<typeof createEmptyCanvas>;
  let doc = { revision: 3, state: computeMemoizedPersistInputs(state) as unknown };
  let approvals: Args[] = [];
  let drawing = approved!;
  let drawFails = false;
  let connections = [{ id: "one", label: "PAT · Walk · sos_1" }];
  let sharedWith: string | undefined;
  let destination: string | undefined = "Billing";
  const calls: Array<[name: string, args: Args]> = [];
  const replies = new Map<string, () => Promise<unknown>>();
  const listeners = new Set<() => void>();
  const notify = () => act(async () => { for (const listener of listeners) listener(); });
  const take = (name: string) => {
    const found = calls.filter(([called]) => called === name).map(([, args]) => args);
    for (let i = calls.length - 1; i >= 0; i--) if (calls[i]![0] === name) calls.splice(i, 1);
    return found;
  };
  const client = {
    action: (fn: FunctionReference<"action">, args: Args) => perform(getFunctionName(fn), args),
    mutation: (fn: FunctionReference<"mutation">, args: Args) => perform(getFunctionName(fn), args),
    watchQuery(query: FunctionReference<"query">) {
      return {
        onUpdate(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        localQueryResult: () => ({
          "embedSessions:currentScope": null, "approvals:reviewHistory": [], "captures:destination": destination, "projects:getBySlug": { _id: "p" },
          "projects:loadCanvas": doc, "approvals:history": approvals,
          "approvals:targetConnections": { sharedWith, connections },
        } as Record<string, unknown>)[getFunctionName(query)],
      };
    },
  } as unknown as ConvexReactClient;
  async function perform(name: string, args: Args) {
    if (name === "captures:read") return new Uint8Array(args.captureId === "target" ? approved!.bytes : built!.bytes).buffer;
    calls.push([name, args]);
    return replies.get(name)?.();
  }
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    calls.push(["draw", JSON.parse(init.body)]);
    return drawFails ? { ok: false } : { ok: true, json: async () => ({ png: `data:image/png;base64,${drawing.bytes.toString("base64")}` }) };
  }) as unknown as typeof fetch;

  const sent: Args[] = [];
  const dispatch = (action: Args) => {
    sent.push(action);
    state = { ...state, agentDirections: state.agentDirections!.map((d) =>
      d.id === action.directionId ? { ...d, messages: [...d.messages ?? [], action.message as never] } : d) };
  };
  const render = (node: React.ReactNode) => act(async () => root.render(
    <ConvexProvider client={client}>
      <CanvasContext.Provider value={{ state, dispatch } as unknown as React.ContextType<typeof CanvasContext>}>
        {node}
      </CanvasContext.Provider>
    </ConvexProvider>,
  ));
  const panel = () => {
    const direction = state.agentDirections![0]!;
    const picked = direction.messages![0]!.options!.find((o) => o.id === direction.pickedOptionId)!;
    return render(<ApprovalPanel projectId={"p" as Id<"projects">} direction={direction} selection={{ messageId: "round", option: picked }} />);
  };
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const button = (label: string) => {
    const found = Array.from(mount.querySelectorAll("button")).find((b) => b.textContent === label);
    assert.ok(found, `button ${label}`);
    return found;
  };
  const has = (label: string) => Array.from(mount.querySelectorAll("button")).some((b) => b.textContent === label);
  const press = async (label: string) => { await act(async () => button(label).click()); await settle(); };
  const loadImages = async (selector = "img") => act(async () => {
    for (const image of mount.querySelectorAll(selector)) image.dispatchEvent(new window.Event("load") as unknown as Event);
  });
  const box = (label: string) => {
    const found = Array.from(mount.querySelectorAll("label")).find((l) => l.textContent!.startsWith(label))?.querySelector("textarea");
    assert.ok(found, `box ${label}`);
    return found;
  };
  const folded = (label: string) => Boolean(box(label).closest("details"));
  const write = (label: string, value: string) => typeInto(box(label), value);
  const type = (selector: string, value: string) => typeInto(mount.querySelector(selector) as HTMLTextAreaElement, value);
  const typeInto = async (input: HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  const choose = async (label: string, shot: { bytes: Buffer; sha256: string }, meta: Args = {}, names = ["screen.png", "screen.json"]) => {
    const input = Array.from(mount.querySelectorAll("label")).find((l) => l.textContent!.startsWith(label))!.querySelector("input")!;
    const files = [
      new File([new Uint8Array(shot.bytes)], "screen.png"),
      new File([JSON.stringify({ ...metadata, sha256: shot.sha256, ...meta })], "screen.json"),
    ].filter((file) => names.includes(file.name));
    Object.defineProperty(input, "files", { configurable: true, value: files });
    await act(async () => { input.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event); });
    await settle();
  };
  // The helper on this computer, as Studio's page sees it. Undefined means that nothing answers.
  const helperOrigin = `http://127.0.0.1:${helperPort("p")}`;
  let helper: undefined | ((request: Args) => Args);
  const asked: Args[] = [];
  const small: Array<{ closed: boolean }> = [];
  const say = (source: unknown, data: Args) => { window.dispatchEvent(Object.assign(new window.Event("message"), { source, origin: helperOrigin, data })); };
  window.open = ((url: string) => {
    assert.equal(url, `${helperOrigin}/`);
    const popup = {
      closed: false, close() { popup.closed = true; },
      postMessage(request: Args, to: string) {
        assert.equal(to, helperOrigin);
        asked.push(request);
        setTimeout(() => say(popup, helper!(request)));
      },
    };
    small.push(popup);
    if (helper) setTimeout(() => say(popup, { helper: "ready" }));
    return popup;
  }) as unknown as typeof window.open;
  const notRunning = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 1600)); });
  const takes = (shot: { bytes: Buffer; sha256: string }, meta: Args = {}) => (request: Args): Args => ({
    helper: "picture", png: new Uint8Array(shot.bytes).buffer, metadata: { ...metadata, stateKey: request.stateKey, sha256: shot.sha256, ...meta },
  });
  const photograph = async (label: string, shot: { bytes: Buffer; sha256: string }, meta: Args = {}) => {
    helper = takes(shot, meta);
    await press(label);
    await settle();
    helper = undefined;
  };
  const metadata = {
    version: 1, scope: "viewport", stateKey: "11111111-1111-4111-8111-111111111111", width: 1200, height: 900, dpr: 1,
    scrollX: 0, scrollY: 0, pixelWidth: 1200, pixelHeight: 900, sha256: approved!.sha256,
  };
  const approval = (fields: Args = {}) => ({
    approvalId: "approval", approvalHash: "hash", current: true, directionId: "thread", optionId: "A", pickedOptionMessageId: "round",
    targetCaptureId: "target", expectedRevision: 3, approvedAt: 1, metadata, ...fields,
  });
  const reopen = async (fields: Args = {}) => {
    await render(null);
    approvals = [approval(fields)];
    await panel();
    await press("Open");
  };
  const text = () => mount.textContent!;

  try {
    // Approve exactly what was seen, at the revision it was drawn from.
    await panel();
    assert.ok(!isModalDialogOpen(document));
    await press("Approve A");
    assert.ok(isModalDialogOpen(document), "canvas shortcuts such as Delete stay off behind the window");
    assert.deepEqual(take("draw"), [{ projectId: "p", itemId: "item-A", expectedRevision: 3, width: 1200, height: 900 }]);
    assert.ok(button("Approve").disabled, "the picture has not been seen");
    await loadImages();
    assert.ok(!button("Approve").disabled);
    assert.deepEqual([folded("Why this one?"), folded("Notes for your agent")], [false, true], "one question at a time");
    await write("Why this one?", "People scan 50 rows ");
    await write("Notes for your agent", "Keep the red");

    doc = { ...doc, revision: 4 };
    drawFails = true;
    await notify();
    await settle();
    assert.ok(button("Approve").disabled, "the picture is from an older revision");
    assert.match(text(), /couldn’t draw this design/);
    drawFails = false;
    await press("Try again");
    assert.ok(!button("Approve").disabled, "the same pixels need no second look");

    drawing = changed!;
    doc = { ...doc, revision: 5 };
    await notify();
    await settle();
    assert.ok(button("Approve").disabled);
    assert.match(text(), /This design just changed/);
    await press("Show the latest");
    assert.ok(button("Approve").disabled, "the new picture has not been seen");
    await loadImages();
    assert.ok(!button("Approve").disabled);

    for (const label of ["Before (optional)", "Use a picture of the running page instead"]) {
      await choose(label, built!, {}, ["screen.png"]);
      assert.match(text(), /Choose one PNG .* and its matching JSON file together/);
      assert.ok(!button("Approve").disabled, `a wrong file under "${label}" keeps the drawn picture`);
    }

    await choose("Before (optional)", built!, { scrollY: 40 });
    assert.match(text(), /needs a picture of this one at the same position/, "a scrolled page needs its own picture, and Studio says how");

    await render(null);
    await panel();
    await press("Approve A");
    await loadImages();
    assert.equal(box("Notes for your agent").value, "Keep the red", "closing the window keeps the notes");
    assert.equal(box("Why this one?").value, "People scan 50 rows ", "and the reason");
    assert.ok(!folded("Notes for your agent"), "what the agent will read is in view");

    state = { ...state, items: [...state.items].reverse() };
    await panel();
    assert.ok(button("Approve").disabled, "an unsaved canvas cannot be approved");
    assert.match(text(), /Saving your latest changes/);
    doc = { revision: 6, state: computeMemoizedPersistInputs(state) };
    await notify();
    await settle();

    let saved = 0;
    replies.set("captures:save", async () => `capture-${++saved}`);
    replies.set("approvals:approve", async () => { throw new Error("offline"); });
    await press("Approve");
    assert.deepEqual(take("captures:remove"), [{ projectId: "p", captureId: "capture-1" }], "a failed approval leaves no picture behind");
    assert.match(text(), /Approval failed/);
    assert.equal(box("Notes for your agent").value, "Keep the red");
    replies.set("approvals:approve", async () => { approvals = [approval()]; return "approval"; });
    take("approvals:approve");
    take("captures:save");
    await press("Approve");
    const [upload] = take("captures:save");
    assert.equal((upload!.metadata as Args).sha256, changed!.sha256, "the picture that was seen is the one frozen");
    const [{ expectedRevision, targetCaptureId, annotations, reason, optionId, itemId }] = take("approvals:approve") as [Args];
    assert.deepEqual({ expectedRevision, targetCaptureId, annotations, reason, optionId, itemId }, {
      expectedRevision: 6, targetCaptureId: "capture-2", annotations: "Keep the red", reason: "People scan 50 rows", optionId: "A", itemId: "item-A",
    });
    await notify();

    await reopen({ annotations: "Keep the red", reason: "People scan 50 rows" });
    await press("Approve the current design instead");
    assert.equal(box("Notes for your agent").value, "Keep the red", "approving again starts from the last notes");
    assert.equal(box("Why this one?").value, "People scan 50 rows");
    await write("Why this one?", " ");
    await loadImages();
    take("approvals:approve");
    await press("Approve");
    assert.equal(take("approvals:approve")[0]!.reason, undefined, "no reason is a fine answer");

    // Sharing is a separate, deliberate choice.
    await reopen();
    connections = [...connections, { id: "two", label: "OAuth · Claude · 2" }];
    await reopen();
    assert.match(text(), /Every tool using that connection can read it/);
    assert.ok(button("Share picture").disabled, "nobody is chosen for the owner");
    await press("Not now");
    button("Show the result").focus();
    await press("Show the result");
    assert.ok(has("Taking the picture…"));
    await notRunning();
    assert.equal(document.activeElement?.tagName, "H3", "the next question takes the focus of a button that is gone");
    assert.match(text(), /Open your app for Studio/, "the steps show when no app is open for Studio");
    assert.match(text(), /look "http:\/\/localhost:3000" --project p --url http:\/\/localhost/);
    assert.ok(small.every(({ closed }) => closed));
    await press("Cancel");
    assert.doesNotMatch(text(), /Share it with/, "sharing is asked once");
    assert.equal(take("approvals:shareTarget").length, 0);

    sharedWith = "one";

    // A picture of the built page stays here until the owner answers.
    await reopen({ acknowledgedAt: 1 });
    calls.length = 0;
    helper = () => ({ helper: "problem", message: "Your app’s window has more than one tab." });
    await press("Show the result");
    await settle();
    assert.match(text(), /more than one tab/, "the helper explains itself");
    assert.ok(has("Show the result"));
    await photograph("Show the result", { ...built!, sha256: approved!.sha256 });
    assert.match(text(), /did not arrive whole/);
    assert.ok(!has("Looks right"), "a damaged picture is never shown");
    asked.length = 0;
    await photograph("Show the result", built!);
    assert.deepEqual(asked, [{ project: "p", width: 1200, height: 900, scrollX: 0, scrollY: 0, stateKey: metadata.stateKey }], "only what the picture needs");
    assert.ok(small.every(({ closed }) => closed));
    assert.match(text(), /Does this look right\?/);
    assert.ok(button("Looks right").disabled);
    await loadImages("[data-picture]");
    assert.ok(!button("Looks right").disabled);
    assert.equal(calls.length, 0, "looking uploads nothing");
    destination = undefined;
    await notify();
    assert.ok(button("Looks right").disabled, "the owner has to know where it is saved");
    destination = "Billing";
    await notify();

    // The upload lands and its reply is lost. Studio shows the saved answer and no error.
    replies.set("captures:save", async () => {
      approvals = [approval({ acknowledgedAt: 1, pendingImplementationCaptureId: "result", uncheckedAcceptance: { acceptedAt: 1, reason: "Softer" } })];
      throw new Error("Connection lost");
    });
    await type("details textarea", "Softer");
    await press("Looks right");
    await notify();
    await settle();
    const [answered, ...extra] = take("captures:save");
    assert.equal(extra.length, 0);
    assert.deepEqual(answered!.answer, { reason: "Softer" });
    assert.equal((answered!.metadata as Args).sha256, built!.sha256);
    assert.equal(take("approvals:acceptDifferences").length, 0, "the picture carries its own answer");
    assert.match(text(), /You said it looks right/);
    assert.doesNotMatch(text(), /Could not save/);

    // Undo deletes the upload and asks again about the same picture, with the same words.
    replies.set("captures:remove", async () => { approvals = [approval({ acknowledgedAt: 1 })]; });
    await press("Undo");
    await notify();
    assert.deepEqual(take("captures:remove"), [{ projectId: "p", captureId: "result" }]);
    assert.match(text(), /Does this look right\?/);
    assert.equal((mount.querySelector("details textarea") as HTMLTextAreaElement).value, "Softer");

    // Words about one picture never travel with another.
    await photograph("Take it again", rebuilt!);
    assert.equal((mount.querySelector("details textarea") as HTMLTextAreaElement).value, "");
    await photograph("Take it again", rebuilt!, { scrollY: 40 });
    await loadImages("[data-picture]");
    assert.ok(button("Looks right").disabled, "another scroll position");
    assert.match(text(), /doesn’t scroll as far as your pick/);
    assert.ok(!button("Fix it").disabled, "a page that is too short can be sent back");
    await photograph("Take it again", approved!);
    await loadImages("[data-picture]");
    assert.ok(!button("Looks right").disabled, "Studio took this picture itself, so an exact match needs no promise");
    await press("Take it again");
    await notRunning();
    await choose("Built result", approved!);
    await loadImages("[data-picture]");
    assert.ok(button("Looks right").disabled, "the approved file is not evidence by itself");
    await press("Take it again");
    await notRunning();
    await choose("Built result", rebuilt!, { scrollY: 40 });
    await loadImages("[data-picture]");
    assert.ok(button("Looks right").disabled);
    assert.ok(button("Fix it").disabled, "a file can be of another screen");

    // A second fix request must not bring back the first, rejected result.
    await reopen({ acknowledgedAt: 1, implementationCaptureId: "first" });
    for (const [shot, linked] of [[null, "first"], [rebuilt!, "first"]] as const) {
      if (shot) {
        await photograph("Show the result", shot);
      }
      await press("Fix it");
      await press("Send");
      await panel();
      const [{ message, directionId }] = sent.splice(0) as unknown as [{ message: { id: string }; directionId: string }];
      assert.equal(directionId, "thread");
      assert.ok(message.id.startsWith(`fix-approval-${linked}-`));
      assert.match(text(), /You asked for a fix/);
      assert.ok(!has("Looks right"));
    }
    assert.equal(calls.length, 0, "a rejected picture is never uploaded");

    // Words typed about one picture stay with it.
    await photograph("Show the result", built!);
    await press("Fix it");
    await type("input[data-question]", "Header is too dark");
    await press("Cancel");
    await photograph("Take it again", rebuilt!);
    await press("Fix it");
    assert.equal((mount.querySelector("input[data-question]") as HTMLInputElement).value, "");
    await press("Cancel");
    await reopen({ acknowledgedAt: 1, implementationCaptureId: "first" });

    // Changing your mind about the last result accepts it. The server's answer settles the request.
    replies.set("approvals:acceptDifferences", async () => {
      approvals = [approval({ acknowledgedAt: 1, implementationCaptureId: "first", uncheckedAcceptance: { acceptedAt: 1 } })];
      throw new Error("Connection lost");
    });
    await press("Look at the last result again");
    await loadImages("[data-picture]");
    await press("Looks right");
    assert.deepEqual(take("approvals:acceptDifferences").map((args) => args.implementationCaptureId), ["first"]);
    replies.delete("approvals:acceptDifferences");
    await notify();
    assert.match(text(), /You said it looks right/);
    assert.equal(sent.length, 0, "an answer adds no message to the thread");

    // Rejecting a newer picture after "Done" says so, instead of still saying "Done".
    await reopen({ acknowledgedAt: 1, implementationCaptureId: "first", latestReview: { verdict: "fail", acceptance: { acceptedAt: 1 } } });
    assert.match(text(), /Done/);
    await photograph("Show a newer result", rebuilt!);
    await press("Fix it");
    await press("Send");
    await panel();
    assert.match(text(), /You asked for a fix/);
    assert.ok(!has("Look at the last result again"), "an accepted result needs no second answer");
    sent.length = 0;

    // A pick that changes elsewhere never swaps the design in the open window.
    await render(null);
    approvals = [];
    await panel();
    await press("Approve A");
    await write("Notes for your agent", "Only about A");
    state = { ...state, agentDirections: [thread("B")] };
    doc = { revision: 7, state: computeMemoizedPersistInputs(state) };
    take("draw");
    await panel();
    await settle();
    assert.match(text(), /The pick changed while this was open/);
    assert.equal(take("draw").length, 0);
    await render(null);
    await panel();
    await press("Approve B");
    assert.equal(box("Notes for your agent").value, "", "notes stay with their idea");
    assert.equal(box("Why this one?").value, "", "and so does the reason");
    assert.deepEqual(take("draw").map(({ itemId, width }) => [itemId, width]), [["item-B", 800]]);

    // A picture of the running page can be the one to approve.
    await loadImages();
    await press("Take a picture of the running page");
    assert.ok(has("Approve"), "taking a picture saves nothing");
    await notRunning();
    assert.match(text(), /look "http:\/\/localhost:3000"/, "the steps appear where they are needed");
    asked.length = 0;
    await photograph("Take a picture of the running page", built!);
    const { stateKey, ...page } = asked[0]!;
    assert.match(String(stateKey), /^[0-9a-f-]{36}$/);
    assert.equal(page.width, 800, "at the size of the design");
    assert.match(text(), /Check it for private data first/);
    await loadImages();
    assert.ok(!button("Approve").disabled);
    await press("Choose another picture");
    assert.doesNotMatch(text(), /Check it for private data first/);

    // An idea made of code is not in the app yet. The person pictures the idea itself.
    const drawnItems = state.items;
    for (const [previewUrl, copied] of [
      [undefined, /^I picked “item-B” in Studio OS[^]*canvas item item-B\.\s+Read it with get_code\.[^]*in place of http:\/\/localhost:3000/],
      ["https://ideas.test/b?v=2", /^npx .* look "https:\/\/ideas\.test\/b\?v=2" --project p /],
      ["https://ideas.test/$(id)", /^I picked “item-B”[^]*look "http:\/\/localhost:3000"/],
    ] as const) {
      await render(null);
      state = { ...state, items: drawnItems.map((i) => i.id === "item-B" ? { ...i, kind: "code", language: "html", content: "<h1>B</h1>", previewUrl } as unknown as typeof i : i) };
      doc = { revision: 7, state: computeMemoizedPersistInputs(state) };
      await panel();
      await press("Approve B");
      await settle();
      let message = "";
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { message = value; } } });
      await press(previewUrl === "https://ideas.test/b?v=2" ? "Copy command" : "Copy message");
      assert.match(message, copied);
      assert.doesNotMatch(message, /\$\(/, "nothing for a shell to run");
    }
    await photograph("Take the picture", built!);
    assert.match(text(), /Is this the idea you picked\?/);
    state = { ...state, items: drawnItems };

    // An approval that finishes after its window closed must not open in another one.
    const opened: Array<ApprovalView | null> = [];
    let finish = () => {};
    const host = (directionId: string) => (
      <CanvasApproval projectId="slug" open={{ directionId, view: "approve" }} onView={(next) => opened.push(next)} />
    );
    state = { ...state, agentDirections: [thread("B"), { ...thread("A"), id: "other" }] };
    doc = { revision: 8, state: computeMemoizedPersistInputs(state) };
    await render(host("thread"));
    await settle();
    replies.set("captures:save", async () => "late");
    replies.set("approvals:approve", () => new Promise((resolve) => { finish = () => resolve("late-approval"); }));
    await loadImages();
    await press("Approve");
    assert.equal(take("approvals:approve").length, 1);
    await render(host("other"));
    await act(async () => finish());
    await settle();
    assert.deepEqual(opened, []);

    // From a new thread, a past choice still opens with its own thread.
    let agrees = false;
    const warnings: string[] = [];
    Object.assign(window, { confirm: (warning: string) => { warnings.push(warning); return agrees; } });
    const older = approval({ approvalId: "older", current: false });
    approvals = [approval({ reason: "People scan 50 rows", previousApprovalId: "older" }), older];
    state = { ...state, agentDirections: [thread("A")] };
    await render(null);
    await render(<ApprovalPanel projectId={"p" as Id<"projects">} direction={null} selection={null} />);
    const row = (at: number) => mount.querySelectorAll<HTMLButtonElement>('button[aria-label="Open Idea A"]')[at]!;
    const click = async (target: HTMLButtonElement) => { await act(async () => { target.focus(); target.click(); }); await settle(); };
    const close = () => click(mount.querySelector('[aria-label="Close"]')!);
    await click(row(0));
    await press("Approve the current design instead");
    assert.match(text(), /Approve this one instead\?/);
    assert.doesNotMatch(text(), /The pick changed/);
    await close();

    // The warning promises only what deleting does.
    for (const at of [0, 1]) {
      await click(row(at));
      await press("Delete approval");
      await close();
    }
    assert.equal(take("approvals:remove").length, 0);
    assert.match(warnings[0]!, /approval, your reason and .* won’t be told about this choice again\. Older versions stay\./);
    assert.match(warnings[1]!, /older version and the private pictures\?/);
    assert.doesNotMatch(warnings[1]!, /reason|agents/, "agents only ever hear about the current one");
    agrees = true;
    replies.set("approvals:remove", async () => { approvals = approvals.slice(0, 1); for (const listener of listeners) listener(); });
    await click(row(1));
    await press("Delete approval");
    assert.deepEqual(take("approvals:remove"), [{ projectId: "p", approvalId: "older" }]);
    assert.equal(document.activeElement?.getAttribute("aria-label"), "Past choices", "the focus stays with the list");
    if (crash) throw crash;
    console.log("proof:approval-window passed");
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
