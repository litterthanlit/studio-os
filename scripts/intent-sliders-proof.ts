/**
 * Proof gate 1.7 — design knobs as intent sliders.
 *
 * 1. Every slider moves its knob(s); chrome drives radius + shadow + border;
 *    the app-only slider shows only for app outputs.
 * 2. A slider value persists to the explicit layer (real convex/designState.ts
 *    on the in-memory Convex: tasteLayers "explicit" row) and reads back.
 * 3. It changes the serialized knobs in the prompt (and designer knob
 *    overrides still win over derived knobs).
 * 4. Restyle describes the delta; the composer renders the sliders and wires
 *    Restyle to regeneration; the control is accessible.
 * 5. The mounted composer always edits the newest taste: a copy saved elsewhere is never
 *    overwritten by an older one, whichever component reads it first and whatever is pending.
 *
 * Run: npm run proof:intent-sliders
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ConvexProvider } from "convex/react";
import { getFunctionName } from "convex/server";
import { installConvexAuthStub, FakeConvex, seedOwner } from "./lib/fake-convex";
import { installHappyDom } from "./lib/happy-dom-globals";

installConvexAuthStub();

async function main() {
  const { INTENT_SLIDERS, applySliderValue, describeSliderDelta, sliderValues, slidersFor } = await import("../lib/taste/intent-sliders");
  const { deriveDesignKnobs, serializeDesignKnobsForPrompt } = await import("../lib/canvas/design-knobs");
  const { buildDesignTreePrompt } = await import("../lib/canvas/design-tree-prompt");
  const { defaultDesignTokens } = await import("../lib/agent/default-design-tokens");
  const { LEGACY_PROFILES } = await import("./fixtures/legacy-taste-profiles");
  const ds = await import("../convex/designState");

  const profile = { ...LEGACY_PROFILES.editorial };
  const before = sliderValues(profile);

  // 1. Each slider moves its knob(s).
  assert.equal(INTENT_SLIDERS.length, 8);
  assert.deepEqual(slidersFor(false).map((s) => s.id).includes("informationDensity"), false);
  assert.deepEqual(slidersFor(true).map((s) => s.id).includes("informationDensity"), true);
  for (const slider of INTENT_SLIDERS) {
    const target = before[slider.id] > 50 ? 10 : 90;
    const moved = applySliderValue(profile, slider.id, target);
    assert.equal(sliderValues(moved)[slider.id], target, `${slider.id} reads back ${target}`);
  }
  const chrome = deriveDesignKnobs({ tasteProfile: applySliderValue(profile, "chrome", 80) }).components;
  assert.deepEqual([chrome.radius, chrome.shadowDepth, chrome.borderPresence], [0.8, 0.64, 0.8], "chrome = radius + shadow + border");
  console.log(`[proof] 1. 8 sliders each move their knobs (${INTENT_SLIDERS.map((s) => s.id).join(", ")}); info density is app-only`);

  // 2. Persists to the explicit layer.
  const moved = applySliderValue(applySliderValue(profile, "whitespaceDrama", 95), "chrome", 5);
  const db = new FakeConvex();
  const ana = seedOwner(db, "ana");
  db.as(ana.userId);
  await db.run(ds.save, { projectId: ana.projectId, tasteProfile: moved });
  const explicit = db.rows("tasteLayers").find((row: any) => row.kind === "explicit") as any;
  assert.ok(explicit, "explicit layer written");
  assert.equal(explicit.data.userOverrides.knobs.layout.whitespaceDrama, 0.95);
  assert.equal(explicit.data.userOverrides.knobs.components.radius, 0.05);
  const derived = db.rows("tasteLayers").find((row: any) => row.kind === "derived") as any;
  assert.equal(derived.data.userOverrides, undefined, "slider values are not in the derived layer");
  const readBack = await db.run(ds.get, { projectId: ana.projectId });
  assert.equal(sliderValues(readBack.tasteProfile).whitespaceDrama, 95, "reads back through designState.get");
  console.log("[proof] 2. slider values persist to the explicit taste layer and read back");

  // 3. Changes the serialized knobs in the prompt.
  const knobsBefore = serializeDesignKnobsForPrompt(deriveDesignKnobs({ tasteProfile: profile }));
  const knobsAfter = serializeDesignKnobsForPrompt(deriveDesignKnobs({ tasteProfile: moved }));
  assert.notEqual(knobsAfter, knobsBefore);
  assert.match(knobsAfter, /whitespace drama 0\.95/);
  assert.match(knobsAfter, /radius 0\.05, shadow 0\.04/);
  const prompt = buildDesignTreePrompt(defaultDesignTokens(), "Landing page", "Press", { tasteProfile: readBack.tasteProfile });
  assert.ok(prompt.includes(knobsAfter.split("\n")[2]!), "the persisted value reaches the generation prompt");
  console.log("[proof] 3. serialized prompt knobs change: whitespace drama → 0.95, radius → 0.05");

  // 4. Restyle delta + UI wiring.
  assert.match(describeSliderDelta(before, sliderValues(moved)), /more whitespace drama \(\d+ → 95\).*less chrome/);
  assert.equal(describeSliderDelta(before, before), "");
  const composer = readFileSync("app/canvas-v1/components/PromptComposerV2.tsx", "utf8");
  assert.match(composer, /<IntentSliders[\s\S]*onChange=\{handleSliderChange\}[\s\S]*onRestyle=/);
  assert.match(composer, /applySliderValue\(tasteProfile, id, value\)/);
  assert.match(composer, /Restyle this section: \$\{delta\}/, "section-level restyle when a section is selected");
  const ui = readFileSync("app/canvas-v1/components/intent/IntentSliders.tsx", "utf8");
  for (const pattern of [/type="range"/, /aria-valuetext=/, /htmlFor=\{id\}/, /aria-expanded=\{open\}/, /focus-visible:ring-\[#D1E4FC\]/, /accent-\[#4B57DB\]/, /mono-kicker/]) {
    assert.match(ui, pattern);
  }
  assert.doesNotMatch(ui, /rounded-(xl|lg|full)|gradient|blur/, "design system: no pills, gradients or blur");
  console.log("[proof] 4. Restyle describes the knob delta (section-level when a section is selected); sliders are labelled, keyboard-operable ranges");

  await checkMountedComposer();
  console.log("intent-sliders proof passed");
}

async function checkMountedComposer() {
  const React = await import("react");
  const { act } = React;
  const { createRoot, hydrateRoot } = await import("react-dom/client");
  const { renderToString } = await import("react-dom/server");
  const { CanvasProvider, useCanvas } = await import("../lib/canvas/canvas-context");
  const { createEmptyCanvas, saveUnifiedCanvas } = await import("../lib/canvas/unified-canvas-state");
  const { getProjectState, upsertProjectState } = await import("../lib/project-store");
  const { sliderValues } = await import("../lib/taste/intent-sliders");
  const { PromptComposerV2 } = await import("../app/canvas-v1/components/PromptComposerV2");
  const { InspectorPanelV3 } = await import("../app/canvas-v1/components/InspectorPanelV3");
  const { VariablesPanel } = await import("../app/canvas-v1/components/VariablesPanel");
  const { LEGACY_PROFILES } = await import("./fixtures/legacy-taste-profiles");
  type TasteProfile = import("../types/taste-profile").TasteProfile;

  const old: TasteProfile = { ...LEGACY_PROFILES.editorial, summary: "Last week" };
  const newer: TasteProfile = { ...old, summary: "Saved elsewhere", userOverrides: { headingFont: "Zodiak" } };
  const heading = (profile: TasteProfile) => profile.userOverrides?.headingFont;

  let clients = 0;
  /** A Convex client whose saved taste the test controls. */
  function fakeClient({ signedIn = true } = {}) {
    const listeners = new Set<() => void>();
    const answers: Record<string, unknown> = {
      "users:current": signedIn ? { _id: "user" } : null,
      "projects:getBySlug": { _id: `project-${(clients += 1)}` },
      "designState:get": undefined,
    };
    const saves: TasteProfile[] = [];
    const landing: (() => void)[] = [];
    const publish = async (query: string, answer: unknown) => {
      answers[query] = answer;
      await act(async () => { for (const notify of [...listeners]) notify(); });
    };
    return {
      saves,
      publish,
      /** Deliver a save's own result, then settle it. Convex uses the same order. */
      async land(index: number) {
        await this.publishTaste(structuredClone(saves[index]));
        await act(async () => landing[index]());
      },
      publishTaste: (tasteProfile: TasteProfile | null) =>
        publish("designState:get", tasteProfile && { tasteProfile, designTokens: null }),
      watchQuery: (query: any) => ({
        onUpdate: (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; },
        localQueryResult: () => getFunctionName(query) in answers ? answers[getFunctionName(query)] : null,
        localQueryLogs: () => undefined,
      }),
      async mutation(mutation: any, args: any) {
        if (getFunctionName(mutation) === "designState:save") {
          saves.push(args.tasteProfile);
          await new Promise<void>((resolve) => landing.push(resolve));
        }
        return getFunctionName(mutation) === "projects:saveCanvas" ? { id: "doc", revision: 1, unchanged: false } : null;
      },
    };
  }

  let dispatch!: ReturnType<typeof useCanvas>["dispatch"];
  const Probe = () => { dispatch = useCanvas().dispatch; return null; };
  const inCanvas = (projectId: string, client: ReturnType<typeof fakeClient>, ...children: React.ReactNode[]) =>
    React.createElement(ConvexProvider, { client: client as any },
      React.createElement(CanvasProvider as any, { projectId }, React.createElement(Probe), ...children));
  const composer = (projectId: string) => React.createElement(PromptComposerV2, {
    textareaRef: { current: null }, selectedNode: null, projectId, varySignal: 0, retryRef: { current: null },
    directionTarget: "engine", onDirectionTargetChange: () => {},
  });
  const inspector = (projectId: string) => React.createElement(InspectorPanelV3, { projectId });

  // Rendered before there is a window, as on the server.
  const serverHtml = renderToString(inCanvas("reopened", fakeClient({ signedIn: false }), composer("reopened")));
  const window = installHappyDom("http://localhost:3000/canvas?project=proof");
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://proof.convex.cloud";
  const element = () => window.document.createElement("div") as unknown as HTMLElement;
  const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

  /** Opens the composer's sliders on a project whose browser copy is the old taste. */
  async function open(projectId: string, client: ReturnType<typeof fakeClient>, ...beside: React.ReactNode[]) {
    upsertProjectState(projectId, { canvas: { tasteProfile: old } });
    const host = element();
    const root = createRoot(host);
    await act(async () => root.render(inCanvas(projectId, client, ...beside, composer(projectId))));
    const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label));
    await act(async () => button("Taste")!.click());
    await act(async () => button("Intent")!.click());
    const slider = (label: string) => {
      const id = [...host.querySelectorAll("label")].find((l) => l.textContent === label)!.getAttribute("for");
      return host.querySelector<HTMLInputElement>(`input[id="${id}"]`)!;
    };
    const fidelity = () => host.querySelector<HTMLSelectElement>('select[aria-label="Fidelity mode"]')!;
    return {
      host,
      button,
      position: (label: string) => Number(slider(label).value),
      async move(label: string, value: number) {
        const input = slider(label);
        const props = (input as any)[Object.keys(input).find((key) => key.startsWith("__reactProps"))!];
        await act(async () => props.onChange({ target: { value: String(value) } }));
      },
      fidelity: () => fidelity().value,
      setFidelity: (value: string) => act(async () => {
        fidelity().value = value;
        fidelity().dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
      }),
      close: () => act(async () => root.unmount()),
    };
  }

  const cases: [string, () => Promise<void>][] = [
    // Either component can store the newer copy first. The composer must adopt it in both orders.
    ...[true, false].map((inspectorOpen): [string, () => Promise<void>] => [`newer taste, Inspector ${inspectorOpen ? "open" : "closed"}`, async () => {
      const id = `newer-${inspectorOpen}`;
      const client = fakeClient();
      const view = await open(id, client, inspectorOpen ? inspector(id) : null);
      await client.publishTaste(newer);
      await view.move("Density", 90);
      await wait(450);
      const saved = client.saves.at(-1)!;
      assert.equal(saved.summary, newer.summary, "a slider edits the newer taste");
      assert.equal(heading(saved), "Zodiak", "and keeps the overrides saved elsewhere");
      assert.equal(sliderValues(saved).density, 90);
      await view.close();
    }]),

    ["a newer copy between a slider move and its save", async () => {
      const client = fakeClient();
      const view = await open("pending", client);
      await client.publishTaste(old);
      await view.move("Density", 90);
      await view.move("Asymmetry", 10);
      await client.publishTaste(newer);
      assert.equal(view.position("Density"), 90, "the slider does not jump back while its save is pending");
      await wait(450);
      assert.equal(client.saves.length, 1, "one save for the whole gesture");
      const saved = client.saves[0];
      assert.equal(heading(saved), "Zodiak", "the pending save lands on the taste that arrived meanwhile");
      assert.deepEqual([sliderValues(saved).density, sliderValues(saved).asymmetry], [90, 10]);
      await view.close();
    }],

    ["leaving straight after a slider move", async () => {
      const client = fakeClient();
      const view = await open("leaving", client);
      await client.publishTaste(old);
      await view.move("Density", 90);
      await view.close();
      assert.equal(client.saves.length, 1, "a pending slider is saved");
      assert.equal(sliderValues(client.saves[0]).density, 90);
    }],

    ["a newer copy while a taste refresh runs", async () => {
      const canvas = createEmptyCanvas();
      canvas.items = [{
        id: "ref", kind: "reference", x: 0, y: 0, width: 100, height: 100, zIndex: 1, locked: false,
        imageUrl: "https://example.com/a.png", source: "url",
      } as unknown as (typeof canvas.items)[number]];
      saveUnifiedCanvas("refresh", canvas);
      const client = fakeClient();
      const view = await open("refresh", client);
      let answer!: (response: Response) => void;
      globalThis.fetch = () => new Promise<Response>((resolve) => { answer = resolve; });
      await act(async () => view.host.querySelector<HTMLButtonElement>('button[title="Refresh taste profile"]')!.click());
      await client.publishTaste(newer);
      answer(Response.json({ ...old, summary: "Refreshed" }));
      await wait(10);
      const saved = client.saves.at(-1)!;
      assert.equal(saved.summary, "Refreshed");
      assert.equal(heading(saved), "Zodiak", "the refresh keeps overrides that arrived while it ran");
      await view.close();
    }],

    // Normally the run has saved its own taste, so the copy in its result is older than anything since.
    ...[true, false].map((stored): [string, () => Promise<void>] => [`a newer copy while a signed-in run finishes, its taste ${stored ? "stored" : "not stored"}`, async () => {
      const id = `run-${stored}`;
      const client = fakeClient();
      const view = await open(id, client);
      const run = { _id: "run", status: "running", updatedAt: 1, progress: [], outputs: [], result: null as unknown };
      await client.publish("generationRuns:get", run);
      globalThis.fetch = async () => Response.json({ runId: "run", serverBacked: true });
      await act(async () => dispatch({ type: "SET_PROMPT", value: "A landing page" }));
      await act(async () => view.button("Run")!.click());
      await client.publishTaste(newer);
      const payload = {
        kind: "variants", siteName: "Proof", breakpoint: "desktop", briefId: null, warnings: [], analyses: [],
        tasteProfile: { ...old, summary: "From the run" }, designTokens: {},
        sources: { tasteProfile: "extracted", designTokens: "default" },
        ...(stored ? {} : { degraded: ["taste-not-saved"] }),
        intent: { outputType: "marketing-site", businessGoal: "", confidence: 1, alternatives: [] },
        variants: [{ name: "A", pageTree: { id: "root", type: "frame", name: "A", style: { width: 1440 }, children: [] } }],
      };
      await client.publish("generationRuns:get", { ...run, status: "complete", updatedAt: 2, result: { target: "editor", json: JSON.stringify(payload) } });
      await wait(20);
      await view.move("Density", 90);
      await wait(450);
      const saved = client.saves.at(-1)!;
      assert.equal(heading(saved), "Zodiak", "a finished run does not bring back older taste");
      assert.equal(saved.summary, stored ? newer.summary : "From the run", "its own taste survives a failed server write");
      await view.close();
    }]),

    ["the old server copy arrives again before a save lands", async () => {
      const client = fakeClient();
      const view = await open("reconnect", client);
      await client.publishTaste(old);
      await view.move("Density", 90);
      await wait(450);
      await client.publishTaste(structuredClone(old));
      assert.equal(view.position("Density"), 90, "a reconnect does not undo the slider");
      await view.move("Asymmetry", 10);
      await wait(450);
      const saved = client.saves.at(-1)!;
      assert.deepEqual([sliderValues(saved).density, sliderValues(saved).asymmetry], [90, 10]);
      await view.close();
    }],

    ["a panel opened before a save lands", async () => {
      let show!: (open: boolean) => void;
      const Late = () => {
        const [open, setOpen] = React.useState(false);
        show = setOpen;
        return open ? inspector("late-panel") : null;
      };
      const client = fakeClient();
      const view = await open("late-panel", client, React.createElement(Late));
      await client.publishTaste(old);
      await view.move("Density", 90);
      await wait(450);
      await act(async () => show(true));
      assert.equal(view.position("Density"), 90, "the panel does not bring back the old copy");
      await client.land(0);
      await client.publishTaste(newer);
      await view.move("Asymmetry", 10);
      await wait(450);
      assert.equal(heading(client.saves.at(-1)!), "Zodiak", "newer taste is adopted once the save has landed");
      await view.close();
    }],

    ["an earlier save lands after a later one was sent", async () => {
      const client = fakeClient();
      const view = await open("two-saves", client);
      await client.publishTaste(old);
      await view.move("Density", 90);
      await wait(450);
      await view.move("Asymmetry", 10);
      await wait(450);
      await client.land(0);
      assert.equal(view.position("Asymmetry"), 10, "the first save's result does not undo the second");
      await view.move("Chrome", 100);
      await wait(450);
      const saved = client.saves.at(-1)!;
      assert.deepEqual([sliderValues(saved).density, sliderValues(saved).asymmetry], [90, 10]);
      await view.close();
    }],

    ["a slider moved between signing out and back in", async () => {
      const client = fakeClient();
      const view = await open("session", client);
      await client.publishTaste(old);
      await client.publish("users:current", null);
      await view.move("Density", 90);
      await wait(450);
      await client.publish("users:current", { _id: "user" });
      assert.equal(view.position("Density"), 90, "signing back in keeps the slider");
      await view.move("Asymmetry", 10);
      await wait(450);
      assert.equal(sliderValues(client.saves.at(-1)!).density, 90, "and the next save sends it");
      await view.close();
    }],

    ["taste cleared elsewhere", async () => {
      const client = fakeClient();
      const view = await open("cleared", client);
      await client.publishTaste(newer);
      await client.publishTaste(null);
      assert.ok(view.button("Options"), "the composer has no taste left to edit");
      assert.equal(getProjectState("cleared").canvas?.tasteProfile ?? null, null, "nor does this browser's copy");
      await view.close();
      const root = createRoot(element());
      await act(async () => root.render(inCanvas("cleared", client, React.createElement(VariablesPanel, { projectId: "cleared" }))));
      assert.equal(client.saves.length, 0, "and a panel opened later does not upload it again");
      await act(async () => root.unmount());
    }],

    ...[false, true].map((signedIn): [string, () => Promise<void>] => [`full storage, signed ${signedIn ? "in" : "out"}`, async () => {
      const id = `full-${signedIn}`;
      const client = fakeClient({ signedIn });
      const view = await open(id, client, inspector(id));
      const { setItem } = window.localStorage;
      const replaceSetItem = (value: unknown) => Object.defineProperty(window.localStorage, "setItem", { configurable: true, value });
      replaceSetItem(() => { throw new DOMException("full", "QuotaExceededError"); });
      try {
        if (signedIn) await client.publishTaste(newer);
        await view.move("Density", 90);
        await wait(450);
        await view.setFidelity("push");
        assert.equal(view.position("Density"), 90, "a slider keeps its value");
        assert.equal(view.fidelity(), "push", "and so does fidelity");
        if (signedIn) assert.equal(heading(client.saves.at(-1)!), "Zodiak", "newer taste still arrives");
      } finally {
        replaceSetItem(setItem);
      }
      await view.close();
    }]),

    ["reopening a project", async () => {
      upsertProjectState("reopened", { canvas: { tasteProfile: old, fidelityMode: "close" } });
      const host = element();
      host.innerHTML = serverHtml;
      const problems: string[] = [];
      const { error } = console;
      console.error = (...args: unknown[]) => problems.push(String(args[0]));
      const root = await act(async () =>
        hydrateRoot(host, inCanvas("reopened", fakeClient({ signedIn: false }), composer("reopened")), {
          onRecoverableError: (problem) => problems.push(String(problem)),
        }));
      console.error = error;
      assert.deepEqual(problems, [], "the first render matches the server's");
      assert.equal(host.querySelector<HTMLSelectElement>('select[aria-label="Fidelity mode"]')!.value, "close");
      assert.ok([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Taste"), "then the saved taste shows");
      await act(async () => root.unmount());
    }],
  ];
  for (const [name, check] of cases) {
    await check();
    console.log(`[proof] 5. newest taste wins: ${name}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
